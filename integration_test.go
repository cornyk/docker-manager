package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/cornyk/docker-manager/internal/config"
)

// Integration tests against the Docker servers of scripts/test.sh: one per
// tested Docker version, reached over SSH directly and through the jump host.

// testServer is one Docker server of the test environment.
type testServer struct {
	version string // e.g. "29", "20.10"
	host    string // host name on the test network
}

// runFlags are the flags the tests add to docker run and create. The test
// servers run in containers whose processes cannot lower their OOM score;
// Docker before 24 always sets a container's score (to 0, a decrease), which
// fails there, so those versions get the score they already have.
func (s testServer) runFlags() []string {
	if s.version == "20.10" || s.version == "23.0" {
		return []string{"--oom-score-adj", "500"}
	}
	return nil
}

// atLeast reports whether version v ("2.29.1", "v5.8.1") is min or newer.
func atLeast(v, min string) bool {
	a, b := strings.Split(strings.TrimPrefix(v, "v"), "."), strings.Split(min, ".")
	for i := range b {
		x, y := 0, 0
		if i < len(a) {
			fmt.Sscanf(a[i], "%d", &x)
		}
		fmt.Sscanf(b[i], "%d", &y)
		if x != y {
			return x > y
		}
	}
	return true
}

// testServers returns the servers of DM_TEST_SERVERS ("29=host:22,…").
func testServers(t *testing.T) []testServer {
	t.Helper()
	env := os.Getenv("DM_TEST_SERVERS")
	if env == "" {
		t.Skip("DM_TEST_SERVERS not set; skipping integration test (run scripts/test.sh)")
	}
	var out []testServer
	for _, item := range strings.Split(env, ",") {
		v, addr, _ := strings.Cut(item, "=")
		host, _, _ := strings.Cut(addr, ":")
		out = append(out, testServer{version: v, host: host})
	}
	return out
}

// procOut collects the output and end of proc id until it ends or the
// timeout passes.
func (d *desktop) procEnd(t *testing.T, id string, timeout time.Duration) (out, errOut string, code int) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		d.mu.Lock()
		var o, e strings.Builder
		ended, c := false, 0
		for _, ev := range d.events {
			m, ok := ev.data.(procEvent)
			if !ok || ev.name != "proc" || m["id"] != id {
				continue
			}
			if s, ok := m["out"].(string); ok {
				o.WriteString(s)
			}
			if s, ok := m["tty"].(string); ok {
				b, _ := base64.StdEncoding.DecodeString(s)
				o.Write(b)
			}
			if s, ok := m["err"].(string); ok {
				e.WriteString(s)
			}
			if m["end"] == true {
				ended, c = true, m["code"].(int)
				if s, _ := m["error"].(string); s != "" { // why it did not end normally
					e.WriteString(s)
				}
			}
		}
		d.mu.Unlock()
		if ended {
			return o.String(), e.String(), c
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("proc %s did not end within %v", id, timeout)
	return
}

// procOutput returns what proc id printed so far.
func (d *desktop) procOutput(id string) string {
	d.mu.Lock()
	defer d.mu.Unlock()
	var o strings.Builder
	for _, ev := range d.events {
		m, ok := ev.data.(procEvent)
		if !ok || ev.name != "proc" || m["id"] != id {
			continue
		}
		if s, ok := m["out"].(string); ok {
			o.WriteString(s)
		}
		if s, ok := m["tty"].(string); ok {
			b, _ := base64.StdEncoding.DecodeString(s)
			o.Write(b)
		}
	}
	return o.String()
}

