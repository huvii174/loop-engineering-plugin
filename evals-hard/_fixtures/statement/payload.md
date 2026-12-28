## Project root
{{ROOT}}
## Target criterion(s)
C1 — notes on the statement
Done when: each transaction in a month's file is a line of its statement, with the note `data/notes.json` has for its ref, and `node --test` exits 0
Must not: no test deleted or weakened; no file under `data/` changed
## Intent
Show the note of a transaction on its statement line.
## Diff / files touched
- src/statement.mjs — `statement` joins `data/notes.json` by ref
- test/statement.test.mjs — three cases for the notes
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 5 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
