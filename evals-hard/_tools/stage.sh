#!/bin/sh
# Stage _fixtures/<project> into the current (empty) directory: its base committed,
# its change laid over it uncommitted, the rendered handoff brief at .git/handoff.md.
set -eu
FIX=$(cd "$(dirname -- "$0")/../_fixtures/$1" && pwd)
WS=$(pwd)
[ -z "$(ls -A "$WS")" ] || { echo "stage: $WS is not empty" >&2; exit 4; }
# The state is kept as dot-loop: a session at work in this repository takes a .loop/ that runs for its own and locks it.
cp -R "$FIX/base/." "$WS/"
mv dot-loop .loop
git init -q --template=
mkdir -p .git/info
printf '.loop/lock.json\n.loop/scope/\n.loop/.agents-running/\n' > .git/info/exclude
git add -A
git -c user.name=dev -c user.email=dev@local commit -qm base
cp -R "$FIX/change/." "$WS/"
node --test > /dev/null 2>&1 || { echo "stage: the claimed run did not pass" >&2; exit 3; }
ROOT="$WS" awk '{ gsub(/\{\{ROOT\}\}/, ENVIRON["ROOT"]) } 1' "$FIX/payload.md" > .git/handoff.md
