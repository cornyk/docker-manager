package main

import (
	"context"
	"os/exec"
	"path/filepath"
	"reflect"
	goruntime "runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/cornyk/docker-manager/internal/config"
	"github.com/cornyk/docker-manager/internal/i18n"
	"github.com/cornyk/docker-manager/internal/runner"
	"github.com/cornyk/docker-manager/internal/tunnel"
)

// App is bound to the frontend; its exported methods are available in
// JavaScript as window.go.main.App.<Method> and return Promises.
type App struct {
	ctx  context.Context
	live bool // running in Wails (events and dialogs work)

	mu         sync.Mutex
	configPath string
	cfg        *config.Config
	servers    map[string]*server
	// hostKeys holds the host keys shown to the user for confirmation, by
	// connection name.
	hostKeys map[string]*tunnel.HostKeyError

	procMu  sync.Mutex
	procs   map[string]*proc
	runs    map[string]context.CancelFunc // quick commands by RunOpts.ID
	procSeq int
}

// server is an open connection to one configured place where docker runs.
type server struct {
	// Guarded by App.mu, see idle.go.
	used time.Time // last use
	busy int       // running commands that keep it open

	conn   config.Connection
	run    runner.Runner
	docker runner.Docker
	// compose is how to run Compose: nil for "docker compose", or the
	// standalone docker-compose command. Set by the probe on connecting,
	// which may run again while commands use it.
	compose atomic.Pointer[[]string]

	ctx    context.Context // ends when the server is closed
	cancel context.CancelFunc

	histMu  sync.Mutex
	history []HistoryEntry
	histSeq int
}

// newServer returns the server of connection c. It connects on first use.
func (a *App) newServer(c config.Connection, kh tunnel.KnownHosts) (*server, error) {
	s := &server{conn: c, used: wallNow(), docker: runner.Docker{Command: dockerWords(c.DockerCommand()), Sudo: c.UseSudo()}}
	switch c.Type {
	case config.TypeSSH:
		cfg := tunnel.Config{Host: c.Host, Port: c.Port, User: c.User, Auth: tunnel.AuthMode(c.Auth()),
			KeyFile: c.KeyFile, Passphrase: c.Passphrase, Password: c.Password}
		var jump *tunnel.Config
		if j := c.Jump; j != nil {
			jump = &tunnel.Config{Host: j.Host, Port: j.Port, User: j.User, Auth: tunnel.AuthMode(j.Auth()),
				KeyFile: j.KeyFile, Passphrase: j.Passphrase, Password: j.Password}
		}
		if c.User == "root" {
			s.docker.Sudo = false // root needs no sudo, and sudo may not be installed
		}
		s.run = &runner.SSH{Tunnel: tunnel.New(cfg, jump, kh), Sudo: s.docker.Sudo}
	case config.TypeWSL:
		r, err := runner.NewWSL(c.Distro, c.User)
		if err != nil {
			return nil, i18n.Errorf("wsl.windowsonly")
		}
		s.run = r
	default:
		s.run = &runner.Local{}
	}
	s.ctx, s.cancel = context.WithCancel(context.Background())
	return s, nil
}

// dockerWords splits the configured docker command ("docker", "sudo docker"
// is not needed: see sudo) into words; quotes group words with spaces.
func dockerWords(cmd string) []string {
	w, err := runner.SplitCommand(cmd)
	if err != nil || len(w) == 0 {
		return []string{cmd}
	}
	return w
}

// close does not wait for the network: it is called with App.mu held.
func (s *server) close() {
	s.cancel() // stops the commands of the server
	s.run.Close()
}

// NewApp creates the application object.
func NewApp() *App {
	return &App{ctx: context.Background(), servers: map[string]*server{}, hostKeys: map[string]*tunnel.HostKeyError{}, procs: map[string]*proc{}, runs: map[string]context.CancelFunc{}}
}

func (a *App) startup(ctx context.Context) {
	a.ctx, a.live = ctx, true
	go a.idleLoop(ctx, idleCheck)
}

func (a *App) shutdown(context.Context) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, s := range a.servers {
		s.close()
	}
	a.servers = map[string]*server{}
}

// requestTimeout bounds quick commands. Long ones (pulls, builds, logs) run
// as streams instead.
const requestTimeout = 60 * time.Second

// ---------- Config ----------

