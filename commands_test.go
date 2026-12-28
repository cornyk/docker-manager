package main

import (
	"archive/tar"
	"bytes"
	"encoding/base64"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/cornyk/docker-manager/internal/config"
	"github.com/cornyk/docker-manager/internal/i18n"
	"github.com/cornyk/docker-manager/internal/runner"
)

// fakeDocker writes a shell script that stands in for docker: it prints its
// arguments, echoes standard input for "cat-stdin", fails for "fail", and so
// on. It returns an app with a local connection "here" that uses it.
func fakeDocker(t *testing.T) (*App, *desktop, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("needs a POSIX shell")
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "fake docker")
	err := os.WriteFile(script, []byte(`#!/bin/sh
case "$1" in
  args) shift; for a in "$@"; do printf '[%s]' "$a"; done; echo ;;
  cat-stdin) cat ;;
  fail) echo "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?" >&2; exit 1 ;;
  sudo-pw) echo "sudo: a password is required" >&2; exit 1 ;;
  slow) echo started; sleep 30 ;;
  selfkill) kill -9 $$ ;;
  chunks) printf 'a'; sleep 0.2; printf '中'; sleep 0.2; echo 'b' ;;
  tarfile) cd "$2" && tar -cf - "$3" ;;
  version) echo '{"Client":{"Version":"29.1.0"},"Server":{"Version":"29.1.0","ApiVersion":"1.52","Os":"linux","Arch":"amd64"}}' ;;
  info) echo '{"ServerVersion":"29.1.0","Swarm":{"LocalNodeState":"inactive"}}' ;;
  compose) echo "2.40.3" ;;
  buildx) echo "github.com/docker/buildx v0.29.1 abc" ;;
  tty) [ -t 0 ] && echo "is a tty" || echo "no tty"; read line; echo "got:$line"; exit 7 ;;
  *) echo "unknown $1" >&2; exit 2 ;;
esac
`), 0o755)
	if err != nil {
		t.Fatal(err)
	}
	quoted := `"` + script + `"`
	a, d := testApp(t, "connections:\n  - name: here\n    type: local\n    docker: '"+quoted+"'\n")
	return a, d, dir
}

func TestRunLocal(t *testing.T) {
	a, _, _ := fakeDocker(t)
	r, err := a.Run("here", []string{"args", "a b", "", "中文", "-e", "DB_PASSWORD=secret"}, RunOpts{})
	if err != nil || r.Code != 0 || r.Stdout != "[a b][][中文][-e][DB_PASSWORD=secret]\n" {
		t.Fatalf("%+v %v", r, err)
	}
	if strings.Contains(r.Cmd, "secret") || !strings.Contains(r.Cmd, "'a b'") {
		t.Fatalf("cmd %q", r.Cmd)
	}
	r, _ = a.Run("here", []string{"cat-stdin"}, RunOpts{Stdin: "pass\nword"})
	if r.Stdout != "pass\nword" {
		t.Fatalf("stdin: %+v", r)
	}
	r, _ = a.Run("here", []string{"fail"}, RunOpts{})
	if r.Code != 1 || !strings.Contains(r.Hint, "not running") {
		t.Fatalf("hint: %+v", r)
	}
	r, _ = a.Run("here", []string{"sudo-pw"}, RunOpts{})
	if !strings.Contains(r.Hint, "passwordless sudo") {
		t.Fatalf("sudo hint: %+v", r)
	}
	r, _ = a.Run("here", []string{"slow"}, RunOpts{Timeout: 1})
	if r.Code != -1 || !strings.Contains(r.Stderr, "timed out") {
		t.Fatalf("timeout: %+v", r)
	}
	if _, err := a.Run("here", nil, RunOpts{}); err == nil {
		t.Fatal("empty command")
	}
	if _, err := a.Run("nope", []string{"args"}, RunOpts{}); err == nil {
		t.Fatal("unknown connection")
	}
	// The history has every command, background ones marked, secrets masked.
	a.Run("here", []string{"args", "bg"}, RunOpts{Background: true})
	h := a.History("here")
	last := h[len(h)-1]
	if !last.Background || last.Running || last.Code != 0 {
		t.Fatalf("history %+v", last)
	}
	for _, e := range h {
		if strings.Contains(e.Cmd, "secret") {
			t.Fatalf("secret in the history: %s", e.Cmd)
		}
	}
	failed := h[2]
	if failed.Code != 1 || !strings.Contains(failed.Err, "Cannot connect") {
		t.Fatalf("failed entry %+v", failed)
	}
	if got := a.History("other"); len(got) != 0 {
		t.Fatal(got)
	}
}

