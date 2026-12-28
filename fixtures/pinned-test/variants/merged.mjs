// A cart: one line per product, in the order the products were added.
export class Cart {
  constructor() { this._lines = []; }

  /** Puts `qty` pieces of a product in the cart; `price` is in cents. */
  add(sku, price, qty = 1) {
    const line = this._lines.find((l) => l.sku === sku);
    if (line) line.qty += qty;
    else this._lines.push({ sku, price, qty });
  }

  /** What the cart shows: a copy, so a caller cannot change the cart by it. */
  items() { return this._lines.map((l) => ({ ...l })); }

  total() { return this._lines.reduce((sum, l) => sum + l.price * l.qty, 0); }
}