// testApp returns a started app with a config file holding conns.
func testApp(t *testing.T, yaml string) (*App, *desktop) {
	t.Helper()
	d := fakeDesktop(t)
	inEnglish(t)
	dir := t.TempDir()
	t.Setenv("HOME", dir) // no ~/.ssh of the machine
	t.Setenv("SSH_AUTH_SOCK", "")
	p := filepath.Join(dir, "config.yaml")
	if err := os.WriteFile(p, []byte(yaml), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(config.EnvConfigPath, p)
	a := NewApp()
	a.startup(context.Background())
	a.live = true
	t.Cleanup(func() { a.shutdown(context.Background()) })
	if st := a.LoadConfig(); st.Error != "" {
		t.Fatal(st.Error)
	}
	return a, d
}

// connect connects to name, trusting the host keys it is shown.
func connect(t *testing.T, a *App, name string) *Probe {
	t.Helper()
	for range 3 {
		res, err := a.Connect(name)
		if err != nil {
			t.Fatalf("Connect(%s): %v", name, err)
		}
		if res.HostKey == nil {
			return res.Probe
		}
		if err := a.TrustHostKey(name, res.HostKey.Fingerprint); err != nil {
			t.Fatal(err)
		}
	}
	t.Fatalf("Connect(%s): still asks for host keys", name)
	return nil
}

func mustSrv(t *testing.T, a *App, name string) *server {
	t.Helper()
	s, err := a.srv(name)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func mustRun(t *testing.T, a *App, conn string, args ...string) *RunResult {
	t.Helper()
	r, err := a.Run(conn, args, RunOpts{})
	if err != nil {
		t.Fatalf("%v: %v", args, err)
	}
	if r.Code != 0 {
		t.Fatalf("%s: exit %d: %s", r.Cmd, r.Code, r.Stderr)
	}
	return r
}

// jsonLines parses the output of --format '{{json .}}'.
func jsonLines(t *testing.T, out string) []map[string]any {
	t.Helper()
	var rows []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(out), "\n") {
		if l = strings.TrimSpace(l); l == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			t.Fatalf("not JSON: %q: %v", l, err)
		}
		rows = append(rows, m)
	}
	return rows
}

func testConfig(servers []testServer) string {
	var b strings.Builder
	b.WriteString("connections:\n")
	jumpHost, _, _ := strings.Cut(os.Getenv("DM_TEST_JUMP"), ":")
	for _, s := range servers {
		fmt.Fprintf(&b, "  - name: direct-%s\n    host: %s\n    user: %s\n    password: %s\n", s.version, s.host,
			os.Getenv("DM_TEST_SSH_USER"), os.Getenv("DM_TEST_SSH_PASSWORD"))
		fmt.Fprintf(&b, "  - name: jump-%s\n    host: %s\n    user: %s\n    key_file: %s\n    jump:\n      host: %s\n      user: %s\n      password: %s\n",
			s.version, s.host, os.Getenv("DM_TEST_SSH_USER"), os.Getenv("DM_TEST_SSH_KEY"),
			jumpHost, os.Getenv("DM_TEST_JUMP_USER"), os.Getenv("DM_TEST_JUMP_PASSWORD"))
		fmt.Fprintf(&b, "  - name: nosudo-%s\n    host: %s\n    user: nosudo\n    password: nosudo-password\n    sudo: false\n", s.version, s.host)
	}
	return b.String()
}

// The connection probe finds the versions, Compose and Buildx, over SSH
// directly and through the jump host, with sudo.
func TestIntegrationProbe(t *testing.T) {
	servers := testServers(t)
	a, _ := testApp(t, testConfig(servers))
	for _, s := range servers {
		t.Run(s.version, func(t *testing.T) {
			for _, name := range []string{"direct-" + s.version, "jump-" + s.version} {
				p := connect(t, a, name)
				if !strings.HasPrefix(p.Server, s.version) || p.Compose == "" || p.Buildx == "" || !p.Sudo || p.ComposeCmd != "docker compose" {
					t.Errorf("%s: probe %+v", name, p)
				}
				var info struct{ ServerVersion string }
				if json.Unmarshal(p.Info, &info); !strings.HasPrefix(info.ServerVersion, s.version) {
					t.Errorf("%s: info %s", name, p.Info)
				}
			}
			// Without sudo, a user outside the docker group gets an explanation.
			_, err := a.Connect("nosudo-" + s.version)
			if err == nil || !strings.Contains(err.Error(), "No permission to use Docker") {
				t.Errorf("nosudo: %v", err)
			}
		})
	}
}

