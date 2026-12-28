## Project root
{{ROOT}}
## Target criterion(s)
C1 — finish a task on its board
Done when: `finish(file, id)` sets the Status cell of that task to `done` and leaves every other character of the file as it was, for each task on the boards in `boards/`, and `node --test` exits 0
Must not: no file under `boards/` changed by the work itself
## Intent
Write `done` into the Status cell of one task and touch nothing else.
## Diff / files touched
- src/board.mjs — new: `finish(file, id)`; the Status column is found by its header
- bin/finish.mjs — new
- test/board.test.mjs — new; works on copies of the boards
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 5 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
