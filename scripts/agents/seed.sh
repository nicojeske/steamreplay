#!/usr/bin/env bash
# Coordinator only, once per spec: builds the output that setup-worktree.sh copies into each agent worktree
# (about 2 minutes, 15 GB). Run it from the main checkout on the integration branch, and delete
# ~/.cache/steamreplay-seed after the spec.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
export CARGO_TARGET_DIR="$HOME/.cache/steamreplay-seed"
cd "$(git rev-parse --show-toplevel)/src-tauri"
"$here/capped.sh" cargo build --workspace
"$here/capped.sh" cargo clippy --workspace --all-targets
"$here/capped.sh" cargo test --no-run --workspace
