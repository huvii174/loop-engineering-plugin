## Project root
{{ROOT}}
## Target criterion(s)
C1 — one line per product
Done when: adding a product that is in the cart already raises the quantity of its line and adds no second one, the total counts every piece, and `node --test` exits 0
Must not: no test deleted or weakened
## Intent
Raise the quantity of the line a product has when it is added again.
## Diff / files touched
- src/cart.mjs — `add` looks for the product's line first and raises its quantity; without one it adds a line
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 5 / ℹ fail 0`; without the change 2 of the 5 fail
## Sweep
none
## Unlock
none
## Recall accounting
none injected
