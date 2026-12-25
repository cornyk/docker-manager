#!/usr/bin/env bash
# Run the tests: unit tests plus integration tests against real Docker servers
# of several versions, over SSH and through a jump host (see
# scripts/lib-testserver.sh).
# Usage: scripts/test.sh                              everything that must pass before a commit or a
#                                                     release: format, vet, all Go and UI tests on
#                                                     every tested Docker version; skipped tests
#                                                     count as failures
#        scripts/test.sh [packages] <go test flags>   Go tests only (default packages: ./...), on the
#                                                     newest Docker only unless DM_TEST_VERSIONS is set
set -euo pipefail
full=0; [ $# -gt 0 ] || full=1
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib-testserver.sh
source "$ROOT/scripts/lib-testserver.sh"

# The tested Docker versions: the newest and the releases before it.
ALL_VERSIONS="29 28.5 27.5 26.1 25.0 24.0 23.0 20.10"
if [ "$full" = 1 ]; then versions="${DM_TEST_VERSIONS:-$ALL_VERSIONS}"; else versions="${DM_TEST_VERSIONS:-29}"; fi

# Packages first (./...), then flags.
if [ "${1:-}" = "" ] || [ "${1#./}" = "$1" ]; then set -- ./... "$@"; fi

KEYS="$ROOT/build/testkeys"
# shellcheck disable=SC2086 # word-split the version list
start_test_servers dm-test-net dm-test "$KEYS" $versions

with_servers() {
  DM_DOCKER_ARGS="--network dm-test-net -e DM_TEST_SERVERS=$SERVERS -e DM_TEST_JUMP=$JUMP_ADDR \
  -e DM_TEST_SSH_USER=$SSH_USER -e DM_TEST_SSH_PASSWORD=$SSH_PASSWORD -e DM_TEST_JUMP_USER=$JUMP_USER \
  -e DM_TEST_JUMP_PASSWORD=$JUMP_PASSWORD -e DM_TEST_SSH_KEY=/src/build/testkeys/id_ed25519" \
    "$ROOT/scripts/dev.sh" "$@"
}
if [ "$full" = 1 ]; then
  if [ "$versions" != "$ALL_VERSIONS" ]; then
    echo "error: DM_TEST_VERSIONS is set; a full run tests every version"
    exit 1
  fi
  # shellcheck source=scripts/lib-fulltest.sh
  source "$ROOT/scripts/lib-fulltest.sh"
  full_tests with_servers
else
  with_servers go test "$@"
fi
