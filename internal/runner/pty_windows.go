//go:build windows

package runner

import (
	"context"
	"io"
	"sync"

	"github.com/UserExistsError/conpty"
)

// startPTY runs argv on a ConPTY (Windows 10 1809 or newer).
func startPTY(ctx context.Context, argv []string, rows, cols int) (Proc, error) {
	path, err := lookPathWindows(argv[0])
	if err != nil {
		return nil, err
	}
	line := windowsCommandLine(append([]string{path}, argv[1:]...))
	cpty, err := conpty.Start(line, conpty.ConPtyDimensions(cols, rows))
	if err != nil {
		return nil, err
	}
	p := &conProc{c: cpty, done: make(chan struct{})}
	stop := context.AfterFunc(ctx, p.Stop)
	p.release = func() { stop() }
	return p, nil
}

type conProc struct {
	c       *conpty.ConPty
	release func()

	done     chan struct{}
	stopOnce sync.Once
	code     uint32
}

func (p *conProc) Stdout() io.Reader     { return p.c }
func (p *conProc) Stderr() io.Reader     { return eofReader{} }
func (p *conProc) Stdin() io.WriteCloser { return nopCloseWriter{p.c} }

func (p *conProc) Wait() error {
	code, err := p.c.Wait(context.Background())
	close(p.done)
	p.release()
	p.c.Close()
	if err != nil {
		return err
	}
	if code != 0 {
		return &ExitError{Code: int(code)}
	}
	return nil
}

func (p *conProc) Stop() {
	p.stopOnce.Do(func() { p.c.Close() })
}

func (p *conProc) Resize(rows, cols int) error {
	rows, cols = termSize(rows, cols)
	return p.c.Resize(cols, rows)
}

// nopCloseWriter keeps "close stdin" from closing the whole ConPTY.
type nopCloseWriter struct{ w io.Writer }

func (n nopCloseWriter) Write(b []byte) (int, error) { return n.w.Write(b) }
func (nopCloseWriter) Close() error                  { return nil }
