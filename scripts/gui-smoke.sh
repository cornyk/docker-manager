#!/usr/bin/env bash
# GUI smoke test: starts a Docker test server (with sample containers, a
# Compose project, volumes and networks) behind an SSH jump host, runs the
# Linux build on a virtual display (Xvfb) and takes screenshots.
# Usage: scripts/gui-smoke.sh <output dir> [steps script] [docker version]
#   The steps script runs inside the container (bash) and can use:
#   launch <theme> <lang> | shot <name> [delay] | quit | x <xdotool args>
#   Without it, one screenshot per theme (light/dark) × language is taken.
# Requires `scripts/build.sh linux` first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mkdir -p "${1:?usage: gui-smoke.sh <output dir> [steps]}" && cd "$1" && pwd)"
STEPS="${2:-}"
VERSION="${3:-29}"
bins=("$ROOT"/dist/dm-*-linux-amd64)
BIN="${bins[-1]}"
[ -x "$BIN" ] || { echo "no Linux build in dist/; run scripts/build.sh linux first" >&2; exit 1; }
# shellcheck source=scripts/lib-testserver.sh
source "$ROOT/scripts/lib-testserver.sh"
NET=dm-gui-net
start_test_servers "$NET" dm-gui "$ROOT/build/testkeys" "$VERSION"
SRV="dm-gui-d${VERSION//./-}"

# Sample data on the server.
docker exec -i -e SWARM="${SWARM:-}" "$SRV" sh -e <<'DATA' >/dev/null
docker network create shop-net
docker volume create shop-data
docker run -d --name nginx-proxy --restart unless-stopped -p 8080:80 -l app=proxy alpine:3.24.4 sh -c 'while true; do echo "$(date) GET /health 200"; sleep 2; done'
docker run -d --name backup-cron alpine:3.24.4 sh -c 'echo backup failed: disk full; exit 1'
docker create --name migrate-once alpine:3.24.4 true
mkdir -p /srv/shop && cat > /srv/shop/compose.yaml <<'YAML'
services:
  api:
    image: alpine:3.24.4
    command: sh -c 'i=0; while true; do i=$$((i+1)); echo "INFO request $$i served in 12ms"; [ $$((i % 7)) = 0 ] && echo "WARN slow upstream 1840ms"; [ $$((i % 13)) = 0 ] && echo "ERROR upstream timeout after 3000ms"; sleep 1; done'
    environment:
      DB_HOST: db
      DB_PASSWORD: s3cret
    ports: ["8081:80"]
    volumes: ["shop-data:/data"]
  worker:
    image: alpine:3.24.4
    command: sleep 100000
  db:
    image: alpine:3.24.4
    command: sleep 100000
volumes:
  shop-data:
    external: true
YAML
cd /srv/shop && docker compose up -d
docker tag alpine:3.24.4 registry.example.com/shop/api:1.8.2
if [ "${SWARM:-}" = 1 ]; then
  docker swarm init --advertise-addr 127.0.0.1
  printf 's3cret' | docker secret create db-password -
  docker service create --detach --name node-exporter --mode global alpine:3.24.4 sleep 100000
  printf 'services:\n  web:\n    image: alpine:3.24.4\n    command: sleep 100000\n    deploy:\n      replicas: 2\n  api:\n    image: alpine:3.24.4\n    command: sleep 100000\n' > /tmp/stack.yaml
  docker stack deploy -c /tmp/stack.yaml portal
fi
DATA

host="${SERVERS#*=}"; host="${host%:*}"
mkdir -p "$OUT/cfg"
: > "$OUT/cfg/known_hosts"
cat > "$OUT/cfg/config.yaml" <<YAML
# Test connections (throw-away Docker network)
connections:
  - name: 生产 · app-01
    host: $host
    user: $SSH_USER
    password: $SSH_PASSWORD
    jump:
      host: ${JUMP_ADDR%:*}
      user: $JUMP_USER
      password: $JUMP_PASSWORD
  - name: 测试环境（直连）
    host: $host
    user: $SSH_USER
    key_file: /keys/id_ed25519
  - name: 本机
    type: local
  - name: 离线服务器
    host: 10.255.255.1
    user: deploy
YAML

if [ -n "$STEPS" ]; then cp "$STEPS" "$OUT/steps.sh"; else
cat > "$OUT/steps.sh" <<'STEPS'
for theme in light dark; do
  for lang in zh-CN zh-TW en; do
    launch "$theme" "$lang"
    x mousemove 120 104 click 1
    sleep 4
    shot "$theme-$lang" 2
    quit
  done
done
STEPS
fi

docker run --rm --network "$NET" -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -e DM_CONFIG=/out/cfg/config.yaml -e WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  -v "$OUT":/out -v "$BIN":/app/dm:ro -v "$ROOT/build/testkeys":/keys:ro dm-guitest:latest bash -c '
    Xvfb :99 -screen 0 1280x820x24 >/dev/null 2>&1 &
    export DISPLAY=:99; sleep 1
    APP=
    launch() {  # launch <theme> <lang>
      printf "{\"theme\":\"%s\",\"language\":\"%s\"}" "$1" "$2" > /out/cfg/settings.json
      /app/dm >>/out/app.log 2>&1 & APP=$!
      sleep 5
    }
    quit() { [ -n "$APP" ] && kill -9 $APP 2>/dev/null; wait $APP 2>/dev/null; APP=; }
    shot() { sleep "${2:-1.5}"; import -window root "/out/$1.png"; }
    x() { xdotool "$@"; }
    source /out/steps.sh
    [ -n "$APP" ] && quit
    true
  '
ls "$OUT"/*.png
