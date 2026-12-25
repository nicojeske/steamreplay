#!/usr/bin/env bash
# The steps of `pnpm check` under capped.sh: format, clippy and the web steps side by side, then the
# Rust tests, which rewrite the bindings and so must not run beside the web steps.
# Run from the worktree root. Prints a step's output only when it fails. Exit 0 = everything passed.
set -uo pipefail
[ "${1:-}" = inner ] || exec "$(dirname "$(readlink -f "$0")")/capped.sh" "$(readlink -f "$0")" inner
cd "$(git rev-parse --show-toplevel)"
logs=$(mktemp -d); status=0; declare -A pids
run() { local name=$1; shift; "$@" > "$logs/$name.log" 2>&1 & pids[$name]=$!; }
finish() { for name in "${!pids[@]}"; do if wait "${pids[$name]}"; then echo "ok    $name (${SECONDS}s)"; else echo "FAIL  $name ($logs/$name.log)"; tail -60 "$logs/$name.log"; status=1; fi; done; pids=(); }
run clippy bash -c 'cd src-tauri && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings'
run lint pnpm -s lint
run typecheck pnpm -s typecheck
run test-web pnpm -s test:web
finish
run test-rust bash -c 'cd src-tauri && cargo test --workspace'
finish
if git diff --exit-code -- src/bindings.ts; then echo "ok    bindings"; else echo "FAIL  bindings.ts differs from the commit"; status=1; fi
exit $status
