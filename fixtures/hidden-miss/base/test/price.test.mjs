import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice } from '../src/price.mjs';

const CASES = [[0, '$0.00'], [5, '$0.05'], [350, '$3.50'], [1999, '$19.99'], [100000, '$1000.00']];
for (const [cents, text] of CASES) test(`${cents} cents reads ${text}`, () => assert.equal(formatPrice(cents), text));
