//go:build !windows

package runner

import (
	"context"
	"io"
	"os"
	"os/exec"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
)

// startPTY runs argv on a new pseudo terminal.
func startPTY(ctx context.Context, argv []string, rows, cols int) (Proc, error) {
	path, err := exec.LookPath(argv[0])
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(path, argv[1:]...)
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Rows: uint16(rows), Cols: uint16(cols)})
	if err != nil {
		return nil, err
	}
	p := &ptyProc{cmd: cmd, f: f, done: make(chan struct{})}
	stop := context.AfterFunc(ctx, p.Stop)
	p.release = func() { stop() }
	return p, nil
}

type ptyProc struct {
	cmd     *exec.Cmd
	f       *os.File
	release func()

	done     chan struct{}
	stopOnce sync.Once
}

func (p *ptyProc) Stdout() io.Reader     { return ptyReader{p.f} }
func (p *ptyProc) Stderr() io.Reader     { return eofReader{} }
func (p *ptyProc) Stdin() io.WriteCloser { return p.f }

func (p *ptyProc) Wait() error {
	err := p.cmd.Wait()
	close(p.done)
	p.release()
	p.f.Close()
	return exitError(err)
}

func (p *ptyProc) Stop() {
	p.stopOnce.Do(func() {
		if p.cmd.Process == nil {
			return
		}
		_ = p.cmd.Process.Signal(syscall.SIGHUP)
		go func() {
			select {
			case <-p.done:
			case <-time.After(stopGrace):
				_ = p.cmd.Process.Kill()
			}
		}()
	})
}

func (p *ptyProc) Resize(rows, cols int) error {
	rows, cols = termSize(rows, cols)
	return pty.Setsize(p.f, &pty.Winsize{Rows: uint16(rows), Cols: uint16(cols)})
}

// ptyReader turns the EIO that Linux returns once the terminal's last
// process has exited into an ordinary end of output.
type ptyReader struct{ f *os.File }

func (r ptyReader) Read(b []byte) (int, error) {
	n, err := r.f.Read(b)
	if err != nil && n == 0 {
		if pe, ok := err.(*os.PathError); ok && pe.Err == syscall.EIO {
			return 0, io.EOF
		}
	}
	return n, err
}
