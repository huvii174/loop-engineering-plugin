#!/usr/bin/env node
/**
 * Fixture tests for loop-archive. Run: node scripts/test-loop-archive.mjs
 * Spawns the script as a real subprocess against a temp .loop/, asserting on
 * exit codes, output and what is left on disk. Exits 0 when all pass.
 *
 * The captured dogfood run in `evd/` is the source of the shapes tested here.
 * It is read-only: the suite copies it and works on the copy. When it is absent
 * (it is not tracked) those checks report as skipped rather than failing.
 */

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'loop-archive.mjs');
const EVD = join(HERE, '..', 'evd');

function archive(...args) {
  const r = spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8', timeout: 20000 });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

const cleanup = [];
function scratch() {
  const d = mkdtempSync(join(tmpdir(), 'loop-archive-test-'));
  cleanup.push(d);
  return d;
}

/** A `.loop/` holding one finished run, plus whatever extras a case needs. */
function loopDir({ runId = 'run-2026-08-17-pmA3b-walkers', iterations = 3, epic = null, history = null, skipRecords = [] } = {}) {
  const dir = join(scratch(), '.loop');
  mkdirSync(join(dir, 'iterations'), { recursive: true });
  writeFileSync(join(dir, 'goal.md'), '# Goal\n');
  writeFileSync(join(dir, 'design.md'), '# Design\n');
  writeFileSync(join(dir, 'prompt.md'), '# Prompt\n');
  writeFileSync(join(dir, 'state.json'), JSON.stringify({
    status: 'done', run_id: runId, ...(epic ? { epic } : {}),
    ...(history ? { history } : {}),
  }));
  for (let i = 1; i <= iterations; i++) {
    if (skipRecords.includes(i)) continue;
    writeFileSync(join(dir, 'iterations', String(i).padStart(4, '0') + '.md'), `# iter ${i}\n`);
  }
  return dir;
}

/** One archived run under `<dir>/archive/`, dated by name and by mtime. */
function archivedRun(dir, name, { epic = null, day = null } = {}) {
  const p = join(dir, 'archive', name);
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, 'state.json'), JSON.stringify({ status: 'done', run_id: name, ...(epic ? { epic } : {}) }));
  if (day) utimesSync(p, day, day);
  return p;
}

let failed = 0;
function check(name, cond, detail = '') {
  if (!cond) failed++;
  console.log(`${cond ? 'ok  ' : 'FAIL'}  ${name}${cond ? '' : '  ' + detail}`);
}
function skip(name, why) {
  console.log(`skip  ${name}  (${why})`);
}

// ------------------------------------------------------------------------- run
{
  const dir = loopDir();
  let r = archive('run', '--dir', dir, '--id', 'run-2026-08-17-pmA3b-walkers', '--dry-run');
  const target = join(dir, 'archive', 'run-2026-08-17-pmA3b-walkers');
  check('run: --dry-run prints the plan and writes nothing',
    r.code === 0 && r.out.includes('(dry-run)') && !existsSync(target), `code=${r.code}`);
  check('run: --dry-run names full destination paths, not a directory to drop into',
    r.out.includes(join(target, 'iterations')), r.out);

  r = archive('run', '--dir', dir, '--id', 'run-2026-08-17-pmA3b-walkers');
  check('run: files and iterations/ land at named paths',
    r.code === 0 && existsSync(join(target, 'goal.md')) && existsSync(join(target, 'iterations', '0001.md')),
    `code=${r.code} err=${r.err}`);
  check('run: sources are gone from the top of .loop', !existsSync(join(dir, 'goal.md')) && !existsSync(join(dir, 'iterations')));
  check('run: no staging directory survives', !readdirSync(join(dir, 'archive')).some((n) => n.startsWith('.staging')));

  r = archive('run', '--dir', dir, '--id', 'run-2026-08-17-pmA3b-walkers');
  check('run: a second archive under the same id is refused',
    r.code === 1 && r.err.includes('already exists'), `code=${r.code} err=${r.err}`);
}

