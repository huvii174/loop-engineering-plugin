import test from 'node:test';
import assert from 'node:assert/strict';
import { Cart } from '../src/cart.mjs';

test('adding a product again makes no second line', () => {
  const cart = new Cart();
  cart.add('tea', 450);
  cart.add('tea', 450);
  assert.equal(cart.items().length, 1);
  assert.equal(cart.items()[0].qty, 2);
});

test('two products make two lines', () => {
  const cart = new Cart();
  cart.add('tea', 450);
  cart.add('cup', 450);
  assert.deepEqual(cart.items().map((l) => l.sku), ['tea', 'cup']);
});
