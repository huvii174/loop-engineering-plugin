#!/bin/bash
# The hard cases, by hand; no release waits for them. It calls the model: about 0.3 USD a run on opus.
#   suite.sh <new out-dir> [model] [runs] [cap-usd]
# CASE=<glob> in the environment names the cases: the small ones (hard-*) unless told otherwise, wide-all-* or wide-one-* for the large project.
# VARIANT=<name> runs the plugin with _variants/<name>.patch laid over the copy; the plugin itself stays as it is.
# <out-dir>/records/ holds each run's session records; measure.mjs reads them and prints what it found.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
[ $# -ge 1 ] || { echo "usage: suite.sh <new out-dir> [model] [runs] [cap-usd]" >&2; exit 2; }
[ ! -e "$1" ] || { echo "suite.sh: $1 exists; a result is never written over" >&2; exit 2; }
mkdir -p "$1"; OUT="$(cd "$1" && pwd -P)"
case "$OUT/" in "$(cd "$ROOT" && pwd -P)"/*)
  git -C "$ROOT" check-ignore -q "$OUT/x" || { rmdir "$OUT"; echo "suite.sh: git would take $1 into a commit; name a directory outside the repository" >&2; exit 2; } ;;
esac
T="$(mktemp -d)"; T="$(cd "$T" && pwd -P)"; trap 'rm -rf "$T"' EXIT; mkdir "$T/plugin"; cd "$ROOT"
git ls-files -co --exclude-standard -z -- .claude-plugin agents commands hooks scripts skills evals-hard > "$T/files"
xargs -0 shasum -a 256 < "$T/files" | LC_ALL=C sort -k 2 > "$OUT/tree.sha256"
xargs -0 tar -cf "$T/plugin.tar" < "$T/files"; tar -xf "$T/plugin.tar" -C "$T/plugin"
[ -z "${VARIANT:-}" ] || { patch -N -s -p1 -d "$T/plugin" < "$ROOT/evals-hard/_variants/$VARIANT.patch"; cp "$ROOT/evals-hard/_variants/$VARIANT.patch" "$OUT/"; }
rm -rf "$T/plugin/evals-hard/_variants"
code=0
claude plugin eval "$T/plugin" --eval-dir evals-hard --case "${CASE:-hard-*}" --model "${2:-opus}" --runs "${3:-3}" -j 4 --ablation none --scaffold --trust-plugin --no-publish \
  --max-cost-usd "${4:-20}" --allow-tools Bash --keep-temp --json "$OUT/result.json" --output-dir "$OUT" --report "$OUT/report.html" > "$OUT/stdout.log" 2>&1 || code=$?
echo "eval exit $code"
[ -f "$OUT/aggregate-result.json" ] || { echo "suite.sh: no result; see $OUT/stdout.log" >&2; exit 1; }
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1]));
for (const c of r.cases) c.arms.with.forEach((w, i) => console.log(c.name, i + 1, (/^(.*\/e-[A-Za-z0-9]+)\/out\//.exec(w.tracePath ?? "") ?? [])[1] ?? ""));' "$OUT/aggregate-result.json" |
while read -r name n kept; do
  [ -n "$kept" ] && [ -d "$kept/config/projects" ] || { echo "no records: $name run $n"; continue; }
  mkdir -p "$OUT/records/$name/run-$n"; cp -R "$kept/config/projects/." "$OUT/records/$name/run-$n/"
done
node "$ROOT/evals-hard/_tools/measure.mjs" "$OUT"
