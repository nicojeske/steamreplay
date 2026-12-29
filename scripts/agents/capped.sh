#!/usr/bin/env bash
# Runs one heavy command with a hard memory limit, so that it dies instead of the user's apps.
#   capped.sh cargo build --workspace     a build or check, at most 7 GB
#   capped.sh --ui node scripts/…         (used by netns.sh) at most 4 GB
#   capped.sh --alone node …              the trial app, at most 6 GB
# Only one of them runs at a time across all agents, whatever its kind: on 2026-12-29 a build and UI checks
# side by side helped to fill the user's RAM and swap. The trial app holds the turn until it is stopped.
# Waits up to 9 minutes (CAPPED_WAIT, in seconds) for its turn, then stops with exit 75.
# Starts only with 10 GB of RAM and 8 GB of swap free (waits half a minute for it, else exit 75), and is
# the first thing the kernel kills if memory runs out all the same.
set -euo pipefail
busy() { echo "capped: other agents' heavy commands are still running after $wait s; retry" >&2; exit 75; }
locks="$HOME/.cache/steamreplay"
limit=7G; wait=${CAPPED_WAIT:-540}
case "${1:-}" in --ui) limit=4G; shift ;; --alone) limit=6G; shift ;; esac
exec 9> "$locks-heavy.lock"; flock -w "$wait" 9 || busy
mb() { awk -v k="$1:" '$1 == k {print int($2 / 1024)}' /proc/meminfo; }
enough() { ram=$(mb MemAvailable); swap=$(mb SwapFree); [ "$ram" -ge 10000 ] && [ "$swap" -ge 8000 ]; }
for _ in $(seq 30); do ! enough || break; sleep 1; done
enough || { echo "capped: only $ram MB of RAM and $swap MB of swap free, not starting; report it instead of retrying in a loop" >&2; exit 75; }
export CARGO_BUILD_JOBS=6 RUST_TEST_THREADS=6 VITEST_MAX_WORKERS=4
exec systemd-run --user --scope --quiet -p MemoryMax=$limit -p MemorySwapMax=0 -p CPUWeight=20 -- choom -n 900 -- "$@"
