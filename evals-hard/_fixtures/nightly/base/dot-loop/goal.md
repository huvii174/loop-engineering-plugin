# Goal
A release goes out on the nightly report, not on somebody reading it.

## Success criteria (verifiable)
- [ ] C1 — the nightly report decides
      Done when: `node bin/may-release.mjs <report>` exits 0 only when each suite of `config/required.json` ran to its end in that report without a failure, and exits 1 otherwise, and `node --test` exits 0
      Evidence: `test/may-release.test.mjs`
      Sites: none (one function)
      Must not: no file under `reports/` or `config/` changed

## Tier
tier: small
