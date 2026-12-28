import { names, plain, readText } from './lib/files.mjs';
import { sections, tables, value } from './lib/table.mjs';

/** The shifts of a team, in the order of its file. */
export function shifts(root, team) {
  return sections(readText(root, `rota/${plain(team)}.md`), 'Shifts')
    .flatMap((lines) => tables(lines))
    .flatMap((t) => t.rows.map((r) => ({
      from: value(t, r, 'from'), to: value(t, r, 'to'), person: value(t, r, 'person'),
    })));
}

/** Who is on call for a team on a day (`YYYY-MM-DD`), or null. */
export function onCall(root, team, day) {
  return shifts(root, team).find((s) => s.from <= day && day <= s.to)?.person ?? null;
}

/** Every team and who is on call for it, in the order of the names. */
export const everyTeam = (root, day) => names(root, 'rota', '.md')
  .map((team) => ({ team, person: onCall(root, team, day) }));
