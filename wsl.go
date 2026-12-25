package main

import (
	"context"
	"os/exec"
	goruntime "runtime"
	"strings"

	"github.com/cornyk/docker-manager/internal/i18n"
)

// WSLDistro is an installed WSL distribution.
type WSLDistro struct {
	Name    string `json:"name"`
	State   string `json:"state"`   // Running, Stopped, …
	Version string `json:"version"` // "1" or "2"
	Default bool   `json:"default"`
}

// ListWSL returns the installed WSL distributions (Windows only).
func (a *App) ListWSL() ([]WSLDistro, error) {
	if goruntime.GOOS != "windows" {
		return nil, i18n.Errorf("wsl.windowsonly")
	}
	ctx, cancel := context.WithTimeout(a.ctx, requestTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "wsl.exe", "-l", "-v")
	hideConsole(cmd)
	out, err := cmd.Output()
	if err != nil && len(out) == 0 {
		return nil, i18n.Errorf("wsl.list", err)
	}
	return parseWSLList(decodeUTF16(string(out))), nil
}

// parseWSLList parses the output of "wsl -l -v":
//
//	  NAME            STATE           VERSION
//	* Ubuntu-24.04    Running         2
//	  docker-desktop  Stopped         2
func parseWSLList(out string) []WSLDistro {
	var list []WSLDistro
	lines := strings.Split(strings.ReplaceAll(out, "\r", ""), "\n")
	for i, l := range lines {
		if i == 0 || strings.TrimSpace(l) == "" {
			continue // header (translated on non-English Windows)
		}
		def := strings.HasPrefix(strings.TrimLeft(l, " "), "*")
		f := strings.Fields(strings.TrimPrefix(strings.TrimLeft(l, " "), "*"))
		if len(f) < 3 {
			continue
		}
		// The name may contain spaces: state and version are the last two fields.
		list = append(list, WSLDistro{Name: strings.Join(f[:len(f)-2], " "), State: f[len(f)-2], Version: f[len(f)-1], Default: def})
	}
	return list
}
