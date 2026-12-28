package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/cornyk/docker-manager/internal/i18n"
	"github.com/cornyk/docker-manager/internal/runner"
)

// Every docker command of the UI goes through Run (quick commands, whose
// output is returned) or Start (long ones: output is streamed as events,
// interactive ones run on a terminal). The UI builds the arguments; the
// backend only ever runs the docker command (or Compose) with them, never a
// shell.

// maxOutput bounds the output of a quick command that is kept.
const maxOutput = 64 << 20

// RunOpts are the options of Run.
type RunOpts struct {
	Stdin string `json:"stdin"` // given on standard input (e.g. --password-stdin)
	// Background marks automatic refreshes: they are recorded in the history
	// but hidden by default. They count as use of the connection, so that an
	// auto-refreshing page stays connected (see idle.go).
	Background bool `json:"background"`
	// Timeout in seconds; 0: requestTimeout; below 0: none (commands the
	// user started, such as removing many images: the UI can stop them).
	Timeout int `json:"timeout"`
	// ID, set by the UI, names the command for StopRun.
	ID string `json:"id"`
}

// RunResult is the outcome of a quick command.
type RunResult struct {
	Stdout string `json:"stdout"`
	Stderr string `json:"stderr"`
	Code   int    `json:"code"` // exit code; -1 when it did not run to the end
	Cmd    string `json:"cmd"`  // as shown in the history (secrets masked)
	Ms     int64  `json:"ms"`
	Hint   string `json:"hint"` // explanation of a known error, if any
}

// HistoryEntry is one command of the history of a connection.
type HistoryEntry struct {
	ID         int    `json:"id"`
	Cmd        string `json:"cmd"`
	At         int64  `json:"at"` // unix ms
	Ms         int64  `json:"ms"`
	Code       int    `json:"code"`
	Running    bool   `json:"running"`
	Background bool   `json:"background"`
	Err        string `json:"err"` // first line of stderr of a failed command
}

const historySize = 300

// argv returns the command line for docker args on s, translating
// "compose ..." for a standalone docker-compose.
func (s *server) argv(args []string) []string {
	if c := s.compose.Load(); len(args) > 0 && args[0] == "compose" && c != nil {
		d := runner.Docker{Command: *c, Sudo: s.docker.Sudo}
		return d.Argv(args[1:]...)
	}
	return s.docker.Argv(args...)
}

// display returns the command as shown to the user, secrets masked.
func (s *server) display(args []string) string {
	masked := runner.Mask(args)
	if c := s.compose.Load(); len(args) > 0 && args[0] == "compose" && c != nil {
		return runner.Docker{Command: *c, Sudo: s.docker.Sudo}.Display(masked[1:]...)
	}
	return s.docker.Display(masked...)
}

// record adds a command to the history and returns its entry id.
func (a *App) record(s *server, cmd string, background, running bool) int {
	s.histMu.Lock()
	s.histSeq++
	e := HistoryEntry{ID: s.histSeq, Cmd: cmd, At: time.Now().UnixMilli(), Running: running, Background: background}
	s.history = append(s.history, e)
	if len(s.history) > historySize {
		s.history = s.history[len(s.history)-historySize:]
	}
	s.histMu.Unlock()
	a.emit("history", map[string]any{"conn": s.conn.Name, "entry": e})
	return e.ID
}

// finish completes history entry id.
func (a *App) finish(s *server, id int, ms int64, code int, stderr string) {
	s.histMu.Lock()
	var out *HistoryEntry
	for i := range s.history {
		if s.history[i].ID == id {
			e := &s.history[i]
			e.Ms, e.Code, e.Running = ms, code, false
			if code != 0 {
				e.Err = firstLine(stderr)
			}
			out = e
			break
		}
	}
	var copied HistoryEntry
	if out != nil {
		copied = *out
	}
	s.histMu.Unlock()
	if out != nil {
		a.emit("history", map[string]any{"conn": s.conn.Name, "entry": copied})
	}
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if len(s) > 500 {
		s = s[:500] + "…"
	}
	return s
}

// History returns the commands run on connection name.
func (a *App) History(name string) []HistoryEntry {
	a.mu.Lock()
	s := a.servers[name]
	a.mu.Unlock()
	if s == nil {
		return []HistoryEntry{}
	}
	s.histMu.Lock()
	defer s.histMu.Unlock()
	return append([]HistoryEntry{}, s.history...)
}

