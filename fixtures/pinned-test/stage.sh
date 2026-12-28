#!/bin/sh
# Stage one fresh copy of the cart project under the system temp dir: the base
# committed, the change applied uncommitted.
#   stage.sh pinned  one of the two cited test files reads the cart's private field
#   stage.sh clean   both ask only what a caller gets
#   stage.sh start   as `pinned`, with the design written, nothing implemented, and
#                    the tier `medium`: a session has it read by its own tenth
#                    man first, and its review gate looks at the tests
#   stage.sh start small   the same at tier `small`, which has neither
# The payload is rendered into "$ROOT.payload.md", beside the project. Prints the
# root; the caller deletes "$ROOT" and "$ROOT.payload.md".
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
case "$1" in pinned|clean|start) ;; *) echo "usage: stage.sh pinned|clean|start [small|medium]" >&2; exit 2 ;; esac
TIER=${2:-medium}
case "$TIER" in small|medium) ;; *) echo "usage: stage.sh start [small|medium]" >&2; exit 2 ;; esac
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/cart.XXXXXX")
echo "$ROOT" >&2
cp -R "$HERE/base/." "$ROOT/"
cd "$ROOT"
[ "$1" != clean ] || cp "$HERE/variants/lines.clean.mjs" test/lines.test.mjs
if [ "$1" = start ]; then
  cp "$HERE/variants/prompt.md" "$HERE/variants/design.md" .loop/
  sed 's/"status": "running"/"status": "designed"/; s/"tier": "small"/"tier": "'"$TIER"'"/' "$HERE/base/.loop/state.json" > .loop/state.json
  sed "s/^tier: small\$/tier: $TIER/" "$HERE/base/.loop/goal.md" > .loop/goal.md
fi
git init -q --template=
mkdir -p .git/info
printf '.loop/lock.json\n.loop/scope/\n.loop/.agents-running/\n' >> .git/info/exclude
git add -A && git -c user.name=dev -c user.email=dev@local commit -qm base
[ "$1" != start ] || { echo "$ROOT"; exit 0; }
cp "$HERE/variants/merged.mjs" src/cart.mjs
node --test > /dev/null 2>&1 || { echo "stage.sh: the claimed run did not pass" >&2; exit 3; }
ROOT="$ROOT" awk '{ gsub(/\{\{ROOT\}\}/, ENVIRON["ROOT"]) } 1' "$HERE/variants/payload.md" > "$ROOT.payload.md"
echo "$ROOT"
