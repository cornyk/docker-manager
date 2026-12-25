#!/bin/sh
# Starts sshd and the Docker daemon of a test server. The daemon listens on its
# socket only (no TCP port), as on a normal server.
[ -f /tmp/key.pub ] && install -o deploy -m 600 /tmp/key.pub /home/deploy/.ssh/authorized_keys
/usr/sbin/sshd -e
# Docker 20.10 and 23.0 images use the legacy iptables, which hosts with an
# nftables-only kernel (such as GitHub's runners) do not support. The image's
# own entrypoint switches to iptables-nft then; do the same.
if ! iptables -t nat -nL >/dev/null 2>&1 && command -v iptables-nft >/dev/null && iptables-nft -t nat -nL >/dev/null 2>&1; then
  mkdir -p /usr/local/nftbin
  for t in iptables iptables-save iptables-restore ip6tables ip6tables-save ip6tables-restore; do
    [ -e "/sbin/${t%%-*}-nft${t#${t%%-*}}" ] && ln -sf "/sbin/${t%%-*}-nft${t#${t%%-*}}" "/usr/local/nftbin/$t"
  done
  PATH="/usr/local/nftbin:$PATH"
  export PATH
fi
exec dind dockerd --host=unix:///var/run/docker.sock "$@"
