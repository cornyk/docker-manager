package runner

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Local runs commands on this computer. Prefix is put in front of every
// command line: ["wsl.exe", "-d", distro, "-u", user, "--exec"] for WSL.
type Local struct {
	Prefix []string
}

// NewWSL returns a runner for a WSL distribution, run as user. WSL exists on
// Windows only.
func NewWSL(distro, user string) (*Local, error) {
	if runtime.GOOS != "windows" {
		return nil, ErrNotSupported
	}
	return &Local{Prefix: []string{"wsl.exe", "-d", distro, "-u", user, "--exec"}}, nil
}

// stopGrace is how long a stopped command may take to exit before it is killed.
const stopGrace = 3 * time.Second

// Start runs argv. With Opts.TTY it runs on a pseudo terminal (a ConPTY on
// Windows).
func (r *Local) Start(ctx context.Context, argv []string, o Opts) (Proc, error) {
	full := append(append([]string{}, r.Prefix...), argv...)
	if len(full) == 0 {
		return nil, errors.New("empty command")
	}
	if o.TTY {
		rows, cols := termSize(o.Rows, o.Cols)
		return startPTY(ctx, full, rows, cols)
	}
	path, err := exec.LookPath(full[0])
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(path, full[1:]...)
	hideWindow(cmd)
	p := &localProc{cmd: cmd, done: make(chan struct{})}
	if p.stdout, err = cmd.StdoutPipe(); err != nil {
		return nil, err
	}
	if p.stderr, err = cmd.StderrPipe(); err != nil {
		return nil, err
	}
	if o.Stdin {
		if p.stdin, err = cmd.StdinPipe(); err != nil {
			return nil, err
		}
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, p.Stop)
	p.release = func() { stop() }
	return p, nil
}

// Close does nothing: local commands need no connection.
func (r *Local) Close() error { return nil }

type localProc struct {
	cmd     *exec.Cmd
	stdout  io.Reader
	stderr  io.Reader
	stdin   io.WriteCloser
	release func()

	done     chan struct{}
	stopOnce sync.Once
}

func (p *localProc) Stdout() io.Reader     { return p.stdout }
func (p *localProc) Stderr() io.Reader     { return p.stderr }
func (p *localProc) Stdin() io.WriteCloser { return p.stdin }

func (p *localProc) Wait() error {
	err := p.cmd.Wait()
	close(p.done)
	p.release()
	return exitError(err)
}

func exitError(err error) error {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		if code := ee.ExitCode(); code >= 0 {
			return &ExitError{Code: code}
		}
		return &ExitError{Code: -1, Signal: strings.TrimPrefix(ee.String(), "signal: ")}
	}
	return err
}

// Stop interrupts the command and kills it when it does not end in time.
func (p *localProc) Stop() {
	p.stopOnce.Do(func() {
		if p.stdin != nil {
			p.stdin.Close()
		}
		if p.cmd.Process == nil {
			return
		}
		interrupt(p.cmd.Process)
		go func() {
			select {
			case <-p.done:
			case <-time.After(stopGrace):
				kill(p.cmd.Process)
			}
		}()
	})
}

func (p *localProc) Resize(int, int) error { return nil }

func init() { extendPath() }

// extendPath adds the usual install places of Docker to PATH on macOS: an
// app started from the Dock or Finder only gets /usr/bin:/bin:/usr/sbin:/sbin,
// so neither docker nor its credential helpers (docker-credential-desktop)
// would be found.
func extendPath() {
	if runtime.GOOS != "darwin" {
		return
	}
	home, _ := os.UserHomeDir()
	path := os.Getenv("PATH")
	have := map[string]bool{}
	for _, d := range filepath.SplitList(path) {
		have[d] = true
	}
	for _, d := range []string{"/usr/local/bin", "/opt/homebrew/bin", "/Applications/Docker.app/Contents/Resources/bin",
		filepath.Join(home, ".docker", "bin"), filepath.Join(home, ".orbstack", "bin"), filepath.Join(home, ".rd", "bin"), "/opt/local/bin"} {
		if !have[d] {
			path += string(filepath.ListSeparator) + d
		}
	}
	os.Setenv("PATH", path)
}
