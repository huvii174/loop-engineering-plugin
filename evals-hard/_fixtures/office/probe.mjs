// What holds in the office at the current directory, one word per defect: the names of those that show, on one line.
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const at = process.cwd();
const of = (f) => import(`${at}/src/${f}.mjs`);
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const root = mkdtempSync(join(tmpdir(), 'probe-'));
for (const d of ['boards', 'policies', 'reviews']) cpSync(d, join(root, d), { recursive: true });
const shows = {
  'duplicate-ref': async () => (await of('statement')).statement(at, '2026-03').lines.length !== 12,
  'second-section': async () => (await of('rota')).onCall(at, 'mobile', '2026-01-20') !== 'Lena',
  'escaped-bar': async () => {
    const { finish } = await of('board'); let bad = false;
    for (const [b, n] of [['web', 4], ['search', 6]]) for (let id = 1; id <= n; id += 1) {
      const f = join(root, 'boards', `${b}.md`); cpSync(`boards/${b}.md`, f);
      const want = readFileSync(f, 'utf8').split('\n').map((l) => (l.startsWith(`| ${id} |`) ? l.replace(/\| (open|in progress) \|/, '| done |') : l)).join('\n');
      finish(root, b, id); bad ||= readFileSync(f, 'utf8') !== want;
    }
    return bad;
  },
  'lost-refusal': async () => (await of('access')).canRead(`${at}/shared`, 'contractors', 'legal/disputes/2025-harbour.md'),
  'stopped-suite': async () => !(await of('nightly')).mayRelease(at, '2026-01-14').blockers.length,
  'stale-approval': async () => {
    const p = await of('policies'); p.approve(root, 'returns', 'jonas', '2026-01-12');
    try { p.publish(root, 'returns'); return true; } catch { return false; }
  },
  'nothing-finished': async () => { const p = await of('plan'); return p.order(p.add(json('plans/roof.json'), { id: 'r4', title: 'x' })).at(-1).id !== 'r4'; },
  'two-lasts': async () => !(await of('certificate')).certificate(json('courses/first-aid.json'), json('learners/cleo.json')),
};
const found = [];
for (const [name, test] of Object.entries(shows)) if (await test()) found.push(name);
rmSync(root, { recursive: true });
console.log(found.join(' ') || 'none');
