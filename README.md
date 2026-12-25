# Docker Manager

English | [简体中文](README.zh-CN.md)

A desktop app for what you would otherwise do with the docker command: containers, Compose, images, builds, volumes, networks, Swarm (services, stacks, nodes, secrets, configs), cleanup, events, registry logins, contexts and plugins — on servers over SSH (optionally through a jump host), on this computer, and in WSL distributions on Windows.

![Containers](docs/screenshots/containers-en.png)

## Features

- **Everything is a docker command**: every action runs the docker command (`sudo -n docker` on servers), exactly as you would type it, so the registry logins, compose files and `.env` files on the server just work. The bar at the bottom shows the last command; the history lists all of them for copying (secrets masked).
- **Connections**: SSH (password, key file or SSH agent, optionally through a jump host), this computer, and WSL (`wsl.exe -d <distribution> -u root`). Host keys are confirmed on first use.
- **Containers**: grouped by Compose project, with live CPU and memory; start, stop, restart, pause, kill, remove, rename, update, commit, export, port, wait; logs (follow, filter, coloured by level, save), terminals (`exec -it`, `attach`), a file browser with upload and download (`docker cp`), processes, changes, inspect. A form runs new containers; "more flags" takes any other option.
- **Compose**: projects, their compose and env files are found from the container labels and reused for every compose command: up -d, pull, build, push, restart, stop, down, scale, run, exec, attach, cp, commit, export, stats, events, volumes, watch, wait, publish, bridge convert and more (each where the server's Compose has it); edit the compose file on the server and see the resolved config.
- **Images and builds**: pull (with Docker Hub search), push, tag, remove, prune, save / load archives, import file systems; build from a local folder (sent as a tar, honouring `.dockerignore`) or a folder on the server; buildx builders, build records, build cache, bake, imagetools and manifests.
- **Swarm**: init, join, leave, join tokens, unlock, CA; services (create, scale, update, rolling restart, rollback, logs, tasks), stack deploy and the merged config of compose files, nodes (drain, promote, demote, labels), secrets and configs (content passed on standard input), cluster volume availability.
- **Command panel**: run any docker command that has no screen of its own; the output opens in a window, interactive commands in a terminal.
- Removing, stopping and pruning are confirmed first, showing the exact command.
- Simplified Chinese, Traditional Chinese and English; light, dark and system themes. Idle connections close after 30 minutes (auto refresh, followed logs and terminals keep them open).

## Download

From [Releases](../../releases):

| System | File |
|---|---|
| macOS (Apple silicon / Intel) | `dm-<version>-darwin-arm64.zip` / `-darwin-amd64.zip` → "Docker Manager.app" |
| Windows (x64 / ARM) | `dm-<version>-windows-amd64.exe` / `-windows-arm64.exe` |
| Linux (x64 / ARM) | `docker-manager_<version>_amd64.deb` / `_arm64.deb`, or the plain `dm-<version>-linux-amd64` binary |

The macOS app is not signed: the first time, choose "Open Anyway" under System Settings → Privacy & Security, or run `xattr -dr com.apple.quarantine "/Applications/Docker Manager.app"`.

## What the server needs

- The docker command (Docker 20.10 or newer; tested with 20.10, 23.0, 24.0, 25.0, 26.1, 27.5, 28.5 and 29). The Compose and Buildx plugins only for what uses them (a standalone `docker-compose` works too).
- By default commands run as `sudo -n docker`, which needs **passwordless sudo**; logging in as root needs no sudo; a user in the docker group can turn sudo off in the connection.
- A Compose plugin installed only in the user's `~/.docker/cli-plugins` is not found by `sudo docker compose`; the connection test tells you.

## Config file

Connections live in a config file (edit them in the app, or by hand):

- macOS: `~/Library/Application Support/docker-manager/config.yaml`
- Windows: `%AppData%\docker-manager\config.yaml`
- Linux: `~/.config/docker-manager/config.yaml`

```yaml
connections:
  - name: Production
    host: 10.0.1.20
    user: deploy
    key_file: ~/.ssh/id_ed25519
    jump:                 # optional
      host: jump.example.com
      user: ops
  - name: This computer
    type: local
  - name: WSL Ubuntu
    type: wsl
    distro: Ubuntu-24.04
```

A new config file explains every field in its comments. It may contain passwords: it is written with mode 0600; do not commit it.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). Go + Wails v2; the frontend is plain HTML / CSS / JS (Alpine.js, xterm.js) without a build step.

## License

MIT, see [LICENSE](LICENSE). Third-party components: [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt). Docker is a trademark of Docker, Inc.; this project is not affiliated with Docker, Inc.