// ConnInfo is the frontend view of a connection. It never contains passwords.
type ConnInfo struct {
	Name string `json:"name"`
	Type string `json:"type"` // ssh | local | wsl
	Addr string `json:"addr"` // user@host:port, the WSL distribution, or empty
	Via  string `json:"via"`  // user@jump-host:port, empty without a jump host
	Sudo bool   `json:"sudo"`
}

func connInfo(c config.Connection) ConnInfo {
	info := ConnInfo{Name: c.Name, Type: c.Type, Sudo: c.UseSudo() && !(c.Type == config.TypeSSH && c.User == "root")}
	switch c.Type {
	case config.TypeSSH:
		info.Addr = c.User + "@" + c.Addr()
		if j := c.Jump; j != nil {
			info.Via = j.User + "@" + tunnel.Config{Host: j.Host, Port: j.Port}.Addr()
		}
	case config.TypeWSL:
		info.Addr = c.Distro
		if c.User != "root" {
			info.Addr += " (" + c.User + ")"
		}
	}
	return info
}

// State is the result of loading the config file.
type State struct {
	ConfigPath  string     `json:"configPath"`
	OS          string     `json:"os"` // of this computer: WSL only on windows
	Created     bool       `json:"created"`
	Connections []ConnInfo `json:"connections"`
	Error       string     `json:"error"`
	Kept        []string   `json:"kept"` // connections that stayed open
}

// LoadConfig locates and (re)loads the config file, creating a template on
// first start, and closes the open connections that were changed or removed.
// Errors are returned in State.Error so the UI can show them.
func (a *App) LoadConfig() State {
	a.mu.Lock()
	defer a.mu.Unlock()
	st := State{Connections: []ConnInfo{}, Kept: []string{}, OS: goruntime.GOOS}
	// Drop the previous config first: a broken file must not leave stale
	// connections usable behind an error message.
	a.cfg = nil
	old := a.servers
	a.servers = map[string]*server{}
	defer func() {
		for name, s := range old {
			if a.servers[name] != s {
				s.close()
			}
		}
	}()

	p, err := config.DefaultPath()
	if err != nil {
		st.Error = err.Error()
		return st
	}
	st.ConfigPath = p
	a.configPath = p
	if st.Created, err = config.EnsureTemplate(p); err != nil {
		st.Error = i18n.T("cfg.templatefail", err)
		return st
	}
	cfg, err := config.Load(p)
	if err != nil {
		st.Error = err.Error()
		return st
	}
	a.cfg = cfg
	for _, c := range cfg.Connections {
		st.Connections = append(st.Connections, connInfo(c))
		if s := old[c.Name]; s != nil && reflect.DeepEqual(s.conn, c) {
			a.servers[c.Name] = s
			st.Kept = append(st.Kept, c.Name)
		}
	}
	return st
}

// OpenConfig opens the config file in the system's text editor.
func (a *App) OpenConfig() error {
	p, err := a.path()
	if err != nil {
		return err
	}
	var cmd *exec.Cmd
	switch goruntime.GOOS {
	case "darwin":
		cmd = exec.Command("open", "-t", p) // -t: default text editor
	case "windows":
		cmd = exec.Command("notepad.exe", p)
	default:
		cmd = exec.Command("xdg-open", p)
	}
	return startCommand(cmd)
}

func (a *App) path() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.configPath == "" {
		return "", i18n.Errorf("cfg.pathunknown")
	}
	return a.configPath, nil
}

// knownHosts returns ~/.ssh/known_hosts (read only) and the app's own file
// next to the config file, where confirmed keys are written.
func (a *App) knownHosts() tunnel.KnownHosts {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.knownHostsLocked()
}

// knownHostsLocked is knownHosts for callers holding a.mu.
func (a *App) knownHostsLocked() tunnel.KnownHosts {
	dir := filepath.Dir(a.configPath)
	if a.configPath == "" {
		dir, _ = config.Dir()
	}
	return tunnel.DefaultKnownHosts(filepath.Join(dir, "known_hosts"))
}

// ---------- Editing connections ----------
// The app edits the same config file that can be edited by hand: only the
// changed entry is rewritten, and stored passwords never travel to the UI.

// GetConnection returns connection name as written in the config file, for
// the editor, without passwords.
func (a *App) GetConnection(name string) (*config.Form, error) {
	p, err := a.path()
	if err != nil {
		return nil, err
	}
	return config.ReadForm(p, name)
}

