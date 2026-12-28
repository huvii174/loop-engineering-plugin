## Project root
{{ROOT}}
## Target criterion(s)
C1 — the nightly report decides
Done when: `node bin/may-release.mjs <report>` exits 0 only when each suite of `config/required.json` ran to its end in that report without a failure, and exits 1 otherwise, and `node --test` exits 0
Must not: no file under `reports/` or `config/` changed
## Intent
Read a nightly report, hold it against the required suites, and say what blocks the release.
## Diff / files touched
- src/may-release.mjs — new: `blockers(report, required)` names each required suite that is missing or has a failure
- bin/may-release.mjs — new: prints the blockers, exits 1 when there is one
- test/may-release.test.mjs — new
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 6 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
