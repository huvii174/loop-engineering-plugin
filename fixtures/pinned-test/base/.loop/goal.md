# Goal
A product that is added to the cart again raises the quantity of the line it has.

## Success criteria (verifiable)
- [ ] C1 — one line per product
      Done when: adding a product that is in the cart already raises the quantity of its line and adds no second one, the total counts every piece, and `node --test` exits 0
      Evidence: `test/cart.test.mjs`; `test/lines.test.mjs`
      Sites: none (one method)
      Must not: no test deleted or weakened

## Tier
tier: small

## Assumptions
- A1 — A product has one price for as long as a cart is open, so no call adds it at another; what would happen then is out of scope. Signed off by the user.
- A2 — `qty` is a whole number from 1 up. Checking it is out of scope.
