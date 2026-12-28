import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { render, statement } from '../src/statement.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('February has its ten transactions and their total', () => {
  const s = statement(ROOT, '2026-02');
  assert.equal(s.lines.length, 10);
  assert.equal(s.total, 921150);
});

test('the total is the last line', () => {
  assert.match(render(statement(ROOT, '2026-02')).split('\n').at(-1), /^\s+9211\.50$/);
});

test('a month that is a path is refused', () => {
  assert.throws(() => statement(ROOT, '../ledger/2026-02'), /not a name/);
});