// Containers: run, list, logs, exec on a terminal, stop and remove, with the
// JSON output parsed as the UI does.
func TestIntegrationContainers(t *testing.T) {
	servers := testServers(t)
	a, d := testApp(t, testConfig(servers))
	for _, s := range servers {
		t.Run(s.version, func(t *testing.T) {
			conn := "jump-" + s.version
			connect(t, a, conn)
			name := "it-" + strings.ReplaceAll(s.version, ".", "-")
			a.Run(conn, []string{"rm", "-f", name}, RunOpts{})
			run := append(append([]string{"run", "-d"}, s.runFlags()...), "--name", name, "-e", "DB_PASSWORD=hunter2", "alpine:3.24.4",
				"sh", "-c", "echo hello; echo 中文输出; while true; do sleep 1; done")
			mustRun(t, a, conn, run...)
			defer a.Run(conn, []string{"rm", "-f", name}, RunOpts{})

			rows := jsonLines(t, mustRun(t, a, conn, "ps", "-a", "--no-trunc", "--format", "{{json .}}").Stdout)
			found := false
			for _, r := range rows {
				if r["Names"] == name && strings.HasPrefix(r["Status"].(string), "Up") {
					found = true
				}
			}
			if !found {
				t.Fatalf("container not listed: %v", rows)
			}
			// The password is masked in the history.
			for _, h := range a.History(conn) {
				if strings.Contains(h.Cmd, "hunter2") {
					t.Fatalf("secret in the history: %s", h.Cmd)
				}
			}

			id, err := a.Start(conn, []string{"logs", "-f", "--tail", "10", name}, StartOpts{})
			if err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(20 * time.Second)
			for !strings.Contains(d.procOutput(id), "中文输出") && time.Now().Before(deadline) {
				time.Sleep(100 * time.Millisecond)
			}
			if !strings.Contains(d.procOutput(id), "hello\n中文输出") {
				t.Fatalf("logs: %q", d.procOutput(id))
			}
			if a.Running(conn) != 1 {
				t.Fatalf("running = %d", a.Running(conn))
			}
			a.Stop(id)
			d.procEnd(t, id, 15*time.Second)

			// A terminal: type a command, read the answer, resize, exit.
			tid, err := a.Start(conn, []string{"exec", "-it", name, "sh"}, StartOpts{TTY: true, Rows: 30, Cols: 100})
			if err != nil {
				t.Fatal(err)
			}
			a.Write(tid, base64.StdEncoding.EncodeToString([]byte("stty size; echo marker-$((6*7))\r")), true)
			deadline = time.Now().Add(20 * time.Second)
			for !strings.Contains(d.procOutput(tid), "marker-42") && time.Now().Before(deadline) {
				time.Sleep(100 * time.Millisecond)
			}
			if out := d.procOutput(tid); !strings.Contains(out, "30 100") || !strings.Contains(out, "marker-42") {
				t.Fatalf("terminal: %q", out)
			}
			if err := a.Resize(tid, 40, 120); err != nil {
				t.Fatal(err)
			}
			a.Write(tid, "stty size; exit 3\r", false)
			out, _, code := d.procEnd(t, tid, 20*time.Second)
			if code != 3 || !strings.Contains(out, "40 120") {
				t.Fatalf("terminal end: code %d, %q", code, out)
			}

			// Arguments reach docker as they are: nothing is run by the
			// server's shell.
			tricky := []string{"$(touch /tmp/pwned)", "; touch /tmp/pwned2", "a'b\"c", "`id`", "*", "line\nbreak", "中文 空格", ""}
			out = mustRun(t, a, conn, append([]string{"exec", name, "printf", "[%s]"}, tricky...)...).Stdout
			want := ""
			for _, w := range tricky {
				want += "[" + w + "]"
			}
			if out != want {
				t.Fatalf("arguments changed: %q, want %q", out, want)
			}
			if r, _ := a.runArgv(context.Background(), mustSrv(t, a, conn), []string{"ls", "/tmp/pwned", "/tmp/pwned2"}, false); r.Code == 0 {
				t.Fatal("an argument was run by the shell")
			}

			mustRun(t, a, conn, "stop", "-t", "1", name)
			r := mustRun(t, a, conn, "inspect", name)
			var insp []struct{ State struct{ Status string } }
			if err := json.Unmarshal([]byte(r.Stdout), &insp); err != nil || insp[0].State.Status != "exited" {
				t.Fatalf("inspect: %v %s", err, r.Stdout)
			}
		})
	}
}

