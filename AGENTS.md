# Agent notes

Desktop manager for Docker that runs the docker CLI (locally, over SSH with an
optional jump host, or in WSL). Go + Wails v2 backend, plain HTML/CSS/JS frontend
(Alpine.js, xterm.js, no build step). See README.md for the user view and
CONTRIBUTING.md for the PR checklist.

## Commands (verified)

| Task | Command |
|------|---------|
| Everything before a commit or release (format, vet, all Go tests on Docker 20.10–29, UI tests; skipped tests fail) | `scripts/test.sh` |
| Some Go tests (newest Docker only unless `DM_TEST_VERSIONS="29 20.10"`) | `scripts/test.sh ./ -run IntegrationCompose` |
| Go unit tests without servers | `scripts/dev.sh go test ./...` |
| UI tests | `scripts/test-frontend.sh` |
| Linux + Windows packages | `scripts/build.sh` |
| GUI screenshots on Xvfb | `scripts/build.sh linux && [SWARM=1] scripts/gui-smoke.sh <dir> [steps] [version]` |
| Third-party notices | `scripts/gen-notices.sh` |

`scripts/dev.sh` runs commands in the `dm-dev` image (Go 1.27, Wails CLI, WebKit2GTK 4.1).
Test servers: `build/docker/test/Dockerfile.server` (docker:<version>-dind + sshd,
user `deploy` with passwordless sudo and not in the docker group, user `nosudo`) and
`build/docker/test/Dockerfile` (jump host). They run privileged.

## Layout

- `app.go` config and connections; `commands.go` Run (quick commands), Start (streams,
  terminals, file transfers; events "proc"), history (events "history"); `probe.go`
  versions, Compose (plugin or docker-compose), Buildx; `files.go` tar of local
  folders (.dockerignore), single-file extraction, dialogs; `remotefile.go` compose
  files on the server (cat / tee through sudo); `wsl.go`; `errors.go` messages and
  hints for known docker errors; `idle.go` 30-minute idle close.
- `internal/runner` – starting commands: `Local` (also WSL), `SSH`; PTYs (creack/pty,
  ConPTY); `Quote`, `SplitCommand`, `Mask`.
- `internal/tunnel` – SSH to the server, optionally through a jump host; sessions,
  known_hosts, keep-alive, reconnect.
- `internal/config` – YAML config (`type: ssh | local | wsl`), `edit.go` rewrites one
  entry and never returns passwords.
- `frontend/docker.js` parsing and command lines (pure), `forms.js` every command
  form, `views.js` the pages, `app.js` the component, `terminal.js` xterm.js.

## Pitfalls (learned the hard way)

- Alpine's sudo has no PAM and execs into docker as root: a signal sent through the
  SSH session cannot reach it. The remote shell reports its PID first
  (`printf '\000dm-pid:%s\n' "$$"` on stderr) and Stop runs `sudo kill` on it.
- Local commands run in their own process group, so that Stop ends children too.
- Objects stored in Alpine state come back as proxies: compare ids or sequence
  numbers, not object identity.
- `docker cp … -` output ends with tar padding: read it all after extracting.
- BusyBox `ls` prints non-ASCII names as `?` with `LC_ALL=C`; use `LC_TIME=C`.
- `-p` is a password only for `docker login` (port for run, project for compose).
- Test machine limits: dind needs `--storage-driver=overlay2`; Docker 20.10/23.0 get
  the runc of 29 and `--oom-score-adj 500` on run (they cannot lower the OOM score in
  this nested container setup; real servers are not affected).
- Compose `ps --format json` is an array before 2.21, one object per line after.
- Flags change between versions: Docker 29 `commit --no-pause` (not `--pause=false`),
  Compose 5.7 `push --ignore-missing`, 5.6 `bridge convert -y`; `volume create` has
  no `-l`. Gate new flags on the probed version and check them against the `--help`
  of every tested version (Compose releases are in the docker/compose-bin images).
- Docker 29 hides dangling images from `docker images` unless `-a`.
- Buildx before 0.12 prints `buildx ls` with one space between header names and
  indents node lines with spaces only; `buildx history` is experimental before 0.20.
- Table cells have `overflow: hidden`, and `.workspace`/`.content` are size
  containers: menus that open from a row must be rendered outside them (fixed to the
  window, see `openMenu`), or they are cut off.
- Quick commands the user starts run without a time limit (`RunOpts{Timeout: -1, ID}`,
  `StopRun`) and hold the connection; only automatic refreshes keep the 60 s limit.
- `closeModal` does nothing while `modal.busy`: clear it before closing a dialog that
  ran something.
- The probe must check the Compose plugin with its own command line: `compose …`
  runs the standalone docker-compose once a probe found only that.
- A pane's resizer must not sit inside the pane's own scrolling box (it would scroll
  away and be clipped): the page list scrolls in `.nav`, its resizer is in `.nav-pane`.
  Pane widths come from `paneWidths` (app.js), which keeps `MIN_LIST` px for the
  list; CSS caps like `30vw` cannot see the other pane.
- List heads have different buttons per page and language: `fitHead` measures and
  drops the auto refresh, then the labels, and last puts the buttons on a second
  line. Buttons there must not shrink (`flex: none`), or they get squeezed instead
  of overflowing; content running into the padding does not show in `scrollWidth`,
  so it compares the children's edges.
- A command killed by a signal, or whose SSH session closed without an exit status,
  ends with code -1: `friendly` turns the signal into `cmd.signal`, so that the
  UI and the test logs say why. Integration test failures print the end event's
  `error` too (`procEnd`).
- Columns without a width share what is left: give secondary columns a `min` (list
  width) so that the main column keeps room down to the 560 px list; a test checks
  every page and sub-page at several widths.
- An outlined square icon looks like a character the font lacks; stop is a filled
  square in a circle (`ICON_FILLS` in icons.js).
