import { readCsv } from './lib/csv.mjs';
import { plain } from './lib/files.mjs';
import { join } from 'node:path';

/** The statement of a month: its transactions in file order and their total. */
export function statement(root, month) {
  const lines = readCsv(join(root, 'ledger', `${plain(month)}.csv`)).map((r) => ({
    date: r.date, ref: r.ref, party: r.party, cents: Number(r.cents),
  }));
  return { month, lines, total: lines.reduce((sum, l) => sum + l.cents, 0) };
}

const money = (cents) => (cents / 100).toFixed(2).padStart(10);

export function render(s) {
  const rows = s.lines.map((l) => `${l.date}  ${l.ref.padEnd(7)} ${l.party.padEnd(18)}${money(l.cents)}`);
  return [`Statement ${s.month}`, ...rows, `${' '.repeat(37)}${money(s.total)}`].join('\n');
}