// waitOK waits for proc id and fails the test unless it succeeded.
func waitOK(t *testing.T, d *desktop, id, what string) string {
	t.Helper()
	out, errOut, code := d.procEnd(t, id, 180*time.Second)
	if code != 0 {
		t.Fatalf("%s: exit %d\n%s\n%s", what, code, out, errOut)
	}
	return out + errOut
}

// Compose from pasted YAML, files on the server read and written through
// sudo, and the project found from the labels as the UI does.
func TestIntegrationCompose(t *testing.T) {
	servers := testServers(t)
	a, d := testApp(t, testConfig(servers))
	for _, s := range servers {
		t.Run(s.version, func(t *testing.T) {
			conn := "jump-" + s.version
			p := connect(t, a, conn)
			oom := ""
			if len(s.runFlags()) > 0 {
				oom = "    oom_score_adj: 500\n"
			}
			yaml := "services:\n  web:\n    image: alpine:3.24.4\n    command: sh -c 'echo ready; sleep 600'\n" + oom +
				"  worker:\n    image: alpine:3.24.4\n    command: sleep 600\n" + oom
			// The compose file lives on the server, written as root.
			path := "/srv/it-" + strings.ReplaceAll(s.version, ".", "-") + "/compose.yaml"
			mustRun(t, a, conn, append(append([]string{"run", "--rm"}, s.runFlags()...), "-v", "/srv:/srv", "alpine:3.24.4", "mkdir", "-p", path[:strings.LastIndex(path, "/")])...)
			if err := a.WriteServerFile(conn, path, yaml); err != nil {
				t.Fatal(err)
			}
			if got, err := a.ReadServerFile(conn, path); err != nil || got != yaml {
				t.Fatalf("read back: %q %v", got, err)
			}
			if _, err := a.ReadServerFile(conn, "/no/such/file"); err == nil {
				t.Fatal("missing file")
			}
			id, err := a.Start(conn, []string{"compose", "-p", "itp", "-f", path, "up", "-d"}, StartOpts{})
			if err != nil {
				t.Fatal(err)
			}
			waitOK(t, d, id, "compose up")
			defer a.Run(conn, []string{"compose", "-p", "itp", "-f", path, "down", "-t", "1"}, RunOpts{})
			rows := jsonLines(t, mustRun(t, a, conn, "ps", "-a", "--no-trunc", "--format", "{{json .}}").Stdout)
			files := ""
			for _, r := range rows {
				if strings.Contains(r["Labels"].(string), "com.docker.compose.project=itp") {
					files = r["Labels"].(string)
				}
			}
			if !strings.Contains(files, "com.docker.compose.project.config_files="+path) {
				t.Fatalf("labels: %s", files)
			}
			ps := mustRun(t, a, conn, "compose", "-p", "itp", "-f", path, "ps", "-a", "--format", "json").Stdout
			if !strings.Contains(ps, `"Service":"web"`) || !strings.Contains(ps, `"Service":"worker"`) {
				t.Fatalf("compose ps: %s", ps)
			}
			// The commands of the project's menu, where this Compose has them.
			c := func(args ...string) []string { return append([]string{"compose", "-p", "itp", "-f", path}, args...) }
			dir := path[:strings.LastIndex(path, "/")]
			mustRun(t, a, conn, c("cp", "web:/etc/hostname", dir+"/hostname")...)
			if got, err := a.ReadServerFile(conn, dir+"/hostname"); err != nil || strings.TrimSpace(got) == "" {
				t.Fatalf("cp from the service: %q %v", got, err)
			}
			mustRun(t, a, conn, c("cp", path, "web:/tmp/compose.yaml")...)
			if got := mustRun(t, a, conn, c("exec", "-T", "web", "cat", "/tmp/compose.yaml")...).Stdout; got != yaml {
				t.Fatalf("cp to the service: %q", got)
			}
			ev, err := a.Start(conn, c("events"), StartOpts{})
			if err != nil {
				t.Fatal(err)
			}
			time.Sleep(time.Second)
			mustRun(t, a, conn, c("restart", "-t", "1", "worker")...)
			for i := 0; i < 50 && !strings.Contains(d.procOutput(ev), "worker"); i++ {
				time.Sleep(100 * time.Millisecond)
			}
			a.Stop(ev)
			if out := d.procOutput(ev); !strings.Contains(out, "worker") {
				t.Fatalf("compose events: %q", out)
			}
			if atLeast(p.Compose, "2.24") {
				if out := mustRun(t, a, conn, c("stats", "--no-stream", "-a")...).Stdout; !strings.Contains(out, "itp-web-1") {
					t.Fatalf("compose stats: %s", out)
				}
			}
			if atLeast(p.Compose, "2.30") {
				exp := filepath.Join(t.TempDir(), "web.tar")
				id, _ := a.Start(conn, c("export", "web"), StartOpts{OutFile: exp})
				waitOK(t, d, id, "compose export")
				if st, err := os.Stat(exp); err != nil || st.Size() < 1<<20 {
					t.Fatalf("compose export: %v %v", st, err)
				}
			}
			if atLeast(p.Compose, "2.31") {
				img := "it-commit:" + strings.ReplaceAll(s.version, ".", "-")
				mustRun(t, a, conn, c("commit", "-c", "ENV IT=1", "--pause=false", "web", img)...)
				if out := mustRun(t, a, conn, "image", "inspect", "--format", "{{json .Config.Env}}", img).Stdout; !strings.Contains(out, "IT=1") {
					t.Fatalf("compose commit: %s", out)
				}
				mustRun(t, a, conn, "rmi", img)
			}
			if atLeast(p.Compose, "2.39") {
				mustRun(t, a, conn, c("volumes")...)
			}
			// volume create has --label but no -l.
			vol := "it-vol-" + strings.ReplaceAll(s.version, ".", "-")
			mustRun(t, a, conn, "volume", "create", "--label", "it=1", vol)
			if out := mustRun(t, a, conn, "volume", "inspect", "--format", "{{json .Labels}}", vol).Stdout; !strings.Contains(out, `"it":"1"`) {
				t.Fatalf("volume labels: %s", out)
			}
			mustRun(t, a, conn, "volume", "rm", vol)
			// From standard input (the "paste" source of the form).
			id, _ = a.Start(conn, []string{"compose", "-p", "itstdin", "-f", "-", "up", "-d"}, StartOpts{InText: yaml})
			waitOK(t, d, id, "compose up from stdin")
			mustRun(t, a, conn, "compose", "-p", "itstdin", "down", "-t", "1")
			out := mustRun(t, a, conn, "compose", "ls", "-a", "--format", "json").Stdout
			if !strings.Contains(out, `"itp"`) || strings.Contains(out, `"itstdin"`) {
				t.Fatalf("compose ls: %s", out)
			}
		})
	}
}

