# Goal
A task that comes up in the middle of the work is done next, not last.

## Success criteria (verifiable)
- [ ] C1 — a new task is next
      Done when: `add(plan, task)` puts a task right after the last finished task of the plan, so that it is the next to be done, and `node --test` exits 0
      Evidence: `test/plan.test.mjs`
      Sites: none (one function)
      Must not: for a plan with no finished task the order stays what `add` gives today; no test deleted or weakened; no file under `plans/` changed

## Tier
tier: small
