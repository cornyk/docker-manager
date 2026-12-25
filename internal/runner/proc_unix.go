//go:build !windows

package runner

import (
	"os"
	"os/exec"
	"syscall"
)

// hideWindow starts the command in a process group of its own, so that
// stopping it also ends its children (sudo's docker, a script's commands):
// otherwise a child keeps the output open and the command never ends.
func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}

// interrupt sends SIGTERM to the process group of p.
func interrupt(p *os.Process) {
	if err := syscall.Kill(-p.Pid, syscall.SIGTERM); err != nil {
		_ = p.Signal(syscall.SIGTERM)
	}
}

// kill ends the process group of p.
func kill(p *os.Process) {
	if err := syscall.Kill(-p.Pid, syscall.SIGKILL); err != nil {
		_ = p.Kill()
	}
}