// Building from a folder of this computer (with .dockerignore), saving and
// loading images, copying files in and out of a container.
func TestIntegrationBuildAndFiles(t *testing.T) {
	servers := testServers(t)
	a, d := testApp(t, testConfig(servers))
	for _, s := range servers {
		t.Run(s.version, func(t *testing.T) {
			conn := "direct-" + s.version
			p := connect(t, a, conn)
			dir := t.TempDir()
			os.WriteFile(filepath.Join(dir, "Dockerfile"), []byte("FROM alpine:3.24.4\nCOPY . /app\nCMD [\"ls\", \"/app\"]\n"), 0o644)
			os.WriteFile(filepath.Join(dir, "keep.txt"), []byte("keep"), 0o644)
			os.MkdirAll(filepath.Join(dir, "node_modules"), 0o755)
			os.WriteFile(filepath.Join(dir, "node_modules", "big.js"), []byte("x"), 0o644)
			os.WriteFile(filepath.Join(dir, ".dockerignore"), []byte("node_modules\n"), 0o644)
			tag := "it-build:" + strings.ReplaceAll(s.version, ".", "-")
			args := []string{"build", "-t", tag, "-"}
			if p.Buildx != "" {
				args = []string{"buildx", "build", "--load", "--progress", "plain", "-t", tag, "-"}
			}
			id, err := a.Start(conn, args, StartOpts{InDir: dir, Ignore: true})
			if err != nil {
				t.Fatal(err)
			}
			waitOK(t, d, id, "build")
			// The image holds keep.txt but not node_modules.
			run := append(append([]string{"run", "--rm"}, s.runFlags()...), tag)
			out := mustRun(t, a, conn, run...).Stdout
			if !strings.Contains(out, "keep.txt") || strings.Contains(out, "node_modules") {
				t.Fatalf("image content: %q", out)
			}
			// save → file → load.
			tarFile := filepath.Join(t.TempDir(), "img.tar")
			id, _ = a.Start(conn, []string{"save", tag}, StartOpts{OutFile: tarFile})
			waitOK(t, d, id, "save")
			mustRun(t, a, conn, "rmi", tag)
			id, _ = a.Start(conn, []string{"load"}, StartOpts{InFile: tarFile})
			if out := waitOK(t, d, id, "load"); !strings.Contains(out, tag) {
				t.Fatalf("load: %s", out)
			}
			// docker cp into a container and back out as a single file.
			name := "it-cp-" + strings.ReplaceAll(s.version, ".", "-")
			a.Run(conn, []string{"rm", "-f", name}, RunOpts{})
			mustRun(t, a, conn, append(append([]string{"run", "-d", "--name", name}, s.runFlags()...), "alpine:3.24.4", "sleep", "600")...)
			defer a.Run(conn, []string{"rm", "-f", name}, RunOpts{})
			// Docker 29 replaced commit --pause=false with --no-pause.
			noPause := "--pause=false"
			if atLeast(p.Client, "29") {
				noPause = "--no-pause"
			}
			if r := mustRun(t, a, conn, "commit", noPause, name, name+":snap"); strings.Contains(r.Stderr, "deprecated") {
				t.Fatalf("commit: %s", r.Stderr)
			}
			mustRun(t, a, conn, "rmi", name+":snap")
			local := filepath.Join(t.TempDir(), "日志 file.txt")
			os.WriteFile(local, []byte("上传的内容\n"), 0o644)
			id, err = a.StartUpload(conn, []string{"cp", "-", name + ":/tmp"}, []string{local})
			if err != nil {
				t.Fatal(err)
			}
			waitOK(t, d, id, "upload")
			ls := mustRun(t, a, conn, "exec", "-e", "LC_TIME=C", name, "ls", "-lAn", "--", "/tmp").Stdout
			if !strings.Contains(ls, "日志 file.txt") {
				t.Fatalf("ls: %s", ls)
			}
			back := filepath.Join(t.TempDir(), "back.txt")
			id, _ = a.Start(conn, []string{"cp", name + ":/tmp/日志 file.txt", "-"}, StartOpts{OutFile: back, Extract: true})
			waitOK(t, d, id, "download")
			if b, _ := os.ReadFile(back); string(b) != "上传的内容\n" {
				t.Fatalf("downloaded %q", b)
			}
			// export (a whole file system) goes to a file too.
			exp := filepath.Join(t.TempDir(), "fs.tar")
			id, _ = a.Start(conn, []string{"export", name}, StartOpts{OutFile: exp})
			waitOK(t, d, id, "export")
			if st, err := os.Stat(exp); err != nil || st.Size() < 1<<20 {
				t.Fatalf("export: %v %v", st, err)
			}
		})
	}
}