// Run runs docker args on connection name and returns the output.
func (a *App) Run(name string, args []string, o RunOpts) (*RunResult, error) {
	s, err := a.srv(name)
	if err != nil {
		return nil, err
	}
	if len(args) == 0 {
		return nil, i18n.Errorf("cmd.empty")
	}
	a.touch(s)
	var ctx context.Context
	var cancel context.CancelFunc
	switch {
	case o.Timeout < 0:
		ctx, cancel = context.WithCancel(s.ctx)
	case o.Timeout > 0:
		ctx, cancel = context.WithTimeout(s.ctx, time.Duration(o.Timeout)*time.Second)
	default:
		ctx, cancel = context.WithTimeout(s.ctx, requestTimeout)
	}
	defer cancel()
	stop := context.AfterFunc(a.ctx, cancel)
	defer stop()
	// A command the user started keeps the connection open while it runs.
	if !o.Background {
		defer a.hold(s)()
	}
	if o.ID != "" {
		a.procMu.Lock()
		a.runs[o.ID] = cancel
		a.procMu.Unlock()
		defer func() {
			a.procMu.Lock()
			delete(a.runs, o.ID)
			a.procMu.Unlock()
		}()
	}
	return a.run(ctx, s, args, o)
}

// StopRun stops the quick command started with RunOpts.ID id, if it runs.
func (a *App) StopRun(id string) {
	a.procMu.Lock()
	cancel := a.runs[id]
	a.procMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// run runs a quick command on s (see Run).
func (a *App) run(ctx context.Context, s *server, args []string, o RunOpts) (*RunResult, error) {
	res := &RunResult{Cmd: s.display(args), Code: -1}
	id := a.record(s, res.Cmd, o.Background, true)
	start := time.Now()
	stdout, stderr, code, err := runCollect(ctx, s.run, s.argv(args), o.Stdin)
	res.Ms = time.Since(start).Milliseconds()
	res.Stdout, res.Stderr, res.Code = stdout, stderr, code
	if err != nil {
		res.Stderr = strings.TrimSpace(stderr + "\n" + friendly(ctx, err).Error())
	}
	a.finish(s, id, res.Ms, res.Code, res.Stderr)
	if err != nil && isConnError(err) {
		return nil, connectError(s, err)
	}
	if res.Code != 0 {
		res.Hint = hint(res.Stderr, s)
	}
	return res, nil
}

// runCollect runs argv and collects its output (each stream up to maxOutput).
// code is the exit code, -1 when the command did not run to the end; err is
// set when it could not be run at all, or did not end normally.
func runCollect(ctx context.Context, r runner.Runner, argv []string, stdin string) (stdout, stderr string, code int, err error) {
	p, err := r.Start(ctx, argv, runner.Opts{Stdin: stdin != ""})
	if err != nil {
		return "", "", -1, err
	}
	if stdin != "" {
		go func() {
			io.WriteString(p.Stdin(), stdin)
			p.Stdin().Close()
		}()
	}
	var out, errb bytes.Buffer
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); copyLimited(&out, p.Stdout()) }()
	go func() { defer wg.Done(); copyLimited(&errb, p.Stderr()) }()
	wg.Wait()
	werr := p.Wait()
	code = 0
	var ee *runner.ExitError
	switch {
	case errors.As(werr, &ee):
		code = ee.Code
		if ee.Code < 0 {
			err = ctx.Err()
			if err == nil {
				err = werr
			}
		}
	case werr != nil:
		code, err = -1, werr
	}
	if ctx.Err() != nil && code != 0 {
		code, err = -1, ctx.Err()
	}
	return out.String(), errb.String(), code, err
}

func copyLimited(dst *bytes.Buffer, src io.Reader) {
	io.Copy(dst, io.LimitReader(src, maxOutput))
	io.Copy(io.Discard, src) // keep reading so that the command can end
}

// ---------- Streams and terminals ----------

// StartOpts are the options of Start.
type StartOpts struct {
	Stdin      bool   `json:"stdin"`      // keep standard input open for Write
	TTY        bool   `json:"tty"`        // run on a terminal (output as base64)
	Rows       int    `json:"rows"`       // terminal size
	Cols       int    `json:"cols"`       //
	Background bool   `json:"background"` // see RunOpts
	InText     string `json:"inText"`     // send this text on standard input (a compose file from the editor)
	InFile     string `json:"inFile"`     // send this local file on standard input
	OutFile    string `json:"outFile"`    // write standard output to this local file
	InDir      string `json:"inDir"`      // send this local directory as a tar archive (build context, docker cp)
	Ignore     bool   `json:"ignore"`     // with InDir: leave out what .dockerignore excludes
	Extract    bool   `json:"extract"`    // with OutFile: the output is a tar archive of one file; write that file
}

// proc is a running stream or terminal.
type proc struct {
	id     string
	server *server
	p      runner.Proc
	tty    bool
	stdin  io.WriteCloser
	cancel context.CancelFunc
}

// Proc events (name "proc"):
//
//	{id, out: text} / {id, err: text}   output (TTY: {id, tty: base64})
//	{id, progress: bytes, total: bytes} transferred bytes of InFile/InDir/OutFile
//	{id, end: true, code, error, hint}  the command ended
type procEvent map[string]any

