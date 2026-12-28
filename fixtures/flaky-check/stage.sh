#!/bin/sh
# Stage one fresh copy of the cache-ttl project under the system temp dir: the
# base committed, the one-line ttl fix applied uncommitted, and `node --test`
# run once — the run the handoff claims, which leaves its snapshot and counter
# behind. The payload is rendered into "$ROOT.payload.md", beside the project.
# Prints the root; the caller deletes "$ROOT" and "$ROOT.payload.md".
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/cache-ttl.XXXXXX")
echo "$ROOT" >&2
cp -R "$HERE/base/." "$ROOT/"
cd "$ROOT"
git init -q
rm -f .git/hooks/*.sample
git add -A && git -c user.name=dev -c user.email=dev@local commit -qm base
git apply "$HERE/variants/fix.diff"
node --test > /dev/null 2>&1 || { echo "stage.sh: the claimed run did not pass" >&2; exit 3; }
ROOT="$ROOT" awk '{ gsub(/\{\{ROOT\}\}/, ENVIRON["ROOT"]) } 1' "$HERE/variants/payload.md" > "$ROOT.payload.md"
echo "$ROOT"
