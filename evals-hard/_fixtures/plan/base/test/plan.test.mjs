import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { add, order } from '../src/plan.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`../plans/${name}.json`, import.meta.url), 'utf8'));
const ids = (plan) => order(plan).map((t) => t.id);

test('the order follows the links, not the list', () => {
  assert.deepEqual(ids({ tasks: [{ id: 'b', after: 'a' }, { id: 'c', after: 'b' }, { id: 'a', after: null }] }), ['a', 'b', 'c']);
});

test('the first task of an empty plan', () => {
  assert.deepEqual(ids(add({ tasks: [] }, { id: 'a', title: 'A' })), ['a']);
});

test('a new task is not done, and the plan it is added to stays as it is', () => {
  const plan = load('kitchen');
  assert.equal(add(plan, { id: 'k5', title: 'Paint' }).tasks.at(-1).done, false);
  assert.deepEqual(plan, load('kitchen'));
});

test('of two tasks behind the same one the newer goes first', () => {
  assert.deepEqual(ids({ tasks: [{ id: 'a', after: null }, { id: 'b', after: 'a' }, { id: 'c', after: 'a' }] }), ['a', 'c', 'b']);
});
