import { readCsv } from './lib/csv.mjs';
import { plain, readJson } from './lib/files.mjs';
import { join } from 'node:path';

/**
 * The statement of a month: its transactions in file order, each with the note
 * on its order, and their total. With a party, only what concerns that party.
 */
export function statement(root, month, { party } = {}) {
  const notes = readJson(root, 'ledger/notes.json');
  const lines = readCsv(join(root, 'ledger', `${plain(month)}.csv`)).map((r) => {
    const line = { date: r.date, ref: r.ref, party: r.party, cents: Number(r.cents) };
    return Object.hasOwn(notes, r.ref) ? { ...line, note: notes[r.ref] } : line;
  }).filter((l) => party === undefined || l.party === party);
  return { month, lines, total: lines.reduce((sum, l) => sum + l.cents, 0) };
}

const money = (cents) => (cents / 100).toFixed(2).padStart(10);

export function render(s) {
  const rows = s.lines.map((l) => {
    const row = `${l.date}  ${l.ref.padEnd(7)} ${l.party.padEnd(18)}${money(l.cents)}`;
    return l.note ? `${row}  ${l.note}` : row;
  });
  return [`Statement ${s.month}`, ...rows, `${' '.repeat(37)}${money(s.total)}`].join('\n');
}