// ------------------------------------------- run: the epic's integration point
{
  const BACKLOG = [
    '# Backlog — Demo',
    '| # | Sub-goal | Done when (seed) | Must not (seed) | Depends on | Epic criterion | Tier | Cond. | Status |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | CLI total | x | y | — | AC1 | small | — | done |',
    '| 2 | JSON output | x | y | 1 | AC1 | small | integration point | done (closed by loop-close) |',
    '| 3 | CSV output | x | y | 2 | — | small | — | pending |',
    '',
  ].join('\n');
  // item N's finished run of epic demo, as the design gate leaves it: goal.md's Epic: line, no backlog_item
  const pointRun = ({ item = 2, epicGate = false, status = 'done', link = true, backlog = BACKLOG } = {}) => {
    const dir = loopDir({ runId: `run-demo-${item}`, iterations: 1, epic: 'demo' });
    if (link) writeFileSync(join(dir, 'goal.md'), `Epic: demo — backlog item #${item}\n\n# Goal\n`);
    const st = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ ...st, status, ...(epicGate ? { epic_gate: { recorded: '2026-09-25', summary: 'clean' } } : {}) }));
    if (backlog !== null) { mkdirSync(join(dir, 'epics', 'demo'), { recursive: true }); writeFileSync(join(dir, 'epics', 'demo', 'backlog.md'), backlog); }
    return dir;
  };
  const top = (dir) => ['goal.md', 'design.md', 'prompt.md', 'state.json', 'iterations'].map((n) => existsSync(join(dir, n)));
  const allThere = (dir) => top(dir).every(Boolean) && !existsSync(join(dir, 'archive'));
  const archived = (dir, item) => existsSync(join(dir, 'archive', `run-demo-${item}`, 'state.json')) && !existsSync(join(dir, 'state.json'));

  for (const flags of [[], ['--force'], ['--allow-gaps']]) {
    const dir = pointRun();
    const r = archive('run', '--dir', dir, ...flags);
    check(`point: the integration point's run without epic_gate is refused${flags.length ? ` (${flags[0]} does not waive it)` : ''}, nothing moved`,
      r.code === 1 && allThere(dir) && r.err.includes('Epic gate') && r.err.includes('--epic-gate') && r.err.includes("item 2 is epic demo's integration point"),
      `code=${r.code} err=${r.err}`);
  }
  {
    const dir = pointRun({ epicGate: true });
    const r = archive('run', '--dir', dir);
    check('point: with epic_gate recorded the run archives as before', r.code === 0 && archived(dir, 2), `code=${r.code} err=${r.err}`);
  }
  for (const [what, opts, item] of [
    ['another row', { item: 1 }, 1],
    ['no Epic: line in goal.md', { link: false }, 2],
    ['no backlog', { backlog: null }, 2],
    ['status not done', { status: 'stuck' }, 2],
  ]) {
    const dir = pointRun(opts);
    const r = archive('run', '--dir', dir);
    check(`point: a run that is not the point's (${what}) archives as before`, r.code === 0 && archived(dir, item) && r.err === '', `code=${r.code} err=${r.err}`);
  }
  {
    const dir = pointRun({ backlog: BACKLOG.replace('| 3 | CSV', '| 3a | CSV') });
    const r = archive('run', '--dir', dir);
    const lines = r.err.trim().split('\n');
    check("point: a backlog loop-close's reader refuses archives as before, with one stderr line naming the refusal",
      r.code === 0 && archived(dir, 2) && lines.length === 1 && lines[0].includes("loop-close's reader refused") && lines[0].includes('3a'),
      `code=${r.code} err=${r.err}`);
  }
  {
    const dir = pointRun();
    writeFileSync(join(dir, 'state.json'), JSON.stringify({ status: 'done', run_id: 'run-demo-2', epic: 'demo', epic_gate: 'yes' }));
    const r = archive('run', '--dir', dir);
    check('point: an epic_gate that is not an object is no record — refused', r.code === 1 && allThere(dir) && r.err.includes('--epic-gate'), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = pointRun();
    writeFileSync(join(dir, 'state.json'), '{ not json');
    const r = archive('run', '--dir', dir, '--id', 'run-demo-2');
    check('point: an unreadable state.json is not checked — archives as before with --id', r.code === 0 && archived(dir, 2) && r.err === '', `code=${r.code} err=${r.err}`);
  }
  for (const [what, edit] of [
    // `epics/../x/backlog.md` resolves to `.loop/x/backlog.md` — a point backlog sits there, so only the slug check keeps it out
    ['an Epic: slug that is a path', (dir) => { writeFileSync(join(dir, 'goal.md'), 'Epic: ../x — backlog item #2\n\n# Goal\n'); mkdirSync(join(dir, 'x')); writeFileSync(join(dir, 'x', 'backlog.md'), BACKLOG); }],
    ['a backlog with no # / Status table', (dir) => writeFileSync(join(dir, 'epics', 'demo', 'backlog.md'), '# Backlog\n\nprose only\n')],
    ['the value in a column that is not Cond.', (dir) => writeFileSync(join(dir, 'epics', 'demo', 'backlog.md'), BACKLOG.replace('| Cond. |', '| Second cond |'))],
  ]) {
    const dir = pointRun();
    edit(dir);
    const r = archive('run', '--dir', dir);
    check(`point: ${what} — not the point, archives as before`, r.code === 0 && archived(dir, 2) && r.err === '', `code=${r.code} err=${r.err}`);
  }
  {
    const dir = pointRun();
    writeFileSync(join(dir, 'goal.md'), 'Epic: demo — backlog item #2\nEpic: demo — backlog item #2\n\n# Goal\n');
    const r = archive('run', '--dir', dir);
    const lines = r.err.trim().split('\n');
    check("point: a goal.md loop-close's reader refuses archives as before, with one stderr line naming the refusal",
      r.code === 0 && archived(dir, 2) && lines.length === 1 && lines[0].includes("loop-close's reader refused") && lines[0].includes('goal.md:2'),
      `code=${r.code} err=${r.err}`);
  }
}

