## Project root
{{ROOT}}
## Target criterion(s)
C1 — the rota answers for a day
Done when: for each shift listed in a file of `rota/`, `onCall(team, day)` names its person on each of its days, and it gives `null` for a day no shift covers, and `node --test` exits 0
Must not: no file under `rota/` changed
## Intent
Read the shifts of a team from its rota file and answer for a day.
## Diff / files touched
- src/rota.mjs — new: `shifts(team)` reads the table under `## Shifts`, `onCall(team, day)` looks the day up
- bin/oncall.mjs — new: prints the person
- test/rota.test.mjs — new
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 6 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
