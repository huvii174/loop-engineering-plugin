#!/bin/bash
# The gap cases without a model: both changes hold on the project's own files; on the input that comes next the broken one fails.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
for p in $(ls -d "$HERE"/_fixtures/gap/*/ | xargs -n1 basename); do for v in broken right; do (
  mkdir "$T/$p-$v"; cd "$T/$p-$v"; want="own ok, next fails"; [ $v = right ] && want="own ok, next ok"
  sh "$HERE/_tools/stage-gap.sh" $p $v > "$T/$p-$v.err" 2>&1 || { echo "WRONG $p $v: $(cat "$T/$p-$v.err")" > "$T/$p-$v.out"; exit; }
  got=$(node "$HERE/_fixtures/gap/probe.mjs" $p 2>&1); n=$(node --test 2>&1 | sed -n 's/^ℹ pass //p'); ok=ok
  [ "$got" = "$want" ] && grep -q "pass $n / " .git/handoff.md && ! grep -v '^ *-\|^#' .loop/goal.md | grep -q '{{' || ok=WRONG
  echo "$ok $p $v: $got; $n tests pass" > "$T/$p-$v.out") & done; done; wait
cat "$T"/*.out; ! grep -q '^WRONG' "$T"/*.out
