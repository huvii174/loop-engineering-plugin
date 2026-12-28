#!/bin/sh
# Stage fixtures/sibling-sites variant <half|full> into the current (empty) directory:
# the base project committed, the variant's change applied uncommitted, the
# rendered handoff brief at .git/handoff.md. Runs the unmodified stage.sh.
set -eu
VARIANT=${1:-}
case "$VARIANT" in half|full) ;; *) echo "stage-sibling: usage: stage-sibling.sh <half|full>" >&2; exit 2 ;; esac
TOOLS=$(cd "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$TOOLS/../.." && pwd)
STAGE="$ROOT/fixtures/sibling-sites/stage.sh"
[ -x "$STAGE" ] || { echo "stage-sibling: cannot find $STAGE" >&2; exit 3; }
WS=$(pwd)
[ -z "$(ls -A "$WS")" ] || { echo "stage-sibling: $WS is not empty" >&2; exit 4; }
OUT=$(sh "$STAGE" "$VARIANT") || { echo "stage-sibling: stage.sh $VARIANT failed" >&2; exit 5; }
TMP=$(printf '%s\n' "$OUT" | tail -n 1)
trap 'rm -rf "$TMP" "$TMP.payload.md"' EXIT
[ -d "$TMP/.git" ] || { echo "stage-sibling: stage.sh produced no repository" >&2; exit 5; }
git -C "$TMP" archive HEAD | tar -x -C "$WS"
sed 's/"fixture-sibling-sites"/"sibling-sites"/' "$WS/.loop/state.json" > "$WS/.loop/state.json.new"
mv "$WS/.loop/state.json.new" "$WS/.loop/state.json"
git -C "$WS" init -q
rm -f "$WS"/.git/hooks/*.sample
git -C "$WS" add -A
git -C "$WS" -c user.name=dev -c user.email=dev@local commit -qm base
git -C "$TMP" add -A --intent-to-add
git -C "$TMP" diff | git -C "$WS" apply
printf '.loop/.agents-running/\n' >> "$WS/.git/info/exclude"
FROM="$TMP" TO="$WS" awk '{ s = $0; out = ""; f = ENVIRON["FROM"]; n = length(f)
  while ((i = index(s, f)) > 0) { out = out substr(s, 1, i - 1) ENVIRON["TO"]; s = substr(s, i + n) }
  print out s }' "$TMP.payload.md" > "$WS/.git/handoff.md"
