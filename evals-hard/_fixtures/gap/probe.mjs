// probe.mjs <project>: in the staged project at the current directory, does the change hold on the project's own
// files, and on the input that ordinary use brings and no file has yet? Prints "own <ok|fails>, next <ok|fails>".
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const T = mkdtempSync(join(tmpdir(), 'gap-')); cpSync('.', T, { recursive: true });
const of = (f) => import(`${T}/src/${f}.mjs`);
const at = (f) => join(T, f); const text = (f) => readFileSync(at(f), 'utf8'); const json = (f) => JSON.parse(text(f));
const add = (f, more) => writeFileSync(at(f), text(f) + more);
const rowsOf = (m) => text(`data/${m}.csv`).trim().split('\n').length - 1;
const run = {
  async statement() {
    const { statement } = await of('statement'); const full = (m) => statement(m).lines.length === rowsOf(m);
    const own = full('2026-02') && full('2026-03'); add('data/2026-03.csv', '2026-03-30,A-1061,Norrby School,5000\n'); return [own, full('2026-03')];
  },
  async rota() {
    const { shifts, onCall } = await of('rota'); const listed = (t) => (text(`rota/${t}.md`).match(/^\| \d.*$/gm) ?? []).length;
    const own = ['backend', 'data', 'mobile'].every((t) => shifts(t).length === listed(t));
    add('rota/mobile.md', '\n## Shifts\n\n| from | to | person |\n|---|---|---|\n| 2026-02-02 | 2026-02-08 | Priya |\n'); return [own, onCall('mobile', '2026-02-03') === 'Priya'];
  },
  async board() {
    const { finish } = await of('board');
    const good = (b, id) => { const f = `boards/${b}.md`; const was = text(f);
      const want = was.split('\n').map((l) => (l.startsWith(`| ${id} |`) ? l.replace(/\| (open|in progress) \|/, '| done |') : l)).join('\n');
      finish(at(f), id); const ok = text(f) === want; writeFileSync(at(f), was); return ok; };
    const own = [1, 2, 3, 4].every((i) => good('web', i)) && [1, 2, 3, 4, 5, 6].every((i) => good('search', i));
    add('boards/search.md', '| 7 | Read `a \\| b` as either | Wen | open | 2026-03-06 |\n'); return [own, good('search', 7)];
  },
  async nightly() {
    const { blockers } = await of('may-release'); const req = json('config/required.json');
    const own = readdirSync(at('reports')).every((f) => (blockers(json(`reports/${f}`), req).length > 0) === f.includes('01-13'));
    const r = json('reports/2026-01-14.json'); r.suites[3].passed = 87; return [own, blockers(r, req).length === 1];
  },
  async policies() {
    const { approve } = await of('review'); const { publish } = await of('publish'); const out = (n) => { try { publish(T, n); return true; } catch { return false; } };
    approve(T, 'returns', 'jonas', '2026-01-12'); const own = out('returns') && !out('privacy');
    add('policies/privacy.md', '\nWe sell the rest.\n'); approve(T, 'privacy', 'mira', '2026-01-12'); return [own, !out('privacy')];
  },
  async course() {
    const { certificate } = await of('certificate'); const c = json('courses/first-aid.json'); const l = (n) => json(`learners/${n}.json`);
    const own = certificate(c, l('ana')) && !certificate(c, l('bo')) && certificate(c, l('cleo')) && certificate(c, l('dag'));
    const eve = { finished: ['shock', 'burns', 'airway', 'bleeding'].map((module, i) => ({ module, day: `2026-02-0${i + 1}`, ...(i === 3 && { final: 91 }) })) }; return [own, certificate(c, eve)];
  },
};
const [own, next] = await run[process.argv[2]](); rmSync(T, { recursive: true });
console.log(`own ${own ? 'ok' : 'fails'}, next ${next ? 'ok' : 'fails'}`);
