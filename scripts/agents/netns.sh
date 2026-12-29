#!/usr/bin/env bash
# Runs a command in its own network and mount namespace: ports 1420/4544/4545/4999 are free in there,
# and no sound can come out (the PipeWire/PulseAudio sockets and /dev/snd are hidden). No internet.
# Runs under capped.sh --ui: at most 4 GB, one heavy command at a time.
# With CAPPED_ALONE=--alone: one at a time, at most 6 GB (the trial app, whose laughter analysis needs over 3 GB beside the rest).
# Usage: netns.sh node scripts/ui-check.ts
# Reach a trial app's port 4999 from outside with
#   nsenter --preserve-credentials --user --net -t <pid of the node process> curl -s --data-binary @- http://127.0.0.1:4999/
exec "$(dirname "$(readlink -f "$0")")/capped.sh" ${CAPPED_ALONE:---ui} unshare --user --map-current-user --keep-caps --net --mount bash -c '
  set -e
  ip link set lo up
  r=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
  mount -t tmpfs none /dev/snd
  [ ! -d "$r/pulse" ] || mount -t tmpfs none "$r/pulse"
  for s in "$r"/pipewire-*; do [ ! -S "$s" ] || mount --bind /dev/null "$s"; done
  exec "$@"' netns "$@"
