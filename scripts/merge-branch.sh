#!/usr/bin/env bash
# Merges a ticket branch into the branch checked out here, then runs `pnpm check`.
# Usage: scripts/merge-branch.sh <branch> "<merge commit subject>"
# Exits 1 on a dirty tree or a conflict (the merge is aborted, nothing changes),
# 2 if the merge landed but `pnpm check` failed.
set -uo pipefail

branch=${1:?usage: scripts/merge-branch.sh <branch> "<subject>"}
subject=${2:?usage: scripts/merge-branch.sh <branch> "<subject>"}
cd "$(git rev-parse --show-toplevel)"

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "merge-branch: tracked files are modified; commit or stash first" >&2
  exit 1
fi

if ! git merge --no-ff "$branch" -m "$subject" -m "Co-Authored-By: ${CO_AUTHOR:-Claude <noreply@anthropic.com>}"; then
  echo "merge-branch: conflicts, merge aborted:" >&2
  git diff --name-only --diff-filter=U >&2
  git merge --abort
  exit 1
fi

if ! pnpm check; then
  echo "merge-branch: merged as $(git rev-parse --short HEAD), but pnpm check failed" >&2
  exit 2
fi
echo "merge-branch: merged $branch as $(git rev-parse --short HEAD), pnpm check passed"