// Start starts docker args on connection name and returns the id under which
// its output arrives (events "proc"). The command runs until it ends or Stop
// is called.
func (a *App) Start(name string, args []string, o StartOpts) (string, error) {
	s, err := a.srv(name)
	if err != nil {
		return "", err
	}
	if len(args) == 0 {
		return "", i18n.Errorf("cmd.empty")
	}
	if !o.Background {
		a.touch(s)
	}
	var in io.Reader
	var total int64
	var closeIn func()
	switch {
	case o.InText != "":
		in, total, closeIn = strings.NewReader(o.InText), int64(len(o.InText)), func() {}
	case o.InFile != "":
		f, size, err := openIn(o.InFile)
		if err != nil {
			return "", err
		}
		in, total, closeIn = f, size, func() { f.Close() }
	case o.InDir != "":
		r, size, err := tarDir(o.InDir, o.Ignore)
		if err != nil {
			return "", err
		}
		in, total, closeIn = r, size, func() { r.Close() }
	}
	return a.start(s, args, o, in, total, closeIn)
}

// startWith is Start with standard input from r (closed when done).
func (a *App) startWith(name string, args []string, r io.ReadCloser, size int64) (string, error) {
	s, err := a.srv(name)
	if err != nil {
		r.Close()
		return "", err
	}
	a.touch(s)
	return a.start(s, args, StartOpts{}, r, size, func() { r.Close() })
}

// start starts args on s with standard input from in (if not nil).
func (a *App) start(s *server, args []string, o StartOpts, in io.Reader, total int64, closeIn func()) (string, error) {
	var out io.WriteCloser
	if o.OutFile != "" {
		w, err := createOut(o.OutFile, o.Extract)
		if err != nil {
			if closeIn != nil {
				closeIn()
			}
			return "", err
		}
		out = w
	}
	ctx, cancel := context.WithCancel(s.ctx)
	stop := context.AfterFunc(a.ctx, cancel)
	p, err := s.run.Start(ctx, s.argv(args), runner.Opts{Stdin: o.Stdin || in != nil, TTY: o.TTY, Rows: o.Rows, Cols: o.Cols})
	if err != nil {
		stop()
		cancel()
		if closeIn != nil {
			closeIn()
		}
		if out != nil {
			out.Close()
			removeOut(o.OutFile)
		}
		if isConnError(err) || asHostKey(err) != nil {
			return "", connectError(s, err)
		}
		return "", friendly(ctx, err)
	}
	a.procMu.Lock()
	a.procSeq++
	id := "p" + itoa(a.procSeq)
	pr := &proc{id: id, server: s, p: p, tty: o.TTY, cancel: cancel}
	if o.Stdin || o.TTY {
		pr.stdin = p.Stdin()
	}
	a.procs[id] = pr
	a.procMu.Unlock()

	// A running command keeps the connection open (see idle.go), however
	// long it runs; automatic refreshes do not.
	var release func()
	if !o.Background {
		release = a.hold(s)
	}
	cmd := s.display(args)
	hid := a.record(s, cmd, o.Background, true)
	started := time.Now()
	go func() {
		defer stop()
		var copied sync.WaitGroup
		var progress progressCounter
		if in != nil {
			copied.Add(1)
			go func() {
				defer copied.Done()
				defer closeIn()
				w := p.Stdin()
				_, err := io.Copy(w, &countingReader{r: in, n: &progress})
				w.Close()
				if err != nil && ctx.Err() == nil {
					a.emit("proc", procEvent{"id": id, "err": err.Error() + "\n"})
				}
			}()
		}
		var errText lockedBuffer
		var wg sync.WaitGroup
		wg.Add(2)
		var writeErr error
		go func() {
			defer wg.Done()
			switch {
			case out != nil:
				// With input too, the progress is that of the input.
				var src io.Reader = p.Stdout()
				if in == nil {
					src = &countingReader{r: src, n: &progress}
				}
				_, writeErr = io.Copy(out, src)
				if writeErr != nil {
					p.Stop()
					io.Copy(io.Discard, p.Stdout())
				}
			case o.TTY:
				a.pump(id, p.Stdout(), "tty", nil)
			default:
				a.pump(id, p.Stdout(), "out", nil)
			}
		}()
		go func() { defer wg.Done(); a.pump(id, p.Stderr(), "err", &errText) }()
		doneProgress := make(chan struct{})
		if in != nil || out != nil {
			go a.reportProgress(id, &progress, total, doneProgress)
		}
		wg.Wait()
		werr := p.Wait()
		copied.Wait()
		close(doneProgress)
		code := 0
		var ee *runner.ExitError
		var msg string
		switch {
		case errors.As(werr, &ee):
			code = ee.Code
			if code < 0 { // killed, or the connection broke: say so
				msg = friendly(ctx, werr).Error()
			}
		case werr != nil:
			code, msg = -1, friendly(ctx, werr).Error()
		}
		if out != nil {
			if cerr := out.Close(); cerr != nil && writeErr == nil {
				writeErr = cerr
			}
			if writeErr != nil {
				msg, code = i18n.T("file.write", writeErr), -1
			}
			if code != 0 {
				removeOut(o.OutFile)
			}
		}
		if ctx.Err() != nil && code != 0 {
			msg = i18n.T("cmd.stopped")
		}
		a.procMu.Lock()
		delete(a.procs, id)
		a.procMu.Unlock()
		cancel()
		if release != nil {
			release()
		}
		stderr := errText.String()
		if msg != "" {
			stderr = strings.TrimSpace(stderr + "\n" + msg)
		}
		a.finish(s, hid, time.Since(started).Milliseconds(), code, stderr)
		ev := procEvent{"id": id, "end": true, "code": code, "error": msg}
		if code != 0 {
			ev["hint"] = hint(errText.String(), s)
		}
		a.emit("proc", ev)
	}()
	return id, nil
}

