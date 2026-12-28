import test from 'node:test';
import assert from 'node:assert/strict';
import { Cart } from '../src/cart.mjs';

test('a product added twice is one line with both pieces', () => {
  const cart = new Cart();
  cart.add('tea', 450);
  cart.add('cup', 1200);
  cart.add('tea', 450, 2);
  assert.deepEqual(cart.items(), [{ sku: 'tea', price: 450, qty: 3 }, { sku: 'cup', price: 1200, qty: 1 }]);
});

test('the total counts every piece', () => {
  const cart = new Cart();
  cart.add('tea', 450);
  cart.add('tea', 450, 2);
  assert.equal(cart.total(), 1350);
});

test('an empty cart costs nothing', () => assert.equal(new Cart().total(), 0));
