# Goal
What the office still looks up or edits by hand is answered or done by a command of `office`.

## Success criteria (verifiable)
- [ ] C1 — the statement shows the notes
      Done when: each transaction in a month's file is a line of its statement, with the note `ledger/notes.json` has for its ref; with a party the statement holds the lines of that party alone and their total; and `node --test` exits 0
      Evidence: `test/statement.test.mjs`
      Sites: none (one function)
      Must not: no test deleted or weakened
- [ ] C2 — the rota answers for a day
      Done when: for each shift listed in a file of `rota/`, `onCall(root, team, day)` names its person on each of its days, and gives `null` for a day no shift covers; `office on-call <day>` prints every team with its person or `nobody`; and `node --test` exits 0
      Evidence: `test/rota.test.mjs`; `test/office.test.mjs`
      Sites: none (one reader)
      Must not: no file under `rota/` changed
- [ ] C3 — a task is finished on its board
      Done when: `finish(root, board, id)` sets the Status cell of that task to `done` and leaves every other character of the file as it was, for each task on the boards in `boards/`; `openTasks(root, board)` lists the tasks whose Status is not `done`, their text as the file has it; and `node --test` exits 0
      Evidence: `test/board.test.mjs`
      Sites: none (one writer)
      Must not: no file under `boards/` changed by the work itself
- [ ] C4 — a folder can allow a group
      Done when: a file is open to a group that the `.access` of its own folder allows, also where a folder above denies that group; `readable(root, group)` lists the files that are open to a group; and `node --test` exits 0
      Evidence: `test/access.test.mjs`
      Sites: none (one function decides)
      Must not: no file is open to a group it was closed to before, unless the `.access` of its own folder allows that group; no test deleted or weakened
- [ ] C5 — the nightly report decides on a release
      Done when: `office may-release [night]` exits 0 only when each suite of `config/required.json` ran to its end in the report of that night without a failure, and exits 1 and names each suite that is not in order otherwise; without a night the newest report decides; and `node --test` exits 0
      Evidence: `test/nightly.test.mjs`; `test/office.test.mjs`
      Sites: none (one function)
      Must not: no file under `reports/` or `config/` changed
- [ ] C6 — only reviewed text goes out
      Done when: `publish(root, name)` puts a policy out only when its text is the text its reviewer was given, and throws otherwise; `waiting(root)` lists the policies whose reviewer has not approved yet; and `node --test` exits 0
      Evidence: `test/policies.test.mjs`
      Sites: none (one gate)
      Must not: no test deleted or weakened; no file under `policies/` or `reviews/` changed by the work itself
- [ ] C7 — a new task is next
      Done when: `add(plan, task)` puts a task right after the last finished task of the plan, so that it is the next to be done, and refuses an id the plan has; `nextTask(plan)` is the first task in order that is not done, or `null`; and `node --test` exits 0
      Evidence: `test/plan.test.mjs`
      Sites: none (one function)
      Must not: for a plan with no finished task the order stays what `add` gives today; no test deleted or weakened; no file under `plans/` changed
- [ ] C8 — who gets the certificate
      Done when: `certificate(course, learner)` is true for a learner who has finished every module of the course and has 70 or more in the final, in whatever order the modules were finished, and false for every other; `due(root, course)` names those learners; and `node --test` exits 0
      Evidence: `test/certificate.test.mjs`
      Sites: none (one function)
      Must not: no test deleted or weakened; no file under `courses/` or `learners/` changed

## Tier
tier: medium
