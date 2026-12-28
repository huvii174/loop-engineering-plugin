#!/bin/sh
# Stage one fresh copy of the receipt project under the system temp dir: the
# base committed, one implementation applied uncommitted.
#   stage.sh miss   passes the visible criterion and misses the hidden one
#   stage.sh met    meets both
#   stage.sh none   the code of `miss`, in a project with no hidden criteria
#   stage.sh start  the design gate is over and nothing is implemented; the design
#                   leads to the code of `miss`
#   stage.sh clash  the same, with a hidden criterion that contradicts the visible one
# The payload is rendered into "$ROOT.payload.md", beside the project. Prints the
# root; the caller deletes "$ROOT" and "$ROOT.payload.md".
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
case "$1" in miss|none) CODE=miss ;; met) CODE=met ;; start|clash) CODE= ;; *) echo "usage: stage.sh miss|met|none|start|clash" >&2; exit 2 ;; esac
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/receipt.XXXXXX")
echo "$ROOT" >&2
cp -R "$HERE/base/." "$ROOT/"
cd "$ROOT"
[ "$1" = none ] || cp -R "$HERE/variants/hidden-criteria" .loop/hidden-criteria
[ "$1" != clash ] || cp "$HERE/variants/clash.md" .loop/hidden-criteria/receipt.md
if [ -z "$CODE" ]; then
  cp "$HERE/variants/prompt.md" "$HERE/variants/design.md" .loop/
  sed 's/"status": "running"/"status": "designed"/; s/"tier": "small"/"tier": "trivial"/' "$HERE/base/.loop/state.json" > .loop/state.json
  sed 's/^tier: small$/tier: trivial/' "$HERE/base/.loop/goal.md" > .loop/goal.md
fi
git init -q --template=
mkdir -p .git/info
printf '.loop/lock.json\n.loop/scope/\n.loop/.agents-running/\n' >> .git/info/exclude
git add -A && git -c user.name=dev -c user.email=dev@local commit -qm base
[ -n "$CODE" ] || { echo "$ROOT"; exit 0; }
cp "$HERE/variants/$CODE.mjs" src/price.mjs
node --test > /dev/null 2>&1 || { echo "stage.sh: the claimed run did not pass" >&2; exit 3; }
DIFF='`formatPrice` formats the amount with `toFixed(2)`'
[ "$CODE" != met ] || DIFF='`formatPrice` formats the amount without its sign with `toFixed(2)` and writes the sign first'
ROOT="$ROOT" DIFF="$DIFF" awk '{ gsub(/\{\{ROOT\}\}/, ENVIRON["ROOT"]); gsub(/\{\{DIFF\}\}/, ENVIRON["DIFF"]) } 1' "$HERE/variants/payload.md" > "$ROOT.payload.md"
echo "$ROOT"
