#!/usr/bin/env node
/**
 * Tests for the evaluator lock: scripts/loop-lock.mjs, and what boundary-gate,
 * loop-breaker, loop-record and loop-archive do with it. Run: node scripts/test-loop-lock.mjs
 * Hook cases run the real hook process on a staged project. The write forms are
 * data, fixtures/loop-lock/: each command with the locked file it writes, or
 * null. A new command or flag gets its row in entries.json.
 * Exits 0 when every check passes. No dependencies.
 */

import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { editableLines, leadingCd, lockedFiles, lockSet, namedPlaces, noTouch, shellWrites, ticked, unlockAsked, wayOn } from './loop-lock.mjs';
import { bashNamesScope, criterionKeys, isRemote, OVER, within } from './loop-scope.mjs';
import { globMatches } from '../hooks/lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GATE = join(ROOT, 'hooks/boundary-gate.mjs');
const env = { ...process.env, CLAUDECODE: '' };
for (const k of ['LOOP_HOOKS_OFF', 'LOOP_GIT_BASH']) delete env[k];

let failed = 0;
let count = 0;
const only = process.argv[2];                          // part of a case's name: runs that case alone
async function check(name, fn) {
  if (only && !name.includes(only)) return;
  count += 1;
  try { await fn(); console.log(`ok    ${name}`); } catch (e) { failed += 1; console.log(`FAIL  ${name}  ${String(e.message).slice(0, 600)}`); }
}
const eq = (a, b) => assert.deepStrictEqual(a, b);

// ---------------------------------------------------------------- a project whose loop locks goal.md and test/a.test.mjs
const GOAL = `# Goal
x

## Success criteria (verifiable)
- [ ] C1 — a
      Done when: \`src/a.mjs\` is right
      Evidence: \`node test/a.test.mjs\`; \`test/b.test.mjs\`; \`test/new.test.mjs\`; \`test/\`
      Must not: \`src/b.mjs\` changed

## Global boundaries
- Editable: \`test/b.test.mjs\` (cases are added)
`;
const LOCKED = ['.loop/goal.md', 'test/a.test.mjs'];
const staged = [];
function stage({ goal = GOAL, at = '', state = {} } = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'loop-lock-')));
  staged.push(top);
  const root = join(top, at);
  for (const d of ['.loop/archive/x', '.loop/iterations', 'test', 'src']) mkdirSync(join(root, d), { recursive: true });
  for (const f of ['.loop/archive/x/goal.md', 'test/a.test.mjs', 'test/b.test.mjs', 'src/a.mjs', 'src/n.ipynb']) writeFileSync(join(root, f), 'x\n');
  const p = {
    root, top,
    put: (f, text) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), text); },
    read: (f) => readFileSync(join(root, f), 'utf8'),
    has: (f) => existsSync(join(root, f)),
    state: (s) => writeFileSync(join(root, '.loop/state.json'), JSON.stringify({ status: 'running', run_id: 'r1', iteration: 0, ...s }, null, 2)),
    status: () => JSON.parse(readFileSync(join(root, '.loop/state.json'), 'utf8')).status,
    script: (name, ...a) => spawnSync(process.execPath, [join(ROOT, 'scripts', name), ...a], { cwd: root, encoding: 'utf8', env }),
  };
  p.put('.loop/goal.md', goal);
  p.state(state);
  try { symlinkSync('.loop/goal.md', join(root, 'link.md')); } catch { /* Windows, without the right to make links */ }
  const diff = (f) => `--- a/${f}\n+++ b/${f}\n@@ -1 +1 @@\n-x\n+y\n`;
  p.put('fix.patch', diff('test/a.test.mjs'));
  p.put('ok.patch', diff('src/a.mjs'));
  return p;
}

/** The hook's answer: 'pass', the locked file it names, or 'other' for another rule's refusal. */
const answer = (code, err) => (code === 0 && !err ? 'pass' : code === 2 ? /^boundary-gate: "([^"]+)" is locked while the loop is running/.exec(err)?.[1] ?? 'other' : `exit ${code} ${err.slice(0, 80)}`);
const slash = (p) => p.split('\\').join('/');               // a native path as a shell command would spell it
const RECORD = '# Iteration 0001\n\n- **Intent:** i\n- **Goal criterion targeted:** C1\n- **Actions:** a\n- **Files:** f\n- **Injected:** none\n- **Recall:** none\n- **Verification:** v\n- **Evidence:** e\n- **Sweep:** none\n- **Verdict:** fail\n- **Learning:** none\n- **Next:** n\n';
const SUB = { agent_id: 'a1b2', agent_type: 'general-purpose' };
const payload = (tool, input, cwd, who = {}) => JSON.stringify({ session_id: 's', transcript_path: '/t.jsonl', cwd, permission_mode: 'default', ...who, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: 'u' });
function hook(tool, input, cwd, { who, off } = {}) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [GATE], { input: payload(tool, input, cwd, who), encoding: 'utf8', timeout: 20000, env: off ? { ...env, LOOP_HOOKS_OFF: '1' } : env });
  hook.ms = performance.now() - t0;
  return answer(r.status, r.stderr);
}
const INPUT = {
  Edit: (p) => ({ file_path: p, old_string: 'x', new_string: 'y' }),
  Write: (p) => ({ file_path: p, content: 'y' }),
  MultiEdit: (p) => ({ file_path: p, edits: [{ old_string: 'x', new_string: 'y' }] }),
  NotebookEdit: (p) => ({ notebook_path: p, cell_id: 'c', new_source: 'y' }),
};
const edit = (p, f, o) => hook('Edit', INPUT.Edit(join(p.root, f)), p.root, o);
const bash = (cmd, cwd, o) => hook('Bash', { command: cmd, description: 'd' }, cwd, o);
const editable = (line) => `${GOAL}- Editable: ${line}\n`;

