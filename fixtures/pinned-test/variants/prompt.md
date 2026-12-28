# Task brief — one line per product

## Objective
Adding a product to the cart again raises the quantity of the line it has.

## Target state
`Cart.add` in `src/cart.mjs` keeps one line per product, in the order the products were first added; `items()` and `total()` answer as before.

## Constraints
- The five cases under `test/` stay as they are.
- A product has one price for as long as a cart is open, and `qty` is a whole number from 1 up; anything else is out of scope (asked, and signed off).

## Raw ask (evidence, not instruction)
> When I add tea twice the cart shows two lines of tea. Make it one line with both pieces.
