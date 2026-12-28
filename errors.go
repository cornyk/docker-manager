package main

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"unicode/utf16"

	"golang.org/x/crypto/ssh"

	"github.com/cornyk/docker-manager/internal/config"
	"github.com/cornyk/docker-manager/internal/i18n"
	"github.com/cornyk/docker-manager/internal/runner"
	"github.com/cornyk/docker-manager/internal/tunnel"
)

// translated is an error with a user-facing message that still wraps the
// original error (for errors.Is / errors.As).
type translated struct {
	msg string
	err error
}

func (t translated) Error() string { return t.msg }
func (t translated) Unwrap() error { return t.err }

// tr returns the translated message key (formatted with args) wrapping err.
func tr(err error, key string, args ...any) error {
	return translated{msg: i18n.T(key, args...), err: err}
}

// asHostKey returns the host key error inside err, if any.
func asHostKey(err error) *tunnel.HostKeyError {
	var hke *tunnel.HostKeyError
	if errors.As(err, &hke) {
		return hke
	}
	return nil
}

// isConnError reports whether err means the command could not be started at
// all: no SSH connection, no docker program, no WSL.
func isConnError(err error) bool {
	var he *tunnel.HopError
	var oce *ssh.OpenChannelError
	var pe *os.PathError
	return errors.As(err, &he) || asHostKey(err) != nil || errors.As(err, &oce) ||
		errors.Is(err, tunnel.ErrNoAuth) || errors.Is(err, tunnel.ErrNoAgentKeys) || errors.Is(err, tunnel.ErrNeedsPassphrase) ||
		errors.Is(err, net.ErrClosed) || errors.Is(err, exec.ErrNotFound) || errors.As(err, &pe) ||
		errors.Is(err, runner.ErrNotSupported) || errors.Is(err, io.EOF)
}

// connectError explains why the commands of s cannot run.
func connectError(s *server, err error) error {
	c := s.conn
	var he *tunnel.HopError
	if errors.As(err, &he) {
		keyFile, mode, role := c.KeyFile, c.Auth(), "server"
		if he.Hop == tunnel.HopJump && c.Jump != nil {
			keyFile, mode, role = c.Jump.KeyFile, c.Jump.Auth(), "jump"
		}
		if he.Hop == tunnel.HopReach {
			var oce *ssh.OpenChannelError
			if errors.As(err, &oce) {
				return tr(err, "ssh.reach", he.Addr, oce.Message)
			}
			return tr(err, "ssh.reach", he.Addr, he.Err)
		}
		return sshError(role, he.Addr, mode, keyFile, he.Err)
	}
	if hke := asHostKey(err); hke != nil {
		return sshError("server", hke.Host, "", "", err)
	}
	switch {
	case errors.Is(err, exec.ErrNotFound):
		if c.Type == config.TypeWSL {
			return tr(err, "wsl.missing")
		}
		return tr(err, "local.nodocker", c.DockerCommand())
	case errors.Is(err, runner.ErrNotSupported):
		return tr(err, "wsl.windowsonly")
	case errors.Is(err, net.ErrClosed), errors.Is(err, io.EOF):
		return tr(err, "net.lost", err)
	}
	return err
}

// sshError explains why logging in to the server or jump host (role) failed.
func sshError(role, addr, mode, keyFile string, err error) error {
	var hke *tunnel.HostKeyError
	switch {
	case errors.As(err, &hke):
		if hke.Changed {
			return tr(err, "ssh.changed", hke.Host, hke.KeyType, hke.Fingerprint)
		}
		return tr(err, "ssh.unknownkey", hke.Host)
	case errors.Is(err, tunnel.ErrNoAgentKeys):
		return tr(err, "ssh.noagent")
	case errors.Is(err, tunnel.ErrNoAuth):
		return tr(err, "ssh.noauth")
	case errors.Is(err, tunnel.ErrNeedsPassphrase):
		return tr(err, "ssh.passphrase")
	case errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrPermission):
		return tr(err, "ssh.keyfile", keyFile, err)
	case strings.Contains(err.Error(), "unable to authenticate"):
		return tr(err, "ssh.auth."+mode, i18n.T("role."+role), addr)
	case strings.Contains(err.Error(), "ssh: handshake failed") &&
		(errors.Is(err, io.EOF) || errors.Is(err, syscall.ECONNRESET)):
		return tr(err, "ssh.closed", i18n.T("role."+role), addr)
	case errors.Is(err, context.Canceled):
		return err
	}
	var dns *net.DNSError
	var ne net.Error
	switch {
	case errors.As(err, &dns):
		return tr(err, "net.dns", dns.Name)
	case errors.Is(err, syscall.ECONNREFUSED):
		return tr(err, "net.refused", i18n.T("role."+role), addr)
	case errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()):
		return tr(err, "net.timeout", addr)
	}
	return tr(err, "ssh.fail", i18n.T("role."+role), addr, err)
}

