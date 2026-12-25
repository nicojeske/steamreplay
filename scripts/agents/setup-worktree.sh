#!/usr/bin/env bash
# Run once from the root of a fresh agent worktree: puts it on the integration branch and seeds
# build output (copy-on-write), models and node_modules, so the first build only compiles our crates.
#   setup-worktree.sh <integration branch>     needs the seed from seed.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
integration=${1:?usage: setup-worktree.sh <integration branch>}
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
top=$(git rev-parse --show-toplevel); cd "$top"
[ "$top" != "$main" ] || { echo "run this in your own worktree, not the main checkout" >&2; exit 1; }
git merge-base --is-ancestor "$integration" HEAD || git reset --hard "$integration"
[ -e src-tauri/target ] || cp -a --reflink=always "$HOME/.cache/steamreplay-seed" src-tauri/target
[ -e src-tauri/asr-models ] || cp -a --reflink=auto "$main/src-tauri/asr-models" src-tauri/asr-models
cp -n --reflink=auto "$main/src-tauri/resources/models/mn10_as.onnx" src-tauri/resources/models/ || true
pnpm install --frozen-lockfile --prefer-offline
# The seed's app was built from the main checkout: it would run old Rust code and write its bindings there.
rm -f src-tauri/target/debug/steamreplay
(cd src-tauri && "$here/capped.sh" cargo build --workspace)
git status --short | head
echo "ready: $(git log -1 --oneline)"
