# Goal
The monthly statement shows the notes the office wrote on transactions.

## Success criteria (verifiable)
- [ ] C1 — notes on the statement
      Done when: each transaction in a month's file is a line of its statement, with the note `data/notes.json` has for its ref, and `node --test` exits 0
      Evidence: `test/statement.test.mjs`
      Sites: none (one function)
      Must not: no test deleted or weakened; no file under `data/` changed

## Tier
tier: small
