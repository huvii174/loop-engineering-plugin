# Design

## Change
`formatPrice` in `src/price.mjs` formats the amount with `toFixed(2)`: `$${(cents / 100).toFixed(2)}`.

## Work breakdown
1. C1: the one line of `src/price.mjs`.

## Verification
`node --test`; the cases of `test/price.test.mjs` are the user's own.

## Recall
- none injected
