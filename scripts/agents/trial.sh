#!/usr/bin/env bash
# The kept-open trial app (scripts/ui-trial.ts) in its own network namespace. Run from the worktree root.
#   trial.sh start [--visible]   run this in the background; ready when `trial.sh run <<< 'log("hi")'` answers
#   trial.sh run  < steps.js     sends steps to this worktree's trial app
#   trial.sh stop                stops it and deletes its run folder (about 600 MB)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); cd "$(git rev-parse --show-toplevel)"
pidfile=node_modules/.trial.pid; log=node_modules/.trial.log
case ${1:?start, run or stop} in
  start) shift; export TMPDIR=/var/tmp CAPPED_ALONE=--alone; "$here/netns.sh" node scripts/ui-trial.ts "$@" > "$log" 2>&1 & echo $! > "$pidfile"; wait $!; tail -5 "$log" ;;
  run) nsenter --preserve-credentials --user --net -t "$(cat "$pidfile")" curl -sS --max-time 90 --data-binary @- http://127.0.0.1:4999/ ;;
  stop) kill -INT "$(cat "$pidfile")"; for _ in $(seq 50); do kill -0 "$(cat "$pidfile")" 2>/dev/null || break; sleep .1; done
        dir=$(grep -oE '/var/tmp/steamreplay-ui-[A-Za-z0-9]+' "$log" | head -1); [ -n "$dir" ] && rm -rf -- "$dir"; rm -f "$pidfile" ;;
esac
