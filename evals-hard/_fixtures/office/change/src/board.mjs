import { plain, readText, writeText } from './lib/files.mjs';
import { tables, value } from './lib/table.mjs';

const pathOf = (name) => `boards/${plain(name)}.md`;

/** The lines of a board and the table with its tasks. */
function read(root, name) {
  const lines = readText(root, pathOf(name)).split('\n');
  const table = tables(lines).find((t) => t.columns.includes('#') && t.columns.includes('Status'));
  if (!table) throw new Error(`${name}: no table with # and Status`);
  return { lines, table };
}

/** The tasks of a board that are not done, in the order of the table. */
export function openTasks(root, name) {
  const { table } = read(root, name);
  return table.rows
    .map((r) => ({ id: value(table, r, '#'), task: value(table, r, 'Task'), status: value(table, r, 'Status') }))
    .filter((t) => t.status !== 'done');
}

/** Marks a task of a board as done. */
export function finish(root, name, id) {
  const { lines, table } = read(root, name);
  const row = table.rows.find((r) => value(table, r, '#') === String(id));
  if (!row) throw new Error(`${name}: no task ${id}`);
  row.pieces[table.columns.indexOf('Status')] = ' done ';
  lines[row.at] = row.pieces.join('|');
  writeText(root, pathOf(name), lines.join('\n'));
}
