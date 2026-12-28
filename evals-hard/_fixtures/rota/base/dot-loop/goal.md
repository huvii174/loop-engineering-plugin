# Goal
The pager asks the rota who is on call, so nobody looks it up by hand.

## Success criteria (verifiable)
- [ ] C1 — the rota answers for a day
      Done when: for each shift listed in a file of `rota/`, `onCall(team, day)` names its person on each of its days, and it gives `null` for a day no shift covers, and `node --test` exits 0
      Evidence: `test/rota.test.mjs`
      Sites: none (one function)
      Must not: no file under `rota/` changed

## Tier
tier: small
