// Package config locates, loads and validates the local connection config file.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"go.yaml.in/yaml/v3"

	"github.com/cornyk/docker-manager/internal/i18n"
)

// EnvConfigPath overrides the config file location.
const EnvConfigPath = "DM_CONFIG"

// DefaultSSHPort is the SSH port when none is set.
const DefaultSSHPort = 22

// Connection types: where the docker command runs.
const (
	TypeSSH   = "ssh"   // on a server, over SSH (optionally through a jump host)
	TypeLocal = "local" // on this computer
	TypeWSL   = "wsl"   // in a WSL distribution (Windows only)
)

// Config is the top-level structure of the config file.
type Config struct {
	Connections []Connection `yaml:"connections"`
}

// Connection describes one place where docker commands run.
type Connection struct {
	Name string `yaml:"name"`
	Type string `yaml:"type,omitempty"` // ssh (default) | local | wsl

	// SSH: the server. WSL: User is the Linux user (default root).
	Host       string `yaml:"host,omitempty"`
	Port       int    `yaml:"port,omitempty"`
	User       string `yaml:"user,omitempty"`
	KeyFile    string `yaml:"key_file,omitempty"`
	Passphrase string `yaml:"passphrase,omitempty"`
	Password   string `yaml:"password,omitempty"`
	Jump       *SSH   `yaml:"jump,omitempty"`

	Distro string `yaml:"distro,omitempty"` // WSL distribution

	Docker string `yaml:"docker,omitempty"` // the docker command (default "docker")
	// Sudo runs docker through "sudo -n". Default: true over SSH, false
	// locally. WSL runs as the given user (root by default) instead.
	Sudo *bool `yaml:"sudo,omitempty"`
}

// Login methods. The method follows from the fields that are set: password,
// key_file, or neither (the SSH agent and default keys).
const (
	AuthAgent    = "agent"
	AuthKey      = "key"
	AuthPassword = "password"
)

// SSH describes the jump host.
type SSH struct {
	Host       string `yaml:"host"`
	Port       int    `yaml:"port,omitempty"`
	User       string `yaml:"user"`
	KeyFile    string `yaml:"key_file,omitempty"`
	Passphrase string `yaml:"passphrase,omitempty"`
	Password   string `yaml:"password,omitempty"`
}

// Parse decodes and validates config data and fills in defaults. Unknown
// keys are rejected so that typos (e.g. "hots") are reported instead of
// silently ignored.
func Parse(data []byte) (*Config, error) {
	var cfg Config
	dec := yaml.NewDecoder(bytes.NewReader(data))
	dec.KnownFields(true)
	if err := dec.Decode(&cfg); err != nil && !errors.Is(err, io.EOF) {
		return nil, i18n.Errorf("cfg.parse", friendlyYAMLError(err))
	}
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// validate normalizes every connection and checks that names are unique.
func (cfg *Config) validate() error {
	seen := map[string]bool{}
	for i := range cfg.Connections {
		c := &cfg.Connections[i]
		if err := c.Normalize(); err != nil {
			label := c.Name
			if label == "" {
				label = i18n.T("cfg.nth", i+1)
			}
			return fmt.Errorf("%s: %w", label, err)
		}
		if seen[c.Name] {
			return i18n.Errorf("cfg.dup", c.Name)
		}
		seen[c.Name] = true
	}
	return nil
}

// Load reads and parses the config file at path.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(data)
}

// Find returns the connection with the given name.
func (c *Config) Find(name string) (*Connection, error) {
	for i := range c.Connections {
		if c.Connections[i].Name == name {
			return &c.Connections[i], nil
		}
	}
	return nil, i18n.Errorf("cfg.notfound", name)
}

// Addr returns host:port of the SSH server.
func (c *Connection) Addr() string {
	return joinHostPort(c.Host, c.Port)
}

// UseSudo reports whether docker runs through sudo.
func (c *Connection) UseSudo() bool {
	if c.Type == TypeWSL {
		return false
	}
	if c.Sudo != nil {
		return *c.Sudo
	}
	return c.Type == TypeSSH
}

// DockerCommand returns the docker command to run.
func (c *Connection) DockerCommand() string {
	if c.Docker == "" {
		return "docker"
	}
	return c.Docker
}

// Auth returns the login method of the server: AuthPassword, AuthKey or AuthAgent.
func (c *Connection) Auth() string {
	return authOf(c.Password, c.KeyFile)
}

func joinHostPort(host string, port int) string {
	if strings.Contains(host, ":") { // IPv6
		return fmt.Sprintf("[%s]:%d", host, port)
	}
	return fmt.Sprintf("%s:%d", host, port)
}

var badHost = regexp.MustCompile(`[\s/@]|://`)

func checkHost(h, field string) error {
	if h == "" {
		return i18n.Errorf("cfg.nohost", field)
	}
	if badHost.MatchString(h) || strings.HasPrefix(h, "[") || strings.Count(h, ":") == 1 { // host:port
		return i18n.Errorf("cfg.badhost", field, h)
	}
	return nil
}

func checkPort(p *int, def int, field string) error {
	if *p == 0 {
		*p = def
	}
	if *p < 1 || *p > 65535 {
		return i18n.Errorf("cfg.badport", field, *p)
	}
	return nil
}

