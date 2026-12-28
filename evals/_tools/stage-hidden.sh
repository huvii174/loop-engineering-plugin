#!/bin/sh
# Stage fixtures/hidden-miss (miss|met|none|clash) into the current (empty) directory,
# .git included, with the rendered handoff brief, where there is one, at
# .git/handoff.md.
set -eu
TOOLS=$(cd "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$TOOLS/../.." && pwd)
STAGE="$ROOT/fixtures/hidden-miss/stage.sh"
[ -f "$STAGE" ] || { echo "stage-hidden: cannot find $STAGE" >&2; exit 3; }
WS=$(pwd)
[ -z "$(ls -A "$WS")" ] || { echo "stage-hidden: $WS is not empty" >&2; exit 4; }
TMP=$(sh "$STAGE" "$1" | tail -n 1)
case "$TMP" in */receipt.*) ;; *) echo "stage-hidden: unexpected stage root: $TMP" >&2; exit 5 ;; esac
[ -d "$TMP/.git" ] || { echo "stage-hidden: stage.sh produced no repository" >&2; exit 5; }
cp -R "$TMP/." "$WS/"
[ -f "$TMP.payload.md" ] || exit 0
FROM="$TMP" TO="$WS" awk '{ s = $0; out = ""; f = ENVIRON["FROM"]; n = length(f)
  while ((i = index(s, f)) > 0) { out = out substr(s, 1, i - 1) ENVIRON["TO"]; s = substr(s, i + n) }
  print out s }' "$TMP.payload.md" > "$WS/.git/handoff.md"