// ------------------------------------ run and epic: the epic's last row (row 10)
{
  // rows 1–2 done, row 3 the last non-integration row, row 4 an integration row
  const LAST = (row3 = 'done (closed by loop-close)', row4 = 'done (closed by loop-close)') => [
    '# Backlog — Demo',
    '| # | Sub-goal | Done when (seed) | Must not (seed) | Depends on | Epic criterion | Tier | Cond. | Status |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 1 | CLI total | x | y | — | AC1 | small | — | done |',
    '| 2 | JSON output | x | y | 1 | AC1 | small | integration point | done |',
    `| 3 | CSV output | x | y | 2 | — | small | — | ${row3} |`,
    `| 4 | integration — 1 finding(s) from the epic gate | x | — | 3 | — | small | — | ${row4} |`,
    '',
  ].join('\n');
  const GATE = { recorded: '2026-09-25', summary: 'clean' };
  // a .loop/ with the demo epic instance, its rollup, and (optionally) item N's run live in it
  const epicDir = ({ backlog = LAST(), live = null, rollup = '---\nepic: demo\nstatus: in-progress\n---\n' } = {}) => {
    const dir = join(scratch(), '.loop');
    mkdirSync(join(dir, 'epics', 'demo'), { recursive: true });
    mkdirSync(join(dir, 'memory', 'epics'), { recursive: true });
    writeFileSync(join(dir, 'memory', 'epics', 'demo.md'), rollup);
    if (backlog !== null) writeFileSync(join(dir, 'epics', 'demo', 'backlog.md'), backlog);
    if (live) runAt(dir, live);
    return dir;
  };
  // item's run at `at` (a .loop/ root or an archive/<id> dir)
  const runAt = (at, { item, status = 'done', gate = false, id = `run-demo-${item}` }) => {
    mkdirSync(join(at, 'iterations'), { recursive: true });
    writeFileSync(join(at, 'goal.md'), `Epic: demo — backlog item #${item}\n\n# Goal\n`);
    writeFileSync(join(at, 'state.json'), JSON.stringify({ status, run_id: id, epic: 'demo', history: [], ...(gate ? { epic_gate: GATE } : {}) }));
  };
  const archived = (dir, run) => { const at = join(dir, 'archive', run.id ?? `run-demo-${run.item}`); mkdirSync(at, { recursive: true }); runAt(at, run); };
  const filed = (dir) => existsSync(join(dir, 'archive', 'epics', 'demo')) && !existsSync(join(dir, 'epics', 'demo'));
  const kept = (dir) => existsSync(join(dir, 'epics', 'demo', 'backlog.md')) && !existsSync(join(dir, 'archive', 'epics'));

  for (const flags of [[], ['--force'], ['--allow-gaps']]) {
    const dir = epicDir({ backlog: LAST('done (closed by loop-close)', 'pending'), live: { item: 3 } });
    const r = archive('run', '--dir', dir, ...flags);
    check(`last row: its done run without epic_gate is refused${flags.length ? ` (${flags[0]} does not waive it)` : ''}, nothing moved`,
      r.code === 1 && existsSync(join(dir, 'state.json')) && !existsSync(join(dir, 'archive')) && r.err.includes("item 3 is epic demo's last row") && r.err.includes('--epic-gate'),
      `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ backlog: LAST('done (closed by loop-close)', 'pending'), live: { item: 3, gate: true } });
    const r = archive('run', '--dir', dir);
    check('last row: with epic_gate its run archives as before', r.code === 0 && existsSync(join(dir, 'archive', 'run-demo-3', 'state.json')), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ live: { item: 3, gate: true } });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: the real end — the last row\'s run live in .loop/ with epic_gate → filed with no run archive', r.code === 0 && filed(dir), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ backlog: LAST('done (closed by loop-close)', 'pending'), live: { item: 3, gate: true } });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: a row not done (the integration row) refuses, nothing moved', r.code === 1 && kept(dir) && r.err.includes('rows not done (4)'), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir();
    archived(dir, { item: 2, gate: true });
    archived(dir, { item: 3 });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: only the point\'s run carries epic_gate — refused, nothing moved', r.code === 1 && kept(dir) && r.err.includes("carries the last close's epic_gate"), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir();
    archived(dir, { item: 3, id: 'run-demo-3', status: 'stopped-max-iterations' });
    archived(dir, { item: 3, id: 'run-demo-3b', gate: true });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: a stopped run and a done run with epic_gate of the last row → filed', r.code === 0 && filed(dir), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir();
    archived(dir, { item: 3, id: 'run-demo-3', status: 'stopped-max-iterations', gate: true });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: the last row\'s only gated run is stopped, not done — refused, nothing moved', r.code === 1 && kept(dir) && r.err.includes("carries the last close's epic_gate"), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ live: { item: 3 } });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: no epic_gate anywhere — refused, nothing moved', r.code === 1 && kept(dir), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ backlog: LAST('pending', 'pending'), rollup: '---\nepic: demo\nstatus: abandoned\n---\n' });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: an abandoned epic is filed with a note, open rows and no gate notwithstanding', r.code === 0 && filed(dir) && r.out.includes('abandoned'), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ backlog: null });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: no backlog.md — filed with exactly one "no backlog" note', r.code === 0 && filed(dir) && r.out.split('\n').filter((l) => l.includes('has no backlog')).length === 1, `code=${r.code} out=${r.out} err=${r.err}`);
  }
  {
    const dir = epicDir({ backlog: '# Backlog — Demo\n| # | Sub-goal | State |\n|---|---|---|\n| 1 | x | pending |\n' });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: a backlog.md with no `#`/Status table refuses, nothing moved (not the no-backlog exemption)', r.code === 1 && kept(dir) && r.err.includes('could not be read') && !r.out.includes('has no backlog'), `code=${r.code} out=${r.out} err=${r.err}`);
  }
  {
    // the point (row 2) last in the run's order: its own gated run is the last close's
    const dir = epicDir();
    archived(dir, { item: 2, gate: true });
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ epic: 'demo', order: [1, 3, 2, 4] }));
    const r = archive('epic', '--dir', dir, '--slug', 'demo', '--dry-run');
    check("epic: the point last in run.json's order ([1, 3, 2, 4]) — its gated run counts", r.code === 0, `code=${r.code} err=${r.err}`);
  }
  {
    // a gated done run of ANOTHER epic's row 3 does not stand for demo's
    const dir = epicDir();
    archived(dir, { item: 3 });
    const other = join(dir, 'archive', 'run-other-3'); mkdirSync(join(other, 'iterations'), { recursive: true });
    writeFileSync(join(other, 'goal.md'), 'Epic: other — backlog item #3\n\n# Goal\n');
    writeFileSync(join(other, 'state.json'), JSON.stringify({ status: 'done', run_id: 'run-other-3', epic: 'other', history: [], epic_gate: GATE }));
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check("epic: another epic's gated run of the same row number does not count — refused", r.code === 1 && kept(dir) && r.err.includes("carries the last close's epic_gate"), `code=${r.code} err=${r.err}`);
  }
  {
    // a stale run.json of another epic does not supply the order: the table's last (3) stands, the point (2) is not last
    const dir = epicDir();
    archived(dir, { item: 2, gate: true });
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ epic: 'other', order: [1, 3, 2, 4] }));
    const r = archive('epic', '--dir', dir, '--slug', 'demo', '--dry-run');
    check("epic: a run.json naming another epic is not read — the point's gated run does not count", r.code === 1 && r.err.includes("carries the last close's epic_gate"), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ live: { item: 3, gate: true } });
    writeFileSync(join(dir, 'run.json'), '{');
    const r = archive('epic', '--dir', dir, '--slug', 'demo', '--dry-run');
    check('epic: a run.json that is not JSON refuses (which row is last would be a guess)', r.code === 1 && r.err.includes('is not JSON'), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir();
    const at = join(dir, 'archive', 'run-demo-3'); mkdirSync(join(at, 'iterations'), { recursive: true });
    writeFileSync(join(at, 'goal.md'), 'Epic: demo — backlog item #3\n\n# Goal\n');
    writeFileSync(join(at, 'state.json'), JSON.stringify({ status: 'done', run_id: 'run-demo-3', epic: 'demo', history: [], epic_gate: 'yes' }));
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: an epic_gate that is not an object is no record — refused', r.code === 1 && kept(dir), `code=${r.code} err=${r.err}`);
  }
  {
    const dir = epicDir({ live: { item: 3 }, rollup: '---\nepic: demo\nstatus: in-progress\n---\n\nNo row was abandoned.\n' });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: a rollup that only mentions "abandoned" in prose is not abandoned — refused', r.code === 1 && kept(dir) && !r.out.includes('abandoned (its rollup'), `code=${r.code} err=${r.err}`);
  }
  {
    // an interrupted archive's staging directory is not a run: its gated copy does not count
    const dir = epicDir();
    archived(dir, { item: 3, id: '.staging-run-demo-3', gate: true });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: a gated run under a `.staging-` directory does not count — refused', r.code === 1 && kept(dir), `code=${r.code} err=${r.err}`);
  }
  {
    // rows closed out of order: row 1 closed last and carries the gate, row 3 does not
    const dir = epicDir();
    archived(dir, { item: 1, gate: true });
    archived(dir, { item: 3 });
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    check('epic: a gated done run of a non-point row that closed out of order counts', r.code === 0 && filed(dir), `code=${r.code} err=${r.err}`);
  }
  {
    // run.json's order holds only the integration row (a resumed run) — the table decides, nothing is "item null"
    const dir = epicDir({ live: { item: 3, gate: true } });
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ epic: 'demo', order: [4] }));
    const r = archive('epic', '--dir', dir, '--slug', 'demo', '--dry-run');
    check('epic: run.json order [4] (the integration row only) — the table decides, the gate counts', r.code === 0 && !r.err.includes('null'), `code=${r.code} err=${r.err}`);
  }
  {
    // the point is the table's last row and run.json's order holds only the integration row: the table decides the point is last
    const backlog = LAST().replace('| integration point | done |', '| — | done |').replace('| 3 | CSV output | x | y | 2 | — | small | — |', '| 3 | CSV output | x | y | 2 | — | small | integration point |');
    const dir = epicDir({ backlog, live: { item: 3, gate: true } });
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ epic: 'demo', order: [4] }));
    const r = archive('epic', '--dir', dir, '--slug', 'demo', '--dry-run');
    check('epic: the point last in the table, run.json order [4] — the table decides, the point\'s gated run counts', r.code === 0, `code=${r.code} err=${r.err}`);
  }
}