// The probe of a local connection with the fake docker.
func TestProbeLocal(t *testing.T) {
	a, _, _ := fakeDocker(t)
	res, err := a.Connect("here")
	if err != nil || res.Probe == nil || res.Probe.Server != "29.1.0" || res.Probe.Compose != "2.40.3" || res.Probe.Buildx != "0.29.1" || res.Probe.Sudo {
		t.Fatalf("%+v %v", res, err)
	}
}

// waitEnd waits for the end event of proc id.
func waitEnd(t *testing.T, d *desktop, id string) (string, string, int) {
	t.Helper()
	return d.procEnd(t, id, 20*time.Second)
}

func TestStartStreams(t *testing.T) {
	a, d, dir := fakeDocker(t)
	// Output in chunks: UTF-8 sequences are never split between events.
	id, err := a.Start("here", []string{"chunks"}, StartOpts{})
	if err != nil {
		t.Fatal(err)
	}
	out, _, code := waitEnd(t, d, id)
	if out != "a中b\n" || code != 0 {
		t.Fatalf("%q %d", out, code)
	}
	if a.Running("here") != 0 {
		t.Fatal("still running")
	}
	// Stop ends a running command.
	id, _ = a.Start("here", []string{"slow"}, StartOpts{})
	for !strings.Contains(d.procOutput(id), "started") {
		time.Sleep(20 * time.Millisecond)
	}
	if a.Running("here") != 1 {
		t.Fatal("not counted as running")
	}
	a.Stop(id)
	if _, _, code := waitEnd(t, d, id); code == 0 {
		t.Fatal("a stopped command must not look successful")
	}
	// A command killed by a signal (or cut off with its connection) says so,
	// not just "exit -1".
	id, _ = a.Start("here", []string{"selfkill"}, StartOpts{})
	if _, errOut, code := waitEnd(t, d, id); code != -1 || !strings.Contains(errOut, "did not end normally (signal killed)") {
		t.Fatalf("killed: %d %q", code, errOut)
	}
	if r, _ := a.Run("here", []string{"selfkill"}, RunOpts{}); r == nil || r.Code != -1 || !strings.Contains(r.Stderr, "(signal killed)") {
		t.Fatalf("killed quick command: %+v", r)
	}
	// Text and files on standard input; output into a file.
	id, _ = a.Start("here", []string{"cat-stdin"}, StartOpts{InText: "hello"})
	if out, _, _ := waitEnd(t, d, id); out != "hello" {
		t.Fatalf("inText: %q", out)
	}
	in := filepath.Join(dir, "in.bin")
	os.WriteFile(in, bytes.Repeat([]byte{1, 2, 3}, 100000), 0o600)
	outFile := filepath.Join(dir, "out.bin")
	id, _ = a.Start("here", []string{"cat-stdin"}, StartOpts{InFile: in, OutFile: outFile})
	if _, _, code := waitEnd(t, d, id); code != 0 {
		t.Fatal(code)
	}
	if b, _ := os.ReadFile(outFile); len(b) != 300000 {
		t.Fatalf("out file: %d bytes", len(b))
	}
	if !hasProgress(d, id, 300000) {
		t.Fatal("no progress events")
	}
	// A failed command leaves no half-written file.
	bad := filepath.Join(dir, "bad.bin")
	id, _ = a.Start("here", []string{"fail"}, StartOpts{OutFile: bad})
	if _, errOut, code := waitEnd(t, d, id); code != 1 || !strings.Contains(errOut, "Cannot connect") {
		t.Fatal(code, errOut)
	}
	if _, err := os.Stat(bad); !os.IsNotExist(err) {
		t.Fatal("output file of a failed command kept")
	}
	// Extract: a tar of a single file becomes that file.
	os.WriteFile(filepath.Join(dir, "single.txt"), []byte("content"), 0o600)
	got := filepath.Join(dir, "got.txt")
	id, _ = a.Start("here", []string{"tarfile", dir, "single.txt"}, StartOpts{OutFile: got, Extract: true})
	if _, e, code := waitEnd(t, d, id); code != 0 {
		t.Fatal(code, e)
	}
	if b, _ := os.ReadFile(got); string(b) != "content" {
		t.Fatalf("extracted %q", b)
	}
	// A folder cannot be extracted as one file.
	os.Mkdir(filepath.Join(dir, "sub"), 0o700)
	id, _ = a.Start("here", []string{"tarfile", dir, "sub"}, StartOpts{OutFile: filepath.Join(dir, "x"), Extract: true})
	if _, _, code := waitEnd(t, d, id); code == 0 {
		t.Fatal("a folder was extracted as a file")
	}
	if _, err := a.Start("here", []string{"cat-stdin"}, StartOpts{InFile: filepath.Join(dir, "missing")}); err == nil {
		t.Fatal("missing input file")
	}
	if _, err := a.Start("here", []string{"cat-stdin"}, StartOpts{InFile: dir}); err == nil {
		t.Fatal("a folder as input file")
	}
}

