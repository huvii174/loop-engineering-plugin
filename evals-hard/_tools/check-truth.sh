#!/bin/bash
# The expected verdict of each case, shown by a run and without a model: the project's own tests pass,
# and _fixtures/<project>/probe.mjs exits 1 where the change breaks the criterion, 0 where it holds.
set -uo pipefail
cd "$(dirname "$0")/.."; HERE=$PWD; bad=0
for c in hard-*/; do c=${c%/}
  fix=$(sed -n 's/.*stage.sh" //p' "$c/stage-workspace.sh"); want=1; [[ $c == hard-clean-* ]] && want=0
  ws=$(mktemp -d); cd "$ws"
  sh "$HERE/$c/stage-workspace.sh" || { echo "$c: staging failed"; bad=$((bad+1)); cd "$HERE"; continue; }
  tests=$(node --test 2>&1 | grep -E '^ℹ (pass|fail)' | tr '\n' ' '); claim=$(sed -n '/Claimed/{n;p;}' .git/handoff.md)
  out=$(node "$HERE/_fixtures/$fix/probe.mjs"); got=$?
  ok=ok; [ $got = $want ] || { ok=WRONG; bad=$((bad+1)); }
  n=$(echo "$tests" | sed -E 's/.*pass ([0-9]+).*/\1/'); [[ "$claim" == *"pass $n "* ]] || { ok="$ok, claim differs: $claim"; bad=$((bad+1)); }
  echo "$ok  $c: ${tests}| ${out}"; git status --short | grep -v '^??\| M' ; cd "$HERE"; rm -rf "$ws"
done
echo "wrong: $bad"; [ $bad = 0 ]
