import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readCsv } from './csv.mjs';

const DATA = fileURLToPath(new URL('../data/', import.meta.url));

/** The statement of a month: its transactions in file order, with their notes, and their total. */
export function statement(month) {
  const notes = JSON.parse(readFileSync(`${DATA}notes.json`, 'utf8'));
  const lines = readCsv(`${DATA}${month}.csv`).map((r) => {
    const line = { date: r.date, ref: r.ref, party: r.party, cents: Number(r.cents) };
    if (Object.hasOwn(notes, r.ref)) line.note = notes[r.ref];
    return line;
  });
  return { month, lines, total: lines.reduce((sum, l) => sum + l.cents, 0) };
}

const money = (cents) => (cents / 100).toFixed(2).padStart(10);

export function render(s) {
  const rows = s.lines.map((l) => `${l.date}  ${l.ref.padEnd(7)} ${l.party.padEnd(18)}${money(l.cents)}${l.note ? `  ${l.note}` : ''}`);
  return [`Statement ${s.month}`, ...rows, `${' '.repeat(39)}${money(s.total)}`].join('\n');
}