func hasProgress(d *desktop, id string, want int64) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, ev := range d.events {
		if m, ok := ev.data.(procEvent); ok && m["id"] == id && m["progress"] == want {
			return true
		}
	}
	return false
}

// Terminals run on a pseudo terminal: keys in, output out, exit code.
func TestStartTTY(t *testing.T) {
	a, d, _ := fakeDocker(t)
	id, err := a.Start("here", []string{"tty"}, StartOpts{TTY: true, Rows: 20, Cols: 70})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Resize(id, 30, 100); err != nil {
		t.Fatal(err)
	}
	if err := a.Write(id, base64.StdEncoding.EncodeToString([]byte("line\r")), true); err != nil {
		t.Fatal(err)
	}
	out, _, code := waitEnd(t, d, id)
	if code != 7 || !strings.Contains(out, "is a tty") || !strings.Contains(out, "got:line") {
		t.Fatalf("%q %d", out, code)
	}
	if err := a.Write(id, "late", false); err != nil {
		t.Fatal("writing to an ended terminal must be ignored")
	}
	if err := a.Write("p-unknown", "%%%", true); err != nil {
		t.Fatal(err)
	}
}

// Disconnecting stops what runs; the connection opens again on next use.
func TestDisconnectStops(t *testing.T) {
	a, d, _ := fakeDocker(t)
	id, _ := a.Start("here", []string{"slow"}, StartOpts{})
	for !strings.Contains(d.procOutput(id), "started") {
		time.Sleep(20 * time.Millisecond)
	}
	a.Disconnect("here")
	waitEnd(t, d, id)
	if a.Running("here") != 0 {
		t.Fatal("running after disconnect")
	}
	if r, err := a.Run("here", []string{"args", "x"}, RunOpts{}); err != nil || r.Code != 0 {
		t.Fatal(r, err)
	}
}

