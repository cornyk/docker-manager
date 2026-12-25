package config

import (
	"strings"
	"testing"

	"github.com/cornyk/docker-manager/internal/i18n"
)

func TestParseDefaults(t *testing.T) {
	cfg, err := Parse([]byte(`
connections:
  - name: " prod "
    host: 10.0.1.20
    user: deploy
    key_file: ~/.ssh/id_ed25519
    jump:
      host: jump.example.com
      user: ops
      password: pw
  - name: plain
    host: "::1"
    port: 2222
    user: root
    sudo: false
  - name: here
    type: local
  - name: sudo here
    type: local
    sudo: true
    docker: /usr/local/bin/docker
  - name: wsl
    type: wsl
    distro: Ubuntu-24.04
`))
	if err != nil {
		t.Fatal(err)
	}
	prod, plain, here, sudoHere, wsl := cfg.Connections[0], cfg.Connections[1], cfg.Connections[2], cfg.Connections[3], cfg.Connections[4]
	if prod.Name != "prod" || prod.Type != TypeSSH || prod.Addr() != "10.0.1.20:22" || prod.Auth() != AuthKey || !prod.UseSudo() || prod.DockerCommand() != "docker" {
		t.Errorf("prod = %+v", prod)
	}
	if prod.Jump.Port != 22 || prod.Jump.Auth() != AuthPassword {
		t.Errorf("jump = %+v", prod.Jump)
	}
	if plain.Addr() != "[::1]:2222" || plain.UseSudo() || plain.Auth() != AuthAgent {
		t.Errorf("plain = %+v", plain)
	}
	if here.UseSudo() || !sudoHere.UseSudo() || sudoHere.DockerCommand() != "/usr/local/bin/docker" {
		t.Errorf("local = %+v %+v", here, sudoHere)
	}
	if wsl.User != "root" || wsl.UseSudo() || wsl.Distro != "Ubuntu-24.04" {
		t.Errorf("wsl = %+v", wsl)
	}
}

func TestParseErrors(t *testing.T) {
	i18n.Set("zh-CN")
	for src, want := range map[string]string{
		"connections:\n  - {name: a, user: u}":                                                   "缺少 host",
		"connections:\n  - {host: h}":                                                            "第 1 个连接: 缺少 name",
		"connections:\n  - {name: a, host: \"tcp://h\", user: u}":                                "只填主机名或 IP",
		"connections:\n  - {name: a, host: \"h:22\", user: u}":                                   "不要带协议、路径或端口",
		"connections:\n  - {name: a, host: h, user: u, port: 70000}":                             "port 需要在 1 到 65535 之间",
		"connections:\n  - {name: a, host: h}":                                                   "缺少 user",
		"connections:\n  - {name: a, host: h, user: u, jump: {host: j}}":                         "缺少 jump.user",
		"connections:\n  - {name: a, host: h, user: u, jump: {user: x}}":                         "缺少 jump.host",
		"connections:\n  - {name: a, host: h, user: u}\n  - {name: a, type: local}":              "连接名称重复",
		"connections:\n  - name: a\n    hots: h":                                                 "第 3 行：未知字段 hots",
		"connections:\n  - {name: a, host: h, user: u, password: p, key_file: k}":                "只能填一个",
		"connections:\n  - {name: a, host: h, user: u, jump: {host: j, user: u, passphrase: p}}": "需要同时填写 jump.key_file",
		"connections:\n  - {name: a, type: docker}":                                              "type 只能是",
		"connections:\n  - {name: a, type: local, host: h}":                                      "host 不适用于 type: local",
		"connections:\n  - {name: a, type: wsl}":                                                 "缺少 distro",
		"connections:\n  - {name: a, type: wsl, distro: \"-x\"}":                                 "发行版名称不合法",
		"connections:\n  - {name: a, type: wsl, distro: d, sudo: true}":                          "sudo 不适用于 type: wsl",
		"connections:\n  - {name: a, type: local, distro: d}":                                    "distro 不适用于 type: local",
		"connections:\n  - {name: a, type: local, docker: \"a\\nb\"}":                            "docker 命令不合法",
	} {
		_, err := Parse([]byte(src))
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: want %q, got %v", src, want, err)
		}
	}
}

func TestTemplatesParse(t *testing.T) {
	for _, lang := range i18n.Languages {
		cfg, err := Parse([]byte(TemplateFor(lang)))
		if err != nil || len(cfg.Connections) != 0 {
			t.Errorf("%s template: %v %+v", lang, err, cfg)
		}
		// The commented examples must be valid once uncommented.
		var lines []string
		for _, l := range strings.Split(TemplateFor(lang), "\n") {
			if strings.HasPrefix(l, "  # ") {
				l = "  " + strings.TrimPrefix(l, "  # ")
			}
			lines = append(lines, l)
		}
		cfg, err = Parse([]byte(strings.Join(lines, "\n")))
		if err != nil || len(cfg.Connections) != 3 || cfg.Connections[0].Jump == nil || cfg.Connections[2].Type != TypeWSL {
			t.Errorf("%s examples: %v %+v", lang, err, cfg)
		}
	}
}
