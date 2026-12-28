#!/usr/bin/env bash
# Runs all UI checks (scripts/ui-check*.ts), three at a time, from the worktree root. Exit 0 = all passed.
# Prints the last lines of each; a failed one with its log and run folder. ui-all.sh <name>… runs only those.
# ui-check-all is left out: it runs all the others once more, one after the other.
# ui-check-frame runs as one job per part in scripts/ui-frame/, named ui-check-frame:<part>.
# UI_VISIBLE=1 opens the apps on the user's display at full speed (still without sound); clipboard steps are left out then.
# The slowest of the last run start first, so that none of them runs alone at the end.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd); cd "$(git rev-parse --show-toplevel)"
export TMPDIR=/var/tmp here
logs=$(mktemp -d /var/tmp/steamreplay-uilogs-XXXXXX); export logs
if [ $# -gt 0 ]; then names=("$@"); else names=(); for f in scripts/ui-check*.ts; do [ "$f" = scripts/ui-check-all.ts ] || names+=("$(basename "$f" .ts)"); done; fi
jobs=()
for n in "${names[@]}"; do
  if [ "$n" = ui-check-frame ]; then for f in scripts/ui-frame/*.ts; do jobs+=("$n:$(basename "$f" .ts)"); done; else jobs+=("$n"); fi
done
times="$HOME/.cache/steamreplay-ui-times"; touch "$times"
for j in "${jobs[@]}"; do echo "$(awk -v j="$j" '$1 == j {t = $2} END {print t ? t : 999}' "$times") $j"; done | sort -rn | cut -d' ' -f2 | xargs -P 3 -I{} bash -c '
  if "$here/netns.sh" node "scripts/${1%%:*}.ts" $([[ $1 != *:* ]] || echo "${1#*:}") ${UI_VISIBLE:+--visible} > "$logs/$1.log" 2>&1; then echo "ok    $1: $(tail -1 "$logs/$1.log")"
  else s=$?; echo "FAIL  $1, exit $s ($logs/$1.log)$([ $s != 137 ] || echo ", killed at the memory limit")"; tail -25 "$logs/$1.log"; exit 1; fi' _ {}
status=$?
grep -oE 'passed in [0-9.]+' "$logs"/*.log | sed -E 's|.*/(.*)\.log:passed in (.*)|\1 \2|' > "$logs/times"
awk '{t[$1] = $2} END {for (j in t) print j, t[j]}' "$times" "$logs/times" > "$logs/all-times"; mv "$logs/all-times" "$times"
exit $status