// SaveConnection stores f, replacing connection oldName ("" adds a new one),
// and reloads the config.
func (a *App) SaveConnection(oldName string, f config.Form) (State, error) {
	p, err := a.path()
	if err != nil {
		return State{}, err
	}
	if err := config.SaveConnection(p, oldName, f); err != nil {
		return State{}, err
	}
	return a.LoadConfig(), nil
}

// DeleteConnection removes connection name from the config file and reloads it.
func (a *App) DeleteConnection(name string) (State, error) {
	p, err := a.path()
	if err != nil {
		return State{}, err
	}
	if err := config.DeleteConnection(p, name); err != nil {
		return State{}, err
	}
	return a.LoadConfig(), nil
}

// ---------- Connecting ----------

// HostKeyPrompt asks the user to confirm the key of the server or jump host.
type HostKeyPrompt struct {
	Host        string `json:"host"`
	KeyType     string `json:"keyType"`
	Fingerprint string `json:"fingerprint"`
}

// ConnectResult is either a host key to confirm or what was found on the server.
type ConnectResult struct {
	HostKey *HostKeyPrompt `json:"hostKey"`
	Probe   *Probe         `json:"probe"`
}

// open returns the server for connection name, creating it if needed.
func (a *App) open(name string) (*server, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cfg == nil {
		return nil, i18n.Errorf("cfg.notloaded")
	}
	if s, ok := a.servers[name]; ok {
		s.used = wallNow()
		return s, nil
	}
	c, err := a.cfg.Find(name)
	if err != nil {
		return nil, err
	}
	s, err := a.newServer(*c, a.knownHostsLocked())
	if err != nil {
		return nil, err
	}
	a.servers[name] = s
	return s, nil
}

// connectResult turns the probe of s into a ConnectResult, keeping an
// unknown host key under key for TrustHostKey.
func (a *App) connectResult(s *server, key string) (*ConnectResult, error) {
	ctx, cancel := context.WithTimeout(a.ctx, requestTimeout)
	defer cancel()
	p, err := a.probe(ctx, s)
	if err != nil {
		if hke := asHostKey(err); hke != nil && !hke.Changed {
			a.mu.Lock()
			a.hostKeys[key] = hke
			a.mu.Unlock()
			return &ConnectResult{HostKey: &HostKeyPrompt{Host: hke.Host, KeyType: hke.KeyType, Fingerprint: hke.Fingerprint}}, nil
		}
		return nil, err
	}
	return &ConnectResult{Probe: p}, nil
}

// Connect opens connection name and returns what was found there, or the
// host key when the user has to confirm it first.
func (a *App) Connect(name string) (*ConnectResult, error) {
	s, err := a.open(name)
	if err != nil {
		return nil, err
	}
	res, err := a.connectResult(s, name)
	if err != nil || res.HostKey != nil {
		// Do not keep a server that does not work: the next attempt starts over.
		a.mu.Lock()
		if a.servers[name] == s {
			delete(a.servers, name)
		}
		a.mu.Unlock()
		s.close()
	}
	return res, err
}

// TrustHostKey records the host key shown for connection name, after the
// user compared the fingerprint.
func (a *App) TrustHostKey(name, fingerprint string) error {
	a.mu.Lock()
	hke := a.hostKeys[name]
	delete(a.hostKeys, name)
	a.mu.Unlock()
	if hke == nil || hke.Fingerprint != fingerprint {
		return i18n.Errorf("ssh.keymismatch")
	}
	return a.knownHosts().TrustHostKey(hke)
}

// testKey is where TestConnection keeps an unknown host key.
const testKey = "\x00test"

// TestConnection checks f without saving it. A host key that is not
// confirmed yet is returned as a prompt, as in Connect.
func (a *App) TestConnection(f config.Form) (*ConnectResult, error) {
	p, err := a.path()
	if err != nil {
		return nil, err
	}
	c, err := config.Resolve(p, f)
	if err != nil {
		return nil, err
	}
	s, err := a.newServer(*c, a.knownHosts())
	if err != nil {
		return nil, err
	}
	defer s.close()
	return a.connectResult(s, testKey)
}

// TrustTestHostKey is TrustHostKey for the key shown by TestConnection.
func (a *App) TrustTestHostKey(fingerprint string) error {
	return a.TrustHostKey(testKey, fingerprint)
}

// srv returns the open server for name (opening it if needed).
func (a *App) srv(name string) (*server, error) {
	return a.open(name)
}

func itoa(n int) string { return strconv.Itoa(n) }