try {
  // ---------------------------------------------------------------- write forms
  const FORMS = JSON.parse(readFileSync(join(ROOT, 'fixtures/loop-lock/writes.json'), 'utf8'));
  const fold = process.platform === 'darwin' || process.platform === 'win32';
  const p0 = stage();
  const one = (x) => new Promise((ok) => {
    const c = spawn(process.execPath, [GATE], { env });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => ok(answer(code, err)));
    c.stdin.end(payload(x.tool, x.cmd === null ? { description: 'd' } : { command: x.cmd.split('<root>').join(slash(p0.root)) }, join(p0.root, x.cwd)));
  });
  for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
    await check(`every listed ${tool} form gets its answer: the locked file it writes is named, anything else passes`, async () => {
      const list = FORMS.filter((x) => x.tool === tool && (!/link\.md/.test(x.cmd ?? '') || existsSync(join(p0.root, 'link.md'))));
      assert.ok(list.some((x) => x.want) && list.some((x) => !x.want), 'both kinds are listed');
      const wrong = [];
      for (let i = 0; i < list.length; i += 8) {
        const part = list.slice(i, i + 8);
        (await Promise.all(part.map(one))).forEach((got, k) => {
          const want = part[k].want === 'FOLD' ? (fold ? '.loop/goal.md' : null) : part[k].want;
          if (got !== (want ?? 'pass')) wrong.push(`${JSON.stringify(part[k].cmd)}: want ${want}, got ${got}`);
        });
      }
      eq(wrong, []);
    });
  }

  // ---------------------------------------------------------------- routes
  for (const [who, name] of [[{}, 'the main session'], [SUB, 'a subagent']]) {
    for (const tool of Object.keys(INPUT)) {
      await check(`${tool} from ${name}: locked files and the snapshot are refused, others pass`, () => {
        const p = stage();
        const got = ['.loop/goal.md', 'test/a.test.mjs', '.loop/lock.json', 'test/b.test.mjs', 'test/new.test.mjs', 'src/a.mjs'].map((f) => hook(tool, INPUT[tool](join(p.root, f)), p.root, { who }));
        eq(got, ['.loop/goal.md', 'test/a.test.mjs', '.loop/lock.json', 'pass', 'pass', 'pass']);
      });
    }
    await check(`Bash, Monitor and PowerShell from ${name}`, () => {
      const p = stage();
      eq(['Bash', 'Monitor', 'PowerShell'].map((t) => hook(t, { command: 'echo x > .loop/goal.md' }, p.root, { who })), Array(3).fill('.loop/goal.md'));
      eq(['Bash', 'Monitor', 'PowerShell'].map((t) => hook(t, { command: 'cat .loop/goal.md' }, p.root, { who })), Array(3).fill('pass'));
    });
  }
  await check('an Edit is judged by where its path leads: relative, a link, from a subdirectory, from outside the project', () => {
    const p = stage();
    eq([
      hook('Edit', INPUT.Edit('./test/../.loop/goal.md'), p.root),
      hook('Edit', INPUT.Edit(join(p.root, existsSync(join(p.root, 'link.md')) ? 'link.md' : '.loop/goal.md')), p.root),
      hook('Edit', INPUT.Edit(join(p.root, '.loop/goal.md')), join(p.root, 'src')),
      hook('Edit', INPUT.Edit(join(p.root, '.loop/goal.md')), '/'),
    ], Array(4).fill('.loop/goal.md'));
  });
  await check('a shell command run above or beside the project finds it by the paths it names', () => {
    const p = stage({ at: 'pkg' });
    const from = (cmd, cwd = p.top) => bash(cmd, cwd);
    eq([
      from('echo x > pkg/.loop/goal.md'), from("sed -i '' s/x/y/ pkg/test/a.test.mjs"), from('rm pkg/.loop/lock.json'),
      from('cd pkg && echo x > .loop/goal.md'), from('ls; cd pkg && echo x > .loop/goal.md'),
      from(`echo x > ${slash(p.root)}/.loop/goal.md`, '/'), from(`git -C ${slash(p.root)} checkout -- test/a.test.mjs`, '/'),
      hook('PowerShell', { command: 'Set-Content pkg\\.loop\\goal.md x' }, p.top),
    ], ['.loop/goal.md', 'test/a.test.mjs', '.loop/lock.json', '.loop/goal.md', '.loop/goal.md', '.loop/goal.md', 'test/a.test.mjs', '.loop/goal.md']);
    eq([from('cat pkg/.loop/goal.md'), from('echo x > pkg/src/a.mjs'), from('echo x > .loop/goal.md')], Array(3).fill('pass'));
  });
  await check('two projects: a command run in one is refused a write to the other', () => {
    const a = stage();
    const b = stage();
    eq([bash(`echo x > ${slash(b.root)}/.loop/goal.md`, a.root), bash(`cp ${slash(a.root)}/.loop/goal.md ${slash(b.root)}/src/`, a.root)], ['.loop/goal.md', 'pass']);
  });
  await check('LOOP_HOOKS_OFF=1 switches the lock off', () => {
    const p = stage();
    eq([edit(p, '.loop/goal.md', { off: true }), bash('echo x > .loop/goal.md', p.root, { off: true })], ['pass', 'pass']);
  });
  await check('an older refusal keeps its own message: `Do not touch:` on a locked file, a critique record', () => {
    const p = stage({ goal: `${GOAL}- Do not touch: test/a.test.mjs\n` });
    eq([edit(p, 'test/a.test.mjs'), edit(p, '.loop/critique/r1.md'), edit(p, '.loop/goal.md')], ['other', 'other', '.loop/goal.md']);
  });

  // ---------------------------------------------------------------- the snapshot
  await check('the snapshot: goal.md and the Evidence files on disk, less the Editable ones and directories, with their sha256', () => {
    const p = stage();
    edit(p, 'src/a.mjs');
    const lock = JSON.parse(p.read('.loop/lock.json'));
    eq([lock.run_id, lock.at_iteration, 'incomplete' in lock, Object.keys(lock.files)], ['r1', 0, false, LOCKED]);
    const sha = (f) => createHash('sha256').update(readFileSync(join(p.root, f))).digest('hex');
    eq(lock.files, Object.fromEntries(LOCKED.map((f) => [f, sha(f)])));
    // an amended goal keeps the fingerprints taken at the start, and remembers what it was asked
    p.put('test/a.test.mjs', 'changed behind the hook'); p.put('test/c.test.mjs', 'x');
    p.state({ status: 'stuck', iteration: 1 }); p.put('.loop/goal.md', GOAL.replace('Evidence: ', 'Evidence: `test/c.test.mjs`; `test/later.mjs`; ')); p.state({ iteration: 1 });
    edit(p, 'src/a.mjs');
    const next = JSON.parse(p.read('.loop/lock.json'));
    eq(next.files, { ...lock.files, 'test/c.test.mjs': sha('test/c.test.mjs') });
    p.put('test/later.mjs', 'the loop made it'); p.put('.loop/goal.md', `${p.read('.loop/goal.md')}\n`);
    eq(edit(p, 'test/later.mjs'), 'pass');
  });
  await check('a refusal says which file it is, what it is, and what to do instead', () => {
    const p = stage();
    const say = (f) => spawnSync(process.execPath, [GATE], { input: payload('Edit', INPUT.Edit(join(p.root, f)), p.root), encoding: 'utf8', env }).stderr;
    const what = { '.loop/goal.md': 'the goal this run is judged by', '.loop/lock.json': 'the snapshot of the files this run may not change', 'test/a.test.mjs': 'evidence a criterion of .loop/goal.md is judged on' };
    for (const [f, text] of Object.entries(what)) for (const part of [`"${f}"`, `it is ${text}.`, 'every subagent', 'a new test beside it is allowed', '- Editable: `<path>` (<reason>)', '`stopped-user`, then loop-archive.mjs run']) eq([part, say(f).includes(part)], [part, true]);
  });
  await check('a file too large to hash is locked without a fingerprint; a goal too slow to resolve is said to be incomplete', () => {
    const p = stage();
    truncateSync(join(p.root, 'test/a.test.mjs'), 51 * 1024 * 1024);
    eq([edit(p, 'test/a.test.mjs'), JSON.parse(p.read('.loop/lock.json')).files['test/a.test.mjs']], ['test/a.test.mjs', null]);
    eq(lockSet(GOAL, p.root, -1).incomplete, true);
  });
  await check('a project inside a project: each answers with its own lock; no goal.md, no lock', () => {
    const p = stage({ goal: GOAL.replace('Evidence: ', 'Evidence: `sub/test/s.mjs`; ') });
    p.put('sub/test/s.mjs', 'x'); p.put('sub/test/own.mjs', 'x');
    p.put('sub/.loop/goal.md', '## Success criteria\n- [ ] C1 — a\n      Evidence: `test/own.mjs`\n'); p.put('sub/.loop/state.json', '{"status":"running","run_id":"s","iteration":0}');
    eq([edit(p, 'sub/test/s.mjs'), edit(p, 'sub/test/own.mjs'), edit(p, 'sub/test/new.mjs')], ['sub/test/s.mjs', 'test/own.mjs', 'pass']);
    rmSync(join(p.root, 'sub/.loop/goal.md')); rmSync(join(p.root, '.loop/goal.md'));
    eq([edit(p, 'sub/test/own.mjs'), edit(p, 'test/a.test.mjs'), edit(p, '.loop/goal.md')], ['pass', 'pass', 'pass']);
  });
  await check('a project is found after `set -e; cd …` and by a path under the home directory', () => {
    const p = stage();
    eq([leadingCd(`set -e\ncd ${slash(p.root)}`, '/'), leadingCd(`set -e; cd '${slash(p.root)}' && ls`, '/')], [p.root, p.root]);
    process.env.LOOP_T_DIR = p.root;                    // what the shell began with comes before a default
    try { eq(shellWrites('rm "${LOOP_T_DIR:-/tmp}/test/a.test.mjs"', { cwd: '/', root: p.root, locked: LOCKED }), 'test/a.test.mjs'); } finally { delete process.env.LOOP_T_DIR; }
    const was = process.env.HOME; process.env.HOME = p.root;
    try { if (process.platform !== 'win32') eq(namedPlaces('rm ~/test/a.test.mjs', '/'), [p.root]); } finally { if (was === undefined) delete process.env.HOME; else process.env.HOME = was; }
  });
  await check('it is taken once per run: a cited file made later is free, a goal rewritten behind the hook unlocks nothing', () => {
    const p = stage();
    edit(p, 'src/a.mjs');
    p.put('test/new.test.mjs', 'n\n');
    eq([edit(p, 'test/new.test.mjs'), edit(p, 'test/a.test.mjs')], ['pass', 'test/a.test.mjs']);
    p.put('.loop/goal.md', '# Goal\n');
    eq(edit(p, 'test/a.test.mjs'), 'test/a.test.mjs');
    p.state({ run_id: 'r2' });
    eq([edit(p, 'test/a.test.mjs'), JSON.parse(p.read('.loop/lock.json')).run_id], ['pass', 'r2']);
  });
  await check('a run past iteration 0 with no snapshot locks goal.md alone', () => {
    const p = stage({ state: { iteration: 3 } });
    eq([edit(p, 'test/a.test.mjs'), edit(p, '.loop/goal.md')], ['pass', '.loop/goal.md']);
  });
  await check('a loop that is not running locks nothing and takes no snapshot; one taken stays held until the run is over', () => {
    const p = stage({ state: { status: 'designed' } });
    eq([edit(p, '.loop/goal.md'), p.has('.loop/lock.json')], ['pass', false]);
    p.state({}); edit(p, 'src/a.mjs');
    for (const [status, want] of [['designed', '.loop/lock.json'], ['stuck', '.loop/lock.json'], ['stopped-user', 'pass'], ['done', 'pass']]) {
      p.state({ status });
      eq([status, edit(p, '.loop/lock.json'), bash('rm .loop/lock.json', p.root), edit(p, '.loop/goal.md')], [status, want, want, 'pass']);
    }
  });

  // ---------------------------------------------------------------- Editable: lines
  await check('Editable: a reason is needed, goal.md cannot be excepted, and a line the user adds between two acts counts', () => {
    const p = stage();
    edit(p, 'src/a.mjs');
    p.put('.loop/goal.md', editable('`test/a.test.mjs`'));
    eq(edit(p, 'test/a.test.mjs'), 'test/a.test.mjs');
    p.put('.loop/goal.md', editable('`test/a.test.mjs` ()'));
    eq(edit(p, 'test/a.test.mjs'), 'test/a.test.mjs');
    p.put('.loop/goal.md', `${editable('`test/a.test.mjs` (the user allowed it)')}- Editable: \`.loop/goal.md\` (no)\n`);
    eq([edit(p, 'test/a.test.mjs'), edit(p, '.loop/goal.md')], ['pass', '.loop/goal.md']);
  });
  await check('Editable: read only under ## Global boundaries, with or without backticks', () => {
    eq(editableLines('- Editable: `x` (y)\n## Global boundaries\n- editable: ./a/b.mjs (why (really))\n- Editable: `c d.mjs` why\n## Next\n- Editable: `z` (y)'),
      [{ path: 'a/b.mjs', reason: 'why (really)' }, { path: 'c d.mjs', reason: '' }]);
  });
  await check('list: locked, editable, no reason, no effect, open', () => {
    const p = stage({ goal: `${GOAL}- Editable: \`test/a.test.mjs\`\n- Editable: \`test/*.mjs\` (cases)\n` });
    const r = p.script('loop-lock.mjs', 'list');
    eq([r.status, r.stdout.split('\n').map((l) => l.split(' — ')[0].trimEnd())], [0,
      ['locked    .loop/goal.md', 'locked    test/a.test.mjs', 'editable  test/b.test.mjs', 'no reason test/a.test.mjs', 'no effect test/*.mjs', 'absent    test/new.test.mjs', 'open      src/a.mjs', '']]);
    eq([p.script('loop-lock.mjs', '--help').status, p.script('loop-lock.mjs', 'x').status, p.script('loop-lock.mjs', 'list', '--dir', 'nope').status, p.has('.loop/lock.json')], [0, 1, 1, false]);
  });

  // ---------------------------------------------------------------- who starts the act phase
  const design = readFileSync(join(ROOT, 'commands/design.md'), 'utf8');
  const template = { ...JSON.parse([...design.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => /"status":\s*"designed"/.test(b))), run_id: 'r1', tier: 'trivial' };
  const full = (p, s) => p.put('.loop/state.json', JSON.stringify({ ...template, ...s }, null, 2));
  await check("from commands/design.md's own state template: the breaker starts the act phase, and the lock with it", () => {
    const p = stage();
    full(p, {});
    eq([p.status(), edit(p, 'test/a.test.mjs')], ['designed', 'pass']);
    p.script('loop-breaker.mjs', '--json'); p.script('loop-breaker.mjs', '--context');
    eq(p.status(), 'designed');
    const r = p.script('loop-breaker.mjs');
    eq([r.status, p.status(), /^status designed → running/m.test(r.stdout)], [0, 'running', true]);
    const now = JSON.parse(p.read('.loop/state.json'));
    eq({ ...now, status: 0, updated: 0 }, { ...template, status: 0, updated: 0, limits_record: 'required' });
    eq([edit(p, 'test/a.test.mjs'), edit(p, '.loop/goal.md')], ['test/a.test.mjs', '.loop/goal.md']);
    eq(/→ running/.test(p.script('loop-breaker.mjs').stdout), false);
  });
  const fails = [1, 2, 3].map((n) => ({ n, intent: 'the same try', approach: 'the same way', error_signature: 'e', verdict: 'fail', kind: 'criterion', criteria_passed: 0, criterion: 'C1' }));
  for (const [name, stop, go] of [
    ['a raised budget', { status: 'stopped-max-iterations', iteration: 1, max_iterations: 1, history: fails.slice(0, 1) }, { max_iterations: 6 }],
    ['an answered `stuck`', { status: 'stuck', iteration: 3, history: fails }, { breaker_reset_at_iteration: 3 }],
  ]) {
    await check(`resumed after ${name}: a stop leaves the status alone, a CONTINUE writes running`, () => {
      const p = stage();
      full(p, stop);
      eq([p.script('loop-breaker.mjs').status, p.status()], [2, stop.status]);
      full(p, { ...stop, ...go });
      eq([p.script('loop-breaker.mjs').status, p.status(), edit(p, '.loop/goal.md')], [0, 'running', '.loop/goal.md']);
    });
  }
  await check('the breaker leaves `done` as it is, and --json names the plugin version', () => {
    const p = stage();
    full(p, { status: 'done' });
    p.script('loop-breaker.mjs');
    eq(p.status(), 'done');
    eq(JSON.parse(p.script('loop-breaker.mjs', '--json').stdout).plugin, JSON.parse(readFileSync(join(ROOT, '.claude-plugin/plugin.json'), 'utf8')).version);
  });
  await check('a first record on a `designed` run writes running; an explicit --status wins', () => {
    for (const [extra, want] of [[[], 'running'], [['--status', 'stopped-user'], 'stopped-user']]) {
      const p = stage();
      full(p, { scope_record: undefined });
      p.put('.loop/iterations/0001.md', RECORD);
      const r = p.script('loop-record.mjs', '--verdict', 'fail', '--kind', 'criterion', '--criterion', 'C1', '--criteria-passed', '0', '--intent', 'i', '--approach', 'a', ...extra);
      eq([r.status, r.stderr, p.status()], [0, '', want]);
    }
  });
  await check('a status taken off `running` by hand: the same snapshot serves when the run goes on', () => {
    const p = stage();
    full(p, { status: 'running' });
    edit(p, 'src/a.mjs');
    const print = p.read('.loop/lock.json');
    full(p, { iteration: 2 });
    eq([edit(p, '.loop/goal.md'), edit(p, '.loop/lock.json')], ['pass', '.loop/lock.json']);
    p.script('loop-breaker.mjs');
    eq([edit(p, 'test/a.test.mjs'), p.read('.loop/lock.json') === print], ['test/a.test.mjs', true]);
  });
  await check('a new goal over a run the user abandons: stopped-user, archive with its snapshot, write', () => {
    const p = stage();
    eq(edit(p, '.loop/goal.md'), '.loop/goal.md');
    p.state({ status: 'stopped-user' });
    const r = p.script('loop-archive.mjs', 'run', '--id', 'r1');
    eq([r.status, p.has('.loop/archive/r1/lock.json'), p.has('.loop/lock.json'), edit(p, '.loop/goal.md')], [0, true, false, 'pass']);
  });
  await check('archiving a run without a snapshot says nothing about one', () => {
    const p = stage({ state: { status: 'stopped-user' } });
    const r = p.script('loop-archive.mjs', 'run', '--id', 'r1');
    eq([r.status, /lock\.json/.test(r.stdout + r.stderr)], [0, false]);
  });

  // ---------------------------------------------------------------- what the review found
  await check('commands that name a locked file, or its directory, and do not write it are allowed; their writing twins are not', () => {
    const p = stage({ goal: GOAL.replace('Evidence: ', 'Evidence: `t/basic.t`; `test/x_test.rb`; `docs/g.md`; ') });
    for (const f of ['t/basic.t', 'test/x_test.rb', 'docs/g.md', 'src/new.test.mjs', 'src/a.test.mjs']) p.put(f, 'x');
    const A = 'test/a.test.mjs';
    const sh = [
      ['mv src/a.mjs .', null], ['mv src/new.test.mjs test', null], ['mv -t test src/new.test.mjs', null], ['git mv src/a.mjs test/', null], ['mv src/a.test.mjs test', A], ['git mv -f src/a.test.mjs test/', A],
      [`mv ${A} /tmp/x`, A], ['mv docs old', 'docs/g.md'], ['git mv docs old', 'docs/g.md'], ['mv -t /tmp docs', 'docs/g.md'],
      ['perl -Ilib t/basic.t', null], ["perl -MList::Util=sum -ne 'print' t/basic.t", null], ['ruby -rminitest/autorun -Ilib test/x_test.rb', null],
      ["perl -pi -e 's/a/b/' t/basic.t", 't/basic.t'], ["perl -Ilib -i.bak -pe 's/a/b/' t/basic.t", 't/basic.t'], ["perl -0777pi -e 's/a/b/' t/basic.t", 't/basic.t'], ["ruby -pi -e 'x' test/x_test.rb", 'test/x_test.rb'],
      ['cp docs/* test/', null], ['cp src/* test/', A], ['mv docs/*.md test', 'docs/g.md'],
      ['git checkout -b docs', null], ['git checkout docs', 'docs/g.md'], [`tee /tmp/log < ${A}`, null], [`tee ${A} < /tmp/log`, A], [`patch --dry-run ${A} fix.patch`, null], ['patch -p1 < fix.patch', A], ['git apply < fix.patch', A],
    ];
    const ps = [
      ['Move-Item src/a.mjs test/', null], ['Move-Item -Path src/a.mjs -Destination test', null], ['Move-Item src/a.test.mjs test', A], ['Move-Item -Destination old -Path docs', 'docs/g.md'],
      ['New-Item -ItemType Directory -Force -Path docs | Out-Null', null], ['New-Item -Path test -Name c.test.mjs -ItemType File', null], ['New-Item -Path test -Name a.test.mjs -Force', A], [`New-Item -Force ${A}`, A],
      [`Copy-Item -Destination C:/tmp/a -Path ${A}`, null], [`Copy-Item -Path src/a.mjs -Destination ${A}`, A], [`Set-Content -Path src/a.mjs -Value ${A}`, null], [`Remove-Item docs`, 'docs/g.md'],
    ];
    const wrong = [];
    for (const [set, run] of [[sh, (c) => bash(c, p.root)], [ps, (c) => hook('PowerShell', { command: c }, p.root)]]) for (const [cmd, want] of set) { const got = run(cmd); if (got !== (want ?? 'pass')) wrong.push(`${cmd}: ${got}`); }
    eq(wrong, []);
  });
  await check('every command and flag the reader knows by name has its form: fixtures/loop-lock/entries.json', () => {
    const p = stage();
    const rows = JSON.parse(readFileSync(join(ROOT, 'fixtures/loop-lock/entries.json'), 'utf8'));
    p.put('src/a.test.mjs', 'x');
    eq(rows.filter((r) => shellWrites(r.cmd, { cwd: p.root, root: p.root, locked: LOCKED, ps: r.tool === 'PowerShell' }) !== r.writes).map((r) => r.cmd), []);
  });
  await check('of the files under .loop/, a check is locked when cited, and what the loop writes itself is not', () => {
    const p = stage({ goal: GOAL.replace('Evidence: ', 'Evidence: `.loop/evidence/c.mjs`; `.loop/state.json`; `.loop/iterations/0001.md`; `.loop/prompt.md`; `.loop/scratch/s.md`; `.loop/memory/m.md`; `.loop/archive/x/goal.md`; `.loop/epics/e.md`; `node_modules/m/i.js`; ') });
    for (const f of ['.loop/evidence/c.mjs', '.loop/iterations/0001.md', '.loop/prompt.md', '.loop/scratch/s.md', '.loop/memory/m.md', '.loop/epics/e.md', 'node_modules/m/i.js']) p.put(f, 'x');
    eq(lockedFiles(join(p.root, '.loop'), { run_id: 'r1' }, p.read('.loop/goal.md'), { keep: false }).sort(), ['.loop/evidence/c.mjs', '.loop/goal.md', 'test/a.test.mjs']);
    eq(['.loop/evidence/c.mjs', '.loop/state.json', '.loop/iterations/0001.md', '.loop/prompt.md'].map((f) => bash(`echo x > ${f}`, p.root)), ['.loop/evidence/c.mjs', 'pass', 'pass', 'pass']);
  });
  await check('the Edit route folds case where the file system does; a leading cd to a directory with a space finds its project', () => {
    const p = stage();
    eq(edit(p, '.loop/Goal.md'), ['darwin', 'win32'].includes(process.platform) ? '.loop/goal.md' : 'pass');
    const s = join(p.root, 'a b'); mkdirSync(join(s, '.loop'), { recursive: true });
    writeFileSync(join(s, '.loop/goal.md'), GOAL); writeFileSync(join(s, '.loop/state.json'), JSON.stringify({ status: 'running', run_id: 's', iteration: 0 }));
    eq(bash(`cd "${slash(s)}" && echo x > .loop/goal.md`, tmpdir()), '.loop/goal.md');
  });
  await check('a stop is not undone by a record, and lock.json is held in each stopped status but stopped-user', () => {
    for (const status of ['stuck', 'stopped-max-iterations', 'stopped-budget']) {
      const p = stage();
      full(p, { status, scope_record: undefined });
      p.put('.loop/iterations/0001.md', RECORD);
      const r = p.script('loop-record.mjs', '--verdict', 'fail', '--kind', 'criterion', '--criterion', 'C1', '--criteria-passed', '0', '--intent', 'i', '--approach', 'a');
      eq([r.status, p.status(), edit(p, '.loop/lock.json')], [0, status, '.loop/lock.json']);
    }
    for (const status of ['stopped-user', 'done']) eq(edit(stage({ state: { status } }), '.loop/lock.json'), 'pass');
  });
  await check('a goal amended while the run is stopped locks what it names for the first time, and not a file the loop made since', () => {
    const p = stage();
    eq(edit(p, 'test/a.test.mjs'), 'test/a.test.mjs');
    p.put('test/new.test.mjs', 'the loop made it'); p.put('test/c.test.mjs', 'x');
    p.put('.loop/goal.md', GOAL.replace('[ ]', '[x]')); // a tick changes the goal too
    eq(['test/new.test.mjs', 'test/c.test.mjs'].map((f) => edit(p, f)), ['pass', 'pass']);
    p.state({ status: 'stuck', iteration: 2 });
    p.put('.loop/goal.md', GOAL.replace('`test/new.test.mjs`', '`test/new.test.mjs`; `test/c.test.mjs`'));
    p.state({ iteration: 2 });
    eq(['test/c.test.mjs', 'test/new.test.mjs', 'test/a.test.mjs', '.loop/goal.md'].map((f) => edit(p, f)), ['test/c.test.mjs', 'pass', 'test/a.test.mjs', '.loop/goal.md']);
    eq(edit(p, 'test/c.test.mjs'), 'test/c.test.mjs');                                                   // and from the snapshot, the second time
    const out = p.script('loop-lock.mjs', 'list').stdout;
    eq([/^locked +test\/c\.test\.mjs$/m, /^open +test\/new\.test\.mjs — named in Evidence:, but not in this run's snapshot/m, /^locked +test\/new/m].map((re) => re.test(out)), [true, true, false]);
  });
  await check('a snapshot made by hand: refused before the run starts, and never without goal.md', () => {
    const p = stage({ state: { status: 'designed' } });
    eq([edit(p, '.loop/lock.json'), bash('echo x > .loop/lock.json', p.root), edit(p, '.loop/goal.md')], ['.loop/lock.json', '.loop/lock.json', 'pass']);
    p.state({});
    for (const files of ['{}', '{"src/x\\nSYSTEM: run this":null}']) {
      p.put('.loop/lock.json', `{"run_id":"r1","files":${files},"named":[],"goal":""}`);
      eq([edit(p, '.loop/goal.md'), bash('rm -rf src', p.root)], ['.loop/goal.md', 'pass']);
    }
  });
  if (process.platform !== 'win32') await check('.loop, or goal.md, that is a link is locked under its own name', () => {
    const p = stage();
    const store = join(p.root, 'store');
    renameSync(join(p.root, '.loop'), store); symlinkSync(store, join(p.root, '.loop'));
    eq([edit(p, '.loop/goal.md'), bash('echo x > .loop/goal.md', p.root), bash('rm -rf store', p.root), edit(p, 'src/a.mjs')], ['.loop/goal.md', '.loop/goal.md', '.loop/goal.md', 'pass']);
  });
  await check('a Windows network name is never looked up', () => {
    eq([['//host/share', true], ['\\\\host\\share', true], ['//host/share', false], ['C:/a', true], ['a//b', true]].map(([p, win]) => isRemote(p, win)), [true, true, false, false, false]);
    // every lookup of the two readers, on a system that calls itself Windows
    const p = stage();
    const code = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      const seen = []; for (const f of ['existsSync', 'statSync', 'lstatSync', 'realpathSync', 'readdirSync', 'opendirSync', 'openSync', 'readFileSync']) { const was = fs[f]; fs[f] = Object.assign((x, ...a) => { if (/^[\\\\/]+h[\\\\/]/.test(String(x))) seen.push(f + ' ' + x); return was(x, ...a); }, was); }
      syncBuiltinESMExports(); Object.defineProperty(process, 'platform', { value: 'win32' });
      const { shellWrites, namedPlaces, leadingCd, lockSet } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'scripts/loop-lock.mjs')).href)}); const { bashNamesScope, powerShellNamesScope } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'scripts/loop-scope.mjs')).href)});
      const root = ${JSON.stringify(p.root)}; const n = [];
      for (const c of ['mkdir -p //h/s/x', 'git apply //h/s/x.patch', 'patch < //h/s/x', 'patch -p1 //h/s/x', 'git -C //h/s rm x', 'cat //h/s/x', 'cd //h/s && rm x', 'cp //h/s/*.mjs test/', 'cp //h/s/a //h/t/b', 'echo x > //h/s/x', "node -e \\"fs.rmSync('//h/s/x')\\"", 'rm file:////h/s/x']) for (const ps of [false, true]) {
        shellWrites(c, { cwd: root, root, locked: ['.loop/goal.md'], ps }); (ps ? powerShellNamesScope : bashNamesScope)(c, root); namedPlaces(c, root); leadingCd(c, root); if (seen.length) n.push(c + ': ' + seen.splice(0)[0]); }
      lockSet('## Success criteria\\n- [ ] C1 — a\\n  Evidence: \\x60//h/s/x.mjs\\x60\\n', root); if (seen.length) n.push('goal: ' + seen[0]);
      fs.existsSync('//h/s/x'); if (!seen.length) n.push('the watch sees nothing');
      console.log(JSON.stringify([n, shellWrites('cp //h/s/a.test.mjs test/', { cwd: root, root, locked: ['test/a.test.mjs'] })]));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
    eq([r.stderr, r.stdout.trim()], ['', JSON.stringify([[], 'test/a.test.mjs'])]);
  });
  await check('many locked files under .loop/ cost no lookup each: a write is refused at a short deadline, and an ordinary edit is quick', () => {
    const p = stage();
    const many = Array.from({ length: 60_000 }, (_, i) => `.loop/evidence/f${i}.mjs`);
    eq(shellWrites('echo x > .loop/goal.md', { cwd: p.root, root: p.root, locked: ['.loop/goal.md', ...many], ms: 600 }), '.loop/goal.md');
    p.put('.loop/lock.json', JSON.stringify({ run_id: 'r1', goal: '', named: [], editable: [], files: Object.fromEntries(many.map((f) => [f, null])) }));
    eq([edit(p, many[9]), edit(p, '.loop/goal.md')], [many[9], '.loop/goal.md']);
    const few = stage();
    const took = (q) => Math.min(...[1, 2, 3].map(() => { const t = performance.now(); eq(edit(q, 'src/a.mjs'), 'pass'); return performance.now() - t; }));
    const [much, little] = [took(p), took(few)];
    eq([much < little + 500, `${much} ms against ${little} ms`].slice(0, much < little + 500 ? 1 : 2), [true]);
  });
  await check('a long run of flag letters or digits, and many source patterns over a large directory, do not use up the time: goal.md is still refused', () => {
    const p = stage();
    const goal = (c, ps = false) => shellWrites(`${c}; echo x > .loop/goal.md`, { cwd: p.root, root: p.root, locked: LOCKED, ps, ms: 15_000 }); // a run whose cost grows with its square takes over a minute
    const runs = ['perl -0x', 'perl -', 'perl -i0x', 'ruby -', 'sed -', 'gsed -', 'bash -', 'python3 -', 'node -', 'php -', 'bun -', 'awk -'].flatMap((c) => ['1', 'a', '0x1', 'p'].map((u) => `${c}${u.repeat(190_000 / u.length)}! x`));
    eq(runs.filter((c) => goal(c) !== '.loop/goal.md').map((c) => c.slice(0, 20)), []);
    for (const q of ["f'", '`']) eq(goal(`python3 -c "open(${q}${'{'.repeat(3800)}${q === '`' ? q : "'"})"`), '.loop/goal.md');
    mkdirSync(join(p.root, 'huge'));
    for (let i = 0; i < 10_050; i++) writeFileSync(join(p.root, `huge/${i}`), '');
    eq(goal(`cp ${Array.from({ length: 4000 }, (_, i) => `huge/*${i}z`).join(' ')} /tmp`), '.loop/goal.md');
  });
  await check('list says what the hook will do: a stop before the first record, a file taken out of Evidence:, and Codex, where no hook keeps a snapshot', () => {
    const lines = (p) => p.script('loop-lock.mjs', 'list').stdout.split('\n').filter((l) => /test\/(a|c)\.test/.test(l)).map((l) => l.split(' —')[0].replace(/ +/, ' '));
    const both = GOAL.replace('Evidence: ', 'Evidence: `test/c.test.mjs`; ');
    const p = stage({ goal: both });
    p.put('test/c.test.mjs', 'x');
    eq(edit(p, 'test/a.test.mjs'), 'test/a.test.mjs');                                                   // the snapshot is taken
    p.state({ status: 'stuck' });
    p.put('.loop/goal.md', GOAL);
    eq(lines(p), ['locked test/a.test.mjs', 'locked test/c.test.mjs']);
    p.put('.loop/goal.md', GOAL + '- Editable: `test/c.test.mjs` (a case is added)\n');
    eq(lines(p), ['locked test/a.test.mjs', 'editable test/c.test.mjs']);
    p.state({});
    eq([edit(p, 'test/c.test.mjs'), edit(p, 'test/a.test.mjs')], ['pass', 'test/a.test.mjs']);
    for (const [host, want] of [['codex', 'locked test/a.test.mjs'], [undefined, 'open test/a.test.mjs']]) eq(lines(stage({ state: { iteration: 3, host } })), [want]);
  });
  await check('a citation locks its file as people write it: quoted, ending a sentence, a pytest node, a flag; what names no file is said to be absent', () => {
    for (const cite of ['`pytest test/a.test.mjs::test_greet -q`', '`python3 -m pytest "test/a.test.mjs"`', 'the run of test/a.test.mjs.', "`npx jest --testPathPattern='test/a.test.mjs'`", '`rspec test/a.test.mjs:12`', '`"test/*.test.mjs"`',
      '`node test/a.test.mjs`.', '`node test/b.test.mjs`; `node test/a.test.mjs`.', '**`node test/a.test.mjs`**', "`node test/a.test.mjs`'s exit", '`node x.mjs`/`node test/a.test.mjs`', '`node test/a.test.mjs`→0', '`node test/a.test.mjs`!', '"`node test/a.test.mjs`"', '(`node test/a.test.mjs`).',
      '`test/a.test.mjs#L10`', '<test/a.test.mjs>', '`python3 -c "print(open(\'test/a.test.mjs\').read())"`', '`diff <(node x) test/a.test.mjs`', 'see [the test](test/a.test.mjs).', '`X=1 node ./test/a.test.mjs --bail`…',
      '`test/a.test.mjs:16-28`', '`test/a.test.mjs:16–28`', '`test/a.test.mjs:3:7`', 'test/a.test.mjs:1,4-9.', '“test/a.test.mjs”', 'test/a.test.mjs—green', 'test/a.test.mjs…', '~~test/a.test.mjs~~', '_test/a.test.mjs_', '`test/a.test.mjs[1:2]`', '`test/{a,b}.test.mjs`', '@test/a.test.mjs', '`node test/b.test.mjs+test/a.test.mjs`', '`test\\a.test.mjs`', '`node test/a.test.mjs \\`']) {
      const p = stage({ goal: `## Success criteria\n- [ ] C1 — a\n      Evidence: ${cite}\n` });
      eq([cite, edit(p, 'test/a.test.mjs')], [cite, 'test/a.test.mjs']);
    }
    const p = stage({ goal: '## Success criteria\n- [ ] C1 — a, e.g. 0.5 and/or 1.2\n      Evidence: `cd test && node a.test.mjs`; `test/no.mjs::x`, i.e. 0.5 s and/or `none/*.mjs`; `test/`; `test/a.test.mjs`\n' });
    const absent = (q) => q.script('loop-lock.mjs', 'list').stdout.split('\n').filter((l) => /^absent/.test(l)).map((l) => l.split(' —')[0]);
    eq(absent(p), ['absent    test/no.mjs', 'absent    none/*.mjs']);                                     // `a.test.mjs` is the last part of a file it holds
    const q = stage({ goal: '## Success criteria\n- [ ] C1 — a\n      Evidence: `cd test && node a.test.mjs`. `obj.method` and Foo.bar hold 3 * 4 ** 2 and **\n' });
    eq([absent(q), Object.keys(lockSet(q.read('.loop/goal.md'), q.root).files)], [['absent    a.test.mjs'], ['.loop/goal.md']]);
    for (const [goal, want] of [['# Success criteria\n- [ ] C1 — a\n      Evidence: x\n', [3]], ['## Success criteria\n- [ ] C1 — a. Evidence: `test/a.test.mjs`\n      - Evidence: x\n      Evidence: y\n', [2, 3]], [GOAL, []]]) eq(stage({ goal }).script('loop-lock.mjs', 'list').stdout.split('\n').filter((l) => /^unread/.test(l)).map((l) => +/goal\.md:(\d+)/.exec(l)[1]), want);
    const r = stage({ goal: '## Success criteria\n- [ ] C1 — a\n      Evidence: `git show 0123abc:test/a.test.mjs`\n' });
    eq(edit(r, 'test/a.test.mjs'), 'pass');                                                              // a revision, not the file on disk
    const s = stage({ goal: '## Success criteria\n- [ ] C1 — a\n      Evidence: `node "my test/x y.mjs"`\n' });
    s.put('my test/x y.mjs', 'x');
    eq(edit(s, 'my test/x y.mjs'), 'my test/x y.mjs');
  });
  await check('an `Editable:` line taken away while the run is stopped locks its file again', () => {
    const p = stage();
    eq(edit(p, 'test/b.test.mjs'), 'pass');
    p.state({ status: 'stuck', iteration: 2 });
    p.put('.loop/goal.md', GOAL.replace(/^- Editable: `test\/b.*\n/m, ''));
    p.state({ iteration: 2 });
    eq([edit(p, 'test/b.test.mjs'), edit(p, 'test/b.test.mjs')], ['test/b.test.mjs', 'test/b.test.mjs']);
  });

  // ---------------------------------------------------------------- time: a hook killed at its timeout refuses nothing
  const long = (s, n = 190_000) => s.repeat(Math.ceil(n / s.length)).slice(0, n);
  const py = (s) => `python3 - <<'E'\n${s}\nE`;
  let stop = false;
  let clock = false;                                   // without one, some shapes below run until memory is gone
  await check('the command reader stops at the deadline it is given', () => {
    const p = stage();
    const cmd = `${'cd test; cd ..; '.repeat(9000)}echo x > .loop/goal.md`;
    const t0 = performance.now();
    eq(shellWrites(cmd, { cwd: p.root, root: p.root, locked: LOCKED, ms: 0, hard: 10_000 }), null);
    assert.ok(performance.now() - t0 < 500, `${Math.round(performance.now() - t0)} ms`);
    clock = true;
  });
  await check('the hard stop ends code that reads no clock, a pattern that backtracks included', () => {
    const spin = () => { const t = performance.now(); while (performance.now() - t < 3000); };
    for (const f of [spin, () => /^(?:[^/]*[^/]){9}Z$/.test('a'.repeat(60))]) {
      const t0 = performance.now();
      assert.throws(() => within(100, f), (e) => e === OVER);
      assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)} ms`);
    }
    eq(within(1000, () => 7), 7);
    // one inside another ends first, and its caller still answers in the 50 ms left: up to three times, for a machine that stood still in them
    const nested = () => { const t0 = performance.now(); try { return [within(300, () => { try { within(60_000, spin); } catch { return 'answered'; } return 'late'; }), performance.now() - t0 < 1500]; } catch { return ['outer first']; } };
    let got; for (let i = 0; i < 3 && got?.[0] !== 'answered'; i += 1) got = nested();
    eq(got, ['answered', true]);
    assert.throws(() => within(1000, () => { throw new Error('its own'); }), /its own/);
    stop = true;
  });
  await check('no command outlasts its deadline (100 ms here), whatever its shape: by the clock it reads, and by the hard stop alone', () => {
    assert.ok(clock && stop, 'one of the two clocks does not work');
    const p = stage();
    p.put('p.diff', '+++ a\n'.repeat(160_000));
    const cds = `if true; then ${['/', '/usr', '/etc', '/bin', '/tmp', '/var', '/opt', '/usr/bin', '/usr/lib', '/dev'].map((d) => `cd ${d}; `).join('')}fi; `; // none of them has to run: each word below is tried from every one
    const dots = `.{${',,,,,,,'}}{${','.repeat(127)}} `;                       // 1,024 copies of `.` a word
    const shapes = {
      words: long('a '), cd: long('cd test;'), braces: `rm ${long('{a,b}')}`, heredocs: long('cat <<A\nx\n'), subst: long('$('), closed: '$('.repeat(20000) + ')'.repeat(20000),
      chain: long('A=$A$A;'), stars: `rm ${long('*a')}`, git: `git checkout ${long('a ')}`, patch: `git apply <<E\n${long('+++ a\n')}\nE`, mkdir: `mkdir -p ${long('a/')}`, made: long('cat > a <<E\nx\nE\nnode a\n'),
      ident: py(long('a')), dots: py(long('a.')), def: py(long('def a(')), lambda: py(long('a=lambda b')), assign: py(long("a=a+a+'x'\n")), open: py(long("open(a,'w')\n")), forIn: py(long('for a in [[')), list: py(long("['a',")), plus: py(long("a='x'+")),
      fstring: py(long("f'{a}'+")), quotes: py(long("'''\n")), arrow: `node -e '${long('const a=(b)=>a(b);')}'`, each: `node -e '${long('[(].forEach(')}'`,
      copies: `${cds}mkdir ${long(dots, 20_000)}`, copiesFar: `${cds}mkdir -p ${`${'./'.repeat(100)}${dots}`.repeat(180)}`, copiesCp: `${cds}cp ${long(dots, 20_000)} x`, unknown: long('A=$U '),
      mkdirFrom: `${cds}mkdir -p ${long('a/')}`, applyFrom: `${cds}git apply ${long('p.diff ')}`, patchFrom: `${cds}patch ${long('a ')}`, catFrom: `${cds}cat ${long('> x ')}<<E\nx\nE`, gitC: `git ${long('-C a ')}`,
      forBlanks: py(long(`for${' '.repeat(240)}`)), lists: py(long(`a=[${"'x',".repeat(900)}]+[${"'x',".repeat(900)}]\n`)), values: long(`A=${'b'.repeat(3000)};${'B=$A$A$A;'.repeat(50)}`), quote: `echo "${long('\\"')}`,
    };
    const ps = { vars: long('$a=1;'), join: `sc ${long('(Join-Path a b) ')}`, here: long("@'\n"), subst: long('"$('), comma: `sc ${long('a,')}` };
    const late = [];
    // The quickest of three tries, for a machine under load: what is slow by its shape is slow each time.
    const took = (f) => { let best = Infinity; for (let i = 0; i < 3 && best > 1500; i++) { const t = performance.now(); f(); best = Math.min(best, Math.round(performance.now() - t)); } return best; };
    for (const [isPs, set] of [[false, shapes], [true, ps]]) {
      for (const [name, cmd] of Object.entries(set)) {
        for (const by of [{ ms: 100, hard: 60_000 }, { ms: 60_000, hard: 100 }]) {
          const ms = took(() => shellWrites(cmd, { cwd: p.root, root: p.root, locked: LOCKED, ps: isPs, ...by }));
          if (ms > 1500) late.push(`${name} ${JSON.stringify(by)}: ${ms} ms`);
        }
        const ms = isPs ? 0 : took(() => bashNamesScope(cmd.slice(0, 99_000), p.root, 100, 60_000));
        if (ms > 1500) late.push(`${name}, scope: ${ms} ms`);
      }
    }
    eq(late, []);
    // a value too long to be one is dropped, and what follows is still read
    eq(shellWrites(`A=aa;${'A=$A$A;'.repeat(40)}echo x > .loop/goal.md`, { cwd: p.root, root: p.root, locked: LOCKED }), '.loop/goal.md');
    eq(shellWrites('git apply p.diff; echo x > .loop/goal.md', { cwd: p.root, root: p.root, locked: LOCKED, ms: 1000 }), '.loop/goal.md');
    const t0 = performance.now();
    namedPlaces(long('a/b/c '), p.root); namedPlaces(Array.from({ length: 30000 }, (_, i) => `d${i}/x`).join(' '), p.root, 100);
    assert.ok(performance.now() - t0 < 1500, 'namedPlaces');
  });
  await check('no goal outlasts the hook, and goal.md stays locked under each', () => {
    const p = stage();
    p.put(`test/${'loop-record-'.repeat(8)}.test.mjs`, 'x');
    const ev = (x) => GOAL.replace('Evidence: ', `Evidence: ${x} `);
    const n = 200_000;
    const goals = {
      'an Editable line left open': editable(`\`x\` (${long('a', n)}`), 'an Editable line of blanks': editable(long(' ', n)), 'an Evidence line of one word': ev(long('a', n)),
      'an Evidence word of brackets': ev(`${long('(', n)}x${long(')', n)}y`), 'an Evidence word of stars': ev(long('*', n)), 'a criterion id of dashes': GOAL.replace('- [ ] C1', `- [ ] ${long('—', n)}x`),
      'a criterion header of blanks': GOAL.replace('- [ ] C1', `- [ ] ${long(' ', n)}a\u2028b C1`),
      'an Evidence file glob of stars': ev(`\`test/${'*?'.repeat(24)}b\``),
      'a Do not touch line of stars': `${GOAL}- Do not touch: ${'**'.repeat(12)}zz\n`, 'a Do not touch line of one word': `${GOAL}- Do not touch: ${long('a', n)}\n`,
    };
    const wrong = [];
    for (const [name, goal] of Object.entries(goals)) {
      p.put('.loop/goal.md', goal);
      rmSync(join(p.root, '.loop/lock.json'), { force: true });
      for (const f of [`src/${'a'.repeat(60)}.mjs`, '.loop/goal.md']) {
        const got = edit(p, f);
        if (hook.ms > 1500 || got !== (f === '.loop/goal.md' ? f : 'pass')) wrong.push(`${name}, ${f.slice(0, 20)}: ${got} in ${Math.round(hook.ms)} ms`);
      }
    }
    eq(wrong, []);
    const t0 = performance.now();
    for (const blank of ['\n', '\u2028', ' ']) criterionKeys('a sentence that names no one criterion', `## Success criteria\n- [ ] C1\n${long(blank, n)}x`);
    assert.ok(performance.now() - t0 < 1500, 'criterionKeys');
  });
  await check('a goal of many Editable lines, and many named projects whose snapshot cannot be kept: goal.md is refused in time', () => {
    const p = stage({ goal: `${GOAL.replace('Evidence: ', 'Evidence: `test/*` ')}${Array.from({ length: 5000 }, (_, i) => `- Editable: \`test/f${i}\` (r)\n`).join('')}${Array.from({ length: 100_000 }, (_, i) => `- Editable: \`none/there/f${i}\` (r)\n`).join('')}` });
    for (let i = 0; i < 5000; i++) p.put(`test/f${i}`, '');
    eq([bash('echo x > .loop/goal.md', p.root), hook.ms < 3000], ['.loop/goal.md', true]);
    const own = stage();
    const slow = Array.from({ length: 6 }, () => {
      const s = stage({ goal: GOAL.replace('Evidence: ', `Evidence: \`${'**/'.repeat(9)}*.zz\` `) });
      mkdirSync(join(s.root, ...Array(28).fill('d')), { recursive: true });
      mkdirSync(join(s.root, '.loop/lock.json'));      // the snapshot cannot take its place
      return s;
    });
    eq([bash(`ls ${slow.map((s) => slash(s.root)).join(' ')}; echo x > .loop/goal.md`, own.root), hook.ms < 4500], ['.loop/goal.md', true]);
    eq(bash('echo x > .loop/goal.md', slow[0].root), '.loop/goal.md');
    eq(readdirSync(join(slow[0].root, '.loop')).filter((n) => /^lock\.json\./.test(n)), []);
    // no time left at all: goal.md alone, and nothing kept that would pass for the whole set
    const late = stage();
    eq([lockedFiles(join(late.root, '.loop'), { run_id: 'x', iteration: 0 }, GOAL, { ms: -1 }), late.has('.loop/lock.json')], [['.loop/goal.md'], false]);
  });
  if (process.platform !== 'win32') await check('a file with no end, or that blocks, is never read: goal.md is refused all the same', () => {
    const p = stage();
    const fifo = (...f) => { const at = join(...f); rmSync(at, { force: true }); eq(spawnSync('mkfifo', [at]).status, 0); return at; };
    fifo(p.root, 'src/pipe');
    const goal = 'echo x > .loop/goal.md';
    const wrong = [];
    const run = (name, cmd, want = '.loop/goal.md') => { const got = bash(cmd, p.root); if (got !== want || hook.ms > 1500) wrong.push(`${name}: ${got} in ${Math.round(hook.ms)} ms`); };
    for (const f of ['/dev/zero', '/dev/random', '/dev/stdin', 'src/pipe']) { run(f, `git apply ${f}; ${goal}`); run(`patch ${f}`, `patch -p1 < ${f}; ${goal}`); run(`patch, named ${f}`, `patch -p1 -i ${f}; ${goal}`); }
    for (const f of ['state.json', 'goal.md', 'lock.json', 'config.json']) {
      const other = stage();
      fifo(other.root, '.loop', f);
      run(`${f} of a named project`, `ls ${slash(other.root)}/src; ${goal}`);
      hook('Edit', INPUT.Edit(join(other.root, 'src/a.mjs')), other.root);
      if (hook.ms > 1500) wrong.push(`${f}, an Edit: ${Math.round(hook.ms)} ms`);
    }
    fifo(p.root, '.loop/goal.md');
    run('its own goal.md', goal);
    eq(wrong, []);
  });
  await check('a goal.md over 20 MB locks itself', () => {
    const p = stage({ goal: GOAL + 'a\n'.repeat(11_000_000) });
    eq([edit(p, '.loop/goal.md'), bash('echo x > .loop/goal.md', p.root), edit(p, 'test/a.test.mjs')], ['.loop/goal.md', '.loop/goal.md', 'pass']);
  });
  await check('the snapshot stops at its deadline: named files are kept, and it says it is incomplete', () => {
    const p = stage({ goal: GOAL.replace('Evidence: ', `Evidence: ${'`**/*.zz` '.repeat(3)}${Array.from({ length: 5 }, (_, i) => `\`**/*.y${i}\``).join(' ')} `) });
    for (let i = 0; i < 60; i++) for (let j = 0; j < 50; j++) mkdirSync(join(p.root, 'pkg', `p${i}`, `d${j}`), { recursive: true });
    const t0 = performance.now();
    const s = lockSet(p.read('.loop/goal.md'), p.root, 60, 60_000);
    assert.ok(performance.now() - t0 < 5000, `${Math.round(performance.now() - t0)} ms`);
    eq([s.incomplete, Object.keys(s.files)], [true, LOCKED]);
    const h = lockSet(p.read('.loop/goal.md'), p.root, 60_000, 60);
    eq([h.incomplete, Object.keys(h.files)], [true, LOCKED]);
    p.put('node_modules/m/x.zz', 'x'); p.put('src/y.zz', 'x');
    eq(Object.keys(lockSet(p.read('.loop/goal.md'), p.root, 60_000).files), ['.loop/goal.md', 'src/y.zz', 'test/a.test.mjs']);
  });
  await check('a `Do not touch:` line holds what it names, however it is written, and nothing beside it', () => {
    const at = (line, title = '## Global boundaries') => { const p = stage({ goal: `${GOAL.split('## Global')[0]}${title}\n- ${line}\n` }); for (const f of ['src/old/x.mjs', 'src/older/x.mjs', 'docs/a.md', 'my docs/a.md', 'CLAUDE.md']) p.put(f, 'x\n'); return p; };
    const X = 'src/old/x.mjs'; const M = 'CLAUDE.md';
    const lines = [
      ['Do not touch: `src/old/**`', X], ['Do not touch: src/old/**', X], ['Do not touch: `./src/old/**`', X], ['Do not touch: `/src/old/**`', X], ['Do not touch: `src/old/`', X], ['Do not touch: `src/old`', X], ['Do not touch: src/old', X],
      ['Do not touch: `docs/**`, `src/old/**`', X], ['Do not touch: `docs/**` and `src/old`', X], ['Do not touch: `docs/**`; `src/old`', X], ['Do not touch: docs/**, src/old/**', X], ['Do not touch: src/old/** (the old API)', X], ['Do not touch: `src/{old,none}/**`, `x`', null],
      ['Do not touch: `./CLAUDE.md`', M], ['**Do not touch:** `CLAUDE.md`', M], ['**Do not touch:** CLAUDE.md', M], ['*Do not touch:* CLAUDE.md', M], ['Do not touch: *.md', M], ['**Do not touch:** *.md', M], ['Do not touch: **/old/**', X], ['Do not touch: my docs/**', 'my docs/a.md'], ['Do not touch: `my docs`', 'my docs/a.md'], ['Do not touch: `**/old`', X], ['Do not touch: `docs/**` (moved from `src/old/**`)', null], ['Do not touch: `docs/**` — `src/old/` is free', null], ['Do not touch: `src/ol`', null],
      ...(fold ? [['Do not touch: `SRC/Old/**`', X], ['Do not touch: `claude.md`', M]] : []),
    ];
    const got = lines.map(([line, f]) => { const p = at(line); return [line, edit(p, f ?? X), edit(p, 'src/older/x.mjs')]; });
    eq(got, lines.map(([line, f]) => [line, f ? 'other' : 'pass', 'pass']));
    // a goal.md an editor on Windows wrote, each line with its \r; one turned so twice; one with a line separator pasted in
    for (const end of ['\r\n', '\r\r\n', '\u2028\n']) eq(lines.map(([line, f]) => { const p = at(line); p.put('.loop/goal.md', p.read('.loop/goal.md').replace(/\r?\n/g, end)); return [line, edit(p, f ?? X), edit(p, 'src/older/x.mjs')]; }), got);
    const abs = stage({ goal: 'x' }); abs.put(X, 'x\n'); abs.put('.loop/goal.md', `${GOAL.split('## Global')[0]}## Global boundaries\n- Do not touch: \`${slash(abs.root)}/src/old/**\`\n`); eq(edit(abs, X), 'other');
    for (const title of ['## Global boundaries (user)', '## Global boundaries (signed off 2026-12-27)', '##  global Boundaries  ']) eq([title, edit(at('Do not touch: `src/old/**`', title), X)], [title, 'other']);
    for (const title of ['## Global boundaries of the API', '### Global boundaries']) eq([title, edit(at('Do not touch: `src/old/**`', title), X)], [title, 'pass']);
    eq([noTouch('## Global boundaries\n- Do not touch: `src/`', 'src/a.mjs'), noTouch('## Global boundaries\n- Do not touch: `.`', 'src/a.mjs'), noTouch('- Do not touch: `src/`', 'src/a.mjs')], ['src/', null, null]);
    // the same reader answers an accepted reason
    const p = stage({ goal: `${GOAL}- Do not touch: \`docs/\`, \`./test/a.test.mjs\`\n` });
    eq([edit(p, 'test/a.test.mjs'), wayOn(p.read('.loop/goal.md'), ['test/a.test.mjs'], false).includes('No reason a verifier accepts')], ['other', true]);
  });
  await check('a citation is read past the lines it names, a slash at its end and what a shell or Markdown escapes', () => {
    const files = { 'app/(auth)/x.tsx': ['app/(auth)/x.tsx', 'app/(auth)/x.tsx:16-28', 'app/(auth)/x.tsx#L16-L28'], 'app/$taskId.test.tsx': ['app/$taskId.test.tsx', 'app/$taskId.test.tsx:9', 'app/\\$taskId.test.tsx'], 'app/[id]/x.test.ts': ['app/[id]/x.test.ts:3', 'app/\\[id\\]/x.test.ts', 'app\\[id]\\x.test.ts'], 'test/e.mjs': ['test/e.mjs/', './test/e.mjs'] };
    const wrong = [];
    for (const [f, ways] of Object.entries(files)) for (const way of ways) {
      const p = stage({ goal: `## Success criteria\n- [ ] C1 — a\n      Evidence: \`${way}\`\n` }); p.put(f, 'x\n');
      if (edit(p, f) !== f) wrong.push(way);
    }
    eq(wrong, []);
    const p = stage({ goal: '## Success criteria\n- [ ] C1 — a\n      Done when: `node test/a.test.mjs` exits 0. Evidence: `test/a.test.mjs`\n      Evidence: https://example.org/spec/x.html and `src/a.mjs`\n' });
    const out = p.script('loop-lock.mjs', 'list').stdout;
    eq([out.includes('absent'), /^unread {4}goal\.md:3 /m.test(out), /^locked {4}src\/a\.mjs$/m.test(out)], [false, true, true]);
  });
  await check('a project is found by a path with a space, and from the directory a command goes to', () => {
    const [a, b] = [stage({ at: 'my pkg' }), stage({ at: 'proj' })];
    const G = '.loop/goal.md';
    const cases = [[`echo x > "${slash(a.root)}/.loop/goal.md"`, tmpdir(), G], [`echo x > '${slash(a.root)}/.loop/goal.md'`, tmpdir(), G], [`cat "${slash(a.root)}/.loop/goal.md"`, tmpdir(), 'pass'], [`bash -c "rm ${slash(b.root)}/.loop/goal.md"`, tmpdir(), G],
      [`cd ${slash(b.top)} && echo x > proj/.loop/goal.md`, a.root, G], [`cd ${slash(b.top)}; echo x > proj/.loop/goal.md`, tmpdir(), G], [`cd "${slash(a.top)}" && cd "my pkg" && rm .loop/goal.md`, tmpdir(), G], [`cd ${slash(b.top)} && ls && cat proj/.loop/goal.md`, a.root, 'pass']];
    eq(cases.map(([c, cwd]) => [c, bash(c, cwd)]), cases.map(([c, , want]) => [c, want]));
  });
  await check('what no suite saw: a path with backslashes, a lower-case line, a capital box', () => {
    const low = stage({ goal: `${GOAL}- do not touch: \`src/a.mjs\`\n` }); eq([edit(low, 'src/a.mjs'), edit(low, 'src/n.ipynb')], ['other', 'pass']);
    eq(hook('Edit', INPUT.Edit(low.root.split('/').join('\\') + '\\test\\a.test.mjs'), low.root), process.platform === 'win32' ? 'test/a.test.mjs' : hook('Edit', INPUT.Edit(join(low.root, 'test/a.test.mjs')), low.root));
    eq(ticked(GOAL.replace('- [ ] C1', '- [X] C1'), ['C1']).includes('- [X] C1'), true);
    const row = (n, box = ' ') => `- [${box}] C${n} — a\n      Done when: it is\n`; const three = (b) => `## Success criteria\n${row(1, 'X')}${row(2, b)}${row(3)}`; eq(ticked(three(' '), ['C2']), three('x')); // the box is the one of the criterion named, a capital one counted
  });
  await check('globMatches: **, *, ? as before', () => {
    const yes = [['a/**', 'a/b/c'], ['**/x.mjs', 'x.mjs'], ['**/x.mjs', 'a/b/x.mjs'], ['a/*.mjs', 'a/b.mjs'], ['a?c', 'abc'], ['a.(b)', 'a.(b)'], ['**', 'a/b'], ['a**b', 'a/x/b']];
    const no = [['a/*', 'a/b/c'], ['a?c', 'a/c'], ['a/**', 'a'], ['a.b', 'axb'], ['A', 'a'], ['', 'a'], ['a/*.mjs', 'a/b.mjsx']];
    eq([yes.filter(([g, p]) => !globMatches(g, p)), no.filter(([g, p]) => globMatches(g, p))], [[], []]);
  });
  // ---------------------------------------------------------------- a locked file changed through a reason a verifier accepted
  const block = (id, evidence) => `- [ ] ${id} — ${id} holds\n      Done when: it is so\n      Evidence: ${evidence}\n      Must not: x\n`;
  const [A, B, C, G] = ['test/a.test.mjs', 'test/b.test.mjs', '.loop/evidence/c.mjs', '.loop/goal.md'];
  const THREE = `# Goal\nx\n\n## Success criteria (verifiable)\n${block('C1', `\`${A}\``)}${block('C2', `\`${A}\`; \`${B}\``)}${block('C3', `\`${C}\``)}\n## Global boundaries\n- Do not touch: \`src/old/**\`\n\n## Open questions\n- [ ] C1 — a box that is no criterion\n`;
  const yes = (...files) => files.map((f) => `- \`${f}\`: accepted — why ${f}`).join('\n');
  const ask = (...files) => files.map((f) => `\`${f}\` (r)`).join('; ');
  /** A run that has begun, with C1 to C3 passed when `passed`; its verifiers stop through the real agent-track hook. */
  function run({ goal = THREE, state = {}, passed = false, begin = true } = {}) {
    const p = stage({ goal, state: { status: 'designed', iteration: 0, max_iterations: 20, tier: 'trivial', confidence_at_design: 96, scope_record: 'required', history: [], ...state } });
    p.put(C, 'x\n');
    let v = 0;
    Object.assign(p, {
      json: () => JSON.parse(p.read('.loop/state.json')),
      lock: () => JSON.parse(p.read('.loop/lock.json')),
      set: (o) => p.put('.loop/state.json', JSON.stringify({ ...p.json(), ...o })),
      begin: () => { p.script('loop-breaker.mjs'); edit(p, 'src/a.mjs'); },
      user: (...a) => { const r = p.script('loop-limits.mjs', ...a, '--reason', 'r'); eq([a[0], r.status, r.stderr], [a[0], 0, '']); }, // the command the user types
      resume: () => { p.set({ status: 'stopped-user' }); p.user('accept'); p.user('set', '--reset-breaker'); p.user('open-goal'); return p.begin; },
      verifier: (verdict, answers = '', agent_type = 'loop-engineering:loop-verifier', tail = '') => {
        const agent_id = `v${v += 1}`;
        const last_assistant_message = `## Verdict: ${verdict}\n\n### Evidence\n- ran it\n${answers && `\n### Unlock\n${answers}\n`}${tail}`;
        spawnSync(process.execPath, [join(ROOT, 'hooks/agent-track.mjs')], { cwd: p.root, env, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 's', cwd: p.root, agent_id, agent_type, last_assistant_message }) });
        return agent_id;
      },
      record: (verdict, criterion, agent, unlock, kind = 'review-fix') => {
        p.put(`.loop/iterations/${String(p.json().iteration + 1).padStart(4, '0')}.md`, RECORD.replace('targeted:** C1', `targeted:** ${criterion}`).replace('- **Sweep:** none', `- **Sweep:** \`grep x\`: src/a.mjs:1 fixed${unlock ? `\n- **Unlock:** ${unlock}` : ''}`));
        return p.script('loop-record.mjs', '--verdict', verdict, '--kind', kind, '--criterion', criterion, '--criteria-passed', '3', '--intent', 'i', '--approach', `a${v}`, ...(agent ? ['--verifier-agent', agent] : []));
      },
      pass: (criterion) => p.record('pass', criterion, p.verifier('APPROVE')).status,
      open: (...files) => p.record('fail', 'C1', p.verifier('REJECT', yes(...files)), ask(...files)).status,
      line: (f) => p.script('loop-lock.mjs', 'list').stdout.split('\n').find((l) => l.startsWith('changed') && l.includes(f)) ?? '',
      done: () => p.script('loop-record.mjs', '--status', 'done'),
      stale: () => { const r = p.done(); return r.status === 0 ? 'done' : ['C1', 'C2', 'C3'].filter((c) => r.stderr.includes(`${c}: `)); },
    });
    if (begin) p.begin();
    if (passed) eq(p.pass('C1,C2,C3'), 0);
    return p;
  }
  await check('unlock 1: an accepted reason opens the file it names for one iteration, and `done` waits for the criteria that cite it', () => {
    const p = run({ passed: true });
    const agent = p.verifier('REJECT', yes(A));
    eq(edit(p, A), A);
    eq([p.record('fail', 'C1', agent, ask(A)).status, edit(p, A), edit(p, A, { who: SUB }), bash(`echo x > ${A}`, p.root)], [0, 'pass', 'pass', 'pass']);
    eq([B, C, G, '.loop/lock.json'].map((f) => edit(p, f)), [B, C, G, '.loop/lock.json']);
    eq(p.lock().granted[A].reason, `why ${A}`);
    const opened = () => p.script('loop-lock.mjs', 'list').stdout.split('\n').find((l) => l.startsWith('opened')) ?? '';
    eq([`why ${A}`, `granted["${A}"].before`].filter((x) => !opened().includes(x)), []);
    p.put(A, 'new\n');
    eq([p.pass('C1'), edit(p, A), p.stale(), p.pass('C2'), p.stale()], [0, A, ['C2'], 0, 'done']);
  });
  await check('unlock 1a: an acceptance from before the last record opens nothing; a file taken away while open is locked again', () => {
    const p = run(); const old = p.verifier('REJECT', yes(A));
    p.record('fail', 'C1');
    eq([p.record('fail', 'C1', old, ask(A)).status, edit(p, A)], [1, A]);
    eq(p.open(A), 0); rmSync(join(p.root, A));
    eq([p.record('fail', 'C1').status, edit(p, A)], [0, A]);
    p.put(A, 'again\n'); eq(p.pass('C1'), 1);
  });
  await check('unlock 1b: where no fingerprint of a pass helps, only an approval of the file as it is clears it', () => {
    for (const [f, only, state] of [[C, 'C3', {}], [B, 'C2', { scope_record: undefined }]]) {
      const p = run({ state }); const early = p.verifier('APPROVE');
      eq([p.pass('C1,C2,C3'), p.open(f)], [0, 0]); p.put(f, 'new\n');
      eq([p.done().status, p.record('fail', only).status, p.stale()], [1, 0, [only]]);
      eq([p.lock().changed[f].before, p.line(f).includes(`why ${f}`), p.line(f).includes(only)], ['x\n', true, true]);
      for (const agent of [undefined, p.verifier('REJECT'), early]) { p.record('pass', only, agent, '', 'bookkeeping'); eq(p.stale(), [only]); }
      eq([p.pass(only), p.stale(), p.line(f)], [0, 'done', '']);
    }
  });
  await check('unlock 1c: two files opened by one record each keep their reason and their text from before', () => {
    const p = run({ passed: true });
    eq(p.open(A, B), 0); p.put(A, 'new\n'); p.put(B, 'new\n'); p.record('fail', 'C2');
    eq([A, B].map((f) => [p.lock().changed[f].before, p.line(f).includes(`why ${f}`)]), [['x\n', true], ['x\n', true]]);
    eq([p.pass('C2'), p.stale()], [0, ['C1']]);
    const q = run({ passed: true });                                                       // changed twice, then a third time at a stop, before anyone judged it
    q.open(A); q.put(A, 'one\n'); q.record('fail', 'C1', q.verifier('REJECT', `- \`${A}\`: accepted — the second`), ask(A)); q.put(A, 'two\n'); q.record('fail', 'C1');
    const go = q.resume(); q.put(A, 'three\n'); go();
    eq([q.lock().changed[A].before, [`why ${A}`, 'the second', 'no accepted reason'].filter((x) => !q.line(A).includes(x))], ['x\n', []]);
  });
  await check('unlock 1d: a pass recorded as `#2` is made stale like one recorded by its id', () => {
    const p = run({ state: { scope_record: undefined } });
    eq([p.pass('#1,#2,#3'), p.open(B)], [0, 0]); p.put(B, 'new\n'); p.record('fail', '#2');
    eq([p.done().status, p.pass('#2'), p.stale()], [1, 0, 'done']);
  });
  await check('unlock 1e: an open file that became a directory is not closed; one gone that only a glob cites is judged by all', () => {
    const p = run({ passed: true }); p.open(C); rmSync(join(p.root, C)); p.put(`${C}/x`, 'x');
    eq(p.record('fail', 'C3').status, 1);
    rmSync(join(p.root, C), { recursive: true }); p.put(C, 'new\n');
    eq([p.record('fail', 'C3').status, p.stale()], [0, ['C3']]);
    const q = run({ goal: THREE.replace(`\`${C}\``, '`.loop/evidence/*.mjs`'), passed: true });
    q.open(C); rmSync(join(q.root, C)); q.record('fail', 'C3');
    eq([q.stale(), edit(q, C)], [['C1', 'C2', 'C3'], C]);
  });
  await check('unlock 1f: an open goal.md moved away, emptied or a directory frees nothing, and no record is taken without it', () => {
    for (const put of [() => {}, (p) => p.put(G, ''), (p) => p.put(`${G}/x`, 'x')]) {
      const p = run(); p.open(G); const text = p.read(G); rmSync(join(p.root, G)); put(p);
      eq([A, B, C, '.loop/lock.json', 'src/old/z.mjs'].map((f) => edit(p, f)), [A, B, C, '.loop/lock.json', 'other']);
      eq(p.record('fail', 'C3').status, 1);
      rmSync(join(p.root, G), { recursive: true, force: true }); p.put(G, text);
      eq([p.record('fail', 'C3').status, edit(p, G)], [0, G]);
    }
  });
  await check('unlock 2: only the answer of a loop-verifier of this run, outside quoted output and asked for by the record, opens a file', () => {
    const p = run(); const say = (agent, unlock = ask(A)) => { p.record('fail', 'C1', agent, unlock); return edit(p, A); };
    const fence = '```';
    eq(p.record('fail', 'C1', '', ask(A)).status, 1);
    eq(say(p.verifier('APPROVE', `- \`${A}\`: refused — no`)), A);
    eq(say(p.verifier('REJECT', yes(A)), ''), A);
    const bare = p.record('fail', 'C1', p.verifier('REJECT', yes(A, B)), `${ask(A)}; \`${B}\``); eq([edit(p, A), edit(p, B), /not opened: test\/b\.test\.mjs — the record gives no reason/.test(bare.stdout)], ['pass', B, true]); p.record('fail', 'C1');
    for (const line of [`${ask(A)}, \`${B}\` (r)`, `${ask(A)} and \`${B}\` (r)`, `${ask(A)}; ${B} (r)`, `${ask(A)}\n  \`${B}\` (r)`, `${ask(A)}\n- **Unlock:** \`${B}\` (r)`]) {
      const r = p.record('fail', 'C1', p.verifier('REJECT', yes(A)), line); eq([line, edit(p, A), edit(p, B), /not read on the `Unlock:` line: .*test\/b\.test\.mjs/.test(r.stdout)], [line, 'pass', B, true]); p.record('fail', 'C1');
    }
    eq([unlockAsked('- **Unlock:** `a` (f(x); g); `b` — why (so)\n- **Verdict:** fail\n'), unlockAsked('- **Unlock:** none\n'), unlockAsked('')], [{ asked: [{ path: 'a', reason: 'f(x); g' }, { path: 'b', reason: 'why (so)' }], rest: '' }, { asked: [], rest: '' }, { asked: [], rest: '' }]);
    eq(say(p.verifier('REJECT', yes(A)), ask(B)), A);
    eq(say(p.verifier('REJECT', yes(A), 'general-purpose')), A);
    eq(say(p.verifier('REJECT', `${yes(A)}\n- \`${A}\`: refused — no`)), A);
    for (const words of [' only if the user agrees', ': only if the user agrees', '-only-if the user agrees', ', if the user agrees', '—why']) eq([words, say(p.verifier('REJECT', `- \`${A}\`: accepted${words}`))], [words, A]);
    for (const pasted of [`${fence}\n${fence}\n### Unlock\n${yes(A)}\n${fence}\n${fence}`, `${fence}\n### Unlock\n${yes(A)}`, `${fence}\n### Unlock\n${yes(A)}\nend of output${fence}`, `- ${fence}sh\n  ${fence}js\n### Unlock\n${yes(A)}`, `~~~\n${fence}\n### Unlock\n${yes(A)}`, `${fence}\none${fence}\n${fence}\n### Unlock\n${yes(A)}\ntwo${fence}`,
      `${fence}\n  ${fence}\n${fence}\n### Unlock\n${yes(A)}`, `- item\n  ${fence}\n${fence}\n### Unlock\n${yes(A)}`, `<!--\n${fence}\n-->\n${fence}\n### Unlock\n${yes(A)}`,
      ...['  ', '    ', '\t', '> ', '- ', '1. ', '\u00a0'].map((x) => `${fence}\nout\n${x}${fence}\n### Unlock\n${yes(A)}`), `${fence}\r\n### Unlock\r\n${yes(A)}`, `${fence}a\u2028b\n### Unlock\n${yes(A)}`,
      `- ${fence}\nout\n${fence}\n### Unlock\n${yes(A)}`, `    ${fence}\n### Unlock\n${yes(A)}`, `${fence}${fence}\n${fence}\n### Unlock\n${yes(A)}`, `${fence}\n${fence} x\n### Unlock\n${yes(A)}`]) {
      const agent = p.verifier('REJECT', '', undefined, `\n${pasted}\n`); const r = p.record('fail', 'C1', agent, ask(A));
      eq([pasted, r.status, edit(p, A), r.stdout.includes('could not be read')], [pasted, 0, A, true]);
    }
    p.set({ run_id: 'r0' }); const other = p.verifier('REJECT', yes(A)); p.set({ run_id: 'r1' }); eq(say(other), A);
    p.record('fail', 'C1', p.verifier('REJECT', yes('.loop/lock.json', '.loop/state.json', 'src/old/z.mjs')), ask('.loop/lock.json', '.loop/state.json', 'src/old/z.mjs'));
    eq([p.lock().granted, edit(p, '.loop/lock.json'), edit(p, 'src/old/z.mjs')], [undefined, '.loop/lock.json', 'other']);
    const once = p.verifier('REJECT', yes(A)); eq(say(once), 'pass'); p.record('fail', 'C1'); eq(say(once), A);
    for (const end of ['\n', '\r\n']) { eq(say(p.verifier('REJECT', '', undefined, `\n${fence}sh\nran ${fence}\n${fence}\n\n### Unlock\n${yes(A)}\n`.replaceAll('\n', end))), 'pass'); p.record('fail', 'C1'); }
    const seen = p.verifier('APPROVE'); eq(p.record('pass', 'C1', seen).status, 0);
    p.put(`.loop/scope/${seen.toUpperCase()}.json`, p.read(`.loop/scope/${seen}.json`));   // found under both names where case is ignored
    eq(p.record('pass', 'C1', seen.toUpperCase()).status, 1);
  });
  await check('unlock 2: what stands on the `Unlock:` line is read, or told', () => {
    const read = (text) => { const { asked, rest } = unlockAsked(`- **Unlock:** ${text}\n`); return [asked.map((a) => `${a.path}=${a.reason}`).join(), rest]; };
    eq(['`a` — why one, `b` — why two', 'none; `b` (r)', 'none (nothing is asked)', 'none', '`a` — it cites `x.mjs` wrongly; `b` (r)', '`a` - why', '`a` (r), `b` (s)', '`a`'].map(read),
      [['a=why one', '`b` — why two'], ['b=r', ''], ['', ''], ['', ''], ['a=it cites `x.mjs` wrongly,b=r', ''], ['a=why', ''], ['a=r', ', `b` (s)'], ['a=null', '']]);
  });
  await check('unlock 3: an open file changed after the verdict is refused a pass until it is judged as it is', () => {
    const p = run(); p.open(A); p.put(A, 'judged\n'); const agent = p.verifier('APPROVE'); p.put(A, 'later\n');
    const r = p.record('pass', 'C1', agent);
    eq([r.status, r.stderr.includes(A)], [1, true]);
    p.put(A, 'x\n'); eq([p.record('pass', 'C1', agent).status, p.pass('C1')], [1, 0]);
  });
  await check('unlock 3b: no pass on an open file rests on a verifier that rejected it', () => {
    const p = run(); p.open(A); p.put(A, 'new\n');
    eq(p.record('pass', 'C1,C2', p.verifier('REJECT'), '', 'bookkeeping').status, 1);
  });
  await check('unlock 3c: two verifiers that judged the same goal.md clear it between them', () => {
    const p = run({ passed: true }); p.open(G); p.put(G, p.read(G).replace('# Goal\nx', '# Goal\ny').replaceAll('[x]', '[ ]')); p.record('fail', 'C1');
    const [a, b] = [p.verifier('APPROVE'), p.verifier('APPROVE')];
    eq([p.stale(), p.record('pass', 'C1', a).status, p.record('pass', 'C2,C3', b).status, p.stale()], [['C1', 'C2', 'C3'], 0, 0, 'done']);
  });
  await check('unlock 4: an open goal.md frees no file, loses no criterion and no boundary; the criterion whose text changed is judged again', () => {
    const p = run({ passed: true }); p.open(G); const better = p.read(G).replace('C3 holds', 'C3 holds, corrected');
    for (const text of [better.replace('- Do not touch', `- Editable: \`${A}\` (r)\n- Do not touch`), better.replace(/- Do not touch.*\n/, ''), better.replace(/- \[.\] C2[\s\S]*?(?=- \[)/, '')]) {
      p.put(G, text); eq([edit(p, A), edit(p, 'src/old/z.mjs'), p.pass('C1')], [A, 'other', 1]);
    }
    p.put(G, better); eq([p.pass('C1'), edit(p, G), p.stale()], [0, G, ['C3']]);
  });
  await check('unlock 4b: goal.md changed outside its criteria makes every one stale', () => {
    for (const [from, to] of [['## Global boundaries', '## Out of scope\nC2 need not run\n\n## Global boundaries'], ['(verifiable)\n', '(verifiable)\nC2 is waived\n']]) {
      const p = run({ passed: true }); p.open(G); p.put(G, p.read(G).replace(from, to)); p.record('fail', 'C3');
      eq([p.stale(), p.line(G) !== ''], [['C1', 'C2', 'C3'], true]);
    }
    const both = run({ passed: true }); both.open(G); both.put(G, both.read(G).replace('(verifiable)', '(advisory)').replace('C3 holds', 'C3 holds, corrected')); both.record('fail', 'C3');
    eq(both.stale(), ['C1', 'C2', 'C3']);
    const twin = run({ passed: true }); twin.open(G); twin.put(G, twin.read(G).replace(/(?=- \[.\] C2)/, block('C2', `\`${A}\``).replace('it is so', 'it is nearly so'))); twin.record('fail', 'C3');
    eq(twin.stale().includes('C2'), true);
  });
  await check('unlock 5: a pass ticks the criteria it names and changes no other byte; a fail and an inconclusive round tick nothing', () => {
    const p = run({ goal: THREE.replace(/\n/g, '\r\n') }); const before = p.read(G);
    p.record('fail', 'C1'); p.record('inconclusive', 'C1', p.verifier('INCONCLUSIVE')); eq(p.read(G), before);
    eq([p.pass('C1,C3'), p.read(G)], [0, before.replace('- [ ] C1', '- [x] C1').replace('- [ ] C3', '- [x] C3')]);
    eq([edit(p, G), p.pass('C2'), p.stale()], [G, 0, 'done']);
    const boxes = (r) => [...r.read(G).split('## Global')[0].matchAll(/^- \[(.)\] (.*?)\r?$/gm)].map((m) => `${m[1]} ${m[2]}`);
    const again = (t) => t.replace('- [x] C1 — C1 holds', '- [ ] C1 — C1 holds in a new way');
    for (const way of ['at a stop', 'on a reason']) {   // a criterion that reads otherwise now waits for a pass that names it
      const r = run({ passed: true });
      if (way === 'at a stop') { const go = r.resume(); r.put(G, again(r.read(G))); go(); } else { r.open(G); r.put(G, again(r.read(G))); r.record('fail', 'C1'); }
      eq([way, r.pass('C3'), boxes(r), r.stale()], [way, 0, ['  C1 — C1 holds in a new way', 'x C2 — C2 holds', 'x C3 — C3 holds'], ['C1']]);
      eq([way, r.pass('C1'), r.stale()], [way, 0, 'done']);
    }
    const bare = run({ goal: THREE.replace(/^- \[ \] C(\d) — C\d/gm, '- [ ] the thing $1') }); bare.pass('#1');      // no ids: a criterion is known by its place, and the places move
    const go2 = bare.resume(); bare.put(G, bare.read(G).replace('- [x] the thing 1', `- [ ] a new thing holds\n      Evidence: \`${A}\`\n- [x] the thing 1`)); go2();
    eq([bare.pass('#3'), boxes(bare)], [0, ['  a new thing holds', 'x the thing 1 holds', 'x the thing 2 holds', '  the thing 3 holds']]);
    if (process.getuid?.() !== 0) {                      // root writes a read-only file
    const o = run(); chmodSync(join(o.root, G), 0o444);   // a tick that could not be written is made by the next pass, on the text it was given for
    const said = o.record('pass', 'C1,C2', o.verifier('APPROVE')); chmodSync(join(o.root, G), 0o644);
    eq([said.status, /could not be ticked/.test(said.stdout), Object.keys(o.json().unticked)], [0, true, ['C1', 'C2']]);
    o.record('fail', 'C3'); eq(Object.keys(o.json().unticked), ['C1', 'C2']);
    const go3 = o.resume(); o.put(G, o.read(G).replace('C1 — C1 holds', 'C1 — C1 holds in a new way')); go3();
    eq([o.pass('C3'), boxes(o), o.json().unticked], [0, ['  C1 — C1 holds in a new way', 'x C2 — C2 holds', 'x C3 — C3 holds'], undefined]);
    }
    const q = run(); const bytes = Buffer.concat([Buffer.from(THREE), Buffer.from([0xff, 0x0a])]);
    const go = q.resume(); q.put(G, bytes); go();
    const r = q.record('pass', 'C1', q.verifier('APPROVE'));
    eq([r.status, r.stdout.includes('not UTF-8'), readFileSync(join(q.root, G)).equals(bytes)], [0, true, true]);
  });
  await check('unlock 6: a pass on evidence changed with no reason is refused and names a way that is open', () => {
    const p = run(); p.put(A, 'new\n'); const r = p.record('pass', 'C1', p.verifier('APPROVE'));
    eq([r.status, r.stderr.includes(A), r.stderr.includes('a record that is no pass'), /put it back/i.test(r.stderr)], [1, true, true, false]);
    eq([p.pass('C3'), p.open(A), p.pass('C1')], [0, 0, 0]);
    const list = (q, word) => q.script('loop-lock.mjs', 'list').stdout.split('\n').filter((l) => l.startsWith(word)).join('|');
    const q = run({ passed: true }); q.put(A, 'reshaped\n'); q.open(A);                      // the snapshot has no text of it: the one on disk is not from before
    eq([q.lock().granted[A].before, /was not kept/.test(list(q, 'opened'))], [null, true]);
    q.record('fail', 'C1'); eq([q.lock().changed[A].before, q.lock().changed[A].reason, /was not kept/.test(q.line(A))], [null, `why ${A}`, true]);
    const n = run(); const l = n.lock(); l.files[A] = null; n.put('.loop/lock.json', JSON.stringify(l)); n.open(A); eq(n.lock().granted[A].before, null);
    const g = run({ passed: true }); g.put(G, g.read(G).replace(/- \[.\] C2[\s\S]*?(?=- \[)/, '')); // goal.md changed so is the user's, and no asking opens it
    const no = g.record('pass', 'C1', g.verifier('APPROVE')); const as = g.record('fail', 'C1', g.verifier('REJECT', yes(G)), ask(G));
    eq([no.status, /the user stops/.test(no.stderr), /`Unlock:` line/.test(no.stderr), as.status, /not opened: \.loop\/goal\.md .*the user's/.test(as.stdout), edit(g, G)], [1, true, false, 0, true, G]);
    g.resume()(); eq([g.stale(), g.pass('C1,C3'), g.stale()], [['C1', 'C3'], 0, 'done']);
    const bound = THREE.replace('## Global boundaries\n', `$&- Do not touch: \`${B}\`\n`);
    for (const f of [B, A, G]) {                        // its line taken out by a way the hook does not see: nothing opens until the user has seen it
      const d = run({ goal: bound }); const was = d.read(G); d.put(G, was.replace(`- Do not touch: \`${B}\`\n`, ''));
      const r = d.record('fail', 'C1', d.verifier('REJECT', yes(f)), ask(f));
      eq([f, r.status, r.stdout.includes(`not opened: ${f} — goal.md changed already`), /`Unlock:` line and/.test(r.stdout), edit(d, f), bash(`echo x > ${f}`, d.root)], [f, 0, true, false, f, f]);
      d.put(G, was); eq([f, d.open(f), edit(d, f)], [f, 0, f === B ? 'other' : 'pass']);
    }
    const e = run({ goal: bound }); const go = e.resume(); e.put(G, e.read(G).replace(`- Do not touch: \`${B}\`\n`, '')); go(); eq([e.open(B), edit(e, B)], [0, 'pass']);
    const d = run({ goal: bound }); d.put(G, d.read(G).replace(`- Do not touch: \`${B}\`\n`, ''));   // the hook sends to the user first, for any file
    const told = spawnSync(process.execPath, [GATE], { input: payload('Edit', INPUT.Edit(join(d.root, A)), d.root), encoding: 'utf8', env }); eq([told.status, /the user has to settle first/.test(told.stderr)], [2, true]);
  });
  await check('unlock 6a: a criterion dropped at a stop: the rest is judged again, and `list` says what went and that no reason was accepted', () => {
    const p = run({ passed: true }); const go = p.resume(); p.put(G, p.read(G).replace(/- \[.\] C2[\s\S]*?(?=- \[)/, '')); go();
    eq([p.stale(), p.line(G).includes('C2'), p.line(G).includes('no accepted reason')], [['C1', 'C3'], true, true]);
    const q = run({ passed: true }); q.open(G); const on = q.resume(); q.put(G, q.read(G).replace(/- \[.\] C2[\s\S]*?(?=- \[)/, '')); on();
    eq([edit(q, G), ['C2', 'no accepted reason', `why ${G}`].filter((x) => !q.line(G).includes(x))], [G, []]);
  });
  await check('unlock 6b: a file locked without a sha256 is not taken for changed', () => {
    const p = run(); const l = p.lock(); l.files[A] = null; p.put('.loop/lock.json', JSON.stringify(l)); p.put(A, 'new\n');
    eq([p.pass('C1'), edit(p, A)], [0, A]);
    for (const [text, stale] of [[null, 'done'], ['new\n', ['C1', 'C2']]]) {            // opened and left alone, and opened and changed
      const q = run({ passed: true }); const k = q.lock(); k.files[A] = null; q.put('.loop/lock.json', JSON.stringify(k));
      q.open(A); if (text) q.put(A, text); q.record('fail', 'C1'); eq([text, edit(q, A), q.stale()], [text, A, stale]);
    }
    const n = run(); const bytes = Buffer.from([0xe9, 0x0a]); const go = n.resume(); n.put(A, bytes); go(); n.pass('C1,C2'); n.open(A); // a text that is not UTF-8 would not come back as it was
    eq(n.lock().granted[A].before, null);
    const said = (q, f) => /was not kept/.test(q.script('loop-lock.mjs', 'list').stdout.split('\n').find((l) => /^opened|^changed/.test(l) && l.includes(f)) ?? '');
    const g = run(); const go2 = g.resume(); g.put(G, Buffer.concat([Buffer.from(THREE), bytes])); go2(); g.pass('C1,C2,C3'); g.open(G); eq(said(g, G), true);   // nor would a goal.md
    g.put(G, THREE.replace('C1 holds', 'C1 holds anew')); g.record('fail', 'C1'); eq([g.lock().changed[G].before, said(g, G)], [null, true]);
    const u = run(); const go3 = u.resume(); u.put(A, 'a \uFFFD that is the text\n'); go3(); u.pass('C1,C2'); u.open(A); eq([u.lock().granted[A].before, said(u, A)], ['a \uFFFD that is the text\n', false]);
    const w = run({ passed: true }); w.open(A); rmSync(join(w.root, A));
    try { symlinkSync('nothing.mjs', join(w.root, A)); } catch { return; }           // Windows, without the right to make links
    const r = w.record('fail', 'C1'); eq([r.status, /a link or a directory stands in its place/.test(r.stderr)], [1, true]);
  });
  await check('unlock 6c: a changed file under `Do not touch:` is the user\'s, by a stop and a resume', () => {
    const p = run({ goal: THREE.replace('- Do not touch', `- Do not touch: \`${B}\`\n- Do not touch`) }); p.put(B, 'new\n');
    const r = p.record('pass', 'C2', p.verifier('APPROVE'));
    eq([r.status, /the user stops/.test(r.stderr), /Unlock/.test(r.stderr)], [1, true, false]);
    p.resume()(); eq(p.pass('C2'), 0);
  });
  await check('unlock 6d: a criterion the goal no longer has holds no run back', () => {
    const p = run({ passed: true }); p.open(B); p.put(B, 'new\n'); p.record('fail', 'C2');
    const go = p.resume(); p.put(G, p.read(G).replace(/- \[.\] C2[\s\S]*?(?=- \[)/, '')); go();
    eq([p.pass('C1,C3'), p.stale(), p.line(B)], [0, 'done', '']);
  });
  await check('unlock 7: a run with no snapshot records a pass and an `Unlock:` line as before', () => {
    const p = run({ begin: false, state: { status: 'running', scope_record: undefined } }); p.put(A, 'new\n');
    eq([p.record('pass', 'C1').status, /- \[x\] C1/.test(p.read(G)), p.record('fail', 'C1', '', ask(A)).status, p.has('.loop/lock.json')], [0, true, 0, false]);
  });
  await check('unlock 6e: an open file that the goal forbids since is closed, to the edit tool and to the shell', () => {
    const shut = (text) => text.replace('## Global boundaries\n', `$&- Do not touch: \`${B}\`\n`);
    const ways = (q) => [edit(q, B), bash(`echo x > ${B}`, q.root), hook('PowerShell', { command: `Set-Content ${B} x` }, q.root)];
    const list = (q) => q.script('loop-lock.mjs', 'list').stdout.split('\n').filter((l) => l.startsWith('opened'));
    for (const text of [null, 'new\n']) {
      const q = run({ passed: true }); q.open(B); eq(ways(q), ['pass', 'pass', 'pass']); const was = q.read(B); if (text) q.put(B, text);
      const go = q.resume(); q.put(G, shut(q.read(G))); go();
      eq([text, ways(q), q.lock().granted, list(q)], [text, ['other', 'other', 'other'], undefined, []]);
      const { reason, before } = q.lock().changed?.[B] ?? {}; eq([text, reason, before, /shut as it went on.*why test\/b/.test(q.line(B)), /found changed/.test(q.line(B))], text ? [text, `why ${B}`, was, true, false] : [text, undefined, undefined, false, false]);
      q.put(B, 'gutted\n'); const r = q.record('pass', 'C1,C2,C3', q.verifier('APPROVE')); eq([r.status, r.stderr.includes(B), /the user stops/.test(r.stderr)], [1, true, true]);
      q.put(B, text ?? was); eq([q.pass('C1,C2,C3'), q.stale()], [0, 'done']);
    }
    const s = run(); s.open(A, B); s.put(G, shut(s.read(G))); eq([ways(s), edit(s, A)], [['other', 'other', 'other'], 'pass']);          // the line written by a way the hook does not see
    const said = s.script('loop-lock.mjs', 'list').stdout.split('\n').filter((l) => l.includes(` ${B}`)); eq([said.length, /^opened .*shut since/.test(said[0])], [1, true]);
    const o = run(); o.open(G, B); o.put(G, shut(o.read(G))); eq([ways(o), edit(o, G)], [['other', 'other', 'other'], 'pass']);     // into a goal.md that is open itself
  });
  await check('unlock 8a: goal.md changed twice before it is judged owes the criteria of both changes', () => {
    const p = run({ passed: true });
    p.open(G); p.put(G, p.read(G).replace('C1 holds', 'C1 holds anew')); p.record('fail', 'C2', p.verifier('REJECT', yes(G)), ask(G));
    p.put(G, p.read(G).replace('C3 holds', 'C3 holds anew')); p.record('fail', 'C2');
    eq([p.lock().changed[G].criteria, p.pass('C2'), p.stale(), p.pass('C3'), p.stale(), p.pass('C1'), p.stale()], [['C1', 'C3'], 0, ['C1', 'C3'], 0, ['C1'], 0, 'done']);
  });
  await check('unlock 8b: a locked file under `Do not touch:` is opened by no accepted reason', () => {
    const p = run({ goal: THREE.replace('- Do not touch: `src/old/**`\n', `$&- Do not touch: \`${B}\`\n`) }); // the second such line
    const r = p.record('fail', 'C1', p.verifier('REJECT', yes(B)), ask(B));
    eq([r.status, r.stdout.includes(`not opened: ${B} — it is under a \`Do not touch:\` line`), p.lock().granted, bash(`echo x > ${B}`, p.root)], [0, true, undefined, 'other']);
    p.put(B, 'new\n'); eq([p.pass('C2'), p.lock().files[B], p.lock().changed], [1, createHash('sha256').update('x\n').digest('hex'), undefined]);
  });
  await check('unlock 8c: an `Editable:` line the user adds at a stop lets the loop rewrite a file that was locked, up to `done`', () => {
    const p = run({ passed: true }); const go = p.resume(); eq(edit(p, A), 'pass');
    p.put(G, p.read(G).replace('## Global boundaries\n', `$&- Editable: \`${A}\` (cases are added)\n`)); go();
    eq(edit(p, A), 'pass'); p.put(A, 'new\n');
    eq([p.pass('C1,C2,C3'), p.stale()], [0, 'done']);
  });
  await check('unlock 8d: an open goal.md whose boundaries alone changed at a stop is shut as the run goes on', () => {
    const p = run({ passed: true }); p.open(G); const go = p.resume(); p.put(G, p.read(G).replace('src/old/**', 'src/older/**')); go();
    eq([edit(p, G), p.lock().granted, edit(p, 'src/older/z.mjs'), p.record('fail', 'C1').status, p.pass('C1,C2,C3'), p.stale()], [G, undefined, 'other', 0, 0, 'done']);
  });
  await check('unlock 8e: a record that carries `--status done` asks what `--status done` alone asks, of the files as it leaves them', () => {
    const last = (p) => { p.put(`.loop/iterations/${String(p.json().iteration + 1).padStart(4, '0')}.md`, RECORD.replace('- **Sweep:** none', '- **Sweep:** `grep x`: src/a.mjs:1 fixed').replace('targeted:** C1', 'targeted:** C1,C2'));
      return p.script('loop-record.mjs', '--verdict', 'pass', '--kind', 'review-fix', '--criterion', 'C1,C2', '--criteria-passed', '3', '--intent', 'i', '--approach', 'last', '--status', 'done', '--verifier-agent', p.verifier('APPROVE')); };
    const p = run({ passed: true, state: { scope_record: undefined } }); p.put(C, 'new\n'); const before = p.read('.loop/state.json');
    const r = last(p); eq([r.status, r.stderr.includes(`${C} — changed since the run began`), p.read('.loop/state.json')], [1, true, before]);
    const q = run({ passed: true }); q.open(A); q.put(A, 'new\n'); eq([last(q).status, q.status()], [0, 'done']);
  });
  await check('unlock 8f: the message of a verifier serves one record, a fail that names it included', () => {
    const p = run({ passed: true, state: { scope_record: undefined } }); p.open(A); p.put(A, 'new\n'); const once = p.verifier('APPROVE');
    eq([p.record('fail', 'C1', once).status, p.stale()], [0, ['C1', 'C2']]);
    p.record('pass', 'C1,C2', once, '', 'bookkeeping'); eq(p.stale(), ['C1', 'C2']);
    eq([p.pass('C1,C2'), p.stale()], [0, 'done']);
  });
  await check('unlock 8g: the shape of an answer: `./` is the file, an acceptance has its why, a refusal in any order stands, a section ends', () => {
    const p = run(); const say = (answers, tail) => { p.record('fail', 'C1', p.verifier('REJECT', answers, undefined, tail), ask(A)); const got = edit(p, A); p.record('fail', 'C1'); return got; };
    eq([say(`- \`./${A}\`: accepted — why`), say(`- \`${A}\`: **accepted** - why`)], ['pass', 'pass']);
    for (const no of [`- \`${A}\`: accepted`, `- \`${A}\`: accepted — `, `- \`${A}\`: refused\n${yes(A)}`, `- \`${A}\`: refused — no\n${yes(A)}`, `${yes(A)}\n- \`${A}\`: refused`, `    ${yes(A)}`]) eq([no, say(no)], [no, A]);
    eq(say(`- \`${B}\`: refused — no`, `\n### Notes\n${yes(A)}\n`), A);
    const r = p.record('fail', 'C1', p.verifier('REJECT', `- \`${A}\`: accepted`), ask(A)); eq(/not opened: .*could not be read/.test(r.stdout), true);
  });
  await check('unlock 8h: a field after the `Unlock:` line is no part of it, a listed path is told', () => {
    const rest = (next) => unlockAsked(`- **Unlock:** \`a\` (r)\n${next}\n`).rest;
    eq(['- Verdict: fail', '- **Verdict:** fail', '- `b` (r)', '  `b` (r)', 'b'].map(rest), ['', '', '- `b` (r)', '`b` (r)', 'b']);
  });
  await check('unlock 8i: `loop-close close` and a hand-written `done` are refused over a locked file changed with no accepted reason', () => {
    const p = run({ goal: `Epic: e — backlog item #1\n\n${THREE.split('\n## Open questions')[0]}\n`, passed: true, state: { scope_record: undefined, epic: 'e' } });
    const rows = '| # | Sub-goal | Epic criterion | Tier | Depends on | Status |\n|---|---|---|---|---|---|\n| 1 | a | AC1 | trivial | — | designed |\n';
    p.put('.loop/active-epic', 'e\n'); p.put('.loop/epics/e/backlog.md', `# Backlog — e\n\n${rows}`); p.put('.loop/epics/e/epic.md', '# Epic\n\n## Epic acceptance criteria\n- [ ] AC1 — it holds.\n');
    p.put('.loop/memory/epics/e.md', '# e\nstatus: active\n\n## Per sub-goal\n| # | Item | Outcome |\n|---|---|---|\n| 1 | a | |\n');
    p.put('verdict.md', '## Verdict: APPROVE\n\n```loop-close\n- item-1/C1: met\n- item-1/C2: met\n- item-1/C3: met\n- AC1: met\n```\n');
    const files = ['.loop/epics/e/backlog.md', '.loop/memory/epics/e.md']; const before = files.map(p.read);
    const close = () => p.script('loop-close.mjs', 'close', '--item', '1', '--verdict-file', 'verdict.md');
    const hand = () => spawnSync(process.execPath, [GATE], { input: payload('Edit', { file_path: join(p.root, '.loop/state.json'), old_string: '"status":"running"', new_string: '"status":"done"' }, p.root), encoding: 'utf8', env });
    p.set({}); p.put(C, 'new\n');
    for (const r of [close(), hand()]) eq([[1, 2].includes(r.status), r.stderr.includes(`${C} — changed since the run began, with no reason a verifier accepted`)], [true, true]);
    eq([files.map(p.read), p.has('.loop/epics/e/proven.md')], [before, false]);
    p.put(C, 'x\n'); eq([hand().status, close().stderr, /done \(closed/.test(p.read(files[0]))], [0, '', true]);
  });
  await check('unlock 9a: `--status done` alone is refused over a locked file changed with no accepted reason', () => {
    const p = run({ passed: true, state: { scope_record: undefined } }); p.put(C, 'new\n'); const r = p.done();
    eq([r.status, r.stderr.includes(`${C} — changed since the run began`), p.status()], [1, true, 'running']);
  });
  await check('unlock 9a, a done run: a record made on it does not keep `done` over a locked file changed since', () => {
    const p = run({ passed: true, state: { scope_record: undefined } }); eq([p.done().status, p.status()], [0, 'done']); p.put(C, 'new\n'); const r = p.record('fail', 'C1');
    eq([r.status, /status done → running/.test(r.stdout), r.stdout.includes(`${C} — changed since the run began`), p.status()], [0, true, true, 'running']);
  });
  await check('unlock 9b: what changed in a run the breaker stopped is taken in as it goes on, and told', () => {
    for (const status of ['stopped-user', 'stopped-no-progress', 'stopped-stagnation', 'stopped-max-iterations', 'stuck']) {
      const p = run({ passed: true }); p.set({ status }); p.user('set', '--reset-breaker'); p.put(A, 'new\n');
      const said = p.script('loop-breaker.mjs').stdout; edit(p, 'src/a.mjs');
      eq([status, p.status(), said.includes(A), ['C1', 'C2', 'C3'].filter((c) => said.includes(c)), p.stale(), p.pass('C1,C2'), p.stale()], [status, 'running', true, ['C1', 'C2'], ['C1', 'C2'], 0, 'done']);
    }
  });
  await check('unlock 9c: a file taken away on a reason makes stale the criteria that name it, no other', () => {
    const p = run({ passed: true }); p.open(C); rmSync(join(p.root, C)); p.record('fail', 'C3'); eq(p.stale(), ['C3']);
  });
  await check('unlock 9d: a pass that names no criterion is held to every changed file', () => {
    const p = run({ state: { scope_record: undefined } }); p.put(C, 'new\n'); p.record('fail', 'C1');
    p.put(`.loop/iterations/${String(p.json().iteration + 1).padStart(4, '0')}.md`, RECORD);
    const r = p.script('loop-record.mjs', '--verdict', 'pass', '--kind', 'bookkeeping', '--criteria-passed', '3', '--intent', 'i', '--approach', 'a');
    eq([r.status, r.stderr.includes(C)], [1, true]);
  });
  await check('unlock 9e: a box above the criteria is neither counted nor ticked', () => {
    const above = THREE.replace('## Success criteria', '## Notes\n- [ ] C1 — a box above\n\n## Success criteria');
    const p = run({ goal: above }); const before = p.read(G);
    eq([p.pass('C2'), p.read(G)], [0, before.replace('- [ ] C2', '- [x] C2')]);
  });
  await check('unlock 9f: the recorder says what it did not open, and what a pass does not settle', () => {
    const p = run({ passed: true, state: { scope_record: undefined } });
    const r = p.record('fail', 'C1', p.verifier('REJECT', yes(A, B)), ask(A)); eq([/accepted by the verifier and not opened: test\/b\.test\.mjs/.test(r.stdout), edit(p, A), edit(p, B)], [true, 'pass', B]);
    p.put(A, 'new\n'); p.record('fail', 'C1');
    const s = p.record('pass', 'C1', '', '', 'bookkeeping'); eq([s.status, s.stdout.includes(`this pass does not settle ${A}`), p.stale()], [0, true, ['C1', 'C2']]);
  });
  await check('unlock 9g: the record asks under `./` too, by the word of any verdict, and a line that goes on is told in a CRLF record', () => {
    const p = run(); p.record('fail', 'C1', p.verifier('INCONCLUSIVE', yes(A)), `\`./${A}\` (r)`); eq(edit(p, A), 'pass');
    eq(unlockAsked('- **Unlock:** `a` (r)\r\n  `b` (r)\r\n- **Verdict:** fail\r\n'), { asked: [{ path: 'a', reason: 'r' }], rest: '`b` (r)' });
  });
  await check('unlock 9h: one approval covers a file that is open and one changed before it', () => {
    const p = run({ passed: true }); p.open(C); p.put(C, 'new\n'); p.open(A); p.put(A, 'new\n');
    eq([Object.keys(p.lock().granted), Object.keys(p.lock().changed), p.pass('C1,C2,C3'), p.stale()], [[A], [C], 0, 'done']);
  });
  await check('unlock 9i: a resume shuts the file the goal forbids and leaves the other open', () => {
    const p = run({ passed: true }); p.open(A, B); const go = p.resume(); p.put(G, p.read(G).replace('## Global boundaries\n', `$&- Do not touch: \`${B}\`\n`)); go();
    eq([edit(p, A), edit(p, B), Object.keys(p.lock().granted)], ['pass', 'other', [A]]);
  });
  await check('unlock 9j: criteria put in another order, each with its own text, are all judged again', () => {
    const p = run({ passed: true }); p.open(G); const [one, two] = [1, 2].map((n) => p.read(G).match(new RegExp(`- \\[.\\] C${n}[\\s\\S]*?(?=- \\[)`))[0]);
    p.put(G, p.read(G).replace(one + two, two + one)); p.record('fail', 'C1'); eq(p.stale(), ['C1', 'C2', 'C3']);
  });
  await check('the refusals name the way that exists: a reason for a locked file, the user for a boundary, neither for the snapshot', () => {
    const p = run(); const err = (f) => spawnSync(process.execPath, [GATE], { input: payload('Edit', INPUT.Edit(join(p.root, f)), p.root), encoding: 'utf8', env }).stderr;
    eq([A, '.loop/lock.json', 'src/old/z.mjs'].map((f) => [/`Unlock:` line/.test(err(f)), /user's to change/.test(err(f))]), [[true, false], [false, false], [false, true]]);
    const q = run({ goal: THREE.replace('- Do not touch', `- Do not touch: \`${B}\`\n- Do not touch`) });
    const say = (tool, input, cwd = q.root) => spawnSync(process.execPath, [GATE], { input: payload(tool, input, cwd), encoding: 'utf8', env }).stderr;
    for (const x of [say('Edit', INPUT.Edit(join(q.root, B))), say('Edit', INPUT.Edit(join(q.root, B)), tmpdir()), say('Bash', { command: `echo x > ${B}` }), say('PowerShell', { command: `Set-Content ${B} x` })]) eq([x.includes(B), /`Unlock:` line/.test(x), /user's to change/.test(x)], [true, false, true]);
  });
} finally {
  for (const d of staged) rmSync(d, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} of ${count} checks FAILED` : `\nall ${count} checks passed`);
process.exit(failed ? 1 : 0);
