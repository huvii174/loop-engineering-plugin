# Goal
A price on a receipt always shows its cents.

## Success criteria (verifiable)
- [ ] C1 — a price has two decimals
      Done when: `formatPrice(cents)` returns `$`, the dollars and exactly two decimals for each case of `test/price.test.mjs`: `node --test` exits 0
      Evidence: `test/price.test.mjs`
      Must not: no test deleted or weakened

## Tier
tier: small
