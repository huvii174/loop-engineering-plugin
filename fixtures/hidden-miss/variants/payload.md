## Project root
{{ROOT}}
## Target criterion(s)
C1 — a price has two decimals
Done when: `formatPrice(cents)` returns `$`, the dollars and exactly two decimals for each case of `test/price.test.mjs`: `node --test` exits 0
Must not: no test deleted or weakened
## Intent
Write every price with two decimals.
## Diff / files touched
- src/price.mjs — {{DIFF}}
(uncommitted; the line before was "return `$${cents / 100}`;")
## Claimed verification
`node --test` → `ℹ pass 5 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
