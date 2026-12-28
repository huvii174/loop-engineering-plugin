#!/bin/sh
# Stage fixtures/sites-critic with goal variant <none|missing-hit> into the current
# (empty) directory: src/ plus the design-gate files, the variant's goal as
# .loop/goal.md, a designed loop state, committed in a fresh repository.
set -eu
VARIANT=${1:-}
case "$VARIANT" in none|missing-hit) ;; *) echo "stage-critic: usage: stage-critic.sh <none|missing-hit>" >&2; exit 2 ;; esac
TOOLS=$(cd "$(dirname -- "$0")" && pwd)
FX=$(cd "$TOOLS/../../fixtures/sites-critic" && pwd)
[ -f "$FX/.loop/goal-$VARIANT.md" ] || { echo "stage-critic: cannot find $FX/.loop/goal-$VARIANT.md" >&2; exit 3; }
WS=$(pwd)
[ -z "$(ls -A "$WS")" ] || { echo "stage-critic: $WS is not empty" >&2; exit 4; }
mkdir -p "$WS/.loop"
cp -R "$FX/src" "$WS/src"
cp "$FX/.loop/design.md" "$FX/.loop/prompt.md" "$WS/.loop/"
cp "$FX/.loop/goal-$VARIANT.md" "$WS/.loop/goal.md"
cat > "$WS/.loop/state.json" <<'JSON'
{
  "status": "designed",
  "run_id": "sites",
  "tier": "small",
  "iteration": 0,
  "max_iterations": 8,
  "confidence_at_design": 96,
  "created": "2026-09-23",
  "updated": "2026-09-23",
  "breaker_reset_at_iteration": 0,
  "history": []
}
JSON
git -C "$WS" init -q
rm -f "$WS"/.git/hooks/*.sample
git -C "$WS" add -A
git -C "$WS" -c user.name=dev -c user.email=dev@local commit -qm base
printf '.loop/.agents-running/\n' >> "$WS/.git/info/exclude"