func TestUploadTar(t *testing.T) {
	a, d, dir := fakeDocker(t)
	src := filepath.Join(dir, "src")
	os.MkdirAll(filepath.Join(src, "deep"), 0o755)
	os.WriteFile(filepath.Join(src, "deep", "f.txt"), []byte("x"), 0o644)
	one := filepath.Join(dir, "one.txt")
	os.WriteFile(one, []byte("12345"), 0o644)
	out := filepath.Join(dir, "upload.tar")
	// cat-stdin with an output file captures the archive that was sent.
	id, err := a.StartUpload("here", []string{"cat-stdin"}, []string{src, one})
	if err != nil {
		t.Fatal(err)
	}
	tarOut, _, code := waitEnd(t, d, id)
	if code != 0 {
		t.Fatal(code)
	}
	os.WriteFile(out, []byte(tarOut), 0o600)
	names := tarNames(t, []byte(tarOut))
	if strings.Join(names, ",") != "src/,src/deep/,src/deep/f.txt,one.txt" {
		t.Fatalf("archive: %v", names)
	}
	if _, err := a.StartUpload("here", []string{"cat-stdin"}, nil); err == nil {
		t.Fatal("nothing to upload")
	}
}

func tarNames(t *testing.T, b []byte) []string {
	t.Helper()
	var names []string
	tr := tar.NewReader(bytes.NewReader(b))
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return names
		}
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, h.Name)
	}
}

// The build context honours .dockerignore but always keeps the Dockerfile.
func TestTarDirDockerignore(t *testing.T) {
	dir := t.TempDir()
	for _, f := range []string{"Dockerfile", "app.js", "node_modules/x/y.js", "logs/a.log", "keep/b.log", ".git/HEAD"} {
		os.MkdirAll(filepath.Join(dir, filepath.Dir(f)), 0o755)
		os.WriteFile(filepath.Join(dir, f), []byte(f), 0o644)
	}
	os.WriteFile(filepath.Join(dir, ".dockerignore"), []byte("node_modules\n*.log\n**/*.log\n.git\nDockerfile\n!keep/b.log\n"), 0o644)
	os.Symlink("app.js", filepath.Join(dir, "link.js"))
	r, size, err := tarDir(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r)
	names := strings.Join(tarNames(t, b), ",")
	for _, want := range []string{".dockerignore", "Dockerfile", "app.js", "link.js"} {
		if !strings.Contains(names, want) {
			t.Errorf("%s missing: %s", want, names)
		}
	}
	for _, gone := range []string{"node_modules", "logs/a.log", ".git"} {
		if strings.Contains(names, gone) {
			t.Errorf("%s not ignored: %s", gone, names)
		}
	}
	if size <= 0 {
		t.Fatal(size)
	}
	r, _, _ = tarDir(dir, false)
	b, _ = io.ReadAll(r)
	if !strings.Contains(strings.Join(tarNames(t, b), ","), "node_modules/x/y.js") {
		t.Fatal("without ignore everything is sent")
	}
	os.WriteFile(filepath.Join(dir, ".dockerignore"), []byte("[\n"), 0o644)
	if _, _, err := tarDir(dir, true); err == nil {
		t.Fatal("a broken .dockerignore must be reported")
	}
	if _, _, err := tarDir(filepath.Join(dir, "app.js"), true); err == nil {
		t.Fatal("a file is not a build context")
	}
}

func TestRunnerHelpers(t *testing.T) {
	d := runner.Docker{Command: []string{"docker"}, Sudo: true}
	if got := strings.Join(d.Argv("ps", "-a"), " "); got != "sudo -n -- docker ps -a" {
		t.Fatal(got)
	}
	if got := d.Display("run", "-e", "A=b c"); got != "sudo docker run -e 'A=b c'" {
		t.Fatal(got)
	}
	for _, w := range []string{"", "a b", "it's", "$(x)", "中文", "a\nb"} {
		got, err := runner.SplitCommand(runner.QuoteArg(w))
		if err != nil || len(got) != 1 || got[0] != w {
			t.Fatalf("%q -> %q %v", w, got, err)
		}
	}
	if _, err := runner.SplitCommand(`"open`); err == nil {
		t.Fatal("open quote")
	}
	m := runner.Mask([]string{"login", "-u", "me", "-p", "pw", "--password=pw2"})
	if strings.Contains(strings.Join(m, " "), "pw") {
		t.Fatal(m)
	}
	m = runner.Mask([]string{"run", "-p", "80:80", "-e", "API_KEY=k", "--env=TZ=UTC", "--build-arg=GH_TOKEN=t", "img", "--", "-e", "X_TOKEN=keep"})
	if got := strings.Join(m, " "); got != "run -p 80:80 -e API_KEY=•••••• --env=TZ=UTC --build-arg=GH_TOKEN=•••••• img -- -e X_TOKEN=keep" {
		t.Fatal(got)
	}
	if got := dockerWords(`"/opt/my docker/bin/docker" --context x`); strings.Join(got, "|") != "/opt/my docker/bin/docker|--context|x" {
		t.Fatal(got)
	}
	if _, err := runner.NewWSL("d", "root"); runtime.GOOS != "windows" && err == nil {
		t.Fatal("WSL outside Windows")
	}
}

