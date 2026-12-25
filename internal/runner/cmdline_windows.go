//go:build windows

package runner

import (
	"os/exec"
	"syscall"
)

func lookPathWindows(name string) (string, error) { return exec.LookPath(name) }

// windowsCommandLine quotes argv the way the C runtime splits it again.
func windowsCommandLine(argv []string) string {
	line := ""
	for i, a := range argv {
		if i > 0 {
			line += " "
		}
		line += syscall.EscapeArg(a)
	}
	return line
}
