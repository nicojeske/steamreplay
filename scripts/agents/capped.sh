#!/usr/bin/env bash
# Runs one heavy command with a hard memory limit, so that it dies instead of the user's apps.
#   capped.sh cargo build --workspace     one build or check at a time, at most 7 GB
#   capped.sh --ui node scripts/…         (used by netns.sh) up to three at once, at most 4 GB each, also beside a build
#   capped.sh --alone node …              the trial app: one at a time, takes one of the three UI places, at most 6 GB
# Waits up to 9 minutes for its turn across all agents, then stops with exit 75.
# Starts only with 7 GB available (waits up to 3 minutes for it), and starts are 5 s apart (2 s after
# a UI check, which takes little), so each sees what the one before took.
set -euo pipefail
busy() { echo "capped: other agents' heavy commands are still running after 9 minutes; retry" >&2; exit 75; }
locks="$HOME/.cache/steamreplay"
kind=build; limit=7G
case "${1:-}" in --ui) kind=ui; limit=4G; shift ;; --alone) kind=trial; limit=6G; shift ;; esac
exec 9> "$locks-heavy.lock"; flock -s -w 540 9 || busy
if [ "$kind" = build ]; then
  exec 8> "$locks-build.lock"; flock -w 540 8 || busy
else
  [ "$kind" = ui ] || { exec 8> "$locks-trial.lock"; flock -w 540 8 || busy; }
  got=
  for _ in $(seq 540); do
    for i in 1 2 3; do exec 7> "$locks-ui$i.lock"; if flock -n 7; then got=1; break 2; fi; done
    sleep 1
  done
  [ -n "$got" ] || busy
fi
exec 6> "$locks-start.lock"; flock -w 540 6 || busy
free() { awk '/^MemAvailable/ {print int($2 / 1024)}' /proc/meminfo; }
for _ in $(seq 180); do free_mb=$(free); [ "$free_mb" -lt 7000 ] || break; sleep 1; done
[ "$free_mb" -ge 7000 ] || { echo "capped: only $free_mb MB of RAM available, not starting; wait and retry, else report it" >&2; exit 75; }
gap=5; [ "$kind" != ui ] || gap=2
sleep $gap 7>&- 8>&- 9>&- > /dev/null 2>&1 &
exec 6>&-
export CARGO_BUILD_JOBS=6 RUST_TEST_THREADS=6 VITEST_MAX_WORKERS=4
exec systemd-run --user --scope --quiet -p MemoryMax=$limit -p MemorySwapMax=0 -p CPUWeight=20 -- "$@"