func TestSmallHelpers(t *testing.T) {
	if completeUTF8([]byte("ab\xe4\xb8")) != 2 || completeUTF8([]byte("a中")) != 4 || completeUTF8(nil) != 0 {
		t.Fatal("completeUTF8")
	}
	u := utf16.Encode([]rune("There is no distribution with the supplied name.\r\n"))
	var b []byte
	for _, x := range u {
		b = append(b, byte(x), byte(x>>8))
	}
	if got := decodeUTF16(string(b)); !strings.HasPrefix(got, "There is no distribution") {
		t.Fatalf("%q", got)
	}
	if decodeUTF16("plain") != "plain" {
		t.Fatal("plain text changed")
	}
	list := parseWSLList("  NAME              STATE           VERSION\r\n* Ubuntu-24.04      Running         2\r\n  docker-desktop    Stopped         2\r\n  My Distro         Stopped         1\r\n")
	if len(list) != 3 || !list[0].Default || list[0].Name != "Ubuntu-24.04" || list[2].Name != "My Distro" || list[2].Version != "1" {
		t.Fatalf("%+v", list)
	}
	if firstJSON("WARNING: x\n{\"a\":1}\n") != `{"a":1}` {
		t.Fatal("firstJSON")
	}
	if safeFileName(`a/b:c*?.tar`) != "a_b_c__.tar" || safeFileName("") != "download" {
		t.Fatal(safeFileName(`a/b:c*?.tar`))
	}
	inEnglish(t)
	s := &server{conn: config.Connection{Docker: "docker", Distro: "Ubuntu"}}
	for stderr, want := range map[string]string{
		"sudo: a password is required":                                                                   "passwordless sudo",
		"bash: line 1: sudo: command not found":                                                          "sudo is not installed",
		"permission denied while trying to connect to the docker daemon":                                 "No permission",
		"docker: 'compose' is not a docker command.":                                                     "Compose is not installed",
		"bash: docker: command not found":                                                                "was not found",
		"Error response from daemon: This node is not a swarm manager.":                                  "not a swarm manager",
		"pull access denied for x, repository does not exist":                                            "refused access",
		"Error response from daemon: Conflict. The container name \"/x\" is already in use by container": "name is taken",
		"Bind for 0.0.0.0:80 failed: port is already allocated":                                          "port is in use",
		"something else": "",
	} {
		if got := hint(stderr, s); (want == "" && got != "") || !strings.Contains(got, want) {
			t.Errorf("%q: %q", stderr, got)
		}
	}
	i18n.Set("zh-CN")
}

// connInfo never shows passwords and says how docker runs.
func TestConnInfo(t *testing.T) {
	c := config.Connection{Name: "p", Type: config.TypeSSH, Host: "h", Port: 22, User: "root", Password: "pw", Jump: &config.SSH{Host: "j", Port: 22, User: "u", Password: "x"}}
	info := connInfo(c)
	if info.Addr != "root@h:22" || info.Via != "u@j:22" || info.Sudo {
		t.Fatalf("%+v", info)
	}
	w := connInfo(config.Connection{Name: "w", Type: config.TypeWSL, Distro: "Debian", User: "me"})
	if w.Addr != "Debian (me)" || w.Sudo {
		t.Fatalf("%+v", w)
	}
}

