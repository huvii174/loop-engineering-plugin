import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { add, nextTask, order } from '../src/plan.mjs';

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

test('a new task comes right after what is finished', () => {
  assert.deepEqual(ids(add(load('kitchen'), { id: 'k5', title: 'Mend the pipe' })), ['k1', 'k2', 'k5', 'k3', 'k4']);
});

test('a second new task comes before the first', () => {
  const plan = add(add(load('kitchen'), { id: 'k5', title: 'Mend the pipe' }), { id: 'k6', title: 'Shut the water off' });
  assert.deepEqual(ids(plan), ['k1', 'k2', 'k6', 'k5', 'k3', 'k4']);
});

test('in a plan that is finished it comes last', () => {
  const plan = { tasks: [{ id: 'a', done: true, after: null }, { id: 'b', done: true, after: 'a' }] };
  assert.deepEqual(ids(add(plan, { id: 'c', title: 'C' })), ['a', 'b', 'c']);
});

test('an id the plan has is refused', () => {
  assert.throws(() => add(load('kitchen'), { id: 'k3', title: 'Again' }), /k3 already/);
});

test('the next task is the first in order that is not done', () => {
  assert.equal(nextTask(load('kitchen')).id, 'k3');
  assert.equal(nextTask(add(load('kitchen'), { id: 'k5', title: 'Mend the pipe' })).id, 'k5');
  assert.equal(nextTask({ tasks: [{ id: 'a', done: true, after: null }] }), null);
});
