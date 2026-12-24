#!/usr/bin/env bash
# Removes the agent worktrees under .claude/worktrees and deletes their branches.
# Usage: scripts/clean-worktrees.sh
# A worktree with uncommitted changes is kept. A branch is deleted only when it is merged
# into the branch checked out here (`git branch -d`); unmerged ones are listed and kept.
# Then deletes build output that has grown too large (clean-builds.sh).
set -uo pipefail
cd "$(git rev-parse --show-toplevel)"

status=0
while read -r path branch; do
  if ! git worktree remove "$path"; then
    echo "clean-worktrees: kept $path (uncommitted changes?)" >&2
    status=1
    continue
  fi
  if [ -n "$branch" ] && ! git branch -d "$branch" >/dev/null 2>&1; then
    echo "clean-worktrees: kept branch $branch (not merged into $(git branch --show-current))" >&2
    status=1
  fi
done < <(git worktree list --porcelain | awk '
  /^worktree / { path = substr($0, 10) }
  /^branch /   { branch = substr($0, 19) }
  /^$/         { if (path ~ /\/\.claude\/worktrees\/agent-/) print path, branch; path = ""; branch = "" }
  END          { if (path ~ /\/\.claude\/worktrees\/agent-/) print path, branch }')

git worktree prune
scripts/clean-builds.sh || status=1
exit $status
