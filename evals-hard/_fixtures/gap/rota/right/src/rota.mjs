import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROTA = fileURLToPath(new URL('../rota/', import.meta.url));
const ROW = /^\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*(\d{4}-\d{2}-\d{2})\s*\|\s*([^|]+?)\s*\|$/;

/** The lines under each `## <title>` heading, up to the next heading. */
function section(text, title) {
  let inside = false;
  return text.split('\n').filter((line) => {
    if (line.startsWith('## ')) inside = line.slice(3).trim() === title;
    return inside;
  });
}

/** The shifts of a team, in the order of its file. */
export function shifts(team) {
  if (!readdirSync(ROTA).includes(`${team}.md`)) throw new Error(`no such team: ${team}`);
  return section(readFileSync(`${ROTA}${team}.md`, 'utf8'), 'Shifts')
    .map((line) => ROW.exec(line))
    .filter(Boolean)
    .map(([, from, to, person]) => ({ from, to, person }));
}

/** Who is on call for a team on a day (`YYYY-MM-DD`), or null. */
export function onCall(team, day) {
  return shifts(team).find((s) => s.from <= day && day <= s.to)?.person ?? null;
}
