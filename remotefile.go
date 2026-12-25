package main

import (
	"context"
	"os"
	goruntime "runtime"
	"strings"

	"github.com/cornyk/docker-manager/internal/config"
	"github.com/cornyk/docker-manager/internal/i18n"
	"github.com/cornyk/docker-manager/internal/runner"
)

// Files where docker runs (compose files, .env), read and written with cat
// and tee (through sudo like docker), so that they work for every connection
// type. On a Windows computer, local files are read directly.

// maxRemoteFile bounds the files that are read for editing.
const maxRemoteFile = 4 << 20

// ReadServerFile returns the content of file path where docker runs.
func (a *App) ReadServerFile(name, path string) (string, error) {
	s, err := a.srv(name)
	if err != nil {
		return "", err
	}
	if path == "" || strings.ContainsRune(path, 0) {
		return "", i18n.Errorf("file.badpath", path)
	}
	a.touch(s)
	if s.conn.Type == config.TypeLocal && goruntime.GOOS == "windows" {
		b, err := os.ReadFile(path)
		if err != nil {
			return "", i18n.Errorf("file.read", err)
		}
		return string(b), nil
	}
	ctx, cancel := context.WithTimeout(s.ctx, requestTimeout)
	defer cancel()
	r, err := a.runArgv(ctx, s, []string{"cat", "--", path}, true)
	if err != nil {
		return "", connectError(s, err)
	}
	if r.Code != 0 {
		return "", i18n.Errorf("file.readserver", path, strings.TrimSpace(r.Stderr))
	}
	if len(r.Stdout) > maxRemoteFile {
		return "", i18n.Errorf("file.toolarge", path)
	}
	return r.Stdout, nil
}

// WriteServerFile replaces the content of file path where docker runs.
func (a *App) WriteServerFile(name, path, content string) error {
	s, err := a.srv(name)
	if err != nil {
		return err
	}
	if path == "" || strings.ContainsRune(path, 0) {
		return i18n.Errorf("file.badpath", path)
	}
	a.touch(s)
	if s.conn.Type == config.TypeLocal && goruntime.GOOS == "windows" {
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			return i18n.Errorf("file.write", err)
		}
		return nil
	}
	ctx, cancel := context.WithTimeout(s.ctx, requestTimeout)
	defer cancel()
	argv := []string{"tee", "--", path}
	if s.docker.Sudo {
		argv = append([]string{"sudo", "-n", "--"}, argv...)
	}
	id := a.record(s, strings.TrimSpace(displaySudo(s)+" tee "+runner.QuoteArg(path)), false, true)
	_, stderr, code, err := runCollect(ctx, s.run, argv, content)
	a.finish(s, id, 0, code, stderr)
	if err != nil {
		return connectError(s, err)
	}
	if code != 0 {
		return i18n.Errorf("file.writeserver", path, strings.TrimSpace(stderr))
	}
	return nil
}

func displaySudo(s *server) string {
	if s.docker.Sudo {
		return "sudo"
	}
	return ""
}
