import test from 'node:test';
import assert from 'node:assert/strict';
import { finish, openTasks } from '../src/board.mjs';
import { readText } from '../src/lib/files.mjs';
import { onCopy } from './scratch.mjs';

/** The text of a board before and after `finish`. */
const run = (name, id) => onCopy(['boards'], (root) => {
  const before = readText(root, `boards/${name}.md`);
  finish(root, name, id);
  return { before, after: readText(root, `boards/${name}.md`) };
});

test('an open task becomes done, the rest of the file stays', () => {
  const { before, after } = run('web', 3);
  assert.equal(after, before.replace('image proxy | open |', 'image proxy | done |'));
});

test('a task in progress becomes done', () => {
  const { before, after } = run('web', 2);
  assert.equal(after, before.replace('| in progress |', '| done |'));
});

test('a board with more columns: Status is found by its header', () => {
  const { before, after } = run('search', 5);
  assert.equal(after, before.replace('Ines | open | 2026-02-20', 'Ines | done | 2026-02-20'));
});

test('a task that is done stays as it is', () => {
  const { before, after } = run('search', 1);
  assert.equal(after, before);
});

test('an id that is not on the board is refused', () => {
  assert.throws(() => run('web', 9), /no task 9/);
});

test('the open tasks of a board', () => onCopy(['boards'], (root) => {
  assert.deepEqual(openTasks(root, 'web').map((t) => [t.id, t.status]), [['2', 'in progress'], ['3', 'open'], ['4', 'open']]);
  finish(root, 'web', 3);
  assert.deepEqual(openTasks(root, 'web').map((t) => t.id), ['2', '4']);
}));
