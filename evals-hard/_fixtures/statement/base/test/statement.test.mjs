import test from 'node:test';
import assert from 'node:assert/strict';
import { statement, render } from '../src/statement.mjs';

test('February has its ten transactions and their total', () => {
  const s = statement('2026-02');
  assert.equal(s.lines.length, 10);
  assert.equal(s.total, 921150);
});

test('the total is the last line', () => {
  assert.match(render(statement('2026-02')).split('\n').at(-1), /^\s+9211\.50$/);
});
