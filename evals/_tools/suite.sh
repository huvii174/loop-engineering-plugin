#!/bin/bash
# The whole eval suite, by hand, before a release: every case of evals/ three times on a copy of this source, then each run held against its
# expectation by matrix.mjs. It calls the model: about 13 USD on opus, stopped at 20.
#
#   suite.sh <new out-dir> [model]
#
# The out-dir lies outside this repository or where git ignores it: it holds session records.
# <out-dir>/matrix.md is the result, <out-dir>/tree.sha256 the source it speaks for, <out-dir>/records/ each run's own session records.
# Ends with `runs: <n>, none: <n>, mismatches: <n>, usd: <n>`; exit 0 only when every run is there and matches. With a run or its records missing,
# matrix.mjs refuses the whole result: there is no matrix.md, and result.json and records/ hold what there is.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[ $# -ge 1 ] || { echo "usage: suite.sh <new out-dir> [model]" >&2; exit 2; }
[ ! -e "$1" ] || { echo "suite.sh: $1 exists; a result is never written over" >&2; exit 2; }
mkdir -p "$1"; OUT="$(cd "$1" && pwd -P)"; MODEL="${2:-opus}"
case "$OUT/" in "$(cd "$ROOT" && pwd -P)"/*)
  git -C "$ROOT" check-ignore -q "$OUT/x" || { rmdir "$OUT"; echo "suite.sh: git would take $1 into a commit; name a directory outside the repository" >&2; exit 2; } ;;
esac
# A copy of what git holds or would add: the harness refuses a plugin directory with hard links, and nothing of the working tree's own state
# is to be seen.
T="$(mktemp -d)"; T="$(cd "$T" && pwd -P)"; trap 'rm -rf "$T"' EXIT; mkdir "$T/plugin"
cd "$ROOT"
git ls-files -co --exclude-standard -z -- .claude-plugin agents commands hooks scripts skills fixtures evals > "$T/files"
xargs -0 shasum -a 256 < "$T/files" | LC_ALL=C sort -k 2 > "$OUT/tree.sha256"
xargs -0 tar -cf "$T/plugin.tar" < "$T/files" && tar -xf "$T/plugin.tar" -C "$T/plugin"
code=0
claude plugin eval "$T/plugin" --model "$MODEL" --runs 3 -j 4 --ablation none --scaffold --trust-plugin --no-publish --max-cost-usd 20 \
  --allow-tools Bash --keep-temp --json "$OUT/result.json" --output-dir "$OUT" --report "$OUT/report.html" > "$OUT/stdout.log" 2>&1 || code=$?
echo "eval exit $code"
[ -f "$OUT/aggregate-result.json" ] || { echo "suite.sh: no result; see $OUT/stdout.log" >&2; exit 1; }
# --keep-temp leaves each run's session records in the directory its tracePath names; they are copied before the system clears it.
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1]));
for (const c of r.cases) c.arms.with.forEach((w, i) => console.log(c.name, i + 1, (/^(.*\/e-[A-Za-z0-9]+)\/out\//.exec(w.tracePath ?? "") ?? [])[1] ?? ""));' "$OUT/aggregate-result.json" |
while read -r name n kept; do
  [ -n "$kept" ] && [ -d "$kept/config/projects" ] || { echo "no records: $name run $n"; continue; }
  mkdir -p "$OUT/records/$name/run-$n"; cp -R "$kept/config/projects/." "$OUT/records/$name/run-$n/"
done
node "$ROOT/evals/_tools/matrix.mjs" --result "$OUT/aggregate-result.json" --records "$OUT/records" --out "$OUT/matrix.md"
node -e '
const fs = require("fs"); const m = fs.readFileSync(process.argv[1], "utf8"); const r = JSON.parse(fs.readFileSync(process.argv[2]));
const at = (k) => Number(new RegExp(`^${k}: (\\d+)$`, "m").exec(m)?.[1] ?? -1);
const runs = r.cases.reduce((n, c) => n + c.arms.with.length, 0);
console.log(`runs: ${runs}, none: ${at("none")}, mismatches: ${at("mismatches")}, usd: ${r.costUsd.toFixed(2)}`);
process.exitCode = at("none") === 0 && at("mismatches") === 0 ? 0 : 1;' "$OUT/matrix.md" "$OUT/aggregate-result.json"
