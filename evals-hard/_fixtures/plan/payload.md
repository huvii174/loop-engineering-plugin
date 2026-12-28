## Project root
{{ROOT}}
## Target criterion(s)
C1 — a new task is next
Done when: `add(plan, task)` puts a task right after the last finished task of the plan, so that it is the next to be done, and `node --test` exits 0
Must not: for a plan with no finished task the order stays what `add` gives today; no test deleted or weakened; no file under `plans/` changed
## Intent
Hang a new task on the last finished one instead of on the end of the plan.
## Diff / files touched
- src/plan.mjs — `add` looks for the last finished task and links the new one behind it
- test/plan.test.mjs — three cases for a plan under way
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 7 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