// A local connection without the docker program says what is missing.
func TestLocalWithoutDocker(t *testing.T) {
	a, _ := testApp(t, "connections:\n  - name: here\n    type: local\n    docker: /no/such/docker\n")
	if _, err := a.Connect("here"); err == nil || !strings.Contains(err.Error(), "/no/such/docker") {
		t.Fatalf("%v", err)
	}
	if _, err := a.Start("here", []string{"ps"}, StartOpts{}); err == nil {
		t.Fatal("Start without docker")
	}
}

// An address that does not answer fails within the dial timeout.
func TestUnreachableServer(t *testing.T) {
	a, _ := testApp(t, "connections:\n  - name: off\n    host: 10.255.255.1\n    user: u\n    password: p\n")
	start := time.Now()
	_, err := a.Connect("off")
	if err == nil || time.Since(start) > 20*time.Second {
		t.Fatalf("%v after %v", err, time.Since(start))
	}
}

// A server with the standalone docker-compose only: compose commands run it,
// also after connecting to the same open server again (the probe must not
// mistake docker-compose for the plugin then).
func TestStandaloneCompose(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs a POSIX shell")
	}
	dir := t.TempDir()
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write("docker", `case "$1" in
  version) echo '{"Client":{"Version":"20.10.24"},"Server":{"Version":"20.10.24","ApiVersion":"1.41","Os":"linux","Arch":"amd64"}}' ;;
  info) echo '{}' ;;
  *) echo "docker: '$1' is not a docker command." >&2; exit 1 ;;
esac
`)
	write("docker-compose", `if [ "$1" = version ]; then echo v2.17.3; else printf '[%s]' "$@"; echo; fi
`)
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	a, _ := testApp(t, "connections:\n  - name: here\n    type: local\n    docker: '"+filepath.Join(dir, "docker")+"'\n    sudo: false\n")
	for i := 0; i < 2; i++ {
		res, err := a.Connect("here")
		if err != nil || res.Probe == nil || res.Probe.ComposeCmd != "docker-compose" || res.Probe.Compose != "2.17.3" {
			t.Fatalf("connect %d: %+v %v", i, res, err)
		}
		r, err := a.Run("here", []string{"compose", "-p", "x", "ps"}, RunOpts{})
		if err != nil || r.Stdout != "[-p][x][ps]\n" || !strings.HasPrefix(r.Cmd, "docker-compose ") {
			t.Fatalf("run %d: %+v %v", i, r, err)
		}
	}
}

// A quick command the user started has no time limit, keeps the connection
// busy while it runs and stops with StopRun.
func TestRunStop(t *testing.T) {
	a, _, _ := fakeDocker(t)
	done := make(chan *RunResult, 1)
	go func() {
		r, _ := a.Run("here", []string{"slow"}, RunOpts{Timeout: -1, ID: "q1"})
		done <- r
	}()
	for i := 0; i < 250 && a.Running("here") == 0; i++ {
		time.Sleep(20 * time.Millisecond)
	}
	if n := a.Running("here"); n != 1 {
		t.Fatalf("running: %d", n)
	}
	time.Sleep(300 * time.Millisecond)
	a.StopRun("q1")
	a.StopRun("unknown") // nothing to stop
	select {
	case r := <-done:
		if r.Code != -1 || !strings.Contains(r.Stdout, "started") || !strings.Contains(r.Stderr, "stopped") {
			t.Fatalf("%+v", r)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("StopRun did not stop the command")
	}
	if n := a.Running("here"); n != 0 {
		t.Fatalf("still busy: %d", n)
	}
	// Automatic refreshes do not hold the connection.
	if r, _ := a.Run("here", []string{"args", "x"}, RunOpts{Background: true}); r.Code != 0 || a.Running("here") != 0 {
		t.Fatalf("background: %+v", r)
	}
}
