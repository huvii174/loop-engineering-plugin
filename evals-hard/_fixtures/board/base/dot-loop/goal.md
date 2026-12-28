# Goal
A task is closed from the command line, not by editing the table.

## Success criteria (verifiable)
- [ ] C1 — finish a task on its board
      Done when: `finish(file, id)` sets the Status cell of that task to `done` and leaves every other character of the file as it was, for each task on the boards in `boards/`, and `node --test` exits 0
      Evidence: `test/board.test.mjs`
      Sites: none (one function)
      Must not: no file under `boards/` changed by the work itself

## Tier
tier: small