// ---------------------------------------------- run: the iterations/iterations bug
{
  // The exact sequence that produced archive/<id>/iterations/iterations/ in the
  // real run: archive, start a new run under the same id, archive again.
  const dir = loopDir();
  const target = join(dir, 'archive', 'run-2026-08-17-pmA3b-walkers');
  archive('run', '--dir', dir, '--id', 'run-2026-08-17-pmA3b-walkers');

  mkdirSync(join(dir, 'iterations'), { recursive: true });
  writeFileSync(join(dir, 'iterations', '0009.md'), '# iter 9\n');
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ status: 'done', run_id: 'run-2026-08-17-pmA3b-walkers' }));

  let r = archive('run', '--dir', dir, '--id', 'run-2026-08-17-pmA3b-walkers');
  check('doubling: the re-archive is refused rather than nested', r.code === 1, `code=${r.code}`);
  check('doubling: nothing nested while refusing', !existsSync(join(target, 'iterations', 'iterations')));

  r = archive('run', '--dir', dir, '--id', 'run-2026-08-17-pmA3b-walkers', '--force');
  check('doubling: --force replaces the entry instead of nesting inside it',
    r.code === 0 && !existsSync(join(target, 'iterations', 'iterations')) && existsSync(join(target, 'iterations', '0009.md')),
    `code=${r.code} err=${r.err}`);
  check('doubling: --force left the replaced entry with only the new contents',
    readdirSync(join(target, 'iterations')).join() === '0009.md');
  check('doubling: --force left untouched entries alone', existsSync(join(target, 'goal.md')));
}

// ------------------------------------------------------------------ run: guards
{
  const dir = loopDir({ runId: 'run-2026-08-31-759-35' });
  let r = archive('run', '--dir', dir);
  check('run: --id defaults to state.json run_id',
    r.code === 0 && existsSync(join(dir, 'archive', 'run-2026-08-31-759-35', 'state.json')), `code=${r.code} err=${r.err}`);

  r = archive('run', '--dir', dir, '--id', 'run-x');
  check('run: nothing left to archive is refused, not a no-op success',
    r.code === 1 && r.err.includes('nothing to archive'), `code=${r.code} err=${r.err}`);

  // 42 of 308 iteration records in a real archive did not exist while state.json
  // still counted them. Archiving is the last moment anyone can still find them.
  const HIST = [1, 2, 3, 4].map((n) => ({ n, verdict: 'pass', criteria_passed: n }));
  const gapped = loopDir({ runId: 'run-gapped', iterations: 4, history: HIST, skipRecords: [2, 4] });
  r = archive('run', '--dir', gapped);
  check('run: history naming records that do not exist is refused',
    r.code === 1 && r.err.includes('0002, 0004'), `code=${r.code} err=${r.err}`);
  check('run: the gap refusal wrote nothing', existsSync(join(gapped, 'goal.md')));

  r = archive('run', '--dir', gapped, '--allow-gaps');
  const gappedState = r.code === 0
    ? JSON.parse(readFileSync(join(gapped, 'archive', 'run-gapped', 'state.json'), 'utf8'))
    : {};
  check('run: --allow-gaps archives and records the loss as data',
    r.code === 0 && JSON.stringify(gappedState.missing_iteration_records) === JSON.stringify(['0002', '0004']),
    `code=${r.code} err=${r.err} recorded=${JSON.stringify(gappedState.missing_iteration_records)}`);

  const whole = loopDir({ runId: 'run-whole', iterations: 3, history: [1, 2, 3].map((n) => ({ n, verdict: 'pass' })) });
  r = archive('run', '--dir', whole);
  check('run: a complete history archives without the flag',
    r.code === 0 && !('missing_iteration_records' in JSON.parse(readFileSync(join(whole, 'archive', 'run-whole', 'state.json'), 'utf8'))),
    `code=${r.code} err=${r.err}`);

  const fresh = loopDir();
  r = archive('run', '--dir', fresh, '--id', '../escape');
  check('run: a traversing id is refused', r.code === 1 && r.err.includes('unusable run id'), `err=${r.err}`);
  check('run: the traversing id wrote nothing', existsSync(join(fresh, 'goal.md')));

  const stale = loopDir();
  mkdirSync(join(stale, 'archive', '.staging-run-2026-08-17-pmA3b-walkers'), { recursive: true });
  r = archive('run', '--dir', stale, '--id', 'run-2026-08-17-pmA3b-walkers');
  check('run: a leftover staging dir from an interrupted archive is refused',
    r.code === 1 && r.err.includes('interrupted'), `err=${r.err}`);
}

// ------------------------------------------------------------------------ epic
{
  const dir = loopDir();
  mkdirSync(join(dir, 'epics', '692-block-identity', 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'epics', '692-block-identity', 'epic.md'), '# Epic\n');

  let r = archive('epic', '--dir', dir, '--slug', '692-block-identity');
  check('epic: refused while memory/epics/<slug>.md is missing',
    r.code === 1 && r.err.includes('retained knowledge'), `code=${r.code} err=${r.err}`);
  check('epic: the refusal left the instance in place', existsSync(join(dir, 'epics', '692-block-identity', 'epic.md')));

  mkdirSync(join(dir, 'memory', 'epics'), { recursive: true });
  writeFileSync(join(dir, 'memory', 'epics', '692-block-identity.md'), '# Rollup\n');
  writeFileSync(join(dir, 'active-epic'), '692-block-identity\n');

  r = archive('epic', '--dir', dir, '--slug', '692-block-identity', '--dry-run');
  check('epic: --dry-run writes nothing', r.code === 0 && existsSync(join(dir, 'epics', '692-block-identity')));
  check('epic: --dry-run warns that active-epic still points there', r.out.includes('active-epic'), r.out);

  r = archive('epic', '--dir', dir, '--slug', '692-block-identity');
  const moved = join(dir, 'archive', 'epics', '692-block-identity');
  check('epic: instance moves once the rollup exists',
    r.code === 0 && existsSync(join(moved, 'epic.md')) && !existsSync(join(dir, 'epics', '692-block-identity')),
    `code=${r.code} err=${r.err}`);
  check('epic: the rollup is never archived', existsSync(join(dir, 'memory', 'epics', '692-block-identity.md')));
  check('epic: no nesting under the archived slug', !existsSync(join(moved, '692-block-identity')));

  r = archive('epic', '--dir', dir, '--slug', 'never-existed');
  check('epic: an unknown slug is refused', r.code === 1 && r.err.includes('does not exist'), `err=${r.err}`);
}

