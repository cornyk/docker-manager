package main

import (
	"context"
	"encoding/json"
	"strings"
	"sync"

	"github.com/cornyk/docker-manager/internal/i18n"
	"github.com/cornyk/docker-manager/internal/runner"
)

// Probe is what was found when connecting.
type Probe struct {
	Client     string `json:"client"`     // docker CLI version
	Server     string `json:"server"`     // Docker Engine version
	API        string `json:"api"`        // Engine API version
	OS         string `json:"os"`         // operating system of the engine
	Arch       string `json:"arch"`       //
	Compose    string `json:"compose"`    // Compose version, empty when missing
	ComposeCmd string `json:"composeCmd"` // "docker compose" or "docker-compose"
	// ComposeUserOnly: the Compose plugin is installed for the login user
	// only, so that "sudo docker compose" does not find it.
	ComposeUserOnly bool   `json:"composeUserOnly"`
	Buildx          string `json:"buildx"` // Buildx version, empty when missing
	Sudo            bool   `json:"sudo"`   // commands run through sudo
	Command         string `json:"command"`
	// Info is "docker info" as JSON (swarm state, counts, host resources).
	Info json.RawMessage `json:"info"`
}

// probe checks that docker works on s and finds out the versions, Compose
// and Buildx. A command that fails to run at all (no SSH, no docker) is an
// error; so is a daemon that does not answer.
func (a *App) probe(ctx context.Context, s *server) (*Probe, error) {
	p := &Probe{Sudo: s.docker.Sudo, Command: s.docker.Display()}
	quick := func(args ...string) (*RunResult, error) {
		return a.run(ctx, s, args, RunOpts{Background: true})
	}
	ver, err := quick("version", "--format", "{{json .}}")
	if err != nil {
		return nil, err
	}
	var v struct {
		Client struct{ Version string }
		Server *struct {
			Version    string
			APIVersion string `json:"ApiVersion"`
			Os, Arch   string
		}
	}
	_ = json.Unmarshal([]byte(firstJSON(ver.Stdout)), &v)
	if ver.Code != 0 || v.Server == nil || v.Server.Version == "" {
		msg := strings.TrimSpace(ver.Stderr)
		if msg == "" {
			msg = strings.TrimSpace(ver.Stdout)
		}
		if ver.Hint != "" {
			return nil, i18n.Errorf("probe.failhint", msg, ver.Hint)
		}
		return nil, i18n.Errorf("probe.fail", msg)
	}
	p.Client, p.Server, p.API, p.OS, p.Arch = v.Client.Version, v.Server.Version, v.Server.APIVersion, v.Server.Os, v.Server.Arch

	var wg sync.WaitGroup
	var info, compose, buildx *RunResult
	wg.Add(3)
	go func() { defer wg.Done(); info, _ = quick("info", "--format", "{{json .}}") }()
	// The plugin itself, not what "compose" runs on s (the standalone
	// docker-compose when an earlier probe found only that).
	go func() {
		defer wg.Done()
		compose, _ = a.runArgv(ctx, s, s.docker.Argv("compose", "version", "--short"), false)
	}()
	go func() { defer wg.Done(); buildx, _ = quick("buildx", "version") }()
	wg.Wait()
	if info != nil && info.Code == 0 {
		if js := firstJSON(info.Stdout); json.Valid([]byte(js)) {
			p.Info = json.RawMessage(js)
		}
	}
	s.compose.Store(nil)
	if compose != nil && compose.Code == 0 {
		p.Compose, p.ComposeCmd = strings.TrimSpace(compose.Stdout), "docker compose"
	} else if r, err := a.runArgv(ctx, s, []string{"docker-compose", "version", "--short"}, true); err == nil && r.Code == 0 {
		s.compose.Store(&[]string{"docker-compose"})
		p.Compose, p.ComposeCmd = strings.TrimPrefix(strings.TrimSpace(r.Stdout), "v"), "docker-compose"
	} else if s.docker.Sudo {
		// Is the plugin only in the login user's ~/.docker/cli-plugins?
		plain := runner.Docker{Command: s.docker.Command}
		if r, err := a.runArgv(ctx, s, plain.Argv("compose", "version", "--short"), false); err == nil && r.Code == 0 {
			p.ComposeUserOnly = true
		}
	}
	if buildx != nil && buildx.Code == 0 {
		// "github.com/docker/buildx v0.29.1 <commit>"
		if f := strings.Fields(buildx.Stdout); len(f) >= 2 {
			p.Buildx = strings.TrimPrefix(f[1], "v")
		}
	}
	if p.Info == nil {
		p.Info = json.RawMessage("{}")
	}
	return p, nil
}

// runArgv runs a full command line (docker-compose, or docker without sudo)
// during the probe. sudo adds "sudo -n --" in front when set and s uses sudo.
func (a *App) runArgv(ctx context.Context, s *server, argv []string, sudo bool) (*RunResult, error) {
	if sudo && s.docker.Sudo {
		argv = append([]string{"sudo", "-n", "--"}, argv...)
	}
	stdout, stderr, code, err := runCollect(ctx, s.run, argv, "")
	if err != nil {
		return nil, err
	}
	return &RunResult{Stdout: stdout, Stderr: stderr, Code: code}, nil
}

// firstJSON returns the first line of out that looks like JSON (docker may
// print warnings before it).
func firstJSON(out string) string {
	for _, l := range strings.Split(out, "\n") {
		if l = strings.TrimSpace(l); strings.HasPrefix(l, "{") || strings.HasPrefix(l, "[") {
			return l
		}
	}
	return strings.TrimSpace(out)
}
