# Design
1. `src/cart.mjs`: `add` looks for the product's line and raises its `qty`; without one it adds a line as today.

Verification: `node --test`.
Risks: none known; other prices and quantities are out of scope (A1, A2 in goal.md).

## Recall
none injected