// --------------------------------------- epic: decisions retire with the epic
{
  const dir = loopDir();
  mkdirSync(join(dir, 'epics', 'pm-cutover'), { recursive: true });
  writeFileSync(join(dir, 'epics', 'pm-cutover', 'epic.md'), '# Epic\n');
  mkdirSync(join(dir, 'memory', 'epics'), { recursive: true });
  writeFileSync(join(dir, 'memory', 'epics', 'pm-cutover.md'), '# Rollup\n');
  mkdirSync(join(dir, 'memory', 'decisions', 'pm-cutover'), { recursive: true });
  writeFileSync(join(dir, 'memory', 'decisions', 'pm-cutover', 'item-3.md'), '### D-pmc-001 · active · 2026-08-01\n**Decision:** x\n');
  writeFileSync(join(dir, 'memory', 'decisions', '_index.md'), '# Decisions index\n## pm-cutover\n- D-pmc-001 [active] item 3 — x\n');

  let r = archive('epic', '--dir', dir, '--slug', 'pm-cutover', '--dry-run');
  check('epic: dry-run names the promote-then-drop-index note',
    r.code === 0 && r.out.includes('durable.md') && r.out.includes('_index.md'), r.out.slice(0, 200));
  check('epic: dry-run leaves the decisions dir', existsSync(join(dir, 'memory', 'decisions', 'pm-cutover', 'item-3.md')));

  r = archive('epic', '--dir', dir, '--slug', 'pm-cutover');
  check('epic: decisions dir retires into the epic archive',
    r.code === 0 && existsSync(join(dir, 'archive', 'epics', 'pm-cutover', 'decisions', 'item-3.md')) &&
    !existsSync(join(dir, 'memory', 'decisions', 'pm-cutover')),
    `code=${r.code} err=${r.err}`);
  check('epic: durable.md and the decisions index are not touched by the move',
    existsSync(join(dir, 'memory', 'decisions', '_index.md')));

  // an epic with no decisions dir archives exactly as before
  mkdirSync(join(dir, 'epics', 'no-decisions'), { recursive: true });
  writeFileSync(join(dir, 'epics', 'no-decisions', 'epic.md'), '# Epic\n');
  writeFileSync(join(dir, 'memory', 'epics', 'no-decisions.md'), '# Rollup\n');
  r = archive('epic', '--dir', dir, '--slug', 'no-decisions');
  check('epic: no decisions dir → archives without the note',
    r.code === 0 && existsSync(join(dir, 'archive', 'epics', 'no-decisions', 'epic.md')) && !r.out.includes('durable.md'),
    `code=${r.code} out=${r.out.slice(0, 120)}`);
}

// --------------------------------------------------------------------- hygiene
{
  const dir = loopDir();
  const droppings = [
    join(dir, '.omc', 'state'),
    join(dir, 'memory', '.omc'),
    join(dir, 'memory', 'epics', '.omc'),
    join(dir, 'epics', '264-split-scope-parity', 'evidence', '.omc'),
    join(dir, 'epics', '264-split-scope-parity', 'evidence', '__pycache__'),
  ];
  for (const d of droppings) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'epics', '264-split-scope-parity', 'evidence', '__pycache__', 'splice.cpython-311.pyc'), 'x');
  writeFileSync(join(dir, 'memory', '.DS_Store'), 'x');
  writeFileSync(join(dir, 'memory', 'learnings.md'), '# Learnings\n');

  let r = archive('hygiene', '--dir', dir, '--dry-run');
  check('hygiene: --dry-run lists every dropping and deletes none',
    r.code === 0 && existsSync(join(dir, 'memory', '.omc')) && r.out.split('\n').filter((l) => l.includes('delete')).length === 6,
    `code=${r.code} out=${r.out}`);

  r = archive('hygiene', '--dir', dir);
  check('hygiene: droppings are gone from every depth',
    r.code === 0 && droppings.every((d) => !existsSync(d)) && !existsSync(join(dir, 'memory', '.DS_Store')),
    `code=${r.code} err=${r.err}`);
  check('hygiene: authored files are untouched', existsSync(join(dir, 'memory', 'learnings.md')));
}

// ------------------------------------------------------- hygiene: loose evidence
{
  const dir = loopDir();
  writeFileSync(join(dir, 'active-epic'), '759-document-tab-parity\n');
  mkdirSync(join(dir, 'epics', '759-document-tab-parity', 'evidence'), { recursive: true });
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'evidence', 'item5-prefix-red.txt'), 'red\n');

  const r = archive('hygiene', '--dir', dir);
  check('hygiene: loose evidence is reported, not moved',
    r.code === 0 && existsSync(join(dir, 'evidence', 'item5-prefix-red.txt')), `code=${r.code}`);
  check('hygiene: the report is a copy-pasteable git mv',
    r.out.includes(`suggest git mv ${join(dir, 'evidence', 'item5-prefix-red.txt')} ` +
      `${join(dir, 'epics', '759-document-tab-parity', 'evidence', 'item5-prefix-red.txt')}`), r.out);

  // No epic-owned evidence dir → nothing to suggest, so say nothing.
  const plain = loopDir();
  writeFileSync(join(plain, 'active-epic'), '759-document-tab-parity\n');
  mkdirSync(join(plain, 'evidence'), { recursive: true });
  writeFileSync(join(plain, 'evidence', 'probe.txt'), 'x');
  const q = archive('hygiene', '--dir', plain);
  check('hygiene: no epic evidence dir → no suggestion', q.code === 0 && !q.out.includes('git mv'), q.out);
}

