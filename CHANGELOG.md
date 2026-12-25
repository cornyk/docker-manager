# Changelog

## Unreleased

### 0.1.0

- First version: containers, Compose, images, builds (buildx, bake, imagetools,
  manifests), volumes, networks, Swarm (services, stacks, nodes, secrets, configs),
  overview and cleanup, events, registry login, contexts and plugins, and a command
  panel for any other docker command.
- Connections over SSH (optionally through a jump host), to this computer and to WSL
  distributions (offered on Windows only); commands run through passwordless `sudo -n`
  by default.
- Commands you start have no time limit (removing many images can take minutes): after
  two seconds the dialog shows how long it has run and a stop button. Prunes run in an
  output window that shows what was removed.
- Terminals (`exec -it`, `attach`, `compose run/exec`), followed logs, file upload and
  download, image archives and builds from local folders.
- Command history with secrets masked; confirmation with the exact command for
  everything that removes or stops something.
- Every compose command on a project (attach, cp, commit, export, stats, events,
  volumes, bridge convert besides the usual ones), `docker port`, `stack config`,
  cluster volume availability; commands and flags are offered only where the
  server's Docker, Compose and Buildx have them (checked against `--help` of every
  tested version).
- Simplified Chinese, Traditional Chinese and English; light and dark themes.