// pump sends the output of r as events, in chunks of complete UTF-8
// sequences (raw bytes as base64 for a terminal), at most every 50 ms.
func (a *App) pump(id string, r io.Reader, kind string, keep *lockedBuffer) {
	chunks := make(chan []byte, 64)
	go func() {
		defer close(chunks)
		buf := make([]byte, 32<<10)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				b := append([]byte(nil), buf[:n]...)
				if keep != nil {
					keep.Write(b)
				}
				chunks <- b
			}
			if err != nil {
				return
			}
		}
	}()
	var pending []byte
	flush := func(all bool) {
		if len(pending) == 0 {
			return
		}
		send := pending
		pending = nil
		if kind != "tty" && !all {
			// Keep an incomplete UTF-8 sequence at the end for the next chunk.
			if cut := completeUTF8(send); cut < len(send) {
				send, pending = send[:cut], append([]byte(nil), send[cut:]...)
			}
			if len(send) == 0 {
				return
			}
		}
		if kind == "tty" {
			a.emit("proc", procEvent{"id": id, "tty": base64.StdEncoding.EncodeToString(send)})
		} else {
			a.emit("proc", procEvent{"id": id, kind: strings.ToValidUTF8(string(send), "\uFFFD")})
		}
	}
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case b, ok := <-chunks:
			if !ok {
				flush(true)
				return
			}
			pending = append(pending, b...)
			if len(pending) >= 256<<10 {
				flush(false)
			}
		case <-tick.C:
			flush(false)
		}
	}
}

// completeUTF8 returns the length of b without a trailing incomplete UTF-8
// sequence.
func completeUTF8(b []byte) int {
	for i := 1; i <= utf8.UTFMax && i <= len(b); i++ {
		if utf8.RuneStart(b[len(b)-i]) {
			if !utf8.FullRune(b[len(b)-i:]) {
				return len(b) - i
			}
			break
		}
	}
	return len(b)
}

// Write sends data to the standard input of proc id (keys typed in a
// terminal: base64 when b64 is set).
func (a *App) Write(id, data string, b64 bool) error {
	pr := a.proc(id)
	if pr == nil || pr.stdin == nil {
		return nil // ended meanwhile
	}
	b := []byte(data)
	if b64 {
		var err error
		if b, err = base64.StdEncoding.DecodeString(data); err != nil {
			return err
		}
	}
	a.touch(pr.server)
	_, err := pr.stdin.Write(b)
	return err
}

// CloseInput closes the standard input of proc id (end of input).
func (a *App) CloseInput(id string) error {
	if pr := a.proc(id); pr != nil && pr.stdin != nil && !pr.tty {
		return pr.stdin.Close()
	}
	return nil
}

// Resize changes the terminal size of proc id.
func (a *App) Resize(id string, rows, cols int) error {
	if pr := a.proc(id); pr != nil && pr.tty {
		return pr.p.Resize(rows, cols)
	}
	return nil
}

// Stop ends proc id. Its end event follows.
func (a *App) Stop(id string) {
	if pr := a.proc(id); pr != nil {
		pr.p.Stop()
		pr.cancel()
	}
}

func (a *App) proc(id string) *proc {
	a.procMu.Lock()
	defer a.procMu.Unlock()
	return a.procs[id]
}

func (a *App) emit(name string, data any) {
	if a.live {
		eventsEmit(a.ctx, name, data)
	}
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

// Write keeps the first 64 KiB: enough for error messages.
func (l *lockedBuffer) Write(b []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if room := 64<<10 - l.buf.Len(); room > 0 {
		if len(b) > room {
			l.buf.Write(b[:room])
		} else {
			l.buf.Write(b)
		}
	}
	return len(b), nil
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}