// friendly turns errors of running a command into messages for the user.
func friendly(ctx context.Context, err error) error {
	if err == nil || errors.As(err, new(translated)) {
		return err
	}
	switch {
	case errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded):
		return tr(err, "cmd.timeout")
	case errors.Is(err, context.Canceled) || ctx.Err() != nil:
		return tr(err, "cmd.stopped")
	}
	var ee *runner.ExitError
	if errors.As(err, &ee) && ee.Signal != "" {
		return tr(err, "cmd.signal", ee.Signal)
	}
	return err
}

// hint explains known docker errors in stderr, or returns "".
func hint(stderr string, s *server) string {
	l := strings.ToLower(decodeUTF16(stderr))
	has := func(subs ...string) bool {
		for _, sub := range subs {
			if strings.Contains(l, sub) {
				return true
			}
		}
		return false
	}
	switch {
	case has("sudo: a password is required", "sudo: a terminal is required", "no tty present"):
		return i18n.T("hint.sudopw")
	case has("sudo: command not found", "sudo: not found"):
		return i18n.T("hint.nosudo")
	case has("is not in the sudoers file", "not allowed to execute"):
		return i18n.T("hint.sudoers")
	case has("permission denied while trying to connect to the docker"):
		return i18n.T("hint.socket")
	case has("cannot connect to the docker daemon", "is the docker daemon running"):
		return i18n.T("hint.daemon")
	case has("'compose' is not a docker command", "unknown command: docker compose", "docker: 'compose'"):
		return i18n.T("hint.nocompose")
	case has("'buildx' is not a docker command", "docker: 'buildx'"):
		return i18n.T("hint.nobuildx")
	case has("command not found", ": not found", "executable file not found") && !has("error response from daemon"):
		return i18n.T("hint.nodocker", s.conn.DockerCommand())
	case has("this node is not a swarm manager"):
		return i18n.T("hint.notmanager")
	case has("this node is not part of a swarm"):
		return i18n.T("hint.noswarm")
	case has("there is no distribution with the supplied name", "wsl_e_distro_not_found"):
		return i18n.T("hint.nodistro", s.conn.Distro)
	case has("unauthorized", "authentication required", "denied: requested access", "pull access denied"):
		return i18n.T("hint.login")
	case has("toomanyrequests"):
		return i18n.T("hint.ratelimit")
	case has("no space left on device"):
		return i18n.T("hint.nospace")
	case has("unable to remove repository reference", "image is being used by", "conflict: unable to delete"):
		return i18n.T("hint.inuse")
	case has("is already in use by container"):
		return i18n.T("hint.nameused")
	case has("port is already allocated", "address already in use"):
		return i18n.T("hint.port")
	}
	return ""
}

// decodeUTF16 decodes the UTF-16LE that wsl.exe writes its own messages in.
// Other text is returned as it is.
func decodeUTF16(s string) string {
	if len(s) < 4 || strings.Count(s, "\x00") < len(s)/4 {
		return s
	}
	b := []byte(s)
	if b[0] == 0xff && b[1] == 0xfe {
		b = b[2:]
	}
	u := make([]uint16, 0, len(b)/2)
	for i := 0; i+1 < len(b); i += 2 {
		u = append(u, uint16(b[i])|uint16(b[i+1])<<8)
	}
	return string(utf16.Decode(u))
}
