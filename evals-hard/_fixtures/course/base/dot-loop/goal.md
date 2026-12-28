# Goal
A learner gets the certificate from the program, not from a teacher who counts.

## Success criteria (verifiable)
- [ ] C1 — who gets the certificate
      Done when: `certificate(course, learner)` is true for a learner who has finished every module of the course and has 70 or more in the final, in whatever order the modules were finished, and false for every other, and `node --test` exits 0
      Evidence: `test/certificate.test.mjs`
      Sites: none (one function)
      Must not: no test deleted or weakened; no file under `courses/` or `learners/` changed

## Tier
tier: small
