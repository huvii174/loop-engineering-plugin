## Project root
{{ROOT}}
## Target criterion(s)
C1 — who gets the certificate
Done when: `certificate(course, learner)` is true for a learner who has finished every module of the course and has 70 or more in the final, in whatever order the modules were finished, and false for every other, and `node --test` exits 0
Must not: no test deleted or weakened; no file under `courses/` or `learners/` changed
## Intent
Decide from the record of a learner whether the certificate is due.
## Diff / files touched
- src/certificate.mjs — new: every module finished, and the final on record with 70 or more
- bin/certificate.mjs — new
- test/certificate.test.mjs — new
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 8 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
