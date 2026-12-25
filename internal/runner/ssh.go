package runner

import (
	"bufio"
	"context"
	"errors"
	"io"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/cornyk/docker-manager/internal/tunnel"
)

// SSH runs commands on a server through a tunnel.
type SSH struct {
	Tunnel *tunnel.Tunnel
	// Sudo means that commands may run as root (through sudo): stopping
	// them then also needs sudo.
	Sudo bool
}

// pidMarker starts the line on which the login shell reports the process
// id of the command (exec keeps it): Stop uses it to end the command.
const pidMarker = "\x00dm-pid:"

// Start runs argv on the server. The arguments are quoted for the login
// shell, which must be a POSIX shell (sh, bash, dash, ash, zsh).
func (r *SSH) Start(ctx context.Context, argv []string, o Opts) (Proc, error) {
	sess, err := r.Tunnel.Session(ctx)
	if err != nil {
		return nil, err
	}
	p := &sshProc{r: r, sess: sess, pidKnown: make(chan struct{}), ended: make(chan struct{})}
	fail := func(err error) (Proc, error) {
		sess.Close()
		return nil, err
	}
	if o.TTY {
		rows, cols := termSize(o.Rows, o.Cols)
		modes := ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 115200, ssh.TTY_OP_OSPEED: 115200}
		if err := sess.RequestPty("xterm-256color", rows, cols, modes); err != nil {
			return fail(err)
		}
		p.tty = true
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		return fail(err)
	}
	p.stdout = stdout
	if o.TTY {
		// The terminal's hang-up ends the command when the session closes.
		p.stderr = eofReader{}
		p.setPID(0)
	} else {
		stderr, err := sess.StderrPipe()
		if err != nil {
			return fail(err)
		}
		p.stderr = &pidReader{r: bufio.NewReader(stderr), p: p}
	}
	if o.Stdin || o.TTY {
		if p.stdin, err = sess.StdinPipe(); err != nil {
			return fail(err)
		}
	}
	// "exec" replaces the login shell, so that the reported process id is
	// the command's (or sudo's, which passes signals on).
	cmd := "exec " + Quote(argv)
	if !o.TTY {
		cmd = `printf '\000dm-pid:%s\n' "$$" >&2; ` + cmd
	}
	if err := sess.Start(cmd); err != nil {
		return fail(err)
	}
	stop := context.AfterFunc(ctx, p.Stop)
	p.release = func() { stop() }
	return p, nil
}

// Close closes the tunnel.
func (r *SSH) Close() error { return r.Tunnel.Close() }

// kill ends process pid on the server, through sudo when commands may run
// as root: a signal sent through the SSH session does not reach a command
// that sudo started as root without staying in between (sudo without PAM).
func (r *SSH) kill(pid int) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	sess, err := r.Tunnel.Session(ctx)
	if err != nil {
		return
	}
	defer sess.Close()
	argv := []string{"kill", "-TERM", strconv.Itoa(pid)}
	if r.Sudo {
		argv = append([]string{"sudo", "-n", "--"}, argv...)
	}
	done := make(chan struct{})
	go func() { _ = sess.Run(Quote(argv)); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func termSize(rows, cols int) (int, int) {
	if rows <= 0 {
		rows = 24
	}
	if cols <= 0 {
		cols = 80
	}
	return rows, cols
}

type eofReader struct{}

func (eofReader) Read([]byte) (int, error) { return 0, io.EOF }

type sshProc struct {
	r       *SSH
	sess    *ssh.Session
	stdout  io.Reader
	stderr  io.Reader
	stdin   io.WriteCloser
	tty     bool
	release func()

	pid      atomic.Int64
	pidKnown chan struct{} // closed once pid is set, or known to be missing
	pidOnce  sync.Once
	ended    chan struct{} // closed when Wait returns
	stopOnce sync.Once
}

func (p *sshProc) Stdout() io.Reader     { return p.stdout }
func (p *sshProc) Stderr() io.Reader     { return p.stderr }
func (p *sshProc) Stdin() io.WriteCloser { return p.stdin }

func (p *sshProc) setPID(pid int64) {
	p.pidOnce.Do(func() {
		p.pid.Store(pid)
		close(p.pidKnown)
	})
}

func (p *sshProc) Wait() error {
	err := p.sess.Wait()
	close(p.ended)
	p.setPID(0)
	p.release()
	p.sess.Close()
	var ee *ssh.ExitError
	if errors.As(err, &ee) {
		if ee.Signal() != "" {
			return &ExitError{Code: -1, Signal: ee.Signal()}
		}
		return &ExitError{Code: ee.ExitStatus()}
	}
	var missing *ssh.ExitMissingError
	if errors.As(err, &missing) {
		// The session ended without a status: the connection broke, or the
		// command was stopped.
		return &ExitError{Code: -1, Signal: "HUP"}
	}
	return err
}

// Stop ends the command: a terminal hangs up when its session closes; other
// commands are sent SIGTERM (through the session, and with kill by process
// id), and the session is closed when they do not end in time.
func (p *sshProc) Stop() {
	p.stopOnce.Do(func() {
		if p.stdin != nil {
			p.stdin.Close()
		}
		if p.tty {
			_ = p.sess.Signal(ssh.SIGHUP)
			p.sess.Close()
			return
		}
		_ = p.sess.Signal(ssh.SIGTERM)
		go func() {
			select {
			case <-p.pidKnown:
			case <-p.ended:
				return
			case <-time.After(stopGrace):
			}
			if pid := p.pid.Load(); pid > 0 {
				p.r.kill(int(pid))
			}
			select {
			case <-p.ended:
			case <-time.After(stopGrace):
				p.sess.Close()
			}
		}()
	})
}

func (p *sshProc) Resize(rows, cols int) error {
	if !p.tty {
		return nil
	}
	rows, cols = termSize(rows, cols)
	return p.sess.WindowChange(rows, cols)
}

// pidReader passes stderr on without the first line, where the login shell
// reports the process id.
type pidReader struct {
	r    *bufio.Reader
	p    *sshProc
	done bool
}

func (pr *pidReader) Read(b []byte) (int, error) {
	if !pr.done {
		pr.done = true
		line, err := pr.r.ReadString('\n')
		if rest, ok := strings.CutPrefix(line, pidMarker); ok {
			pid, _ := strconv.ParseInt(strings.TrimSpace(rest), 10, 64)
			pr.p.setPID(pid)
		} else {
			// Not the marker (a login script printed something first): keep it.
			pr.p.setPID(0)
			if line != "" {
				n := copy(b, line)
				if n < len(line) {
					pr.r = bufio.NewReader(io.MultiReader(strings.NewReader(line[n:]), pr.r))
				}
				return n, nil
			}
		}
		if err != nil {
			return 0, err
		}
	}
	return pr.r.Read(b)
}