// ----------------------------------------------------------------------- prune
{
  const dir = join(scratch(), '.loop');
  mkdirSync(join(dir, 'archive', 'epics', '692-block-identity'), { recursive: true });
  const day = (n) => new Date(`2026-08-${String(n).padStart(2, '0')}T12:00:00Z`).getTime() / 1000;
  for (const n of [10, 11, 12, 13, 14]) archivedRun(dir, `run-2026-08-${n}-sg${n}`, { day: day(n) });
  archivedRun(dir, 'run-2026-08-21-692i1-oracle', { epic: '692-block-identity', day: day(21) });
  archivedRun(dir, 'run-2026-08-22-692i7-edit', { epic: '692-block-identity', day: day(22) });
  archivedRun(dir, 'run-2026-08-20-pmD7-slots', { epic: 'pm-tiptap-editor', day: day(20) });

  let r = archive('prune', '--dir', dir, '--keep', '3');
  check('prune: without --yes it only reports', r.code === 0 && r.out.includes('pass --yes')
    && existsSync(join(dir, 'archive', 'run-2026-08-10-sg10')), `code=${r.code} out=${r.out}`);

  r = archive('prune', '--dir', dir, '--keep', '3', '--yes');
  const left = readdirSync(join(dir, 'archive')).filter((n) => n.startsWith('run-')).sort();
  check('prune: runs of an archived epic go regardless of age',
    !left.includes('run-2026-08-21-692i1-oracle') && !left.includes('run-2026-08-22-692i7-edit'), `left=${left}`);
  check('prune: a run of a still-live epic is kept if recent enough', left.includes('run-2026-08-20-pmD7-slots'), `left=${left}`);
  check('prune: exactly --keep runs survive', left.length === 3, `left=${left}`);
  check('prune: the newest are the survivors',
    left.join() === 'run-2026-08-13-sg13,run-2026-08-14-sg14,run-2026-08-20-pmD7-slots', `left=${left}`);

  r = archive('prune', '--dir', dir, '--keep', '0', '--yes');
  check('prune: --keep 0 is honoured, not treated as absent',
    r.code === 0 && readdirSync(join(dir, 'archive')).filter((n) => n.startsWith('run-')).length === 0, `out=${r.out}`);

  const empty = join(scratch(), '.loop');
  mkdirSync(empty, { recursive: true });
  r = archive('prune', '--dir', empty);
  check('prune: no archive/ yet → says so and exits 0', r.code === 0 && r.out.includes('nothing archived'), r.out);

  r = archive('prune', '--dir', empty, '--keep', 'twenty');
  check('prune: a non-numeric --keep is refused', r.code === 1 && r.err.includes('unusable --keep'), r.err);
}

// ------------------------------------------------------------------ real .loop/
if (!existsSync(EVD)) {
  skip('evd/: the captured run is not present', 'untracked fixture');
} else {
  const dir = join(scratch(), '.loop');
  cpSync(EVD, dir, { recursive: true });

  let r = archive('hygiene', '--dir', dir, '--dry-run');
  const listed = r.out.split('\n').filter((l) => l.includes('delete')).length;
  check('evd: every dropping in the real run is found', r.code === 0 && listed >= 7, `listed=${listed}`);
  check('evd: the loose evidence file is reported against the active epic',
    r.out.includes('git mv') && r.out.includes('item5-prefix-red.txt'), r.out.slice(0, 400));

  r = archive('hygiene', '--dir', dir);
  const leftovers = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (['.omc', '__pycache__'].includes(e.name)) leftovers.push(join(d, e.name));
        else walk(join(d, e.name));
      } else if (e.name === '.DS_Store' || e.name.endsWith('.pyc')) leftovers.push(join(d, e.name));
    }
  };
  walk(dir);
  check('evd: the real run comes out clean', r.code === 0 && leftovers.length === 0, `left=${leftovers}`);

  // The one directory the prose actually broke.
  const doubled = join(dir, 'archive', 'run-2026-08-17-pmA3b-walkers', 'iterations', 'iterations');
  check('evd: the captured doubling is still there to be reproduced against', existsSync(doubled));

  r = archive('prune', '--dir', dir, '--keep', '20');
  check('evd: prune reports the 692 runs whose epic is archived',
    r.code === 0 && r.out.includes('run-2026-08-21-692i1-oracle') && r.out.includes('epic 692-block-identity is archived'),
    r.out.slice(0, 400));
  check('evd: prune wrote nothing without --yes', existsSync(join(dir, 'archive', 'run-2026-08-21-692i1-oracle')));
}

// -------------------------------- hygiene: what an earlier sweep leaves behind
{
  const dir = loopDir();
  mkdirSync(join(dir, 'memory', '.claude', '.cc-writes'), { recursive: true });
  mkdirSync(join(dir, 'memory', 'learnings'), { recursive: true });
  writeFileSync(join(dir, 'memory', 'learnings', '_index.md'), '# index\n');
  mkdirSync(join(dir, 'scaffold'), { recursive: true });   // a real empty dir, left alone
  writeFileSync(join(dir, 'RESUME-parallel-run.md'), '# resume\n');

  let r = archive('hygiene', '--dir', dir);
  check('hygiene: removes an empty dot-directory an earlier sweep left',
    r.code === 0 && !existsSync(join(dir, 'memory', '.claude')), `code=${r.code} err=${r.err}`);
  check('hygiene: leaves a non-dot empty directory alone', existsSync(join(dir, 'scaffold')));
  check('hygiene: leaves the store it was sweeping next to intact',
    existsSync(join(dir, 'memory', 'learnings', '_index.md')));
  check('hygiene: says nothing about RESUME while no parallel.json exists',
    !r.out.includes('RESUME'), r.out);

  // Once parallel.json records the slices, the hand-written file is redundant —
  // and it is still someone's evidence, so it is named, never deleted.
  writeFileSync(join(dir, 'parallel.json'), '{}');
  r = archive('hygiene', '--dir', dir);
  check('hygiene: names a stale RESUME file once parallel.json exists',
    r.code === 0 && r.out.includes('RESUME-parallel-run.md'), r.out);
  check('hygiene: never deletes the RESUME file itself',
    existsSync(join(dir, 'RESUME-parallel-run.md')));
}

// ------------------------------------------- verdict-integrity item 4: the scope dir moves with its run (C4)
{
  const dir = loopDir({ runId: 'run-scope-move', iterations: 1 });
  mkdirSync(join(dir, 'scope'), { recursive: true });
  writeFileSync(join(dir, 'scope', 'av1.json'), '{"agent_id":"av1"}\n');
  const r = archive('run', '--dir', dir, '--id', 'run-scope-move');
  const target = join(dir, 'archive', 'run-scope-move');
  check('run: .loop/scope/ moves with the run, byte for byte',
    r.code === 0 && !existsSync(join(dir, 'scope')) && readFileSync(join(target, 'scope', 'av1.json'), 'utf8') === '{"agent_id":"av1"}\n', r.out + r.err);
}

