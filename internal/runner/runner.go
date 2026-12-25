// Package runner starts programs (the docker command, mostly) on this
// computer, on a server over SSH, or in a WSL distribution, with the same
// interface for all three.
package runner

import (
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// Opts are the options of one command.
type Opts struct {
	Stdin bool // provide Proc.Stdin
	// TTY runs the command on a pseudo terminal of Rows×Cols (for docker
	// exec -it and the like). Output then comes on Stdout only.
	TTY        bool
	Rows, Cols int
}

// Proc is a started command.
type Proc interface {
	Stdout() io.Reader
	Stderr() io.Reader // empty with a TTY
	// Stdin is nil unless Opts.Stdin or Opts.TTY is set. Closing it sends EOF.
	Stdin() io.WriteCloser
	// Wait waits for the command to end. A non-zero exit is an *ExitError.
	Wait() error
	// Stop ends the command (interrupt, then kill) and releases it.
	Stop()
	// Resize changes the terminal size of a TTY command.
	Resize(rows, cols int) error
}

// Runner starts commands. argv[0] is the program.
type Runner interface {
	Start(ctx context.Context, argv []string, o Opts) (Proc, error)
	Close() error
}

// ExitError is a command that ended with a non-zero exit code (or a signal:
// Code is then -1).
type ExitError struct {
	Code   int
	Signal string
}

func (e *ExitError) Error() string {
	if e.Signal != "" {
		return "terminated by signal " + e.Signal
	}
	return fmt.Sprintf("exit status %d", e.Code)
}

// ErrNotSupported is returned for a connection type this system cannot run,
// such as WSL outside Windows.
var ErrNotSupported = errors.New("not supported on this system")

// Docker builds the command line of docker args: the docker command (which
// may itself be several words, e.g. "podman" or "/usr/local/bin/docker"),
// optionally through "sudo -n".
type Docker struct {
	Command []string // e.g. ["docker"]
	Sudo    bool
}

// Argv returns the full command line for args.
func (d Docker) Argv(args ...string) []string {
	var argv []string
	if d.Sudo {
		argv = append(argv, "sudo", "-n", "--")
	}
	argv = append(argv, d.Command...)
	return append(argv, args...)
}

// Display returns the command as the user would type it: sudo without its
// non-interactive flag, and the arguments quoted for a POSIX shell.
func (d Docker) Display(args ...string) string {
	var argv []string
	if d.Sudo {
		argv = append(argv, "sudo")
	}
	argv = append(argv, d.Command...)
	return Quote(append(argv, args...))
}

// Quote joins argv into a POSIX shell command line.
func Quote(argv []string) string {
	parts := make([]string, len(argv))
	for i, a := range argv {
		parts[i] = QuoteArg(a)
	}
	return strings.Join(parts, " ")
}

var plainArg = regexp.MustCompile(`^[A-Za-z0-9_@%+=:,./-]+$`)

// QuoteArg quotes one argument for a POSIX shell when it needs it.
func QuoteArg(a string) string {
	if plainArg.MatchString(a) {
		return a
	}
	return "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
}

// SplitCommand splits a command line typed by the user into words, the way a
// POSIX shell does for quotes and backslashes (no variables, globs or
// operators: those are kept as plain text).
func SplitCommand(s string) ([]string, error) {
	var (
		words []string
		cur   strings.Builder
		inTok bool
	)
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '\'':
			j := strings.IndexByte(s[i+1:], '\'')
			if j < 0 {
				return nil, errors.New("unterminated '")
			}
			cur.WriteString(s[i+1 : i+1+j])
			i += j + 1
			inTok = true
		case c == '"':
			i++
			for ; i < len(s) && s[i] != '"'; i++ {
				if s[i] == '\\' && i+1 < len(s) && strings.IndexByte("\"\\$`\n", s[i+1]) >= 0 {
					i++
				}
				cur.WriteByte(s[i])
			}
			if i >= len(s) {
				return nil, errors.New(`unterminated "`)
			}
			inTok = true
		case c == '\\':
			if i+1 < len(s) {
				i++
				if s[i] != '\n' {
					cur.WriteByte(s[i])
				}
			}
			inTok = true
		case c == ' ' || c == '\t' || c == '\n' || c == '\r':
			if inTok {
				words = append(words, cur.String())
				cur.Reset()
				inTok = false
			}
		default:
			cur.WriteByte(c)
			inTok = true
		}
	}
	if inTok {
		words = append(words, cur.String())
	}
	return words, nil
}

// secretFlags take a value that must not be shown or kept: the password of
// docker login (elsewhere -p is a port or a project name).
var secretFlags = map[string]bool{"-p": true, "--password": true}

// secretEnv matches names of environment variables and build arguments that
// hold secrets.
var secretEnv = regexp.MustCompile(`(?i)pass|secret|token|key|credential|auth`)

// valueFlags carry NAME=VALUE pairs whose value is hidden for secret names.
var valueFlags = map[string]bool{"-e": true, "--env": true, "--build-arg": true, "--secret": true}

// Masked is the placeholder for hidden values.
const Masked = "••••••"

// Mask returns args with secret values replaced by Masked, for the command
// history and the "last command" bar: passwords given on the command line,
// and the values of environment variables and build arguments with secret
// names (e.g. -e DB_PASSWORD=...).
func Mask(args []string) []string {
	out := make([]string, len(args))
	copy(out, args)
	login := len(args) > 0 && args[0] == "login"
	maskPair := func(i int, pair string, prefix string) {
		if name, _, ok := strings.Cut(pair, "="); ok && secretEnv.MatchString(name) {
			out[i] = prefix + name + "=" + Masked
		}
	}
	for i := 0; i < len(out); i++ {
		a := out[i]
		if a == "--" {
			break
		}
		if login && secretFlags[a] && i+1 < len(out) {
			out[i+1] = Masked
			i++
			continue
		}
		if name, _, ok := strings.Cut(a, "="); ok && login && secretFlags[name] {
			out[i] = name + "=" + Masked
			continue
		}
		if valueFlags[a] && i+1 < len(out) {
			maskPair(i+1, out[i+1], "")
			i++
			continue
		}
		if name, val, ok := strings.Cut(a, "="); ok && strings.HasPrefix(a, "--") && valueFlags[name] {
			maskPair(i, val, name+"=")
		}
	}
	return out
}