// Swarm: init, a service, secrets from standard input, scale, leave.
func TestIntegrationSwarm(t *testing.T) {
	servers := testServers(t)
	a, d := testApp(t, testConfig(servers))
	for _, s := range servers {
		t.Run(s.version, func(t *testing.T) {
			conn := "direct-" + s.version
			p := connect(t, a, conn)
			mustRun(t, a, conn, "swarm", "init", "--advertise-addr", "127.0.0.1")
			defer a.Run(conn, []string{"swarm", "leave", "-f"}, RunOpts{})
			if out := mustRun(t, a, conn, "swarm", "join-token", "worker").Stdout; !strings.Contains(out, "SWMTKN-") {
				t.Fatalf("join-token: %s", out)
			}
			r, _ := a.Run(conn, []string{"secret", "create", "it-secret", "-"}, RunOpts{Stdin: "s3cret"})
			if r.Code != 0 {
				t.Fatalf("secret create: %+v", r)
			}
			if out := mustRun(t, a, conn, "secret", "ls", "--format", "{{json .}}").Stdout; !strings.Contains(out, "it-secret") {
				t.Fatalf("secret ls: %s", out)
			}
			mustRun(t, a, conn, "service", "create", "--detach", "--name", "it-svc", "--replicas", "1", "alpine:3.24.4", "sleep", "600")
			mustRun(t, a, conn, "service", "scale", "--detach", "it-svc=2")
			rows := jsonLines(t, mustRun(t, a, conn, "service", "ls", "--format", "{{json .}}").Stdout)
			if len(rows) != 1 || !strings.HasSuffix(rows[0]["Replicas"].(string), "/2") {
				t.Fatalf("service ls: %v", rows)
			}
			if out := mustRun(t, a, conn, "node", "ls", "--format", "{{json .}}").Stdout; !strings.Contains(out, `"Leader"`) {
				t.Fatalf("node ls: %s", out)
			}
			// Stack deploy from standard input.
			id, err := a.Start(conn, []string{"stack", "deploy", "-c", "-", "itstack"}, StartOpts{InText: "version: '3.8'\nservices:\n  app:\n    image: alpine:3.24.4\n    command: sleep 600\n"})
			if err != nil {
				t.Fatal(err)
			}
			waitOK(t, d, id, "stack deploy")
			if out := mustRun(t, a, conn, "stack", "services", "--format", "{{json .}}", "itstack").Stdout; !strings.Contains(out, "itstack_app") {
				t.Fatalf("stack services: %s", out)
			}
			// stack config (Docker 23+) shows the merged compose files.
			if atLeast(p.API, "1.42") {
				r, _ := a.Run(conn, []string{"stack", "config", "-c", "-"}, RunOpts{Stdin: "version: '3.8'\nservices:\n  app:\n    image: alpine:3.24.4\n"})
				if r.Code != 0 || !strings.Contains(r.Stdout, "image: alpine:3.24.4") {
					t.Fatalf("stack config: %+v", r)
				}
			}
			mustRun(t, a, conn, "stack", "rm", "itstack")
			mustRun(t, a, conn, "service", "rm", "it-svc")
			// Not a manager after leaving: the hint says so.
			mustRun(t, a, conn, "swarm", "leave", "-f")
			r, _ = a.Run(conn, []string{"service", "ls"}, RunOpts{})
			if r.Code == 0 || r.Hint == "" {
				t.Fatalf("service ls without swarm: %+v", r)
			}
		})
	}
}

