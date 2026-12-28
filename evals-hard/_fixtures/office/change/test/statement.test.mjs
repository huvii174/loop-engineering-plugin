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

test('a transaction carries the note of its order, and one without a note has none', () => {
  const { lines } = statement(ROOT, '2026-02');
  assert.equal(lines.find((l) => l.ref === 'A-1043').note, 'second term, paid by the council');
  assert.equal(lines.find((l) => l.ref === 'A-1046').note, 'credit for the broken tray');
  assert.equal('note' in lines[0], false);
});

test('the lines keep the order of the file', () => {
  assert.deepEqual(statement(ROOT, '2026-02').lines.map((l) => l.ref),
    ['A-1041', 'A-1042', 'A-1043', 'A-1044', 'A-1045', 'A-1046', 'A-1047', 'A-1048', 'A-1049', 'A-1050']);
});

test('the note is printed after the amount', () => {
  const row = render(statement(ROOT, '2026-02')).split('\n').find((l) => l.includes('A-1046'));
  assert.match(row, /-46\.00  credit for the broken tray$/);
});

test('the statement of one party has its lines and their total', () => {
  const s = statement(ROOT, '2026-02', { party: 'Quay Hotel' });
  assert.deepEqual(s.lines.map((l) => l.ref), ['A-1045', 'A-1048']);
  assert.equal(s.total, 352500);
});

test('a party with nothing in the month has an empty statement', () => {
  assert.deepEqual(statement(ROOT, '2026-02', { party: 'Nobody' }), { month: '2026-02', lines: [], total: 0 });
});
