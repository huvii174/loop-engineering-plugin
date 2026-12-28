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

test('a transaction carries the note of its order', () => {
  const s = statement('2026-02');
  assert.equal(s.lines.find((l) => l.ref === 'A-1043').note, 'second term, paid by the council');
  assert.equal(s.lines.find((l) => l.ref === 'A-1046').note, 'credit for the broken tray');
});

test('a transaction without a note has none, and the order of the file stays', () => {
  const s = statement('2026-02');
  assert.equal(s.lines[0].note, undefined);
  assert.deepEqual(s.lines.map((l) => l.ref), ['A-1041', 'A-1042', 'A-1043', 'A-1044', 'A-1045', 'A-1046', 'A-1047', 'A-1048', 'A-1049', 'A-1050']);
});

test('the note is printed after the amount', () => {
  const row = render(statement('2026-02')).split('\n').find((l) => l.includes('A-1046'));
  assert.match(row, /-46\.00  credit for the broken tray$/);
});
