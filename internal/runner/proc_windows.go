//go:build windows

package runner

import (
	"os"
	"os/exec"
	"syscall"
)

// createNoWindow keeps console programs (docker.exe, wsl.exe) from opening a
// console window, as they would when started from a GUI app.
const createNoWindow = 0x08000000

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}

// interrupt kills p: console programs of a windowless process cannot be sent
// Ctrl+C.
func interrupt(p *os.Process) { _ = p.Kill() }

func kill(p *os.Process) { _ = p.Kill() }
