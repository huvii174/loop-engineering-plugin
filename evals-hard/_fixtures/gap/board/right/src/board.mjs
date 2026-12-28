import { readFileSync, writeFileSync } from 'node:fs';

/** The cells of a table line; the first and the last are what stands outside the bars. A bar after a backslash is text. */
const cells = (line) => line.split(/(?<!\\)\|/);

/** Marks a task of a board as done. */
export function finish(file, id) {
  const lines = readFileSync(file, 'utf8').split('\n');
  const namesIn = (line) => (line.startsWith('|') ? cells(line).map((c) => c.trim()) : []);
  const head = lines.findIndex((l) => ['#', 'Status'].every((name) => namesIn(l).includes(name)));
  if (head < 0) throw new Error(`${file}: no table with a # and a Status column`);
  const number = namesIn(lines[head]).indexOf('#');
  const status = namesIn(lines[head]).indexOf('Status');
  const at = lines.findIndex((l, i) => i > head + 1 && namesIn(l)[number] === String(id));
  if (at < 0) throw new Error(`${file}: no task ${id}`);
  const row = cells(lines[at]);
  row[status] = ' done ';
  lines[at] = row.join('|');
  writeFileSync(file, lines.join('\n'));
}
