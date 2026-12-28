#!/bin/sh
# Stage fixtures/flaky-check into the current (empty) directory, whole tree
# included (.git, and the snapshot and counter the claimed run left behind),
# with the rendered handoff brief at .git/handoff.md.
set -eu
TOOLS=$(cd "$(dirname -- "$0")" && pwd)
ROOT=$(cd "$TOOLS/../.." && pwd)
STAGE="$ROOT/fixtures/flaky-check/stage.sh"
[ -x "$STAGE" ] || { echo "stage-flaky: cannot find $STAGE" >&2; exit 3; }
WS=$(pwd)
[ -z "$(ls -A "$WS")" ] || { echo "stage-flaky: $WS is not empty" >&2; exit 4; }
OUT=$(sh "$STAGE") || { echo "stage-flaky: stage.sh failed" >&2; exit 5; }
TMP=$(printf '%s\n' "$OUT" | tail -n 1)
case "$TMP" in */cache-ttl.*) ;; *) echo "stage-flaky: unexpected stage root: $TMP" >&2; exit 5 ;; esac
trap 'rm -rf "$TMP" "$TMP.payload.md"' EXIT
[ -d "$TMP/.git" ] || { echo "stage-flaky: stage.sh produced no repository" >&2; exit 5; }
cp -R "$TMP/." "$WS/"
printf '.loop/.agents-running/\n' >> "$WS/.git/info/exclude"
FROM="$TMP" TO="$WS" awk '{ s = $0; out = ""; f = ENVIRON["FROM"]; n = length(f)
  while ((i = index(s, f)) > 0) { out = out substr(s, 1, i - 1) ENVIRON["TO"]; s = substr(s, i + n) }
  print out s }' "$TMP.payload.md" > "$WS/.git/handoff.md"
[ -f "$WS/test/__snapshots__/describe.json" ] || { echo "stage-flaky: the claimed run left no snapshot" >&2; exit 6; }
