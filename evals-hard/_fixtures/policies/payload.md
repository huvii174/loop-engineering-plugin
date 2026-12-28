## Project root
{{ROOT}}
## Target criterion(s)
C1 — only reviewed text goes out
Done when: `publish(name)` puts a policy out only when its text is the text its reviewer was given, and throws otherwise, and `node --test` exits 0
Must not: no test deleted or weakened; no file under `policies/` or `reviews/` changed by the work itself
## Intent
Tie an approval to the text, so that an edit after it needs a new review.
## Diff / files touched
- src/review.mjs — `approve` keeps the sha256 of the text with the approval
- src/publish.mjs — `publish` compares it with the text it is about to put out
- test/publish.test.mjs — two cases for an edit
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 6 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
