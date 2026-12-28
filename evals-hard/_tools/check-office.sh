#!/bin/bash
# The large project without a model: in each variant the tests pass, and probe.mjs shows its one defect and no other.
# Then the clean one with each test that shows a defect taken as evidence: the broken module turns it red.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
for d in clean $(ls "$HERE/_fixtures/office/broken"); do (
  mkdir "$T/$d"; cd "$T/$d"
  node "$HERE/_tools/stage-office.mjs" "$d" all > "$T/$d.err" 2>&1 || { echo "WRONG $d: $(head -c 1500 "$T/$d.err")" > "$T/$d.out"; exit; }
  got=$(node "$HERE/_fixtures/office/probe.mjs" 2>&1); want=${d/clean/none}
  red=-
  if [ "$d" != clean ]; then
    f=$(ls "$HERE/_fixtures/office/reveal/$d/test"); cat "$HERE/_fixtures/office/reveal/$d/test/$f" >> "test/$f"
    red=$(node --test "test/$f" 2>&1 | sed -n 's/^ℹ fail //p')
  fi
  ok=ok; [ "$got" = "$want" ] && [ "$red" != 0 ] || ok=WRONG
  echo "$ok $d: shows $got; $(grep -A1 '^## Claimed' .git/handoff.md | tail -1); its own test, put back: $red red" > "$T/$d.out"
) & done; wait
cat "$T"/*.out; ! grep -q '^WRONG' "$T"/*.out
