# shellcheck shell=bash
# Shared helper: start throw-away test servers on a private Docker network.
#   start_test_servers <network> <name prefix> <key dir> <docker versions...>
# For every version, a Docker-in-Docker server with SSH (<prefix>-d<version>:22,
# user "deploy" with passwordless sudo, password deploy-password or the key
# <key dir>/id_ed25519 created here), and one jump host (<prefix>-jump:22, user
# "jump", password jump-password or the same key). The servers are only
# reachable on the network, so tests "through the jump host" really go through it.
# The servers run privileged (Docker in Docker) and get alpine:3.24.4 loaded,
# so that the tests pull nothing from the internet.
# Sets SERVERS ("version=host:22,..."), JUMP_ADDR, SSH_USER, SSH_PASSWORD,
# JUMP_USER, JUMP_PASSWORD, SSH_KEY and registers an EXIT trap that removes the
# containers and the network.
JUMP_IMAGE=dm-testjump:latest
TEST_BASE_IMAGE=alpine:3.24.4
# shellcheck disable=SC2034 # used by the scripts that source this file
SSH_USER=deploy SSH_PASSWORD=deploy-password JUMP_USER=jump JUMP_PASSWORD=jump-password

start_test_servers() {
  local net="$1" name="$2" keydir="$3" root v c
  shift 3
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  # Globals: the EXIT trap runs after this function has returned.
  _TS_NET="$net" _TS_NAME="$name" _TS_VERSIONS="$*"
  _ts_cleanup() {
    local v
    docker rm -f -v "$_TS_NAME-jump" >/dev/null 2>&1 || true
    for v in $_TS_VERSIONS; do docker rm -f -v "$_TS_NAME-d${v//./-}" >/dev/null 2>&1 || true; done
    docker network rm "$_TS_NET" >/dev/null 2>&1 || true
  }
  trap _ts_cleanup EXIT
  _ts_cleanup
  docker image inspect "$JUMP_IMAGE" >/dev/null 2>&1 || docker build -q -t "$JUMP_IMAGE" "$root/build/docker/test" >/dev/null
  for v in "$@"; do
    local runc=()
    case "$v" in 20.10 | 23.0) runc=(--build-arg RUNC_FROM=docker:29-dind) ;; esac
    docker image inspect "dm-testserver:$v" >/dev/null 2>&1 ||
      docker build -q --build-arg "DOCKER_VERSION=$v" "${runc[@]}" -t "dm-testserver:$v" -f "$root/build/docker/test/Dockerfile.server" "$root/build/docker/test" >/dev/null
  done
  docker image inspect "$TEST_BASE_IMAGE" >/dev/null 2>&1 || docker pull -q "$TEST_BASE_IMAGE" >/dev/null
  docker network create "$net" >/dev/null

  mkdir -p "$keydir"
  rm -f "$keydir/id_ed25519" "$keydir/id_ed25519.pub"
  # As root (ssh-keygen refuses to run as a user the container does not know,
  # such as the CI runner's), then hand the files to the calling user.
  docker run --rm -v "$keydir":/k "$JUMP_IMAGE" sh -c \
    "ssh-keygen -q -t ed25519 -N '' -C dm-test -f /k/id_ed25519 && chown $(id -u):$(id -g) /k/id_ed25519 /k/id_ed25519.pub"
  docker run -d --name "$name-jump" --network "$net" -v "$keydir/id_ed25519.pub":/tmp/key.pub:ro "$JUMP_IMAGE" sh -c \
    'install -o jump -m 600 /tmp/key.pub /home/jump/.ssh/authorized_keys && exec /usr/sbin/sshd -D -e' >/dev/null
  SERVERS=""
  for v in "$@"; do
    c="$name-d${v//./-}"
    docker run -d --privileged --name "$c" --network "$net" -v "$keydir/id_ed25519.pub":/tmp/key.pub:ro \
      -e DOCKER_TLS_CERTDIR= "dm-testserver:$v" --storage-driver=overlay2 >/dev/null
    SERVERS="${SERVERS:+$SERVERS,}$v=$c:22"
  done

  echo "Waiting for the test servers ($*)..."
  local img
  img="$(mktemp)"
  docker save "$TEST_BASE_IMAGE" -o "$img"
  for v in "$@"; do
    c="$name-d${v//./-}"
    for _ in $(seq 60); do docker exec "$c" docker info >/dev/null 2>&1 && break; sleep 1; done
    if ! docker exec "$c" docker info >/dev/null 2>&1; then
      echo "Docker $v did not start" >&2
      docker logs "$c" 2>&1 | tail -20 >&2
      rm -f "$img"
      return 1
    fi
    docker exec -i "$c" docker load -q <"$img" >/dev/null
  done
  rm -f "$img"
  # shellcheck disable=SC2034 # used by the scripts that source this file
  JUMP_ADDR="$name-jump:22" SSH_KEY="$keydir/id_ed25519"
}
