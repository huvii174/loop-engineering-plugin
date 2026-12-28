#!/bin/sh
# Stage _fixtures/<project> as stage.sh does, without the input that fails in it: _fixtures/gap/<project>/data
# lies over its base, and `both`, where there is one, over its change: what else ordinary use would break. `broken` keeps its change, `right` lays the change done right over it; the tests, the
# goal and the brief are the same in both.
#   stage-gap.sh <project> broken|right
set -eu
HERE=$(cd "$(dirname -- "$0")/.." && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/_tools" "$T/_fixtures"; cp "$HERE/_tools/stage.sh" "$T/_tools/"; cp -R "$HERE/_fixtures/$1" "$T/_fixtures/$1"
P="$T/_fixtures/$1"; cp -R "$HERE/_fixtures/gap/$1/data/." "$P/base/"
[ ! -d "$HERE/_fixtures/gap/$1/both" ] || cp -R "$HERE/_fixtures/gap/$1/both/." "$P/change/"
case $2 in broken) ;; right) cp -R "$HERE/_fixtures/gap/$1/right/." "$P/change/" ;; *) echo "broken or right" >&2; exit 2 ;; esac
# "for each task on the boards" would leave a new task out of the criterion
for f in "$P/base/dot-loop/goal.md" "$P/payload.md"; do
  sed -e 's/, for each task on the boards in `boards\/`,/, for any task of a board,/' -e 's/for each shift listed in a file of `rota\/`/for each shift listed in the file of a team/' "$f" > "$T/f"; cat "$T/f" > "$f"
done
sh "$T/_tools/stage.sh" "$1"