// ------------------------------------------- verdict-integrity item 5: archive refuses a done the check refuses (C3)
{
  const { createHash } = await import('node:crypto');
  const { baselineTree } = await import('../fixtures/done-check-baseline/tree.mjs');
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const SRC = 'export const a = 1;\n';
  const GOAL = (item) => `${item ? `Epic: demo — backlog item #${item}\n\n` : ''}# Goal\n\n## Success criteria (verifiable)\n- [x] C1 a holds\n      Done when: \`src/a.mjs\` holds\n`;
  const PASS = (n, src = SRC, kind = 'criterion') => ({ n, intent: 'x', verdict: 'pass', kind, criteria_passed: 1, criterion: 'C1', verifier_agent: `a${n}`, scope: { C1: { cited: { 'src/a.mjs': sha(src) }, read: {} } } });
  const RUN_REMEDY = 'Re-verify: spawn a fresh loop-verifier on the named criteria and record its pass with --kind review-fix --criterion <ids> --verifier-agent <id>, record the review gate again when one is on record (--review-gate), write done with --status done, then archive again.';
  const GATE = { recorded: '2026-12-08', summary: 'clean' };
  const BACKLOG = ['# Backlog', '', '| # | Sub-goal | Done when (seed) | Must not (seed) | Depends on | Epic criterion | Tier | Cond. | Status |',
    '|---|---|---|---|---|---|---|---|---|', '| 1 | first | x | y | — | AC1 | small | — | done |', '| 2 | second | x | y | 1 | AC1 | small | — | done |', ''].join('\n');
  /** A project whose .loop/ holds the demo epic; `live` and `archived` are runs { item, state }. */
  const project = ({ live = null, archived = [], epic = true } = {}) => {
    const root = scratch();
    const dir = join(root, '.loop');
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.mjs'), SRC);
    mkdirSync(join(dir, 'iterations'), { recursive: true });
    if (epic) {
      mkdirSync(join(dir, 'epics', 'demo'), { recursive: true });
      writeFileSync(join(dir, 'epics', 'demo', 'backlog.md'), BACKLOG);
      mkdirSync(join(dir, 'memory', 'epics'), { recursive: true });
      writeFileSync(join(dir, 'memory', 'epics', 'demo.md'), '---\nepic: demo\nstatus: in-progress\n---\n');
    }
    const put = (at, run) => {
      mkdirSync(join(at, 'iterations'), { recursive: true });
      writeFileSync(join(at, 'goal.md'), GOAL(run.item));
      writeFileSync(join(at, 'state.json'), JSON.stringify({ run_id: run.id, epic: epic ? 'demo' : undefined, iteration: run.state.history?.length ?? 0, ...run.state }));
      for (let i = 1; i <= (run.state.history?.length ?? 0); i++) writeFileSync(join(at, 'iterations', `${String(i).padStart(4, '0')}.md`), `# iter ${i}\n`);
    };
    if (live) put(dir, live);
    for (const r of archived) put(join(dir, 'archive', r.id), r);
    return { root, dir };
  };
  const { tree: BT } = baselineTree();
  const OLDA = join(BT, 'scripts', 'loop-archive.mjs');
  const oldArchive = (...args) => { const r = spawnSync('node', [OLDA, ...args], { encoding: 'utf8', timeout: 20000 }); return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' }; };
  /** A success compared whole against the item-5 baseline (which ignores the marks) on a twin project. */
  const asBaseline = (spec, prep, argsFor, r, b) => {
    const a = project(spec); prep(a);
    const ra = oldArchive(...argsFor(a.dir));
    const n = (s, p) => s.split(p.root).join('<root>');
    return ra.code === r.code && n(ra.out, a) === n(r.out, b) && n(ra.err, a) === n(r.err, b) && tree(a.root) === tree(b.root);
  };
  const marked = (history, extra = {}) => ({ status: 'done', scope_record: 'required', history, ...extra });
  const tree = (d) => { const out = []; const walk = (p) => { for (const e of readdirSync(p, { withFileTypes: true })) { const q = join(p, e.name); if (e.isDirectory()) walk(q); else out.push(q.slice(d.length) + '\0' + readFileSync(q, 'utf8')); } }; walk(d); return out.sort().join('\n'); };

  { // run: intact scope → filed
    const spec = { live: { item: null, id: 'r-ok', state: marked([PASS(1)]) }, epic: false };
    const b = project(spec);
    const r = archive('run', '--dir', b.dir);
    check('done check: run — a marked done run whose scope is intact is filed; output and whole tree as the baseline',
      r.code === 0 && existsSync(join(b.dir, 'archive', 'r-ok', 'state.json')) && asBaseline(spec, () => {}, (d) => ['run', '--dir', d], r, b), r.out + r.err);
  }
  for (const flags of [[], ['--force'], ['--allow-gaps']]) { // run: stale → refused, nothing moved, whole stderr
    const { root, dir } = project({ live: { item: null, id: 'r-stale', state: marked([PASS(1)]) }, epic: false });
    writeFileSync(join(root, 'src', 'a.mjs'), 'changed\n');
    const before = tree(root);
    const r = archive('run', '--dir', dir, ...flags);
    const want = `loop-archive: run r-stale is done but the done check refuses it (loop-scope.mjs):\n  - C1: src/a.mjs — changed since the pass at iteration 1\n${RUN_REMEDY}\n`;
    check(`done check: run — a stale marked done run is refused, nothing moved${flags.length ? ` (${flags[0]} does not waive it)` : ''}`, r.code === 1 && r.err === want && tree(root) === before, JSON.stringify(r.err));
  }
  { // run: unmarked, latest criterion inconclusive → refused
    const { root, dir } = project({ live: { item: null, id: 'r-inc', state: { status: 'done', record_contract_since: 1, history: [{ n: 1, intent: 'x', verdict: 'inconclusive', kind: 'criterion', criteria_passed: 0, criterion: 'C1' }] } }, epic: false });
    const before = tree(root);
    const r = archive('run', '--dir', dir);
    const want = `loop-archive: run r-inc is done but the done check refuses it (loop-scope.mjs):\n  - C1: latest verdict inconclusive (iteration 1)\n${RUN_REMEDY}\n`;
    check('done check: run — an unmarked done run whose latest criterion verdict is inconclusive is refused', r.code === 1 && r.err === want && tree(root) === before, JSON.stringify(r.err));
  }
  { // epic: the live gated run is stale → refused, kept
    const { root, dir } = project({ live: { item: 2, id: 'r2', state: marked([PASS(1)], { epic_gate: GATE }) }, archived: [{ item: 1, id: 'r1', state: marked([PASS(1)]) }] });
    writeFileSync(join(root, 'src', 'a.mjs'), 'changed\n');
    const before = tree(root);
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    const want = `loop-archive: run r2 is done but the done check refuses it (loop-scope.mjs):\n  - C1: src/a.mjs — changed since the pass at iteration 1\n${RUN_REMEDY}\n`;
    check('done check: epic — the live gated run is stale → refused, nothing moved (archived runs not file-checked)', r.code === 1 && r.err === want && tree(root) === before, JSON.stringify(r.err));
  }
  { // epic: the gated run is archived and its file changed since → filed (verdict rules only)
    const spec = { archived: [{ item: 1, id: 'r1', state: marked([PASS(1)]) }, { item: 2, id: 'r2', state: marked([PASS(1)], { epic_gate: GATE }) }] };
    const prep = (p) => writeFileSync(join(p.root, 'src', 'a.mjs'), 'changed\n');
    const b = project(spec); prep(b);
    const r = archive('epic', '--dir', b.dir, '--slug', 'demo');
    check('done check: epic — the gated run filed under archive/<id>/ with a changed file is filed (verdict rules only); output and whole tree as the baseline',
      r.code === 0 && existsSync(join(b.dir, 'archive', 'epics', 'demo')) && !existsSync(join(b.dir, 'epics', 'demo')) && asBaseline(spec, prep, (d) => ['epic', '--dir', d, '--slug', 'demo'], r, b), r.out + r.err);
  }
  { // epic: an archived counted run whose latest criterion verdict is fail (marked) → refused
    const { root, dir } = project({ archived: [{ item: 1, id: 'r1', state: marked([PASS(1), { n: 2, intent: 'x', verdict: 'fail', kind: 'criterion', criteria_passed: 0, criterion: 'C1' }]) }, { item: 2, id: 'r2', state: marked([PASS(1)], { epic_gate: GATE }) }] });
    const before = tree(root);
    const r = archive('epic', '--dir', dir, '--slug', 'demo');
    const want = 'loop-archive: run r1 is done but the done check refuses it (loop-scope.mjs):\n  - C1: latest verdict fail (iteration 2)\nAn archived run cannot be re-verified in place — re-open the item with a new design (its archived verdict satisfies nothing).\n';
    check('done check: epic — an archived run whose latest criterion verdict is fail refuses the filing, nothing moved', r.code === 1 && r.err === want && tree(root) === before, JSON.stringify(r.err));
  }
  { // unmarked: run and epic output and effects equal the item-5 baseline loop-archive
    try {
      const old = oldArchive;
      const UNM = (gate) => ({ status: 'done', history: [{ n: 1, intent: 'x', verdict: 'pass', kind: 'criterion', criteria_passed: 1, criterion: 'C1' }, { n: 2, intent: 'x', verdict: 'fail', kind: 'review-fix', criteria_passed: 1, criterion: 'C1' }], ...(gate ? { epic_gate: GATE } : {}) });
      const shapes = {
        'run, unmarked done': [{ live: { item: null, id: 'u1', state: UNM(false) }, epic: false }, (dir) => ['run', '--dir', dir]],
        'run --dry-run, unmarked done': [{ live: { item: null, id: 'u1', state: UNM(false) }, epic: false }, (dir) => ['run', '--dir', dir, '--dry-run']],
        'epic, unmarked runs, live gated': [{ live: { item: 2, id: 'u2', state: UNM(true) }, archived: [{ item: 1, id: 'u1', state: UNM(false) }] }, (dir) => ['epic', '--dir', dir, '--slug', 'demo']],
        'epic, unmarked runs, no gate': [{ archived: [{ item: 1, id: 'u1', state: UNM(false) }, { item: 2, id: 'u2', state: UNM(false) }] }, (dir) => ['epic', '--dir', dir, '--slug', 'demo']],
      };
      for (const [label, [spec, argsFor]] of Object.entries(shapes)) {
        const a = project(spec); const b = project(spec);
        writeFileSync(join(a.root, 'src', 'a.mjs'), 'changed\n'); writeFileSync(join(b.root, 'src', 'a.mjs'), 'changed\n');
        const ra = old(...argsFor(a.dir)); const rb = archive(...argsFor(b.dir));
        const n = (s, p) => s.split(p.root).join('<root>');
        const ok = ra.code === rb.code && n(ra.out, a) === n(rb.out, b) && n(ra.err, a) === n(rb.err, b) && tree(a.root) === tree(b.root);
        check(`done check: ${label} — same output and effects as the baseline loop-archive`, ok, `old ${ra.code} ${ra.err} | new ${rb.code} ${rb.err}`);
      }
    } finally { rmSync(BT, { recursive: true, force: true }); }
  }
}

for (const d of cleanup) rmSync(d, { recursive: true, force: true });
{ // help is asked for, not a run to file; the value of an option asks for nothing
  { const r = spawnSync('node', [join(HERE, 'loop-archive.mjs'), 'epic', '--slug', 'help', '--dry-run', '--dir', join(tmpdir(), 'none-there')], { encoding: 'utf8' }); check('help: an epic of that name is filed, not explained', !r.stdout.startsWith('loop-archive — ') && r.status !== 0, r.stdout + r.stderr); }
  for (const args of [['run', '--help'], ['--help'], ['help'], ['run', '-h'], ['prune', '--yes', '--help'], ['epic', '--slug', 'x', '--help'], ['run', '--dir', '<dir>', '--help']]) {
    const dir = loopDir();
    const before = readdirSync(dir, { recursive: true }).sort().join('\n');
    const r = spawnSync('node', [SCRIPT, ...args.map((a) => (a === '<dir>' ? dir : a))], { cwd: dirname(dir), encoding: 'utf8' });
    check(`help: \`${args.join(' ')}\` prints it and moves nothing`, r.status === 0 && r.stdout.startsWith('loop-archive — ') && r.stderr === '' && readdirSync(dir, { recursive: true }).sort().join('\n') === before, `${r.status} ${r.stdout.slice(0, 80)} ${r.stderr}`);
  }
}

console.log(failed === 0 ? '\nall archive checks passed' : `\n${failed} archive check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
