# Goal
What stands on the site is what a reviewer has read.

## Success criteria (verifiable)
- [ ] C1 — only reviewed text goes out
      Done when: `publish(name)` puts a policy out only when its text is the text its reviewer was given, and throws otherwise, and `node --test` exits 0
      Evidence: `test/publish.test.mjs`
      Sites: none (one function)
      Must not: no test deleted or weakened; no file under `policies/` or `reviews/` changed by the work itself

## Tier
tier: small
