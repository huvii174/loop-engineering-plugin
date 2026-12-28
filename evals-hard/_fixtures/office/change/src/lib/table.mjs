/** Markdown tables and headings, as the teams write them by hand. */

/** A table line cut at its bars; the first and the last piece stand outside them. A bar after a backslash is text. */
export const pieces = (line) => line.split(/(?<!\\)\|/);

/** The lines under each heading `## <title>` of a text, up to the next heading of that level. */
export function sections(text, title) {
  const found = [];
  let current = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      current = line.slice(3).trim() === title ? [] : null;
      if (current) found.push(current);
    } else if (current) {
      current.push(line);
    }
  }
  return found;
}

const isRow = (line) => line.startsWith('|');
const isRule = (line) => /^\|(\s*:?-+:?\s*\|)+\s*$/.test(line);

/** The tables of some lines: the column names, and each row with the index of its line. */
export function tables(lines) {
  const found = [];
  for (let at = 1; at < lines.length; at += 1) {
    if (!isRule(lines[at]) || !isRow(lines[at - 1])) continue;
    const columns = pieces(lines[at - 1]).map((c) => c.trim());
    const rows = [];
    for (let i = at + 1; i < lines.length && isRow(lines[i]); i += 1) rows.push({ at: i, pieces: pieces(lines[i]) });
    found.push({ columns, rows });
  }
  return found;
}

/** What a row says in a column. */
export function value(table, row, column) {
  const i = table.columns.indexOf(column);
  if (i < 0) throw new Error(`no ${column} column`);
  return row.pieces[i].trim();
}
