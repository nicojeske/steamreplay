#!/usr/bin/env bash
# Wayfinder helpers for GitHub issues. Every gh call is bounded by a timeout:
# `gh issue create --parent` has hung before, so children are created first and linked second.
#
#   scripts/wayfinder.sh child  <map> <type> <title> <bodyfile>   create a ticket, link it under the map; prints its number
#   scripts/wayfinder.sh block  <n> <blocker>                     mark <n> as blocked by <blocker>
#   scripts/wayfinder.sh insert <map> <anchor> <textfile>         insert text after the single line equal to <anchor>
#                                                                 (e.g. "## Decisions so far"), re-reading the body first
set -euo pipefail

REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
T=60

db_id() { timeout $T gh api "repos/$REPO/issues/$1" --jq .id; }

case "${1:-}" in
  child)
    [ $# -eq 5 ] || { echo "usage: child <map> <type> <title> <bodyfile>" >&2; exit 2; }
    url=$(timeout $T gh issue create --label "wayfinder:$3" --title "$4" --body-file "$5")
    n=${url##*/}
    timeout $T gh api --method POST "repos/$REPO/issues/$2/sub_issues" -F sub_issue_id="$(db_id "$n")" >/dev/null
    echo "$n"
    ;;
  block)
    [ $# -eq 3 ] || { echo "usage: block <n> <blocker>" >&2; exit 2; }
    timeout $T gh api --method POST "repos/$REPO/issues/$2/dependencies/blocked_by" -F issue_id="$(db_id "$3")" >/dev/null
    echo "#$2 blocked by #$3"
    ;;
  insert)
    [ $# -eq 4 ] || { echo "usage: insert <map> <anchor> <textfile>" >&2; exit 2; }
    tmp=$(mktemp)
    trap 'rm -f "$tmp"' EXIT
    timeout $T gh issue view "$2" --json body --jq .body >"$tmp"
    python3 - "$tmp" "$3" "$4" <<'EOF'
import sys
path, anchor, textfile = sys.argv[1:]
lines = open(path).read().split("\n")
hits = [i for i, l in enumerate(lines) if l.strip() == anchor]
if len(hits) != 1:
    sys.exit(f"anchor {anchor!r} matched {len(hits)} lines, expected 1")
i = hits[0] + 1
while i < len(lines) and (lines[i].strip() == "" or lines[i].lstrip().startswith("<!--")):
    i += 1  # skip blank lines and the section's HTML comment
text = open(textfile).read().rstrip("\n").split("\n")
lines[i:i] = text
open(path, "w").write("\n".join(lines))
EOF
    timeout $T gh issue edit "$2" --body-file "$tmp" >/dev/null
    echo "inserted into #$2 after '$3'"
    ;;
  *)
    sed -n '2,8p' "$0" >&2
    exit 2
    ;;
esac