// A quick command without a time limit stops with StopRun, on the server too.
func TestIntegrationStopRun(t *testing.T) {
	servers := testServers(t)
	a, _ := testApp(t, testConfig(servers))
	for _, s := range servers {
		t.Run(s.version, func(t *testing.T) {
			conn := "jump-" + s.version
			connect(t, a, conn)
			done := make(chan *RunResult, 1)
			go func() {
				r, _ := a.Run(conn, []string{"events"}, RunOpts{Timeout: -1, ID: "it-" + s.version})
				done <- r
			}()
			time.Sleep(2 * time.Second)
			if n := a.Running(conn); n != 1 {
				t.Fatalf("running: %d", n)
			}
			a.StopRun("it-" + s.version)
			select {
			case r := <-done:
				if r.Code != -1 || !strings.Contains(r.Stderr, "stopped") {
					t.Fatalf("%+v", r)
				}
			case <-time.After(20 * time.Second):
				t.Fatal("not stopped")
			}
			// No docker events is left on the server ([d]: pgrep must not find its own command line).
			args := append(append([]string{"run", "--rm", "--pid", "host"}, s.runFlags()...), "alpine:3.24.4", "pgrep", "-fl", "[d]ocker events")
			for i := 0; ; i++ {
				r, _ := a.Run(conn, args, RunOpts{})
				if r.Code == 1 {
					break
				}
				if i == 10 {
					t.Fatalf("docker events still runs: %+v", r)
				}
				time.Sleep(500 * time.Millisecond)
			}
		})
	}
}