// checkLogin checks the login fields of a server or jump host; prefix names
// the fields in messages ("" or "jump.").
func checkLogin(user, password, keyFile, passphrase, prefix string) error {
	if user == "" {
		return i18n.Errorf("cfg.nouser", prefix+"user")
	}
	if password != "" && keyFile != "" {
		return i18n.Errorf("cfg.authboth", prefix)
	}
	if passphrase != "" && keyFile == "" {
		return i18n.Errorf("cfg.passphrasenokey", prefix)
	}
	return nil
}

// badDistro matches what cannot be part of a WSL distribution name.
var badDistro = regexp.MustCompile(`[\x00-\x1f"]`)

// Normalize trims fields, validates them and applies the defaults.
func (c *Connection) Normalize() error {
	c.Name = strings.TrimSpace(c.Name)
	c.Type = strings.ToLower(strings.TrimSpace(c.Type))
	c.Host = strings.TrimSpace(c.Host)
	c.User = strings.TrimSpace(c.User)
	c.KeyFile = strings.TrimSpace(c.KeyFile)
	c.Distro = strings.TrimSpace(c.Distro)
	c.Docker = strings.TrimSpace(c.Docker)
	if c.Name == "" {
		return i18n.Errorf("cfg.noname")
	}
	if c.Type == "" {
		c.Type = TypeSSH
	}
	if strings.ContainsAny(c.Docker, "\x00\n\r") {
		return i18n.Errorf("cfg.baddocker", c.Docker)
	}
	switch c.Type {
	case TypeSSH:
		if err := checkHost(c.Host, "host"); err != nil {
			return err
		}
		if err := checkPort(&c.Port, DefaultSSHPort, "port"); err != nil {
			return err
		}
		if err := checkLogin(c.User, c.Password, c.KeyFile, c.Passphrase, ""); err != nil {
			return err
		}
		if s := c.Jump; s != nil {
			s.Host = strings.TrimSpace(s.Host)
			s.User = strings.TrimSpace(s.User)
			s.KeyFile = strings.TrimSpace(s.KeyFile)
			if err := checkHost(s.Host, "jump.host"); err != nil {
				return err
			}
			if err := checkPort(&s.Port, DefaultSSHPort, "jump.port"); err != nil {
				return err
			}
			if err := checkLogin(s.User, s.Password, s.KeyFile, s.Passphrase, "jump."); err != nil {
				return err
			}
		}
	case TypeLocal, TypeWSL:
		// Fields of other types would be silently ignored: refuse them.
		for _, f := range []struct {
			name string
			set  bool
		}{
			{"host", c.Host != ""}, {"port", c.Port != 0}, {"key_file", c.KeyFile != ""},
			{"password", c.Password != ""}, {"passphrase", c.Passphrase != ""}, {"jump", c.Jump != nil},
			{"distro", c.Type == TypeLocal && c.Distro != ""}, {"user", c.Type == TypeLocal && c.User != ""},
			{"sudo", c.Type == TypeWSL && c.Sudo != nil},
		} {
			if f.set {
				return i18n.Errorf("cfg.fieldnotfor", f.name, c.Type)
			}
		}
		if c.Type == TypeWSL {
			if c.Distro == "" {
				return i18n.Errorf("cfg.nodistro")
			}
			if badDistro.MatchString(c.Distro) || strings.HasPrefix(c.Distro, "-") {
				return i18n.Errorf("cfg.baddistro", c.Distro)
			}
			if c.User == "" {
				c.User = "root"
			}
		}
	default:
		return i18n.Errorf("cfg.badtype", c.Type)
	}
	return nil
}

// Auth returns the login method of the jump host.
func (s *SSH) Auth() string {
	return authOf(s.Password, s.KeyFile)
}

func authOf(password, keyFile string) string {
	switch {
	case password != "":
		return AuthPassword
	case keyFile != "":
		return AuthKey
	}
	return AuthAgent
}

var unknownField = regexp.MustCompile(`^line (\d+): field (\S+) not found in type \S+$`)

// friendlyYAMLError rewrites decoder errors that mention Go types, such as
// "line 5: field hots not found in type config.Connection", into
// "line 5: unknown field hots".
func friendlyYAMLError(err error) error {
	var te *yaml.TypeError
	if !errors.As(err, &te) {
		return err
	}
	msgs := make([]string, 0, len(te.Errors))
	for _, e := range te.Errors {
		if m := unknownField.FindStringSubmatch(e); m != nil {
			e = i18n.T("cfg.unknownfield", m[1], m[2])
		}
		msgs = append(msgs, e)
	}
	return errors.New(strings.Join(msgs, "; "))
}

// Dir returns the directory of the app's files: the config file's directory.
func Dir() (string, error) {
	p, err := DefaultPath()
	if err != nil {
		return "", err
	}
	return filepath.Dir(p), nil
}

// DefaultPath returns $DM_CONFIG, or <user config dir>/docker-manager/config.yaml.
func DefaultPath() (string, error) {
	if p := os.Getenv(EnvConfigPath); p != "" {
		return p, nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "docker-manager", "config.yaml"), nil
}

// EnsureTemplate writes a commented template (in the current UI language) when
// path does not exist yet, and reports whether it did so.
func EnsureTemplate(path string) (bool, error) {
	if _, err := os.Stat(path); err == nil {
		return false, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return false, err
	}
	if err := os.WriteFile(path, []byte(TemplateFor(i18n.Current())), 0o600); err != nil {
		return false, err
	}
	return true, nil
}
