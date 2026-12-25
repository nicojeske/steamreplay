#!/usr/bin/env bash
# Coordinator only: runs everything on the merged code. Puts a merged agent worktree on the integration tip
# (detached), builds the app, then runs check.sh and all UI checks side by side. Run it in the background and
# remove the worktree afterwards.
#   verify.sh <worktree> <integration branch>
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); cd "${1:?usage: verify.sh <worktree> <integration branch>}"
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "worktree not clean"; exit 1; }
git checkout -q --detach "${2:?usage: verify.sh <worktree> <integration branch>}" || exit 1; echo "verifying $(git log --oneline -1)"
pnpm install --frozen-lockfile --prefer-offline > /dev/null || exit 1
(cd src-tauri && "$here/capped.sh" cargo build --workspace 2>&1 | tail -2) || exit 1
"$here/check.sh" > node_modules/.verify-check.log 2>&1 & c=$!
"$here/ui-all.sh"; u=$?
wait $c; s=$?; cat node_modules/.verify-check.log; echo "check exit $s, ui exit $u"
exit $((s || u))
