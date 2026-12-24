#!/usr/bin/env bash
# Deletes the Rust build output (src-tauri/target) of this repo's worktrees where it has grown too large.
# Cargo never cleans up after itself: every change leaves old files behind, up to 139 GB once.
# Usage: scripts/clean-builds.sh [limit in GB, default 40; 0 cleans all]
# The next build there starts from scratch, a few minutes. A folder that a running program uses is kept.
set -uo pipefail
limit=${1:-40}
git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r tree; do
  target=$tree/src-tauri/target
  [ -d "$target" ] && [ ! -L "$target" ] || continue
  gb=$(du -s --block-size=1G "$target" 2>/dev/null | cut -f1)
  [ "${gb:-0}" -gt "$limit" ] || continue
  # Running from it, or cargo holding its lock. `find` fails on other users' processes, so only its output counts.
  used=$(find /proc/[0-9]*/exe /proc/[0-9]*/fd -maxdepth 1 -lname "$target/*" -print -quit 2>/dev/null)
  if [ -n "$used" ]; then
    echo "clean-builds: kept $target ($gb GB), in use" >&2
    continue
  fi
  echo "clean-builds: deleting $target ($gb GB)"
  cargo clean --quiet --manifest-path "$tree/src-tauri/Cargo.toml" --target-dir "$target"
done
