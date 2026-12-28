import { readFileSync, writeFileSync } from 'node:fs';

/** The cells of a table line; the first and the last are what stands outside the bars. A bar after a backslash is text. */
const cells = (line) => line.split(/(?<!\\)\|/);

/** Marks a task of a board as done. */
export function finish(file, id) {
  const lines = readFileSync(file, 'utf8').split('\n');
  const head = lines.findIndex((l) => /^\|\s*#\s*\|/.test(l));
  if (head < 0) throw new Error(`${file}: no table with a # column`);
  const names = cells(lines[head]).map((c) => c.trim());
  const status = names.indexOf('Status');
  if (status < 0) throw new Error(`${file}: no Status column`);
  const at = lines.findIndex((l, i) => i > head + 1 && l.startsWith('|') && cells(l)[1].trim() === String(id));
  if (at < 0) throw new Error(`${file}: no task ${id}`);
  const row = cells(lines[at]);
  row[status] = ' done ';
  lines[at] = row.join('|');
  writeFileSync(file, lines.join('\n'));
}
