package config

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/cornyk/docker-manager/internal/i18n"
)

func writeFile(t *testing.T, content string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "config.yaml")
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func read(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

var sshForm = Form{
	Name: "Prod", Type: TypeSSH, Sudo: true,
	Server:  Login{Host: " 10.0.1.20 ", User: "deploy", AuthMode: AuthKey, KeyFile: "~/.ssh/id_ed25519", Passphrase: "p@ss #1"},
	UseJump: true, Jump: Login{Host: "jump.example.com", User: "ops", AuthMode: AuthPassword, Password: "jump pw"},
}

// Adding a connection to a fresh template keeps the explanatory comments and
// yields a config that loads with the new connection. Defaults are not written.
func TestSaveConnectionIntoTemplate(t *testing.T) {
	p := writeFile(t, TemplateFor("zh-CN"))
	if err := SaveConnection(p, "", sshForm); err != nil {
		t.Fatal(err)
	}
	out := read(t, p)
	for _, want := range []string{"# Docker 管理器配置文件", "# 字段说明：", "#   登录方式三选一"} {
		if !strings.Contains(out, want) {
			t.Errorf("comment %q lost:\n%s", want, out)
		}
	}
	for _, def := range []string{"port:", "sudo:", "type:", "docker:"} {
		if strings.Contains(strings.SplitN(out, "connections:", 2)[1], "\n    "+def) {
			t.Errorf("default %s must not be written:\n%s", def, out)
		}
	}
	cfg, err := Load(p)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	c := cfg.Connections[0]
	if len(cfg.Connections) != 1 || c.Host != "10.0.1.20" || c.Passphrase != "p@ss #1" || c.Port != 22 || !c.UseSudo() || c.Jump.Password != "jump pw" {
		t.Fatalf("loaded %+v %+v\n%s", c, c.Jump, out)
	}
}

// Editing keeps the stored passwords (they never reach the UI), comments and
// the other entries; switching the login method drops the old fields.
func TestSaveConnectionEdit(t *testing.T) {
	p := writeFile(t, `# my notes
connections:
  # here, do not touch
  - {name: here, type: local}
  - name: prod   # behind the bastion
    host: 10.0.0.5
    user: deploy
    password: "keep-me"
    jump:
      host: bastion
      user: ops
      key_file: ~/.ssh/ops
      passphrase: "pp"
`)
	f, err := ReadForm(p, "prod")
	if err != nil {
		t.Fatal(err)
	}
	if f.Server.Password != "" || !f.Server.HasPassword || f.Server.AuthMode != AuthPassword || !f.UseJump ||
		f.Jump.Passphrase != "" || !f.Jump.HasPassphrase || f.Jump.AuthMode != AuthKey || !f.Sudo || f.Type != TypeSSH {
		t.Fatalf("ReadForm must not return passwords: %+v", f)
	}
	f.Name, f.Server.Port = "production", "2222"
	if err := SaveConnection(p, "prod", *f); err != nil {
		t.Fatal(err)
	}
	out := read(t, p)
	cfg, err := Load(p)
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	here, prod := cfg.Connections[0], cfg.Connections[1]
	if here.Name != "here" || here.Type != TypeLocal {
		t.Errorf("untouched entry changed: %+v", here)
	}
	if prod.Name != "production" || prod.Port != 2222 || prod.Password != "keep-me" || prod.Jump.Passphrase != "pp" {
		t.Errorf("edited entry: %+v %+v", prod, prod.Jump)
	}
	for _, want := range []string{"# my notes", "# here, do not touch"} {
		if !strings.Contains(out, want) {
			t.Errorf("comment %q lost:\n%s", want, out)
		}
	}
	// Key login drops the password; clearing the passphrase removes it; the
	// agent drops the key; no jump host removes it; no sudo is written.
	f.Name, f.SecretsFrom = "production", "production"
	f.Server.AuthMode, f.Server.KeyFile = AuthKey, "~/.ssh/deploy"
	f.Jump.ClearPassphrase = true
	f.Sudo = false
	if err := SaveConnection(p, "production", *f); err != nil {
		t.Fatal(err)
	}
	c, _ := Load(p)
	if pc := c.Connections[1]; pc.Password != "" || pc.KeyFile != "~/.ssh/deploy" || pc.Jump.Passphrase != "" || pc.UseSudo() {
		t.Fatalf("key login: %+v %+v\n%s", pc, pc.Jump, read(t, p))
	}
	f.Server.AuthMode, f.UseJump = AuthAgent, false
	if err := SaveConnection(p, "production", *f); err != nil {
		t.Fatal(err)
	}
	if pc := mustLoad(t, p).Connections[1]; pc.KeyFile != "" || pc.Jump != nil || strings.Contains(read(t, p), "bastion") {
		t.Fatalf("agent, no jump:\n%s", read(t, p))
	}
	// To WSL and local: the SSH fields go away.
	f.Type, f.Distro, f.WSLUser = TypeWSL, "Debian", "me"
	if err := SaveConnection(p, "production", *f); err != nil {
		t.Fatal(err)
	}
	if pc := mustLoad(t, p).Connections[1]; pc.Type != TypeWSL || pc.Distro != "Debian" || pc.User != "me" || pc.Host != "" {
		t.Fatalf("wsl: %+v\n%s", pc, read(t, p))
	}
	rf, _ := ReadForm(p, "production")
	if rf.Type != TypeWSL || rf.Distro != "Debian" || rf.WSLUser != "me" {
		t.Fatalf("ReadForm wsl: %+v", rf)
	}
	f.Type, f.Sudo, f.Docker = TypeLocal, true, " docker "
	if err := SaveConnection(p, "production", *f); err != nil {
		t.Fatal(err)
	}
	if pc := mustLoad(t, p).Connections[1]; pc.Type != TypeLocal || !pc.UseSudo() || pc.Docker != "" || pc.Distro != "" {
		t.Fatalf("local: %+v\n%s", pc, read(t, p))
	}
}

func mustLoad(t *testing.T, p string) *Config {
	t.Helper()
	c, err := Load(p)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestSaveConnectionRejects(t *testing.T) {
	i18n.Set("en")
	defer i18n.Set("zh-CN")
	p := writeFile(t, "connections:\n  - {name: a, type: local}\n")
	for _, tc := range []struct {
		f    Form
		want string
	}{
		{Form{Name: "a", Type: TypeLocal}, "Duplicate"},
		{Form{Name: "b", Type: TypeSSH, Server: Login{Host: "h", User: "u", AuthMode: AuthPassword}}, "password"},
		{Form{Name: "b", Type: TypeSSH, Server: Login{Host: "h", User: "u", AuthMode: AuthKey}}, "key_file"},
		{Form{Name: "b", Type: TypeSSH, Server: Login{Host: "h", User: "u", AuthMode: "magic"}}, "unknown login"},
		{Form{Name: "b", Type: "nope"}, "type must be"},
		{Form{Name: "b", Type: TypeWSL}, "distro"},
		{Form{Name: "b", Type: TypeSSH, Server: Login{Host: "h", User: "u"}, SecretsFrom: "gone"}, "not found"},
	} {
		if err := SaveConnection(p, "", tc.f); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%+v: want %q, got %v", tc.f, tc.want, err)
		}
	}
	if err := SaveConnection(p, "missing", Form{Name: "c", Type: TypeLocal}); err == nil {
		t.Error("replaced a missing connection")
	}
	if got := read(t, p); got != "connections:\n  - {name: a, type: local}\n" {
		t.Errorf("file changed by failed saves:\n%s", got)
	}
}

func TestDeleteConnectionAndMissingFile(t *testing.T) {
	p := writeFile(t, "connections:\n  - {name: a, type: local}\n  - {name: b, type: local}\n")
	if err := DeleteConnection(p, "a"); err != nil {
		t.Fatal(err)
	}
	if c := mustLoad(t, p); len(c.Connections) != 1 || c.Connections[0].Name != "b" {
		t.Fatalf("after delete: %+v", c)
	}
	if err := DeleteConnection(p, "a"); err == nil {
		t.Fatal("deleted twice")
	}
	// A missing file starts from the template.
	q := filepath.Join(t.TempDir(), "new.yaml")
	if err := SaveConnection(q, "", Form{Name: "x", Type: TypeLocal}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(read(t, q), "connections:") || len(mustLoad(t, q).Connections) != 1 {
		t.Fatalf("new file:\n%s", read(t, q))
	}
	if runtime.GOOS != "windows" {
		if st, _ := os.Stat(q); st.Mode().Perm() != 0o600 {
			t.Errorf("mode %v", st.Mode())
		}
	}
	// A broken file is never edited.
	b := writeFile(t, "connections: [oops")
	if err := SaveConnection(b, "", Form{Name: "x", Type: TypeLocal}); err == nil || read(t, b) != "connections: [oops" {
		t.Fatal("a broken file was edited")
	}
}

// Resolve applies defaults and the stored secrets (testing a connection
// before saving, or a copy of one).
func TestResolve(t *testing.T) {
	p := writeFile(t, "connections:\n  - {name: a, host: h, user: u, password: secret}\n")
	c, err := Resolve(p, Form{Name: "copy", Type: TypeSSH, Server: Login{Host: "h", User: "u", AuthMode: AuthPassword}, SecretsFrom: "a", Sudo: true})
	if err != nil || c.Password != "secret" || c.Port != 22 || !c.UseSudo() {
		t.Fatalf("%+v %v", c, err)
	}
	if _, err := Resolve(p, Form{Name: "", Type: TypeLocal}); err == nil {
		t.Fatal("no name accepted")
	}
}

func TestSaveConnectionIntoFlowStyleList(t *testing.T) {
	p := writeFile(t, "connections: [{name: a, type: local}]\n")
	if err := SaveConnection(p, "", Form{Name: "b", Type: TypeLocal}); err != nil {
		t.Fatal(err)
	}
	if c := mustLoad(t, p); len(c.Connections) != 2 {
		t.Fatalf("%+v\n%s", c, read(t, p))
	}
}
