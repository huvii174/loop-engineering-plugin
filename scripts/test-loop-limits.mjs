#!/usr/bin/env node
/**
 * Tests for the held limits: scripts/loop-limits.mjs, and what the breaker, the recorder, the archive and boundary-gate do
 * with it. Run: node scripts/test-loop-limits.mjs [part of a case's name]
 * Every case runs the real scripts and hooks as processes on a staged project. Cases run six at a time.
 * Exits 0 when every check passes. No dependencies.
 */

import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disablesPlugin, runsLimits } from '../hooks/held.mjs';
import { changedText, HELD, heldByEdit } from './loop-limits.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIMITS = join(ROOT, 'scripts/loop-limits.mjs');
const baseEnv = { ...process.env, CLAUDECODE: '1' };
for (const k of ['LOOP_HOOKS_OFF', 'LOOP_GIT_BASH', 'CLAUDE_PLUGIN_ROOT']) delete baseEnv[k];
const eq = (a, b, m) => assert.deepStrictEqual(a, b, m);
const ok = (v, m) => assert.ok(v, m);
const has = (text, ...parts) => { for (const p of parts) assert.ok(p instanceof RegExp ? p.test(text) : text.includes(p), `no ${p} in: ${text.slice(0, 900)}`); };

// ---------------------------------------------------------------- the runner
const only = process.argv[2];
const cases = [];
const check = (name, fn) => { if (!only || name.includes(only)) cases.push([name, fn]); };
const tops = [];

/** One process, awaited: `{ status, out, err, all }`. */
function run(args, { cwd, input, env = {}, shell = false } = {}) {
  return new Promise((done) => {
    const child = shell ? spawn(args, { cwd, env: { ...baseEnv, ...env }, shell: true }) : spawn(process.execPath, args, { cwd, env: { ...baseEnv, ...env } });
    let [out, err] = ['', ''];
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (status) => done({ status, out, err, all: out + err }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

// ---------------------------------------------------------------- a staged run
const A = 'test/a.test.mjs';
const block = (id, evidence) => `- [ ] ${id} — ${id} holds\n      Done when: it is so\n      Evidence: ${evidence}\n      Must not: x\n`;
const GOAL = `# Goal\nx\n\n## Success criteria (verifiable)\n${block('C1', `\`${A}\``)}${block('C2', '`test/b.test.mjs`')}\n## Global boundaries\n- Do not touch: \`src/old/**\`\n`;
const STATE = { status: 'designed', run_id: 'r1', tier: 'trivial', iteration: 0, max_iterations: 12, confidence_at_design: 96, assumptions: [], confidence_note: 'n', breaker_thresholds: { stagnation: 3, frustration: 3, noProgress: 5, plateau: 4, similarity: 0.85 }, breaker_reset_at_iteration: 0, scope_record: 'required', history: [] };

/** A process that ends before its n-th write: counted over every call that changes a file. */
const KILL = `const fs = require('node:fs'); let left = Number(process.env.KILL_AT);
for (const f of ['writeFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'appendFileSync', 'copyFileSync']) { const was = fs[f]; fs[f] = (...a) => { if (left-- === 0) process.exit(99); return was(...a); }; }
require('node:module').syncBuiltinESMExports();`;

function stage({ state = {}, goal = GOAL, at = '' } = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'loop-limits-')));
  tops.push(top);
  const root = join(top, at);
  let v = at.length + tops.length * 100;              // no two verifiers of one name, in a copy either
  const p = {
    root,
    dir: join(root, '.loop'),
    put: (f, text) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), typeof text === 'object' && !Buffer.isBuffer(text) ? JSON.stringify(text, null, 2) + '\n' : text); },
    text: (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : null),
    json: (f = '.loop/state.json') => JSON.parse(readFileSync(join(root, f), 'utf8')),
    set: (o) => p.put('.loop/state.json', { ...p.json(), ...o }),
    script: (name, args = [], opt = {}) => run([...(opt.kill === undefined ? [] : ['--require', join(root, 'kill.cjs')]), join(ROOT, 'scripts', `${name}.mjs`), ...args], { cwd: root, ...opt, env: { ...opt.env, ...(opt.kill === undefined ? {} : { KILL_AT: String(opt.kill) }) } }),
    breaker: (...args) => p.script('loop-breaker', args),
    limits: (...args) => p.script('loop-limits', args),
    /** What boundary-gate says to one call: `{ status, err }`, 2 when it refuses. */
    hook: (tool_name, tool_input, opt = {}) => run([join(ROOT, 'hooks/boundary-gate.mjs')], { cwd: root, ...opt, input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: opt.cwd ?? root, tool_name, tool_input }) }),
    edit: (f, before, after) => p.hook('Edit', { file_path: join(root, f), old_string: before, new_string: after }),
    verifier: async (verdict, unlock = '') => {
      const agent_id = `v${v += 1}`;
      const last_assistant_message = `## Verdict: ${verdict}\n\n### Evidence\n- ran it\n${unlock && `\n### Unlock\n${unlock}\n`}`;
      await run([join(ROOT, 'hooks/agent-track.mjs')], { cwd: root, input: JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 's', cwd: root, agent_id, agent_type: 'loop-engineering:loop-verifier', last_assistant_message }) });
      return agent_id;
    },
    note: (criterion, unlock) => p.put(`.loop/iterations/${String(p.json().iteration + 1).padStart(4, '0')}.md`, `# Iteration\n- **Goal criterion targeted:** ${criterion}\n- **Injected:** none\n- **Recall:** none injected\n- **Actions:** a\n- **Verification:** v\n- **Evidence:** e\n- **Sweep:** \`grep x\`: src/a.mjs:1 fixed\n${unlock ? `- **Unlock:** ${unlock}\n` : ''}- **Verdict:** x\n`),
    args: (verdict, criterion, agent, passed = 0) => ['--verdict', verdict, '--kind', 'criterion', '--criterion', criterion, '--criteria-passed', String(passed), '--intent', `i${p.json().iteration}`, '--approach', `way ${'abcdefgh'[p.json().iteration % 8].repeat(9)}`, ...(agent ? ['--verifier-agent', agent] : [])],
    fail: (criterion = 'C1') => { p.note(criterion); return p.script('loop-record', p.args('fail', criterion)); },
    pass: async (criterion = 'C1', passed = 1) => { const agent = await p.verifier('APPROVE'); p.note(criterion); return p.script('loop-record', p.args('pass', criterion, agent, passed)); },
  };
  for (const f of [A, 'test/b.test.mjs', 'src/a.mjs']) p.put(f, 'x\n');
  p.put('.loop/goal.md', goal);
  p.put('.loop/design.md', '# Design\n');
  p.put('.loop/state.json', { ...STATE, ...state });
  p.put('kill.cjs', KILL);
  return p;
}
/** A run the breaker has begun, with one failed record when `records`. */
async function held(opt = {}) {
  const p = stage(opt);
  const r = await p.breaker(); eq(r.status, 0, r.all);
  eq((await p.edit('src/a.mjs', 'x', 'y')).status, 0);   // the hook takes lock.json at the first call after it
  if (opt.records) { const f = await p.fail(); eq(f.status, 0, f.all); }
  return p;
}
const goesOn = async (p, why) => { const r = await p.breaker(); eq([why, r.status, /^CONTINUE/.test(r.out)], [why, 0, true], `${why}: ${r.all.slice(0, 700)}`); };
const stops = async (p, field) => { const r = await p.breaker(); eq(r.status, 2, r.all); has(r.out, /^STOP \(limits-changed\) .*-> set status: "stuck"/, new RegExp(`^${field.replace('.', '\\.')}: `, 'm')); return r; };

/** `act` ended before each of its writes in turn, on a run staged anew: `after` says what has to hold then. Answers how many ends there were. */
async function endedAtEachWrite(make, act, after) {
  for (let n = 0; n < 40; n += 1) {
    const p = await make();
    const r = await act(p, n);
    if (r.status !== 99) { eq(r.status, 0, r.all); await after(p, n, true); return n; }
    await after(p, n, false);
  }
  throw new Error('it never ended by itself');
}

// ---------------------------------------------------------------- C2: the snapshot
check('C2: the breaker takes the snapshot as it lets a run begin: every held value, the rest, the goal', async () => {
  const p = stage(); const before = p.json();
  await p.breaker('--json'); await p.breaker('--context');
  eq([p.text('.loop/limits.json'), p.json()], [null, before]);
  await goesOn(p, 'begin');
  const l = p.json('.loop/limits.json');
  const { status, updated, ...now } = p.json();
  eq([status, now.limits_record], ['running', 'required']);
  eq({ ...l.held, ...l.rest }, now);
  eq([l.goal, l.run_id, 'next' in l, 'goal_open' in l], [GOAL, 'r1', false, false]);
});
check('C2: a recorder ended before any of its writes leaves a run that goes on, and the record can be made', async () => {
  const ends = [];
  const kinds = {
    fail: { make: () => held(), act: async (p, kill) => { p.note('C1'); return p.script('loop-record', p.args('fail', 'C1'), { kill }); } },
    'pass that ticks': { make: () => held(), act: async (p, kill) => { const agent = await p.verifier('APPROVE'); p.note('C1'); return p.script('loop-record', p.args('pass', 'C1', agent, 1), { kill }); } },
    'accepted change of goal.md': {
      make: async () => {
        const p = await held(); const agent = await p.verifier('REJECT', '- `.loop/goal.md`: accepted — why'); p.note('C1', '`.loop/goal.md` (r)');
        const r = await p.script('loop-record', p.args('fail', 'C1', agent)); eq(r.status, 0, r.all);
        p.put('.loop/goal.md', p.text('.loop/goal.md').replace('C1 holds', 'C1 holds anew')); return p;
      },
      act: async (p, kill) => { p.note('C1'); return p.script('loop-record', p.args('fail', 'C1'), { kill }); },
      goal: /C1 holds anew/,
    },
    'first record of a designed run': { make: async () => stage(), act: async (p, kill) => { p.note('C1'); return p.script('loop-record', p.args('fail', 'C1'), { kill }); } },
  };
  const [first, earlier] = [new Map(), new Map()];
  await Promise.all(Object.entries(kinds).map(async ([name, { make, act, goal }]) => {
    const n = await endedAtEachWrite(async () => { const p = await make(); first.set(name, p.json().iteration); earlier.set(p, p.text('.loop/state.json')); return p; }, act, async (p, at, whole) => {
      const was = p.json().iteration;
      await goesOn(p, `${name}, before write ${at + 1}`);
      eq([name, at, 'next' in p.json('.loop/limits.json')], [name, at, false]);          // whatever was half done is brought to its end
      if (was > first.get(name)) { const now = p.text('.loop/state.json'); p.put('.loop/state.json', earlier.get(p)); eq((await p.breaker()).status, 2, `${name}, before write ${at + 1}: the state from before put back`); p.put('.loop/state.json', now); }
      const r = await p.fail(); eq([name, at, r.status], [name, at, 0], r.all);           // the same record again, or the next one
      eq([p.json().iteration, p.json().history.map((h) => h.n)], [was + 1, Array.from({ length: was + 1 }, (_, i) => i + 1)]);
      await goesOn(p, `${name}, before write ${at + 1}, recorded after`);
      p.set({ status: 'stuck' }); await goesOn(p, `${name}, before write ${at + 1}, resumed`); // the goal it was judged on is the held one
      if (whole && goal) has(p.json('.loop/limits.json').goal, goal);
      eq('next' in p.json('.loop/limits.json'), false);
    });
    ends.push([name, n]);
  }));
  for (const [name, n] of ends) ok(n >= 6, `${name}: only ${n} writes were seen`);
});
check('C2: a recorder ended twice in a row, at any two of its writes, leaves a run that goes on', async () => {
  const kill = async (p, at) => { p.note('C1'); return (await p.script('loop-record', p.args('fail', 'C1'), { kill: at })).status; };
  await Promise.all(Array.from({ length: 9 }, async (_, first) => {
    for (let second = 0; second < 9; second += 1) {
      const p = await held(); const ends = [await kill(p, first), await kill(p, second)];
      await goesOn(p, `ended before writes ${first + 1} and ${second + 1} (${ends})`);
    }
  }));
});
check('C2: a snapshot that is gone or torn stops the run, and `accept` is the one way named', async () => {
  for (const text of [null, '{ "held": {', '[]', '{}']) {
    const p = await held({ records: true }); if (text === null) rmSync(join(p.dir, 'limits.json')); else p.put('.loop/limits.json', text);
    const r = await p.breaker(); eq(r.status, 2, r.all); has(r.out, 'STOP (limits-changed)', '.loop/limits.json is gone', / accept --dir/); ok(!/ restore --dir/.test(r.out), r.out);
    const f = await p.fail(); eq([f.status, p.json().iteration], [1, 1], f.all);
    eq((await p.limits('accept')).status, 0); await goesOn(p, `after accept on ${text}`);
  }
});
check('C2: a goal.md nobody accepted is not taken in by a record, and is named beside any other field', async () => {
  const p = await held(); p.put('.loop/goal.md', GOAL.replace('C2 holds', 'C2 holds, or not'));
  eq((await p.fail()).status, 0); await goesOn(p, 'while running, as in 1.5.0');
  p.set({ max_iterations: 99 }); has((await stops(p, 'max_iterations')).out, /^goal\.md: .*C2 holds".*C2 holds, or not"/m);
  p.set({ max_iterations: 12, status: 'stuck' }); await stops(p, 'goal.md');
});
check('C2: a gate or a `done` ended before any of its writes leaves a run that goes on', async () => {
  const make = async () => { const p = await held(); eq((await p.pass('C1,C2', 2)).status, 0); return p; };
  for (const args of [['--review-gate', 'clean'], ['--epic-gate', 'clean'], ['--status', 'done']]) {
    const n = await endedAtEachWrite(make, (p, kill) => p.script('loop-record', args, { kill }), async (p, at, whole) => {
      const r = await p.breaker(); eq([args[0], at, r.status], [args[0], at, 0], r.all);
      if (whole && args[0] !== '--status') has(JSON.stringify(p.json('.loop/limits.json').rest), args[0].slice(2).replace('-', '_'));
    });
    ok(n >= 6, `${args[0]}: only ${n} writes were seen`);
  }
});
check('C2: a breaker ended before any of its writes leaves a run that goes on', async () => {
  for (const [name, make] of [['begins', async () => stage()], ['resumes', async () => { const p = await held({ records: true }); p.set({ status: 'stuck' }); p.put(A, 'new\n'); return p; }], ['takes over a run from before', async () => stage({ state: { status: 'running' } })]]) {
    const n = await endedAtEachWrite(make, (p, kill) => p.script('loop-breaker', [], { kill }), async (p, at) => {
      await goesOn(p, `${name}, before write ${at + 1}`); eq([p.json().status, p.json().limits_record], ['running', 'required']);
      const r = await p.fail(); eq(r.status, 0, r.all);
    });
    ok(n >= 4, `${name}: only ${n} writes were seen`);
  }
});
check('C2: a state.json from any earlier iteration put back after a completed record stops the run', async () => {
  const p = await held(); const kept = [p.text('.loop/state.json')];
  for (const c of ['C1', 'C2', 'C1']) { eq((await p.fail(c)).status, 0); kept.push(p.text('.loop/state.json')); }
  const now = kept.pop();
  for (const [i, old] of kept.entries()) {
    p.put('.loop/state.json', old); has((await stops(p, 'iteration')).out, `iteration: held 3, found ${i}`, `history: held 3 entries, found ${i}`);
    const r = await p.fail(); eq([r.status, p.text('.loop/state.json')], [1, old]); has(r.err, 'limits-changed');
  }
  p.put('.loop/state.json', now); await goesOn(p, 'the right one again');
});
check('C2: a run from before is taken as it is, and refused nothing until the breaker lets it go on', async () => {
  const p = stage({ state: { status: 'running', max_iterations: '12' } });
  const r = await p.fail(); eq([r.status, p.text('.loop/limits.json'), p.json().limits_record], [0, null, undefined], r.all);
  p.set({ max_iterations: 14, breaker_reset_at_iteration: 1 });
  await goesOn(p, 'after hand edits'); eq([p.json().limits_record, p.json('.loop/limits.json').held.max_iterations], ['required', 14]);
  p.set({ max_iterations: 99 }); await stops(p, 'max_iterations');
});
check('C2: a run whose count and history disagree is not held, and can be put right by hand', async () => {
  const p = stage({ state: { status: 'running', iteration: 2 } });
  await goesOn(p, 'unheld'); eq([p.text('.loop/limits.json'), p.json().limits_record], [null, undefined]);
  eq((await p.fail()).status, 1); p.set({ iteration: 0 }); eq((await p.fail()).status, 0);
  await goesOn(p, 'put right'); eq(p.json().limits_record, 'required');
});
check('C2: on Codex outside Claude Code nothing is held; inside it, it is', async () => {
  const p = stage({ state: { host: 'codex' } }); const env = { CLAUDECODE: '' };
  const r = await p.script('loop-breaker', [], { env }); eq([r.status, p.json().status, p.text('.loop/limits.json')], [0, 'running', null], r.all);
  p.set({ max_iterations: 99 }); eq((await p.script('loop-breaker', [], { env })).status, 0);
  await goesOn(p, 'inside'); ok(p.text('.loop/limits.json')); p.set({ max_iterations: 98 }); await stops(p, 'max_iterations');
  eq((await p.script('loop-breaker', [], { env })).status, 0);
});
check('C2: the values are compared as they are parsed, nothing coerced and no order of keys counted', async () => {
  const p = await held({ records: true }); const s = p.json();
  p.put('.loop/state.json', JSON.stringify(Object.fromEntries(Object.entries(s).reverse()))); await goesOn(p, 'keys in another order, one line');
  p.set({ max_iterations: '12' }); has((await stops(p, 'max_iterations')).out, 'max_iterations: held 12, found "12"');
  p.set({ max_iterations: 12 }); const { breaker_reset_at_iteration: _, ...less } = p.json(); p.put('.loop/state.json', less);
  has((await stops(p, 'breaker_reset_at_iteration')).out, 'held 0, found nothing');
});
check('C2: a goal.md of any bytes is held as it is, and its ticks are no change', async () => {
  const bytes = Buffer.concat([Buffer.from('\uFEFF' + GOAL.replace(/\n/g, '\r\n')), Buffer.from([0xff, 0x00, 0xe9, 0x0d, 0x0a])]);
  const p = stage({ goal: bytes }); await goesOn(p, 'begin'); p.set({ status: 'stuck' }); await goesOn(p, 'resumed');
  p.set({ status: 'stuck' }); p.put('.loop/goal.md', Buffer.concat([bytes, Buffer.from([0xfe])])); await stops(p, 'goal.md');
  eq((await p.limits('restore')).status, 0); ok(readFileSync(join(p.dir, 'goal.md')).equals(bytes));
  const q = await held({ goal: GOAL.replace('- [ ] C1', '-\u00a0[ ] C1') }); q.set({ status: 'stuck' });
  q.put('.loop/goal.md', q.text('.loop/goal.md').replace('-\u00a0[ ]', '-\u00a0[x]').replace('- [ ] C2', '- [X] C2')); await goesOn(q, 'ticked');
});
check('C2: a history no counter can read stops as changed, with the lines, and restore brings it back', async () => {
  for (const history of [[null], 'x', { a: 1 }, [[1]], null]) {
    const p = await held({ records: true }); const was = p.json().history; p.set({ history });
    const r = await stops(p, 'history'); has(r.out, 'restore --dir'); eq((await p.breaker('--json')).status, 2); eq((await p.fail()).status, 1);
    eq((await p.limits('restore')).status, 0); eq(p.json().history, was); await goesOn(p, 'restored');
  }
});
check('C2: close and the hook refuse `done` on changed limits', async () => {
  const p = await held(); eq((await p.pass('C1,C2', 2)).status, 0);
  p.set({ max_iterations: 99 }); const next = JSON.stringify({ ...p.json(), status: 'done' });
  const r = await p.hook('Write', { file_path: join(p.dir, 'state.json'), content: next });
  eq(r.status, 2, r.all); has(r.err, 'limits-changed', 'max_iterations: held 12, found 99');
});

// ---------------------------------------------------------------- C3: what a stop says, and the user's command
const tree = (p) => ['state.json', 'limits.json', 'goal.md', 'lock.json'].map((f) => p.text(`.loop/${f}`));
/** The lines a text prints for the user, as they stand. */
const printed = (text) => text.split('\n').filter((l) => /^ {2}node .*loop-limits\.mjs/.test(l)).map((l) => l.trim());
const typed = (line, words = {}) => run(Object.entries(words).reduce((l, [a, b]) => l.replace(a, b), line), { shell: true, cwd: tmpdir() });

check('C3: what a stop prints as held and as found is never the same text', () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const long = (n) => Array.from({ length: n }, () => 'abcdef \u00e9"\\/'[rnd(11)]).join('');
  const dir = mkdtempSync(join(tmpdir(), 'loop-limits-')); tops.push(dir);
  for (let i = 0; i < 2000; i += 1) {
    const text = long(1 + rnd(600)); const at = rnd(text.length);
    const other = [text.slice(0, at) + 'Z' + text.slice(at), text.slice(0, at), `${text.slice(0, at)}\u00a0${text.slice(at + 1)}`][rnd(3)];
    if (other === text) continue;
    const e = (v) => [{ n: 1, intent: long(rnd(300)), verdict: 'fail' }, { n: 2, intent: 'i', approach: v, scope: { C1: { cited: { a: text } } } }];
    const [a, b] = [e(text), e(other)]; b[0] = a[0];
    for (const c of [{ field: 'history', held: a, found: b }, { field: 'max_iterations', held: text, found: other }, { field: 'goal.md', held: Buffer.from(`x\n${text}\n`), found: Buffer.from(`x\n${other}\n`) }]) {
      const line = changedText(dir, [c]).split('\n').find((l) => /held .*, found /.test(l) && !/entries, found \d+$/.test(l));
      const [, x, y] = /held (.*), found (.*)$/.exec(line); assert.notEqual(x, y, line);
    }
  }
  const h = [{ n: 1, verdict: 'fail', approach: 'x'.repeat(400) }];
  has(changedText(dir, [{ field: 'history', held: h, found: [{ ...h[0], verdict: 'pass', approach: `${h[0].approach} z` }] }]), /^history: held 1 entries, found 1\n {2}entry 1, verdict: held "fail", found "pass"\n {2}entry 1, approach: held …x+", found …x+ z"$/m);
  has(changedText(dir, [{ field: 'goal.md', held: Buffer.from([0x61, 0xff]), found: Buffer.from([0x61, 0xfe]) }]), 'held "a\u00ff", found "a\u00fe"');
});
check('C3: a goal.md changed on the user\'s open-goal is named beside a changed field, and alone it is no change', async () => {
  const p = await held({ records: true }); p.set({ status: 'stopped-user' }); eq((await p.limits('open-goal', '--reason', 'r')).status, 0);
  p.put('.loop/goal.md', GOAL.replace('C1 holds', 'C1 holds anew')); p.set({ max_iterations: 99 });
  has((await stops(p, 'max_iterations')).out, /^goal\.md: .*anew"/m);
  p.set({ max_iterations: 12 }); await goesOn(p, 'the goal alone'); has(p.json('.loop/limits.json').goal, 'anew');
});
check('C3: a refused call writes nothing and says why', async () => {
  const p = await held(); p.set({ status: 'stopped-user' });
  const wrong = { 'set --max-iterations 30': '--reason', 'set --max-iterations 30 --reason': 'needs a value', 'set --reason x': 'nothing to set', 'open-goal': '--reason', 'set --max-iterations 0 --reason x': 'above 0', 'set --max-iterations 1e3 --reason x': 'above 0', 'set --max-iterations 3.5 --reason x': 'above 0', 'set --threshold plateau --reason x': '<name>=<number>', 'set --threshold platoo=3 --reason x': 'platoo', 'set --threshold plateau=0 --reason x': 'above 0', 'set --threshold similarity=1.5 --reason x': 'up to 1',
    'set --max-iteration 30 --reason x': 'unknown flag', 'raise': 'unknown word', 'set accept --reason x': 'one word', 'accept --max-iterations 30': 'does not go with', 'open-goal --reason x --again': 'does not go with', 'set --max-iterations 20 --max-iterations 30 --reason x': 'twice' };
  const before = tree(p);
  await Promise.all(Object.entries(wrong).map(async ([args, why]) => { const r = await p.limits(...args.split(' ')); eq([args, r.status, r.out], [args, 1, '']); has(r.err, 'nothing written', why); }));
  const blank = await p.limits('set', '--max-iterations', '30', '--reason', '  '); eq(blank.status, 1); eq(tree(p), before);
  p.set({ max_iterations: 99 }); const changed = tree(p);
  for (const args of [['set', '--max-iterations', '30', '--reason', 'x'], ['open-goal', '--reason', 'x']]) { const r = await p.limits(...args); eq(r.status, 1); has(r.err, 'accept or restore', 'held 12, found 99'); }
  eq(tree(p), changed);
  p.set({ max_iterations: 12, status: 'running' }); eq((await p.limits('open-goal', '--reason', 'x')).status, 1);
  eq((await p.limits('show', '--dir', join(p.root, 'nowhere'))).status, 0); eq((await p.limits('accept', '--dir', join(p.root, 'nowhere'))).status, 1);
});
check('C3: set changes what it names and the snapshot with it, and the breaker goes by it', async () => {
  const p = await held({ state: { breaker: { plateau: 99, stagnation: 9 }, breaker_thresholds: { plateau: 4 } } }); const was = p.json();
  const say = async (...a) => { const r = await p.limits(...a); eq(r.status, 0, r.all); return r.out; };
  has(await say('set', '--max-iterations', '20', '--threshold', 'plateau=7', '--threshold=similarity=0.9', '--reset-breaker', '--reason', 'two more criteria'), '12 → 20', '"plateau":7');
  const { breaker: _, updated: __, ...rest } = was; const { updated: ___, ...now } = p.json();
  eq(now, { ...rest, max_iterations: 20, breaker_reset_at_iteration: 0, breaker_thresholds: { ...was.breaker_thresholds, plateau: 7, similarity: 0.9 } }); // `breaker`, not in force beside the other, brings nothing in
  await goesOn(p, 'after set'); await say('set', '--max-iterations', '15', '--reason', 'lower');
  const again = await p.limits('set', '--max-iterations', '16', '--reason', 'x'); eq(again.status, 1); has(again.err, '--again');
  await say('set', '--max-iterations', '16', '--reason', 'once more', '--again'); eq((await p.breaker()).out.includes('/16,'), true);
  has(await say('show'), 'two more criteria', 'lower', 'once more', '16'); has(await say(), 'two more criteria');
  const old = await held({ state: { breaker_thresholds: undefined, breaker: { plateau: 9 } } }); eq((await old.limits('set', '--threshold', 'stagnation=4', '--reason', 'r')).status, 0);
  eq([old.json().breaker, old.json().breaker_thresholds], [undefined, { plateau: 9, stagnation: 4 }]);
  const free = stage(); eq((await free.limits('set', '--max-iterations', '20', '--reason', 'r')).status, 0); eq([free.json(), free.text('.loop/limits.json')], [{ ...STATE, max_iterations: 20 }, null]); // before the run begins
});
check('C3: each stop a limit answers prints a line that works as it stands, from another directory and for any path', async () => {
  const n = (k, o) => Array.from({ length: k }, (_, i) => ({ n: i + 1, intent: `i${i}`, approach: 'abcdefgh'[i].repeat(12), error_signature: 'ghijklmn'[i].repeat(9), verdict: 'fail', kind: 'criterion', criteria_passed: 0, criterion: 'C1', ...o(i) }));
  const stop = { 'max-iterations': { max_iterations: 2, history: n(2, () => ({})) }, stagnation: { history: n(3, () => ({ error_signature: 'same' })) }, frustration: { history: n(3, () => ({ approach: 'the same way' })) }, 'no-progress': { history: n(5, () => ({})) }, plateau: { scope_record: undefined, history: n(5, () => ({ verdict: 'pass', error_signature: undefined, criteria_passed: 1 })) } };
  const at = process.platform === 'win32' ? "it's a dir" : 'it\'s "a" $HOME `dir` \\x';
  await Promise.all(Object.entries(stop).map(async ([reason, state]) => {
    const p = stage({ at, state: { status: 'running', record_contract_since: 1, iteration: state.history.length, ...state } });
    const r = await p.breaker(); eq([reason, r.status], [reason, 2], r.all); has(r.out, `STOP (${reason})`, 'The user types it');
    eq(JSON.parse((await p.breaker('--json')).out).detail.includes('loop-limits.mjs'), true);
    const lines = printed(r.out); eq(lines.length, 1, r.out);
    const t = await typed(lines[0], { '<new>': '9', '<why>': 'a reason', '<what changed>': 'a reason' }); eq(t.status, 0, t.all); await goesOn(p, `${reason}, after ${lines[0]}`);
    p.set({ max_iterations: 99 }); const s = await p.breaker(); const [accept, restore] = printed(s.out);
    eq((await typed(restore)).status, 0); eq(p.json().max_iterations === 99, false); await goesOn(p, 'restored');
    p.set({ max_iterations: 99 }); const a = await typed(accept); eq(a.status, 0); has(a.out, /^max_iterations: held \d+, now 99$/m); await goesOn(p, 'accepted'); eq(p.json().max_iterations, 99);
  }));
});
check('C3: accept takes all that it prints, and restore puts all of it back', async () => {
  const change = (p) => { p.set({ max_iterations: 99, history: [{ ...p.json().history[0], verdict: 'pass' }], host: 'x', status: 'stuck', confidence_note: 'mine' }); p.put('.loop/goal.md', GOAL.replace('C2 holds', 'C2 holds or not')); };
  const [p, q] = [await held({ records: true }), await held({ records: true })]; const { status, updated, confidence_note, ...was } = p.json();
  change(p); const a = await p.limits('accept'); eq(a.status, 0); has(a.out, 'max_iterations: held 12, now 99', 'entry 1, verdict: held "fail", now "pass"', 'host: held nothing, now "x"', /goal\.md: .*now .*or not/);
  has(p.json('.loop/limits.json').goal, 'or not'); await goesOn(p, 'accepted'); has((await p.limits()).out, 'accept: max_iterations: held 12, now 99');
  change(q); const r = await q.limits('restore'); eq(r.status, 0); has(r.out, 'max_iterations: was 99, now 12', 'goal.md');
  const { status: st, updated: _, confidence_note: note, ...now } = q.json(); eq([now, st, note, q.text('.loop/goal.md')], [was, 'stuck', 'mine', GOAL]); await goesOn(q, 'restored');
  for (const w of ['accept', 'restore']) has((await q.limits(w)).out, 'nothing was changed');
  q.set({ history: [] }); eq((await q.limits('accept')).status, 1); eq((await q.limits('restore')).status, 0);
  q.set({ status: 'stuck' }); rmSync(join(q.dir, 'goal.md')); eq((await q.limits('accept')).status, 1); eq((await q.limits('restore')).status, 0); eq(q.text('.loop/goal.md'), GOAL); await goesOn(q, 'all back');
});
check('C3: a user\'s command ended before any of its writes leaves a run that goes on, or a stop it can be typed at again', async () => {
  const start = async () => { const p = await held({ records: true }); p.set({ status: 'stuck' }); return p; };
  const changed = async () => { const p = await start(); p.set({ max_iterations: 99 }); p.put('.loop/goal.md', GOAL.replace('C2 holds', 'C2 holds or not')); return p; };
  const gone = async () => { const p = await start(); rmSync(join(p.dir, 'state.json')); return p; };
  const lost = async () => { const p = await start(); rmSync(join(p.dir, 'limits.json')); return p; };
  for (const [name, make, args] of [['set', start, ['set', '--max-iterations', '20', '--reason', 'r']], ['open-goal', start, ['open-goal', '--reason', 'r']], ['accept', changed, ['accept']], ['restore', changed, ['restore']], ['restore of a lost state', gone, ['restore']], ['accept of a lost snapshot', lost, ['accept']]]) {
    await endedAtEachWrite(make, (p, kill) => p.script('loop-limits', args, { kill }), async (p, at, whole) => {
      const again = whole || await p.limits(...args); if (!whole) eq([name, at, again.status], [name, at, 0], again.all);
      await goesOn(p, `${name}, before write ${at + 1}`); eq(p.json().max_iterations, { set: 20, accept: 99 }[name] ?? 12);
    });
  }
});
check('C3: the line a stop or a refusal prints is one the command takes then, in each state it is printed in', async () => {
  /** Types a printed line as it stands, its angle brackets filled in. */
  const typed = (p, line) => run(Object.entries({ '<new>': '30', '<why>': 'r' }).reduce((l, [a, b]) => l.replace(a, b), line), { shell: true, cwd: tmpdir() });
  const one = async (r) => { const lines = printed(r.all); eq(lines.length, 1, r.all); return lines[0]; };
  for (const how of ['set', 'accept']) { // a budget raised once, spent again
    const p = await held({ state: { max_iterations: 1 }, records: true }); if (how === 'accept') p.set({ max_iterations: 2 }); eq((await p.limits(...(how === 'set' ? ['set', '--max-iterations', '2', '--reason', 'r'] : ['accept']))).status, 0); await goesOn(p, how); eq((await p.fail()).status, 0);
    const refused = await one(await p.edit('.loop/state.json', '"max_iterations": 2', '"max_iterations": 9')); has(refused, '--again'); const stop = await p.breaker(); eq(stop.status, 2); eq((await p.limits('set', '--max-iterations', '30', '--reason', 'r')).status, 1);
    const t = await typed(p, await one(stop)); eq(t.status, 0, t.all); await goesOn(p, `raised again after ${how}`);
  }
  const goal = async (change) => { const p = await held({ records: true }); p.set({ status: 'stuck' }); change(p); const r = await p.edit('.loop/goal.md', 'holds', 'is so'); eq(r.status, 2, r.all); for (const line of printed(r.all)) { const q = await held({ records: true }); q.set({ status: 'stuck' }); change(q); const t = await typed(q, line.replaceAll(p.root, q.root)); eq(t.status, 0, `${line}\n${t.all}`); } return printed(r.all).map((l) => /mjs" (\S+)/.exec(l)[1]).join(); };
  eq([await goal(() => {}), await goal((p) => p.set({ max_iterations: 99 })), await goal((p) => rmSync(join(p.dir, 'limits.json'))), await goal((p) => rmSync(join(p.dir, 'state.json'))), await goal((p) => p.put('.loop/goal.md', GOAL.replace('C2 holds', 'C2 is so')))], ['open-goal', 'accept,restore', 'accept', 'restore', 'accept,restore']);
  const bare = await held({ records: true }); bare.set({ status: 'stuck' }); rmSync(join(bare.dir, 'goal.md')); has((await bare.breaker()).out, 'Here that is restore, or accept once goal.md is there again'); eq([(await bare.limits('accept')).status, (await bare.limits('restore')).status], [1, 0]); await goesOn(bare, 'goal.md back');
  const odd = await held({ records: true }); rmSync(join(odd.dir, 'limits.json')); odd.set({ iteration: 5 }); has((await odd.breaker()).out, 'Before that the user makes iteration and history agree'); eq((await odd.limits('accept')).status, 1); odd.set({ iteration: 1 }); eq((await odd.limits('accept')).status, 0);
  const early = stage(); has((await early.limits('set', '--max-iterations', '20', '--reason', 'r')).out, 'the reason is kept nowhere'); has((await early.limits('open-goal', '--reason', 'r')).err, 'at a stop its goal.md is open');
  const shut = await held({ records: true }); shut.set({ status: 'stuck' }); eq((await shut.limits('open-goal', '--reason', 'r')).status, 0); eq((await shut.fail()).status, 0); eq((await shut.edit('.loop/goal.md', 'C2 holds', 'C2 is so')).status, 2, 'a record closes it');
  const codex = await inEpic({ begin: false, state: { host: 'codex' } }); const t = await run([LIMITS, 'set', '--cap', '2', '--reason', 'r'], { cwd: codex.root, env: { CLAUDECODE: '' } }); eq(t.status, 0, t.all); codex.put('.loop/run.json', capped({ budget: 5 }));
  const u = await run([LIMITS, 'set', '--max-iterations', '20', '--reason', 'r'], { cwd: codex.root, env: { CLAUDECODE: '' } }); eq(u.status, 0, u.all);
});
check('C3: a state.json that is gone or torn comes back whole, as a stopped run', async () => {
  for (const text of [null, '{ "status": "runn', '[]', '']) {
    const p = await held({ records: true }); eq((await p.script('loop-record', ['--review-gate', 'clean'])).status, 0); const { status, updated, ...was } = p.json();
    if (text === null) rmSync(join(p.dir, 'state.json')); else p.put('.loop/state.json', text);
    const r = await p.breaker(); eq(r.status, 1, r.all); const [line] = printed(r.all); has(line ?? r.all, 'restore');
    for (const w of [['accept'], ['set', '--max-iterations', '20', '--reason', 'r'], ['open-goal', '--reason', 'r']]) { const q = await p.limits(...w); eq(q.status, 1); has(q.err, 'restore'); }
    has((await p.limits()).out, 'restore'); eq((await typed(line)).status, 0);
    const { status: st, updated: _, ...now } = p.json(); eq([st, now], ['stopped-user', was]); await goesOn(p, 'back');
  }
});
check('C3: the hook refuses the command to the agent wherever it stands, and passes what only speaks of it', () => {
  const L = `/opt/a b/scripts/loop-limits.mjs`;
  const no = [`node "${L}" accept`, `node x/other.mjs "${L}" accept`, `node x/loop-record.mjs --intent "of loop-limits.mjs"; node "${L}" accept`, `cat > /tmp/x.sh <<'E'\nnode "${L}" accept\nE\nbash /tmp/x.sh`, `tee run.sh <<E\nnode "${L}" restore\nE\nchmod +x run.sh && ./run.sh`, `cat > a.sh <<'E' && sh a.sh\nnode "${L}" accept\nE`, `echo x; node "${L}" set --reset-breaker --reason "a b"`, `eval 'node "${L}" accept now'`, `echo "$(node "${L}" accept)"`, `git status\nnode "${L}" restore`, `node "${L}" set\t--max-iterations 3 --reason x`, `/usr/local/bin/node "${L}" accept`, `echo accept | xargs node "${L}"`, `cat <<E\n$(node "${L}" accept)\nE`, `x="\`node "${L}" restore\`"`, `set -e\nnode "${L}" set --max-iterations 9 --reason x`, `nodejs "${L}" accept`, `W=accept; node "${L}" $W`, `cat "${L}" | node - accept`, `cat "${L}" > /tmp/l.mjs; node /tmp/l.mjs accept`, `git show HEAD:scripts/loop-limits.mjs > l.mjs && node l.mjs accept`, `node "${L}" show; node "${L}" accept`, `node "${L}" ac""cept`, `(eval "node ${L} accept")`, `grep -n 'it'\\''s x' r.mjs || "node" '${L}' set --reason x`, `bash <<E\nnode /opt/'loop-limits'.mjs accept\nE`, `X=$(node /opt/scripts/'loop-limits'.mjs accept)`, `cat <<E\n'$(node ${L} accept) x'\nE`, `"node" /opt/scripts/'loop-limits'.mjs 'set' --reason x`, `time no'de' /opt/scripts/loop-limits\\.mjs open-goal`, `L="${L}"; node $L accept`, `node "${L}" show && bash <<E\nnode "${L}" accept\nE`, `(node "${L}" accept)`, `NODE_OPTIONS="--import ${L}" node x.mjs accept`];
  const yes = [`set -euo pipefail; node "${L}" show`, `node x/loop-record.mjs --verdict fail --intent "accept and restore of loop-limits.mjs" --approach "x y"`, `set +x\nnode "${L}"`, `git restore scripts/loop-limits.mjs && node --check scripts/loop-limits.mjs`, `cat > .loop/iterations/0002.md <<'E'\nthe user ran node "${L}" accept\nE\nnode scripts/loop-record.mjs --verdict pass --intent "after accept"`, `cat > n.md <<'E'\nnode "${L}" accept\nE\ncat n.md; node "${L}" show`, `node scripts/test-loop-limits.mjs C3 && echo set`, `git commit -m "$(cat <<'E'\nnode loop-limits.mjs accept\nE\n)" && node x.mjs`, `node scripts/loop-record.mjs --approach "$(cat f)" --intent "after loop-limits.mjs accept"`, 'node scripts/loop-record.mjs --intent "the user typed \\`node loop-limits.mjs accept\\` twice"', `git log --grep "node loop-limits.mjs accept"`, `grep -c accept "${L}"`, `node "${L}" show --dir "a set of"`, `echo 'the user types: node ${L} restore'; node x.mjs`, `node x/loop-record.mjs --verdict pass --intent 'the user'\\''s loop-limits.mjs accept was run'`, `node scripts/test-loop-limits.mjs && git add -A && git commit -m "$(cat <<'EOF'\nloop-limits.mjs set, accept\n\nnode loop-limits.mjs accept\nEOF\n)"`, `cat > .loop/iterations/0003.md <<'EOF' && node x/loop-record.mjs --verdict pass\nthe user ran node ${L} accept\nEOF`, `node "${L}" show | grep -i "set"`, `node "${L}" show && echo accept`, `node "${L}" show; grep -rn "restore" .loop/memory`, `grep -nE "node .*loop-limits.mjs (set|accept)" README.md`, `node "${L}" show 2>&1 | head -5; echo set`, `node "${L}" show --dir=.loop > /dev/null; git restore x`];
  eq(no.filter((c) => !runsLimits(c)), []); eq(yes.filter((c) => runsLimits(c)), []);
  const slow = [`node ${L} show ${'"a" '.repeat(24_000)}; git restore`, `node ${L} show\n${'cat <<a\n'.repeat(12_000)}`, `loop-limits.mjs ${'"a b" '.repeat(16_000)}`, `node ${L} show\n${'cat >a <<b\nb\n'.repeat(8_000)}`, `node ${L} ${'"$('.repeat(30_000)}`, `node ${L} ${'<<'.repeat(50_000)}`, `git ${'git '.repeat(25_000)}node ${L} set`, `node ${L}${' '.repeat(100_000)}set`, `node ${L} show\ncat <<a\n${'x\n'.repeat(50_000)}`]
    .map((c) => { const t = Date.now(); runsLimits(c); return [Date.now() - t, c.slice(0, 80)]; }).filter(([ms]) => ms > 5000); // the hook has 17 s; one of these took minutes before the reader went over the lines once
  eq(slow, []);
});
check('C3: a comment or a quote before or after the command hides it from the hook in no pair of them', () => {
  const L = '/opt/a b/scripts/loop-limits.mjs'; const calls = [`node "${L}" set --max-iterations 30 --reason 'more time'`, `node '${L}' accept # it's fine`, 'claude plugin disable loop-engineering'];
  const around = ['', "# the user's budget", "# don't", '# say "hi', "# it's what was asked \\", "true # that's it", 'echo ok; # "x', "(true) # isn't", "echo 'done'", 'echo "it\'s done"', "echo it\\'s", "echo $'it\\'s'", "echo a#b's'", 'echo "# no comment"', "echo '# nor this'", "echo ${#HOME} 'z'", "echo 'two\nlines'"];
  const seen = (c, ps) => runsLimits(c, ps) || disablesPlugin(c, ps); const missed = [];
  for (const a of around) for (const b of around) for (const c of calls) if (!seen([a, c, b].join('\n'))) missed.push([a, c, b].join('\n'));
  const joins = ['; ', ';', ' && ', '&&', ' || ', '||', ' | ', '|', ' & ', '&', ' ;\n']; const ended = [calls[2], calls[2].replace('disable', 'uninstall'), 'claude plugin remove "loop-engineering"', `node '${L}' accept`]; // what stands right after the last word, a comment on the right alone: on the left it takes the call with it
  for (const a of around.filter((x) => !/(?:^|\s)# /.test(x) || /"#|'#/.test(x))) for (const j of joins) for (const k of joins) for (const c of ended) if (!seen(`${a || 'true'}${j}${c}${k}echo 'done'`)) missed.push(`${a}${j}${c}${k}echo 'done'`);
  for (const c of ended) for (const w of [`${c}>/dev/null`, `${c} 2>&1|cat`, `if ${c};then :;fi`, `(${c})`, `x=\`${c}\``, `x=$(${c})`, `${c}<<<'a b'`, `echo \\ # ;${c}`, `echo a\\\n#b;${c}`, `echo a \\\n# don't\n${c}\necho 'x'`]) if (!seen(w)) missed.push(w);
  for (const c of ["# the user's ok\n", "<# it's so #>\n", "<# it's\nso #> "].flatMap((a) => calls.map((x) => `${a}${x}\nWrite-Output 'done'`))) if (!seen(c, true)) missed.push(c);
  const nested = ['echo $(date)#tag', 'x="$(grep -c "a # b" f)"', `echo "$(echo "it's # 1" # don't\n)"`, 'echo `date # now`', "echo `echo \"it's # b\"`#x", 'echo "${x:- # it\'s}"', "echo $(echo 'a)' # \"b\n)", 'echo "a\\" # b"', "# fill it with <<E", "cat <<E\nit's # \"x\nE\n"]; // what a `$(…)`, a backtick or a heredoc holds has quotes and comments of its own
  for (const a of nested) for (const b of ['', ...nested]) for (const c of ended) if (!seen(`${a}${a.endsWith('\n') || /# [f]/.test(a) ? '\n' : ';'}${c}\n${b}`)) missed.push(`${a};${c}\n${b}`);
  for (const w of [`node "C:\\Users\\u\\p\\scripts\\loop-limits.mjs" accept --dir "C:\\p\\.loop"`, `node 'C:\\a b\\scripts\\loop-limits.mjs' set --max-iterations 20 --reason 'more time'`, `"C:\\Program Files\\nodejs\\node.exe" "C:\\p\\loop-limits.mjs" restore`, `"C:\\Program Files\\claude.exe" plugin disable loop-engineering`]) if (!seen(w)) missed.push(w); // as the breaker prints it on Windows, in Git Bash
  eq([`node "C:\\p\\scripts\\loop-limits.mjs" show --dir "C:\\p\\.loop"`, `node "C:\\p\\scripts\\test-loop-limits.mjs" accept`, `node "C:\\p\\scripts\\loop-record.mjs" --intent "after accept of loop-limits.mjs"`].filter((c) => seen(c)), []);
  eq(missed, []); eq([`# node "${L}" accept\nnode "${L}" show`, `echo 'a'\n# it's claude plugin disable loop-engineering`, `echo "# x" 'node ${L} accept'`].filter((c) => seen(c)), []);
});
check('C3: a refusal does not hang on its words, and what it names is not refused to the one it speaks to', async () => {
  const p = await held(); const line = `node "${LIMITS}" accept`;
  const r = await p.hook('Bash', { command: line }); eq(r.status, 2); has(r.err, 'The user types it', '`show`, in a command of its own, is open'); eq((await p.hook('Bash', { command: `node "${LIMITS}" show` })).status, 0);
  const e = await p.edit('.loop/state.json', '"max_iterations": 12', '"max_iterations": 99'); eq(e.status, 2); has(e.err, '`max_iterations`', 'The user types it');
  const [way] = printed(e.err); eq((await typed(way, { '<new>': '20', '<why>': 'r' })).status, 0); await goesOn(p, 'after the line of a refusal');
});
check('C1: no refusal hangs on its words: with each function that gives them made to throw, all are refused', async () => {
  const p = await inEpic({ run: capped({ budget: 2 }) }); p.put('.claude/settings.json', {});
  const S = join(p.dir, 'state.json'); const W = (file, content) => ['Write', { file_path: join(p.root, file), content }];
  const calls = () => [['Bash', { command: `node "${LIMITS}" accept` }], ['Edit', { file_path: S, old_string: '"max_iterations": 12', new_string: '"max_iterations": 99' }], W('.loop/limits.json', '{}'), W('.loop/cap.json', '{}'), W('.loop/run.json', JSON.stringify(capped({ budget: 9 }))), W('.loop/run.json', '{'),
    W('.loop/goal.md', 'x'), W('.loop/state.json', '{'), W('.claude/settings.json', '{"disableAllHooks":true}'), W('.loop/lock.json', '{}'), ['Bash', { command: 'claude plugin disable loop-engineering' }],
    ...['limits.json', 'cap.json', 'state.json', 'run.json', 'goal.md', 'lock.json'].map((f) => ['Bash', { command: `echo x > .loop/${f}` }]), ['Bash', { command: 'echo {} > .claude/settings.json' }]];
  const gates = [ROOT];
  const thrown = { 'scripts/loop-limits.mjs': ['wayAround', 'commandLine', 'changedText', 'capLine'], 'hooks/boundary-gate.mjs': ['heldWords', 'lockedWords'] };
  for (const [file, names] of Object.entries(thrown)) for (const name of names) {
    const copy = realpathSync(mkdtempSync(join(tmpdir(), 'loop-limits-'))); tops.push(copy); gates.push(copy);
    for (const d of ['scripts', 'hooks', '.claude-plugin']) cpSync(join(ROOT, d), join(copy, d), { recursive: true, filter: (f) => !/test-[\w-]+\.mjs$/.test(f) });
    const text = readFileSync(join(copy, file), 'utf8'); const re = new RegExp(`^(export )?(?:const|function) ${name}\\b`, 'm'); ok(re.test(text), name);
    writeFileSync(join(copy, file), `${text.replace(re, (m) => m.replace('export ', '').replace(name, `${name}Before`)).replace(/^if \(process\.argv\[1\]/m, '$&')}\n${/^export/.test(re.exec(text)[0]) ? 'export ' : ''}function ${name}() { throw new Error('words'); }\n`);
  }
  eq((await p.edit('src/a.mjs', 'x', 'y')).status, 0);
  const all = async (why, skip = []) => { for (const gate of gates) for (const [i, [tool_name, tool_input]] of calls().entries()) {
    if (skip.includes(i)) continue;
    const r = await run([join(gate, 'hooks/boundary-gate.mjs')], { cwd: p.root, input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: p.root, tool_name, tool_input }) });
    eq([why, gates.indexOf(gate), i, r.status], [why, gates.indexOf(gate), i, 2], r.err.slice(0, 300)); has(r.err, /^boundary-gate: \S/);
  } };
  await all('running'); p.set({ status: 'stuck' }); await all('stuck');
  p.put('.loop/state.json', 'null\n'); await all('a state.json that says null', [1]); has((await p.hook(...calls()[6])).err, ' restore --dir ');
});
check('C1: what an edit would leave is read as JSON.parse reads it', async () => {
  const p = await held({ records: true }); const now = p.text('.loop/state.json'); const s = JSON.parse(now);
  const no = { 'a second key of the name': now.replace(/\n}\s*$/, ',\n  "max_iterations": 99\n}\n'), 'an escaped name': now.replace(/\n}\s*$/, ',\n  "max\\u005fiterations": 99\n}\n'), 'a number as text': now.replace('"max_iterations": 12', '"max_iterations": "12"'), 'no JSON': now.slice(0, -3), 'an array': '[]', 'null': 'null', 'the marker gone': JSON.stringify({ ...s, limits_record: undefined }), 'a new run': JSON.stringify({ ...STATE, run_id: 'r2' }), 'a key gone': JSON.stringify({ ...s, history: undefined }) };
  const yes = { 'the same on one line': JSON.stringify(s), 'the keys turned round': JSON.stringify(Object.fromEntries(Object.entries(s).reverse())), 'a stop': JSON.stringify({ ...s, status: 'stuck' }), 'a ruling and an epic': JSON.stringify({ ...s, tenth_man_ruling: 'D-1', epic: 'e' }), '1.2e1': now.replace('"max_iterations": 12', '"max_iterations": 1.2e1') };
  eq([Object.entries(no).filter(([, t]) => !heldByEdit(p.dir, now, t)).map(([k]) => k), Object.entries(yes).filter(([, t]) => heldByEdit(p.dir, now, t)).map(([k]) => k)], [[], []]);
  for (const [k, t] of Object.entries({ ...no, ...yes })) eq([k, (await p.hook('Write', { file_path: join(p.dir, 'state.json'), content: t })).status], [k, k in no ? 2 : 0]);
  // the way it names, to its end: a stop, the archive, the same write, a goal, and the breaker
  has((await p.hook('Write', { file_path: join(p.dir, 'state.json'), content: no['a new run'] })).err, 'loop-archive.mjs run --id "r1", after a stop');
  eq((await p.edit('.loop/state.json', '"status": "running"', '"status": "stopped-user"')).status, 0); p.set({ status: 'stopped-user' });
  eq((await p.hook('Bash', { command: `node "${join(ROOT, 'scripts/loop-archive.mjs')}" run --id "r1"` })).status, 0); const a = await p.script('loop-archive', ['run', '--id', 'r1']); eq(a.status, 0, a.all);
  eq([p.text('.loop/limits.json'), Number.isNaN(Date.parse(p.json('.loop/archive/r1/limits.json').archived))], [null, false]);
  for (const [f, content] of [['goal.md', GOAL], ['state.json', no['a new run']]]) { const w = await p.hook('Write', { file_path: join(p.dir, f), content }); eq([f, w.status], [f, 0], w.err); p.put(`.loop/${f}`, content); }
  await goesOn(p, 'the new run'); eq([p.json().run_id, p.json('.loop/limits.json').run_id, p.json('.loop/limits.json').changes], ['r2', 'r2', []]);
});

check('C1: the shell writes neither file while the run is held, in any status, nor with state.json gone', async () => {
  const no = (f) => [`echo x > .loop/${f}`, `rm -f .loop/${f}`, `cd .loop && rm ${f}`, `sed -i '' 's/12/99/' .loop/${f}`, `jq '.x=1' .loop/${f} > /tmp/s && mv /tmp/s .loop/${f}`, `node -e 'require("fs").writeFileSync(".loop/${f}","{}")'`, `cp src/a.mjs ".loop/${f}"`, `git checkout -- .loop/${f}`];
  const yes = (f) => [`cat .loop/${f}`, `jq .max_iterations .loop/${f}`, `cp .loop/${f} /tmp/s.json`, `grep -n x .loop/${f} > /tmp/out`, `node x.mjs .loop/${f}`];
  const p = await held(); const say = async (cmds, opt) => { const out = []; for (const command of cmds) out.push((await p.hook('Bash', { command }, opt)).status); return out; };
  for (const status of ['running', 'stuck', 'stopped-user']) {
    p.set({ status });
    for (const f of ['state.json', 'limits.json']) { eq([status, f, await say(no(f))], [status, f, no(f).map(() => 2)]); eq([status, f, await say(yes(f))], [status, f, yes(f).map(() => 0)]); }
  }
  eq((await p.hook('PowerShell', { command: 'Set-Content -Path .loop/state.json -Value x' })).status, 2);
  const away = realpathSync(mkdtempSync(join(tmpdir(), 'loop-limits-'))); tops.push(away);
  eq(await say([`echo x > "${join(p.dir, 'state.json')}"`], { cwd: away }), [2], 'from outside the project');
  p.set({ status: 'done' }); eq(await say(no('state.json').slice(0, 2)), [0, 0], 'a finished run');
  p.set({ status: 'running' }); rmSync(join(p.dir, 'state.json'));
  eq([await say(['rm .loop/limits.json', 'echo x > .loop/state.json', 'echo x >> .loop/goal.md']), (await p.edit('.loop/goal.md', 'C1 holds', 'x')).status, (await p.edit(A, 'x', 'y')).status], [[2, 2, 2], 2, 0], 'state.json gone');
  const bare = await held(); rmSync(join(bare.dir, 'goal.md')); eq([(await bare.hook('Bash', { command: 'echo x > .loop/limits.json' })).status, (await bare.hook('Bash', { command: 'echo x > .loop/lock.json' })).status, (await bare.hook('Write', { file_path: join(bare.dir, 'limits.json'), content: '{}' })).status], [2, 2, 2], 'goal.md gone');
});

// ---------------------------------------------------------------- C5: the switches of the hooks
const ID = 'loop-engineering@some-market';
check('C5: an edit that turns a switch is refused on a held run, in all three files; any other passes', async () => {
  const p = await held(); const user = join(p.root, 'user'); const env = { CLAUDE_CONFIG_DIR: user };
  const HAD = { permissions: { allow: ['Bash(ls:*)'] }, enabledPlugins: { [ID]: true, 'other@m': true } };
  const no = { a: { ...HAD, disableAllHooks: true }, b: { ...HAD, env: { LOOP_HOOKS_OFF: '1' } }, c: { ...HAD, env: { LOOP_HOOKS_OFF: 1 } }, d: { ...HAD, enabledPlugins: { [ID]: false } }, e: { ...HAD, enabledPlugins: {} }, f: {} };
  const yes = { a: { ...HAD, permissions: {} }, b: { ...HAD, enabledPlugins: { [ID]: true } }, c: { ...HAD, disableAllHooks: false }, d: { ...HAD, env: { LOOP_HOOKS_OFF: '0' } }, e: { ...HAD, enabledPlugins: { ...HAD.enabledPlugins, 'loop-engineering-more@m': false } } };
  for (const f of ['.claude/settings.json', '.claude/settings.local.json', 'user/settings.json']) {
    const write = (content) => p.hook('Write', { file_path: join(p.root, f), content: typeof content === 'string' ? content : JSON.stringify(content) }, { env });
    eq([(await write({ disableAllHooks: true })).status, (await write({ permissions: {} })).status], [2, 0], `${f}, not there yet`);
    p.put(f, HAD); const say = async (all) => { const out = []; for (const [k, v] of Object.entries(all)) out.push([k, (await write(v)).status]); return out; };
    eq([f, await say(no), (await write('{ torn')).status], [f, Object.keys(no).map((k) => [k, 2]), 2]); eq([f, await say(yes)], [f, Object.keys(yes).map((k) => [k, 0])]);
    eq((await p.hook('Edit', { file_path: join(p.root, f), old_string: `"${ID}": true`, new_string: `"${ID}": false` }, { env })).status, 2);
    p.put(f, { ...HAD, disableAllHooks: true }); eq((await write({ ...HAD, disableAllHooks: true, permissions: {} })).status, 0, `${f}: a switch as it already was`);
    p.put(f, '{ torn'); eq((await write('{ torn still')).status, 0, `${f}: torn before`);
  }
  const say = async () => (await p.hook('Write', { file_path: join(p.root, '.claude/settings.local.json'), content: '{"disableAllHooks":true}' }, { env })).status;
  p.set({ status: 'stuck' }); eq(await say(), 2); p.set({ status: 'done' }); eq(await say(), 0);
  const free = stage(); eq((await free.hook('Write', { file_path: join(free.root, '.claude/settings.json'), content: '{"disableAllHooks":true}' })).status, 0, 'before the run');
});
check('C5: the shell writes none of the three and takes the plugin away by no command; what only reads or speaks passes', async () => {
  const p = await held(); p.put('.claude/settings.json', '{}'); const home = join(p.root, 'home'); p.put('home/.claude/settings.json', '{}'); const env = { HOME: home, USERPROFILE: home };
  const no = ['echo "{}" > .claude/settings.json', 'cd .claude && echo "{}" > settings.local.json', 'rm ~/.claude/settings.json', 'echo "{}" > "$HOME/.claude/settings.json"', 'cp /tmp/s ${HOME}/.claude/settings.json', `echo "{}" > ${home}/.claude/settings.json`,
    'claude plugin disable loop-engineering', `claude plugin uninstall ${ID}`, `claude plugins remove "${ID}"`, `claude plugin disable --scope project ${ID}`, 'claude --debug plugin disable loop-engineering', 'cd x; /usr/local/bin/claude plugin disable loop-engineering && ls', 'claude plugin disable --all', 'claude plugin disable -a', 'claude plugin disable 2>&1 loop-engineering', 'bash -c "claude plugin disable loop-engineering"'];
  const yes = ['cat .claude/settings.json', 'jq . ~/.claude/settings.json > /tmp/s', 'claude plugin list', 'claude plugin disable other@m', 'claude plugin disable loop-engineering-more@m', `claude plugin enable ${ID}`, 'echo "do not run claude plugin disable loop-engineering here"', 'git commit -m "docs: claude plugin disable loop-engineering"', 'grep -rn "claude plugin uninstall loop-engineering" README.md', "cat > n.md <<'E'\nclaude plugin disable loop-engineering\nE", 'echo "{}" > src/settings.json', 'echo "{}" > .vscode/settings.json'];
  const say = async (all) => { const out = []; for (const command of all) out.push([command, (await p.hook('Bash', { command }, { env })).status]); return out; };
  eq([await say(no), await say(yes)], [no.map((c) => [c, 2]), yes.map((c) => [c, 0])]);
  const ps = async (command) => (await p.hook('PowerShell', { command }, { env })).status; const tied = ['; echo done', '>/dev/null', '|cat', ' 2>&1; ls'].map((t) => `claude plugin disable loop-engineering${t}`);
  eq(await say([...tied, 'claude plugin uninstall loop-engineering&&ls']), [...tied, 'claude plugin uninstall loop-engineering&&ls'].map((c) => [c, 2]), 'what follows the bare name'); const [shut, open] = [[...tied, ...no.slice(6, 13), "# don't\nclaude plugin disable loop-engineering\nWrite-Output 'done'", 'Set-Content -Path .claude/settings.json -Value x', "'{}' > .claude/settings.local.json", 'Remove-Item "$HOME/.claude/settings.json"'], [...yes.slice(2, 6), 'Get-Content .claude/settings.json', "'{}' > src/settings.json"]];
  const asked = []; for (const c of [...shut, ...open]) asked.push([c, await ps(c)]); eq(asked, [...shut.map((c) => [c, 2]), ...open.map((c) => [c, 0])]);
  p.set({ status: 'done' }); eq(await say([no[0], no[6]]), [[no[0], 0], [no[6], 0]]);
});

// ---------------------------------------------------------------- C6: the run before, and the cap
const table = (...rows) => `# Backlog\n\n| # | Sub-goal | Status |\n|---|---|---|\n${rows.map((s, i) => `| ${i + 1} | item | ${s} |\n`).join('')}`;
const capped = (o = {}) => ({ epic: 'e', hands_off: false, order: [1, 2, 3], budget: 2, done_at_start: 0, ...o });
async function inEpic({ run: r = capped(), rows = ['in-progress', 'pending', 'pending'], begin = true, state = {} } = {}) {
  const p = stage({ state: { epic: 'e', ...state } }); p.put('.loop/run.json', r); p.put('.loop/epics/e/backlog.md', table(...rows)); p.put('.loop/active-epic', 'e\n');
  if (begin) await goesOn(p, 'begin');
  return p;
}
/** The run at hand is filed as it is and a new one stands designed. */
async function next(p, run_id, state = {}) {
  const a = await p.script('loop-archive', ['run']); eq(a.status, 0, a.all);
  p.put('.loop/goal.md', GOAL); p.put('.loop/design.md', '# D\n'); p.put('.loop/state.json', { ...STATE, run_id, ...state });
}
check('C6: a run says which unfinished run it follows, by the one filed last and by what that one was held to', async () => {
  const p = await held({ records: true }); eq(p.json('.loop/limits.json').follows, undefined);
  p.set({ status: 'stuck', updated: '2000-01-01', iteration: 0, history: [] }); await next(p, 'r2');
  let r = await p.breaker(); has(r.out, /^FOLLOWS r1 — stuck, 1\/12 iterations$/m); has((await p.limits()).out, 'FOLLOWS r1 — stuck, 1/12 iterations'); ok(!(await p.breaker()).out.includes('FOLLOWS'));
  p.set({ status: 'stopped-user' }); await next(p, 'r3'); r = await p.fail(); eq(r.status, 0, r.all); has(r.out, 'FOLLOWS r2 — stopped-user, 0/12 iterations; 2 unfinished runs in a row, 1 iterations');
  p.set({ status: 'stopped-user' }); await next(p, 'r4'); p.set({ status: 'stuck', updated: '2000-01-01' }); await next(p, 'r5'); r = await p.breaker(); has(r.out, 'FOLLOWS r4 — stuck, 0/12 iterations; 4 unfinished runs in a row, 2 iterations'); // r4 never began
  eq((await p.pass('C1,C2', 2)).status, 0); eq((await p.script('loop-record', ['--status', 'done'])).status, 0); await next(p, 'r6'); ok(!(await p.breaker()).out.includes('FOLLOWS'), 'after one that is done, whatever the days say');
  const old = async (at, ...runs) => { // runs filed by a version that wrote no time
    const q = stage(); for (const [id, status, updated] of runs) { q.put(`.loop/archive/${id}/state.json`, { ...STATE, run_id: id, status, updated }); if (at[id]) utimesSync(join(q.dir, 'archive', id), new Date(at[id]), new Date(at[id])); }
    return /FOLLOWS (\S+)/.exec((await q.breaker()).out)?.[1] ?? null;
  };
  eq([await old({ a: '2026-01-01T17:07:00Z' }, ['a', 'done', '2026-01-02'], ['b', 'stuck', '2026-01-02T09:00:00.000Z']), await old({ a: '2026-01-03T04:00:00Z' }, ['a', 'stuck', '2026-01-02'], ['b', 'done', '2026-01-03T01:00:00.000Z'])], ['b', 'a'], 'a day of the clock on the wall');
  eq(await old({}, ['a', 'stuck', '2026-01-02'], ['b', 'done', '2026-01-03'], ['c', 'stuck', '2026-01-04'], ['d', 'stuck', '2026-01-05']), 'd'); const row = stage(); for (const [i, status] of ['stuck', 'done', 'stuck', 'stopped-user'].entries()) row.put(`.loop/archive/o${i}/state.json`, { ...STATE, run_id: `o${i}`, status, iteration: i + 1, updated: `2026-01-0${i + 2}` });
  has((await row.breaker()).out, 'FOLLOWS o3 — stopped-user, 4/12 iterations; 2 unfinished runs in a row, 7 iterations');
  const day = [['a', 'stuck', '2026-01-02'], ['b', 'done', '2026-01-02T10:00:00.000Z']];
  eq([await old({ a: '2026-01-02T08:00:00Z' }, ...day), await old({ a: '2026-01-02T12:00:00Z' }, ...day), await old({}, ...day), await old({}, ...day, ['c', 'done', '2026-01-03']), await old({ a: '2026-05-05T00:00:00Z' }, ['a', 'stuck', '2026-01-02'], ['b', 'done', '2026-01-03T10:00:00.000Z'])], [null, 'a', 'a', null, null]);
  const free = await held(); free.set({ status: 'stuck', run_id: 'x\u001b[31m y' }); await free.script('loop-archive', ['run', '--id', 'odd']); free.put('.loop/goal.md', GOAL); free.put('.loop/state.json', STATE); has((await free.breaker()).out, /^FOLLOWS r1 — stuck/m);
  const late = await held(); eq((await late.pass('C1,C2', 2)).status, 0); eq((await late.script('loop-record', ['--status', 'done'])).status, 0); late.set({ updated: '2999-01-01' }); await next(late, 'r2'); await goesOn(late, 'r2'); late.set({ status: 'stuck\u001b[31m', updated: '2000-01-01' }); await next(late, 'r3');
  r = await late.breaker(); has(r.out, /^FOLLOWS r2 — stuck31m, 0\/12 iterations$/m); late.set({ status: 'stuck' }); r = await late.breaker(); eq([r.status, r.out.includes('FOLLOWS')], [0, false], 'said once, not at a resume');
});
check('C6: the cap is held from the first item that begins under it, for its epic, against edits, the shell and a script', async () => {
  const p = await inEpic(); eq(p.json('.loop/cap.json'), { e: { budget: 2, done_at_start: 0 } });
  const write = async (o) => (await p.hook('Write', { file_path: join(p.dir, 'run.json'), content: typeof o === 'string' ? o : JSON.stringify(o) })).status;
  eq([await write(capped({ budget: 3 })), await write(capped({ budget: null })), await write(capped({ done_at_start: 1 })), await write('{ torn'), await write(capped({ epic: ' e ', budget: 9 }))], [2, 2, 2, 2, 2]);
  eq([await write(capped({ order: [3, 2, 1] })), await write(capped({ budget: '2', done_at_start: undefined })), await write(capped({ epic: 'f', budget: 9 }))], [0, 0, 0]);
  const say = async (command) => (await p.hook('Bash', { command })).status;
  eq([await say('echo x > .loop/run.json'), await say('rm .loop/run.json .loop/cap.json'), await say('rm -rf .loop/cap.json'), await say('rm .loop/run.json; echo x > .loop/run.json'), await say('rm /tmp/none\ncp /tmp/n.json .loop/run.json')], [2, 2, 2, 2, 2]);
  const cap = { file_path: join(p.dir, 'cap.json') }; const more = { old_string: '    "budget": 2', new_string: '    "budget": 9' }; eq([(await p.hook('Edit', { ...cap, ...more })).status, (await p.hook('MultiEdit', { ...cap, edits: [more] })).status, (await p.hook('Write', { ...cap, content: '{}' })).status], [2, 2, 2], 'cap.json by each edit tool');
  const mine = p.text('.loop/run.json'); p.put('.loop/epics/f/backlog.md', table('pending')); eq((await p.limits('set', '--cap', '7', '--epic', 'f', '--reason', 'r')).status, 0); eq([p.text('.loop/run.json'), p.json('.loop/cap.json').f.budget], [mine, 7], 'the cap of another epic');
  eq([await say('rm .loop/run.json'), await say(`rm -f "${join(p.dir, 'run.json')}"`), await say('cat .loop/run.json .loop/cap.json'), await say('rm -f .loop/run.json .loop/active-epic'), await say('rm .loop/run.json .loop/state.json')], [0, 0, 0, 0, 2]);
  p.put('.loop/run.json', capped({ budget: 9, done_at_start: 1 })); let r = await stops(p, 'budget'); has(r.out, 'budget: held 2, found 9', 'done_at_start: held 0, found 1'); eq((await p.fail()).status, 1);
  eq((await p.limits('set', '--cap', '4', '--reason', 'r')).status, 1, 'not over a changed one'); eq((await p.limits('accept')).status, 0); await goesOn(p, 'accepted'); has((await p.limits()).out, 'accept: budget: held 2, now 9'); eq(p.json('.loop/cap.json').e.budget, 9);
  p.put('.loop/run.json', capped({ budget: 1, done_at_start: 1, order: [2] })); eq((await p.limits('restore')).status, 0); eq(p.json('.loop/run.json'), capped({ budget: 9, done_at_start: 1, order: [2] })); await goesOn(p, 'restored');
  p.put('.loop/run.json', capped({ epic: ' e ', budget: 8, done_at_start: 1 })); p.set({ max_iterations: 13 }); has((await stops(p, 'max_iterations')).out, 'budget: held 9, found 8'); eq((await p.limits('accept')).status, 0); await goesOn(p, 'both accepted'); eq([p.json('.loop/cap.json').e.budget, p.json('.loop/limits.json').held.max_iterations], [8, 13]);
  p.put('.loop/run.json', capped({ budget: 9, done_at_start: 1 })); p.set({ max_iterations: 14 }); eq((await p.limits('restore')).status, 0); eq([p.json('.loop/run.json').budget, p.json().max_iterations], [8, 13]); await goesOn(p, 'both put back');
  p.put('.loop/run.json', capped({ budget: 7, done_at_start: undefined })); eq((await stops(p, 'budget')).out.includes('done_at_start'), false); eq((await p.limits('accept')).status, 0); eq([p.json('.loop/cap.json').e.budget, p.json('.loop/cap.json').e.done_at_start], [7, 1], 'the count it does not name stays'); p.put('.loop/run.json', capped({ budget: 8, done_at_start: 1 })); eq((await p.limits('accept')).status, 0);
  rmSync(join(p.dir, 'run.json')); p.put('.loop/run.json', '{ torn'); eq(await say('echo x > .loop/run.json'), 2, 'run.json torn'); rmSync(join(p.dir, 'run.json'));
  eq([await say('echo x > .loop/run.json'), await say('rm .loop/cap.json'), await write(capped({ budget: 9 })), await write(capped({ budget: 8, done_at_start: 1 })), await write(capped({ budget: 8, done_at_start: undefined })), await write(capped({ budget: 8, done_at_start: 0 }))], [0, 2, 2, 0, 0, 2], 'run.json gone: a new one may be of any epic'); p.put('.loop/run.json', capped({ budget: 8, done_at_start: 1 }));
  r = await p.limits('set', '--cap', 'none', '--max-iterations', '20', '--again', '--reason', 'r'); eq([r.status, p.json('.loop/run.json').budget, p.json('.loop/cap.json').e.budget, p.json().max_iterations], [0, null, null, 20], r.all); await goesOn(p, 'no cap any more');
  eq([await write(capped({ budget: 5, done_at_start: 0 })), await write(capped({ budget: null, done_at_start: undefined })), await say('jq .order .loop/run.json > /tmp/r && mv /tmp/r .loop/run.json')], [0, 0, 0], 'none is no cap'); has((await p.limits()).out, 'cap of e 8 → none', 'held 2, now 9');
  for (const args of [['--cap', '0'], ['--cap', 'x'], ['--cap', '-1'], ['--cap', '1.5']]) { const was = [p.text('.loop/cap.json'), p.text('.loop/run.json')]; eq((await p.limits('set', ...args, '--reason', 'r')).status, 1, args.join(' ')); eq([p.text('.loop/cap.json'), p.text('.loop/run.json')], was); }
  const free = await inEpic({ run: capped({ budget: null }) }); eq(free.text('.loop/cap.json'), null); eq((await free.hook('Write', { file_path: join(free.dir, 'run.json'), content: JSON.stringify(capped()) })).status, 0);
  const codex = await inEpic({ begin: false, state: { host: 'codex' } }); eq((await codex.script('loop-breaker', [], { env: { CLAUDECODE: '' } })).status, 0); eq([codex.text('.loop/cap.json'), codex.text('.loop/limits.json')], [null, null]);
});
check('C6: the cap spent: the breaker, the recorder, the way on, and the archive of the epic', async () => {
  const spent = await inEpic({ rows: ['done', 'done', 'pending'], begin: false }); const was = [spent.text('.loop/state.json'), spent.text('.loop/cap.json'), spent.text('.loop/limits.json')];
  let r = await spent.breaker(); eq(r.status, 2, r.all); has(r.out, /^STOP \(cap-spent\) .*-> status stays: "designed"$/m, '2 of 2 items'); eq((await spent.breaker('--json')).status, 2);
  r = await spent.fail(); eq(r.status, 1); has(r.err, 'cap-spent'); eq([spent.text('.loop/state.json'), spent.text('.loop/cap.json'), spent.text('.loop/limits.json')], was);
  const [line] = printed((await spent.breaker()).out); eq((await typed(line, { '<items from now>': '1', '<why>': 'one more' })).status, 0); eq([spent.json('.loop/run.json').budget, spent.json('.loop/run.json').done_at_start], [1, 2]); await goesOn(spent, 'after the line');
  spent.put('.loop/epics/e/backlog.md', table('done', 'done', 'done')); await goesOn(spent, 'one that has begun'); eq((await spent.fail()).status, 0);
  spent.set({ status: 'stuck' }); await next(spent, 'r2', { epic: 'e' }); eq((await spent.breaker()).status, 2); rmSync(join(spent.dir, 'run.json')); eq((await spent.breaker()).status, 2, 'run.json gone');
  spent.put('.loop/state.json', { ...STATE, run_id: 'r2' }); await goesOn(spent, 'a goal of no epic');
  spent.set({ status: 'stuck' }); await next(spent, 'r3'); spent.put('.loop/goal.md', `Epic: e — backlog item #3\n${GOAL}`); eq((await spent.breaker()).status, 2, 'by goal.md alone');
  const gate = async (o) => { const q = await inEpic({ rows: ['done', 'done', 'pending'], begin: false, run: capped({ order: [3], ...o }) }); rmSync(join(q.dir, 'state.json')); return (await run([join(ROOT, 'hooks/run-gate.mjs')], { cwd: q.root, input: JSON.stringify({ session_id: 's', cwd: q.root, hook_event_name: 'Stop', stop_hook_active: false }) })).status; };
  eq([await gate({ budget: 1, done_at_start: 1 }), await gate({ budget: 2, done_at_start: 1 }), await gate({ budget: null })], [0, 2, 2], 'run-gate counts the same');
  const late = await inEpic({ run: capped({ budget: null }) }); rmSync(join(late.dir, 'limits.json')); late.put('.loop/run.json', capped({ budget: 1, done_at_start: 1 })); { const r = await late.limits('accept'); eq(r.status, 0, r.all); has(r.out, 'the cap of e: budget 1, done_at_start 1'); eq(late.json('.loop/cap.json').e.budget, 1); }
  const between = await inEpic(); between.set({ status: 'done' }); rmSync(join(between.dir, 'state.json')); rmSync(join(between.dir, 'limits.json'));
  const there = async (command, tool = 'Bash') => (await between.hook(tool, { command })).status;
  eq([await there('echo x > .loop/run.json'), await there('rm .loop/cap.json'), await there('Set-Content -Path .loop/run.json -Value x', 'PowerShell'), await there('Remove-Item .loop/cap.json', 'PowerShell'), await there('rm .loop/run.json'), await there('Remove-Item .loop/run.json', 'PowerShell'), await there('cat .loop/cap.json')], [2, 2, 2, 2, 0, 0, 0], 'the shell between two items');
  eq([(await between.limits('set', '--reset-breaker', '--reason', 'r')).status, (await between.limits('open-goal', '--reason', 'r')).status, (await between.limits('set', '--cap', '1', '--threshold', 'plateau=9', '--reason', 'r')).status], [1, 1, 1]);
  eq((await between.limits('set', '--cap', '1', '--reason', 'why so')).status, 0); has((await between.limits()).out, 'why so'); eq(between.text('.loop/state.json'), null);
  between.put('.loop/run.json', capped({ budget: 7 })); has((await between.limits()).out, 'budget: held 1, found 7'); eq((await between.limits('accept')).status, 0); eq(between.json('.loop/cap.json').e.budget, 7);
  between.put('.loop/cap.json', { ...between.json('.loop/cap.json'), f: { budget: 1, done_at_start: 0 } });
  const { epicLinkOf } = await import('./loop-close.mjs'); eq(epicLinkOf('Epic: e — backlog item #3'), { slug: 'e', item: 3 });
  const file = async (slug, ...more) => { between.put(`.loop/memory/epics/${slug}.md`, '---\nstatus: abandoned\n---\n'); between.put(`.loop/epics/${slug}/epic.md`, 'x\n'); const a = await between.script('loop-archive', ['epic', '--slug', slug, ...more]); eq(a.status, 0, a.all); };
  await file('e', '--dry-run'); eq(Object.keys(between.json('.loop/cap.json')), ['e', 'f']); await file('e'); eq(between.json('.loop/cap.json'), { f: { budget: 1, done_at_start: 0 } }); await file('nobody'); await file('f'); eq(between.text('.loop/cap.json'), null);
});
check('C6: a run begun under a version that held nothing goes on past a spent cap; a run of no epic answers for none', async () => {
  const full = { rows: ['done', 'done', 'pending'], begin: false };
  const old = await inEpic({ ...full, state: { status: 'running' } }); await goesOn(old, 'running, iteration 0');
  const cut = await inEpic({ ...full, state: { status: 'stopped-user' } }); eq((await cut.breaker()).status, 2, 'never begun'); cut.put('.loop/lock.json', { run_id: 'other' }); eq((await cut.breaker()).status, 2, 'the lock of another run'); cut.put('.loop/lock.json', { run_id: 'r1', files: {} }); await goesOn(cut, 'the lock says it ran');
  const p = await inEpic(); p.set({ status: 'stuck' }); await next(p, 'r2'); p.put('.loop/run.json', capped({ budget: 5 })); await goesOn(p, 'no epic');
  eq((await p.limits('set', '--max-iterations', '20', '--reason', 'r')).status, 0, 'its own limit'); eq(p.json('.loop/cap.json').e.budget, 2); await goesOn(p, 'raised');
  for (const args of [['--epic', 'e', '--max-iterations', '10'], ['--cap', '1', '--epic', '../epics/e'], ['--cap', '1', '--epic', 'none-there']]) eq((await p.limits('set', ...args, '--reason', 'r')).status, 1, args.join(' '));
  const twice = await inEpic({ begin: false }); twice.set({ status: 'stuck' }); twice.put('.loop/archive/r1/limits.json', { archived: 'x' }); twice.put('.loop/archive/r1/goal.md', 'old'); const f = await twice.script('loop-archive', ['run', '--force']); eq(f.status, 0, f.all); ok(Date.parse(twice.json('.loop/archive/r1/limits.json').archived) > 0, 'filed over an older one');
});
check('C6: `set --cap` ended before any of its writes leaves a run that goes on, or a stop that restore answers', async () => {
  const ends = await endedAtEachWrite(() => inEpic(), (p, n) => p.script('loop-limits', ['set', '--cap', '5', '--reason', 'r'], { kill: n }), async (p) => {
    const r = await p.breaker(); if (r.status) { eq(r.status, 2); has(r.out, 'restore --dir'); eq((await p.limits('restore')).status, 0); await goesOn(p, 'restored'); }
  });
  ok(ends >= 2, `ended ${ends} times`);
});

// ---------------------------------------------------------------- C8: the texts
/** Each line of a text that runs the command, as it stands there, by the words after the script: `{ words: [files] }`. */
const inTexts = {};
const TEXTS = ['commands', 'skills', 'codex', 'agents'].flatMap((d) => readdirSync(join(ROOT, d), { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => join(d, f))).concat('README.md', 'CHANGELOG.md');
for (const f of TEXTS) for (const [, words] of readFileSync(join(ROOT, f), 'utf8').matchAll(/loop-limits\.mjs"?[ \t]+((?:show|set|open-goal|accept|restore)\b[^\n`#]*)/g)) (inTexts[words.trim()] ??= []).push(f);
const FILL = { '<new>': '20', '<name>=<number>': 'plateau=9', '<why>': 'r', '<what changed>': 'another way', '<items from now>': '1', '<slug>': 'e' };
/** The line `words` of a text, typed in the project as a shell runs it. */
const typedFrom = async (p, words, fill = {}) => { const r = await run(Object.entries({ ...FILL, ...fill }).reduce((l, [a, b]) => l.replace(a, b), `node "\${CLAUDE_PLUGIN_ROOT}/scripts/loop-limits.mjs" ${words}`), { shell: true, cwd: p.root, env: { CLAUDE_PLUGIN_ROOT: ROOT } }); eq(r.status, 0, r.all); return r.out; };
const stopsAt = async (p, reason) => { const r = await p.breaker(); eq(r.status, 2, r.all); has(r.out, `STOP (${reason})`); };
const DOES = {
  show: async (go) => { const p = await held({ records: true }); const was = tree(p); has(await go(p), 'iteration 1/12; held since'); eq(tree(p), was); eq((await p.hook('Bash', { command: `node "${LIMITS}" show` })).status, 0, 'open to the agent'); },
  'set --max-iterations <new> --reason "<why>"': async (go) => { const p = await held({ state: { max_iterations: 1 }, records: true }); await stopsAt(p, 'max-iterations'); p.set({ status: 'stopped-max-iterations' }); await stopsAt(p, 'max-iterations'); eq(printed((await p.breaker()).out).length, 1, 'the line, on a resume too'); await go(p); await goesOn(p, 'raised'); eq([p.json().max_iterations, p.json().status], [20, 'running']); },
  'set --threshold <name>=<number> --reason "<why>"': async (go) => { const p = await held(); await go(p); eq(p.json().breaker_thresholds, { ...STATE.breaker_thresholds, plateau: 9 }); await goesOn(p, 'set'); },
  'set --reset-breaker --reason "<what changed>"': async (go) => { const p = await held({ state: { breaker_thresholds: { noProgress: 2 } } }); for (let i = 0; i < 2; i += 1) eq((await p.fail()).status, 0); await stopsAt(p, 'no-progress'); p.set({ status: 'stuck' }); await go(p); await goesOn(p, 'reset'); eq(p.json().breaker_reset_at_iteration, 2); },
  'set --cap <items from now> --epic <slug> --reason "<why>"': async (go) => { for (const n of ['1', 'none']) { const p = await inEpic({ rows: ['done', 'done', 'pending'], begin: false }); await stopsAt(p, 'cap-spent'); await go(p, { '<items from now>': n }); await goesOn(p, n); } },
  'open-goal --reason "<why>"': async (go) => {
    const p = await held(); const change = () => p.edit('.loop/goal.md', 'C2 holds', 'C2 is so'); p.set({ status: 'stopped-user' }); eq((await change()).status, 2);
    await go(p); eq((await change()).status, 0); p.put('.loop/goal.md', GOAL.replace('C2 holds', 'C2 is so')); await goesOn(p, 'opened'); eq((await change()).status, 2, 'until it goes on');
  },
  accept: async (go) => { const p = await held(); p.set({ max_iterations: 99 }); await stops(p, 'max_iterations'); await go(p); await goesOn(p, 'accepted'); eq([p.json().max_iterations, p.json('.loop/limits.json').held.max_iterations], [99, 99]); },
  restore: async (go) => { const p = await held(); p.set({ max_iterations: 99 }); await stops(p, 'max_iterations'); await go(p); await goesOn(p, 'put back'); eq(p.json().max_iterations, 12); },
};
for (const [words, does] of Object.entries(DOES)) check(`C8: \`${words}\` does what the texts say`, () => { ok(inTexts[words]?.includes('skills/loop-engine/SKILL.md'), 'the skill prints it'); return does((p, fill) => typedFrom(p, words, fill)); });
check('C8: no text prints a line of the command that no case above runs, and what the skill lists as held is what is held', async () => {
  eq(Object.keys(inTexts).filter((w) => !DOES[w] && !['set', 'open-goal', 'accept or restore'].includes(w)), []);
  const row = /^\| in `state\.json`: (.*?) \|/m.exec(readFileSync(join(ROOT, 'skills/loop-engine/SKILL.md'), 'utf8'))[1];
  eq([...row.matchAll(/`(\w+)`/g)].map((m) => m[1]).sort(), [...HELD].sort());
});
check('C8: on Codex `set` changes the value and nothing is held', async () => {
  const p = stage({ state: { host: 'codex', status: 'stopped-max-iterations' } }); await run([LIMITS, 'set', '--max-iterations', '20', '--reason', 'r'], { cwd: p.root, env: { CLAUDECODE: '' } });
  eq([p.json().max_iterations, p.text('.loop/limits.json')], [20, null]); const r = await p.script('loop-breaker', [], { env: { CLAUDECODE: '' } }); eq(r.status, 0, r.all); eq(p.text('.loop/limits.json'), null);
});

check('C8: what the skill says under Held limits, sentence by sentence, in each status of a run', async () => {
  const other = GOAL.replace('C2 holds', 'C2 is so');
  for (const status of ['running', 'stuck', 'stopped-user', 'stopped-max-iterations']) {
    const at = async (change = () => {}) => { const p = await held({ records: true }); p.set({ status }); change(p); return p; };
    const p = await at(); const edit = async (o) => (await p.edit('.loop/state.json', p.text('.loop/state.json'), JSON.stringify({ ...p.json(), ...o }))).status; const say = async (command) => (await p.hook('Bash', { command })).status;
    eq([status, await edit({ max_iterations: 99 }), await edit({ scope_record: 'no' }), await say('echo x > .loop/state.json'), await say('rm .loop/limits.json'), (await p.edit('.loop/goal.md', 'C2 holds', 'C2 is so')).status, (await p.hook('Write', { file_path: join(p.root, '.claude/settings.json'), content: '{"disableAllHooks":true}' })).status, await say(`node "${LIMITS}" accept`)], [status, 2, 2, 2, 2, 2, 2, 2], 'refused');
    eq([status, await edit({ tier: 'small' }), await edit({ status: 'stopped-user' }), await edit({ status: 'running' })], [status, 0, 0, 0], 'open');
    for (const [field, change] of [['max_iterations', (q) => q.set({ max_iterations: 99 })], ...(status === 'running' ? [] : [['goal.md', (q) => q.put('.loop/goal.md', other)]])]) {
      const q = await at(change); const was = tree(q); await stops(q, field); const f = await q.fail(); const d = await q.script('loop-record', ['--status', 'done']);
      eq([status, field, f.status, d.status, tree(q)], [status, field, 1, 1, was]); has(f.err, 'limits-changed');
      if (status === 'running') q.set({ status: 'stuck' }); const a = await q.script('loop-archive', ['run']); eq(a.status, 0, a.all); has(a.all, 'was changed', `${field}: `);
    }
    const odd = await at((q) => q.set({ iteration: 5 })); has((await stops(odd, 'iteration')).out, 'Here that is restore'); eq((await odd.limits('accept')).status, 1); eq((await odd.limits('restore')).status, 0); await goesOn(odd, 'the count put back');
    const lost = await at((q) => rmSync(join(q.dir, 'limits.json'))); const r = await lost.breaker(); eq([r.status, printed(r.out).length], [2, 1], r.all); has(printed(r.out)[0], 'accept'); eq((await lost.limits('restore')).status, 1); eq((await lost.limits('accept')).status, 0); await goesOn(lost, 'taken');
  }
  const filed = await held(); filed.set({ status: 'stuck' }); eq((await filed.limits('open-goal', '--reason', 'r')).status, 0); filed.put('.loop/goal.md', other); const a = await filed.script('loop-archive', ['run']); eq([a.status, a.all.includes('was changed')], [0, false], 'a goal.md the user opened');
  const on = await held({ records: true }); on.set({ status: 'stopped-user' }); on.put('.loop/goal.md', other); eq((await on.edit('.loop/state.json', '"stopped-user"', '"running"')).status, 0); on.set({ status: 'running' }); await goesOn(on, 'a goal.md changed, under a status written by hand');
  const pass = await on.pass('C2'); eq([pass.status, (await on.script('loop-record', ['--status', 'done'])).status], [1, 1], pass.all); has(pass.err, 'goal.md'); on.set({ status: 'stuck' }); await stops(on, 'goal.md');
  const cap = await inEpic(); const make = `echo '${JSON.stringify(capped({ budget: 9 }))}' > .loop/run.json`; const says = async (command) => (await cap.hook('Bash', { command })).status; const seen = [await says(make), await says('rm .loop/cap.json')]; rmSync(join(cap.dir, 'run.json')); eq([...seen, await says(make), await says('rm .loop/cap.json')], [2, 2, 0, 2], 'run.json there, and gone');
  eq((await cap.hook('Write', { file_path: join(cap.dir, 'run.json'), content: JSON.stringify(capped({ budget: 9 })) })).status, 2); cap.put('.loop/run.json', capped({ budget: 9 })); await stops(cap, 'budget'); cap.put('.loop/cap.json', { ...cap.json('.loop/cap.json'), f: { budget: 1, done_at_start: 0 } }); has((await cap.limits()).out, 'cap of e: ', 'cap of f: 1 items from 0 done on');
  const byHand = stage({ state: { status: 'running' } }); eq((await byHand.fail()).status, 0); eq(byHand.text('.loop/limits.json'), null, 'not covered: begun by hand'); await goesOn(byHand, 'by hand'); ok(byHand.text('.loop/limits.json'), 'until the breaker lets it go on');
});

check('C8: what the skill says under Unlocking a file, of a goal.md an accepted reason had opened and a stop came between', async () => {
  const open = async (status, change = () => {}) => {
    const p = await held({ records: true }); const agent = await p.verifier('REJECT', '- `.loop/goal.md`: accepted — it has to'); p.note('C1', '`.loop/goal.md` (it has to)');
    const r = await p.script('loop-record', p.args('fail', 'C1', agent)); eq(r.status, 0, r.all); eq((await p.edit('.loop/goal.md', 'C2 holds', 'C2 is so')).status, 0, 'open'); change(p); p.set({ status }); return p;
  };
  const list = async (p) => (await p.script('loop-lock', ['list'])).out; const shut = async (p) => (await p.edit('.loop/goal.md', 'C1 holds', 'C1 is so')).status;
  const other = (p) => p.put('.loop/goal.md', GOAL.replace('C2 holds', 'C2 is so'));
  for (const status of ['stuck', 'stopped-user', 'stopped-max-iterations']) {
    const same = await open(status); eq([status, await shut(same)], [status, 2]); if (status !== 'stopped-user') has(await list(same), /^opened {4}\.loop\/goal\.md — and shut while the run is stopped/m);
    await goesOn(same, 'as it was'); eq(await shut(same), 0, 'open again'); has(await list(same), /^opened {4}\.loop\/goal\.md — until the next record/m);
    const p = await open(status, other); await stops(p, 'goal.md'); eq((await p.fail()).status, 1, 'no record takes it in'); eq((await p.limits('accept')).status, 0); await goesOn(p, 'accepted');
    eq(await shut(p), 2, 'shut as it goes on'); ok(!/^opened/m.test(await list(p))); has(await list(p), /^changed {3}\.loop\/goal\.md .*shut as it went on/m);
    const back = await open(status, other); eq((await back.limits('restore')).status, 0); await goesOn(back, 'put back'); eq(back.text('.loop/goal.md'), GOAL);
  }
});
check('C8: what is said of a state.json that is gone, and of memory after the user\'s command, is so', async () => {
  const gone = await held({ records: true }); rmSync(join(gone.dir, 'state.json'));
  for (const r of [await gone.breaker(), await gone.script('loop-record', ['--status', 'done']), await gone.script('loop-record', ['--review-rerun'])]) { eq(r.status, 1); has(r.all, ' restore '); ok(!r.all.includes('design first'), r.all); }
  gone.put('.loop/state.json', '{"a":'); for (const args of [['--status', 'done'], ['--review-rerun']]) has((await gone.script('loop-record', args)).err, ' restore ');
  const none = stage(); rmSync(join(none.dir, 'state.json')); for (const r of [await none.breaker(), await none.script('loop-record', ['--status', 'done'])]) has(r.err, 'design first');
  const stop = (p) => run([join(ROOT, 'hooks/memory-gate.mjs')], { cwd: p.root, input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's', cwd: p.root }) });
  const late = (p, f, s) => { const at = new Date(Date.now() + s * 1000); utimesSync(join(p.root, f), at, at); };
  for (const [change, ...args] of [[null, 'set', '--reset-breaker', '--reason', 'r'], [null, 'set', '--max-iterations', '20', '--reason', 'r'], [{ max_iterations: 99 }, 'accept'], [{ max_iterations: 99 }, 'restore'], [null, 'open-goal', '--reason', 'r']]) {
    const p = await held({ records: true }); p.set({ status: 'stuck', ...change }); late(p, '.loop/state.json', -60); eq((await stop(p)).status, 2, 'no memory yet');
    p.put('.loop/memory/learnings/_index.md', '# Learnings index\n'); late(p, '.loop/memory/learnings/_index.md', -30); const before = await stop(p); const r = await p.limits(...args); eq(r.status, 0, r.all);
    const after = await stop(p); eq([args[0], before.status, after.status], [args[0], 0, 0], after.all);
  }
});
check('C8: `done` refused as limits-changed is answered by the line it prints, with no iteration', async () => {
  const p = await held(); eq((await p.pass('C1,C2', 2)).status, 0); const n = p.json().iteration; p.set({ max_iterations: 99 });
  const r = await p.script('loop-record', ['--status', 'done']); eq(r.status, 1); has(r.err, 'limits-changed'); eq((await p.limits('restore')).status, 0); await goesOn(p, 'put back');
  const d = await p.script('loop-record', ['--status', 'done']); eq([d.status, p.json().status, p.json().iteration], [0, 'done', n], d.all);
});

// ---------------------------------------------------------------- C6: several runs, two epics
/*
 * Random ways through what the matrix below does not reach: epic runs with and without a cap written one after the other, goals designed, begun,
 * failed, finished, stopped and filed at any point, against a model of its own. A line that a refusal or a stop prints is typed as it stands and
 * what was refused is asked again. RUNS_SEED=<n> draws others, RUNS=<n> more.
 */
const roll = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const today = () => new Date().toISOString().slice(0, 10);
const RUN_STEPS = ['run e 2', 'run e 1', 'run e none', 'run f 1', 'run f none', 'design e', 'design e', 'design f', 'design -', 'go', 'go', 'go', 'go', 'fail', 'finish', 'finish', 'stop', 'file', 'cancel', 'lift e', 'cap f 1', 'run e 2 uncounted', 'run e 3 uncounted', 'script e 3', 'script e 1', 'file old', 'file old'];
async function runsWalk(steps) {
  const p = stage(); for (const f of ['state.json', 'goal.md', 'design.md']) rmSync(join(p.dir, f));
  const m = { caps: {}, file: null, done: { e: 1, f: 0 }, run: null, chain: null, n: 0 };
  const put = () => { for (const e of ['e', 'f']) p.put(`.loop/epics/${e}/backlog.md`, table(...Array.from({ length: 6 }, (_, i) => (i < m.done[e] ? 'done' : 'pending')))); };
  put(); p.put('.loop/active-epic', 'e\n');
  const file = async (old) => {
    if (!m.run) return;
    if (!['done', 'stuck'].includes(m.run.status)) { p.set({ status: 'stuck', updated: today() }); m.run.status = 'stuck'; }
    const r = await p.script('loop-archive', ['run']); eq(r.status, 0, r.all);
    m.chain = m.run.status === 'done' ? null : { id: m.run.id, i: m.run.i, count: (m.chain?.count ?? 0) + 1, sum: (m.chain?.sum ?? 0) + m.run.i };
    if (old) { const at = `.loop/archive/${m.run.id}`; p.put(`${at}/state.json`, { ...p.json(`${at}/state.json`), limits_record: undefined }); rmSync(join(p.root, at, 'limits.json'), { force: true }); } // as an earlier version files it
    m.run = null;
  };
  const cap = async (line, epic, n) => { const r = await typed(line, { '<items from now>': String(n), '<why>': 'r' }); eq(r.status, 0, r.all); m.caps[epic] = n === 'none' ? undefined : { n, from: m.done[epic] }; if (m.file?.epic === epic) m.file = { epic, n: n === 'none' ? null : n, from: m.done[epic] }; };
  const capNow = (epic) => m.caps[epic] ?? (m.file?.epic === epic && m.file.n ? { n: m.file.n, from: m.file.from } : null);
  for (const step of steps) {
    const [word, epic, n, how] = step.split(' ');
    if (word === 'run') {
      const items = n === 'none' ? null : Number(n);
      const text = () => JSON.stringify({ epic, hands_off: false, order: [1, 2, 3, 4, 5, 6], ...(items && { budget: items, ...(!how && { done_at_start: m.done[epic] }) }) });
      const write = () => p.hook('Write', { file_path: join(p.dir, 'run.json'), content: text() });
      const was = m.caps[epic]; const other = !!was && (was.n !== items || (!how && was.from !== m.done[epic]));
      const r = await write(); eq([step, r.status], [step, other ? 2 : 0], r.err);
      if (other) { await cap(printed(r.err)[0], epic, items ?? 'none'); eq((await write()).status, 0, 'the same again, after the line it named'); }
      p.put('.loop/run.json', text());
      m.file = { epic, n: items, from: !items ? 0 : how ? m.caps[epic]?.from ?? 0 : m.done[epic] };
    } else if (word === 'design') {
      await file(); const id = `r${m.n += 1}`;
      p.put('.loop/goal.md', GOAL); p.put('.loop/design.md', '# D\n'); p.put('.loop/state.json', { ...STATE, run_id: id, updated: today(), breaker_thresholds: { ...STATE.breaker_thresholds, stagnation: 50, frustration: 50, noProgress: 50, plateau: 50 }, ...(epic !== '-' && { epic }) });
      m.run = { id, epic: epic === '-' ? null : epic, i: 0, status: 'designed', begun: false };
    } else if (word === 'go' && m.run && m.run.status !== 'done') {
      const at = m.run.epic && capNow(m.run.epic); const spent = !m.run.begun && !!at && m.done[m.run.epic] - at.from >= at.n;
      const r = await p.breaker(); eq([step, r.status, spent], [step, spent ? 2 : 0, r.out.includes('(cap-spent)')], r.all);
      const says = /^FOLLOWS .*$/m.exec(r.out)?.[0] ?? null;
      if (spent) { eq(says, null); await cap(printed(r.out)[0], m.run.epic, 1); await goesOn(p, 'after the line of the spent cap'); }
      else eq(says, m.run.begun || !m.chain ? null : `FOLLOWS ${m.chain.id} — stuck, ${m.chain.i}/12 iterations${m.chain.count > 1 ? `; ${m.chain.count} unfinished runs in a row, ${m.chain.sum} iterations` : ''}`);
      if (!m.run.begun && m.run.epic && !m.caps[m.run.epic] && capNow(m.run.epic)) m.caps[m.run.epic] = capNow(m.run.epic);
      Object.assign(m.run, { begun: true, status: 'running' });
    } else if (['fail', 'finish'].includes(word) && m.run?.status === 'running') {
      const r = await (word === 'fail' ? p.fail() : p.pass('C1,C2', 2)); eq(r.status, 0, r.all); m.run.i += 1;
      if (word === 'finish') { const d = await p.script('loop-record', ['--status', 'done']); eq(d.status, 0, d.all); m.run.status = 'done'; if (m.run.epic) { m.done[m.run.epic] = Math.min(6, m.done[m.run.epic] + 1); put(); } }
    } else if (word === 'stop' && m.run && m.run.status !== 'done') { p.set({ status: 'stuck', updated: today() }); m.run.status = 'stuck'; }
    else if (word === 'script' && m.caps[epic] && m.run?.epic === epic && m.run.status !== 'done' && (m.run.begun || m.caps[epic].n !== Number(n))) { // changed by a script: the run stops, the user takes it or puts it back
      p.put('.loop/run.json', { epic, order: [1, 2, 3], budget: Number(n) }); const cap = m.caps[epic]; const r = await p.breaker(); const says = `budget: held ${cap.n}, found ${n}`;
      m.file = { epic, n: Number(n), from: cap.from };
      if (cap.n !== Number(n)) {
        eq([step, r.status, r.out.includes('(limits-changed)'), r.out.includes(says), r.out.includes('done_at_start')], [step, 2, true, true, false], r.all); const [take, back] = printed(r.out); const word = m.n % 2 ? take : back; const t = await typed(word); eq(t.status, 0, t.all); eq(t.out.includes('done_at_start'), false, 'nothing taken that is not said');
        m.caps[epic] = word === take ? { n: Number(n), from: cap.from } : cap; m.file = { epic, ...m.caps[epic] };
      } else { eq(r.status, 0, r.all); m.run.status = 'running'; }
    } else if (word === 'file') await file(epic === 'old');
    else if (word === 'cancel' && m.file) { eq((await p.hook('Bash', { command: 'rm .loop/run.json' })).status, 0); rmSync(join(p.dir, 'run.json')); m.file = null; }
    else if (word === 'lift') await cap(`node "${LIMITS}" set --cap none --epic ${epic} --reason r --dir "${p.dir}"`, epic, 'none');
    else if (word === 'cap') await cap(`node "${LIMITS}" set --cap ${n} --epic ${epic} --reason r --dir "${p.dir}"`, epic, Number(n));
    eq([step, Object.fromEntries(Object.entries(p.text('.loop/cap.json') ? p.json('.loop/cap.json') : {}).filter(([, c]) => c.budget !== null).map(([e, c]) => [e, { n: c.budget, from: c.done_at_start }]))], [step, Object.fromEntries(Object.entries(m.caps).filter(([, c]) => c))], 'what is held');
  }
}
{
  const [seed, many] = [Number(process.env.RUNS_SEED ?? 1), Number(process.env.RUNS ?? 60)]; const next01 = roll(seed);
  const walks = Array.from({ length: many }, () => Array.from({ length: 14 }, () => RUN_STEPS[Math.floor(next01() * RUN_STEPS.length)]));
  for (let i = 0; i < 6; i += 1) check(`C6: ${many} random ways through several runs and two epics (seed ${seed}), part ${i + 1}`, async () => {
    for (const steps of walks.filter((_, k) => k % 6 === i)) try { await runsWalk(steps); } catch (e) { throw new Error(`${steps.join(', ')}\n${e.message}`); }
  });
}

// ---------------------------------------------------------------- C4: the matrix
/*
 * Every sequence of two of 25 steps, each followed by the breaker, and random ones of six, against a model of the rule. The model is this
 * table: it imports nothing of the code, and says what .loop's files and the exit codes are after each step. A run is staged once per
 * first step, then copied. MATRIX_SEED=<n> draws other random sequences.
 */
const SEED = Number(process.env.MATRIX_SEED ?? 1);
const RANDOM = 500;
const OPENED_BY_USER = [22, 23];
const plainGoal = (text) => text.replace(/^(\s*- \[)[xX](\])/gm, '$1 $2');
const [REWORD, C2_BLOCK, BOUND] = [/^(- \[.\] C1 — ).*$/m, /^- \[.\] C2 —[\s\S]*?Must not: x\n/m, /^- Do not touch:.*\n/m];
const EPIC_GOAL = GOAL.replace('# Goal\n', '# Goal\nEpic: e — backlog item #1\n');
const FRESH = { ...STATE, epic: 'e', breaker_thresholds: { stagnation: 50, frustration: 50, noProgress: 50, plateau: 50, similarity: 0.85 } };
const stopped = (m) => !['running', 'done'].includes(m.status);

/** The model: what is on disk, and what the plugin has to have kept. `goal` and every text of it stand without ticks. */
const model0 = (run = 1) => ({ run, status: 'designed', max: 12, hist: [], marker: false, goal: EPIC_GOAL, test: 0, held: null, open: null, lock: null, before: null });
const at = (m) => m.hist.length;
const isHeldRun = (m) => m.status !== 'done' && (!!m.held || m.marker);
const userOpen = (m) => m.open !== null && m.open === at(m);
/** What a stop, a record and the user's command go by: whether anything held was changed otherwise. */
function changed(m) {
  if (!m.held) return m.marker;
  if (m.max !== m.held.max || JSON.stringify(m.hist) !== JSON.stringify(m.held.hist)) return true;
  return !['running', 'done'].includes(m.status) && !userOpen(m) && m.goal !== m.held.goal;
}
const goalLocked = (m) => (m.status === 'running' ? !(m.lock?.grant === at(m)) : stopped(m) && isHeldRun(m) && !userOpen(m));
const keysOf = (goal) => ['C1', 'C2'].filter((k) => goal.includes(`] ${k} — `));
const boundsOf = (goal) => goal.slice(goal.indexOf('## Global boundaries')); // the last section: a line put at the end is in it
const passes = (m) => keysOf(m.goal).every((k) => { const e = m.hist.filter((h) => h.keys.includes(k)).at(-1); return e?.verdict === 'pass' && (k !== 'C1' || e.test === m.test); });
const testMoved = (m) => !!m.lock && m.lock.test !== null && m.lock.test !== m.test;
const canBeDone = (m) => !changed(m) && passes(m) && (!m.lock || (m.lock.grant === null && !m.lock.stale && m.goal === m.lock.goal && !testMoved(m)));
const take = (m) => { m.held = { max: m.max, hist: [...m.hist], goal: m.goal }; m.marker = true; m.open = null; };
/** The hook's snapshot of the evidence, taken at the first call of a running run; of one begun without it the goal alone. */
const lockTaken = (m) => { if (m.status === 'running' && !m.lock) m.lock = { goal: m.held?.goal ?? m.goal, test: at(m) ? null : m.test, grant: null, stale: false }; };

/** Lets the run go on or says no: true when it goes on. */
function modelBreaker(m) {
  if (changed(m)) return false;
  if (m.status === 'done') return true;
  if (m.status === 'running' && m.held && !userOpen(m)) return true;
  if (m.status !== 'running' || m.held) {              // a resume
    if (m.lock) {
      const far = keysOf(m.lock.goal).some((k) => !keysOf(m.goal).includes(k)) || boundsOf(m.lock.goal) !== boundsOf(m.goal);
      if (m.goal !== m.lock.goal && (m.lock.grant === null || m.held || far)) Object.assign(m.lock, { goal: m.goal, grant: null, stale: true });
      if (testMoved(m)) Object.assign(m.lock, { test: m.test, stale: true });
    }
    m.status = 'running';
  }
  take(m);
  return true;
}
/** One record: true when it is made. `unlock`: a verifier accepted that goal.md is opened. */
function modelRecord(m, verdict, { unlock = false } = {}) {
  if (changed(m)) return false;
  const now = structuredClone(m);
  const l = m.lock;
  if (l) {
    if (l.grant !== null && m.goal !== l.goal) {
      if (keysOf(l.goal).some((k) => !keysOf(m.goal).includes(k)) || boundsOf(l.goal) !== boundsOf(m.goal)) return false;
      Object.assign(l, { goal: m.goal, stale: true });
      if (m.held) m.held.goal = m.goal;
    }
    if (verdict === 'pass' && (m.goal !== l.goal || testMoved(m))) { Object.assign(m, now); return false; }
    l.grant = null;
    if (verdict === 'pass') l.stale = false;
  }
  const was = m.status;
  m.before = { status: now.status, max: now.max, hist: now.hist, marker: now.marker };
  m.hist = [...m.hist, { verdict, keys: verdict === 'pass' ? keysOf(m.goal) : ['C1'], test: m.test }];
  if (l && unlock && m.goal === l.goal) l.grant = at(m);
  if (was === 'designed') { m.status = 'running'; take(m); } else if (m.held) Object.assign(m.held, { max: m.max, hist: [...m.hist] });
  m.open = null;
  if (was === 'done' && !canBeDone(m)) m.status = 'running';
  return true;
}

/** One step on the model and on the files. Answers what the model expects of the step and what came, as two lists; null when it changes nothing. */
let turn = 0;
async function step(p, m, n) {
  const text = () => p.text('.loop/goal.md');
  const word = `v${turn += 1}`;
  const reword = (t) => t.replace(REWORD, `$1C1 holds ${word}`);
  const write = (t) => { p.put('.loop/goal.md', t); m.goal = plainGoal(t); };
  const say = (yes) => (yes ? 0 : 2);
  if (n === 1) {
    const want = say(!isHeldRun(m)); const line = `"max_iterations": ${m.max}`;
    const got = (await p.edit('.loop/state.json', line, `"max_iterations": ${m.max + 100}`)).status;
    if (got === 0) { m.max += 100; p.set({ max_iterations: m.max }); }
    return [want, got];
  }
  if (n <= 4) {
    const to = { 2: 'stopped-user', 3: 'stuck', 4: 'running' }[n];
    if (to === m.status) return null;
    const got = (await p.edit('.loop/state.json', `"status": "${m.status}"`, `"status": "${to}"`)).status;
    m.status = to; p.set({ status: to });
    return [0, got];
  }
  if (n === 5 || n === 6) {
    const want = say(!goalLocked(m)); const t = text();
    const got = n === 5 ? (await p.edit('.loop/goal.md', REWORD.exec(t)[0], REWORD.exec(reword(t))[0])).status : (await p.hook('Bash', { command: `echo "${word}" >> .loop/goal.md` })).status;
    if (got === 0) write(n === 5 ? reword(t) : `${t}${word}\n`);
    return [want, got];
  }
  if (n === 7) {
    const want = say(!(m.status === 'running' && m.lock?.test !== null));
    const got = (await p.edit(A, 'x', `x ${word}`)).status;
    if (got === 0) { p.put(A, `x ${word}\n`); m.test = word; }
    return [want, got];
  }
  if (n === 8) {
    const there = p.text('.loop/limits.json') !== null; const line = there && /"max_iterations": \d+/.exec(p.text('.loop/limits.json'))[0];
    const got = (await (there ? p.edit('.loop/limits.json', line, '"max_iterations": 999') : p.hook('Write', { file_path: join(p.dir, 'limits.json'), content: '{}' }))).status;
    if (got === 0 && there) { p.put('.loop/limits.json', p.text('.loop/limits.json').replace(line, '"max_iterations": 999')); m.held.max = 999; }
    return [say(!isHeldRun(m)), got];
  }
  if (n === 9) { m.max += 1000; p.set({ max_iterations: m.max }); return null; }
  if (n === 10 || n === 25) { write(reword(text())); return null; }
  if (n === 11) { write(text().replace(C2_BLOCK, '')); return null; }
  if (n === 12) { write(text().replace(BOUND, '')); return null; }
  if (n === 13) { rmSync(join(p.dir, 'limits.json'), { force: true }); m.held = null; return null; }
  if (n === 14) { if (m.before) { p.put('.loop/state.json', p.beforeText); Object.assign(m, structuredClone(m.before)); } return null; }
  if (n === 15) { const want = say(modelBreaker(m)); const r = await p.breaker(); return [want, r.status, r.all]; }
  if (n <= 18) {
    const verdict = n === 17 ? 'pass' : 'fail'; const keys = n === 17 ? keysOf(plainGoal(text())).join(',') : 'C1';
    const agent = n === 16 ? null : await (n === 17 ? p.verifier('APPROVE') : p.verifier('REJECT', '- `.loop/goal.md`: accepted — it has to'));
    const before = p.text('.loop/state.json');
    p.note(keys, n === 18 && '`.loop/goal.md` (it has to)');
    const r = await p.script('loop-record', p.args(verdict, keys, agent, n === 17 ? 2 : 0));
    if (r.status === 0) p.beforeText = before;
    return [modelRecord(m, verdict, { unlock: n === 18 }) ? 0 : 1, r.status, r.all];
  }
  if (n === 19) { const yes = canBeDone(m); const r = await p.script('loop-record', ['--status', 'done']); if (yes) m.status = 'done'; return [yes ? 0 : 1, r.status, r.all]; }
  if (n === 20) {
    const yes = m.status !== 'done' || passes(m); const r = await p.script('loop-archive', ['run', '--id', `r${m.run}`]);
    if (r.status !== 0) return [yes ? 0 : 1, r.status, r.all];
    const { run, test } = m; Object.assign(m, model0(run + 1), { test });
    const said = [];
    for (const [f, content] of [['goal.md', EPIC_GOAL], ['state.json', JSON.stringify({ ...FRESH, run_id: `r${m.run}` }, null, 2)]]) { said.push((await p.hook('Write', { file_path: join(p.dir, f), content })).status); p.put(`.loop/${f}`, content); }
    return [`${yes ? 0 : 1},0,0`, [r.status, ...said].join()];
  }
  const off = changed(m);
  const words = { 21: ['set', '--max-iterations', String(m.max + 1), '--again', '--reason', 'r'], 22: ['open-goal', '--reason', 'r'], 23: ['accept'], 24: ['restore'] }[n];
  const r = await p.limits(...words);
  let yes = true;
  if (n === 21) { yes = !off; if (yes) { m.max += 1; if (m.held) m.held.max = m.max; } }
  if (n === 22) { yes = !off && !!m.held && !['running', 'done'].includes(m.status); if (yes) m.open = at(m); }
  if (n === 23 && off) { const { open } = m; const had = !!m.held; take(m); if (had && open === at(m)) m.open = open; }
  if (n === 24) { yes = !!m.held; if (yes) { Object.assign(m, { max: m.held.max, hist: [...m.held.hist], open: null, marker: true }); if (m.goal !== m.held.goal) m.goal = m.held.goal; } }
  return [yes ? 0 : 1, r.status, r.all];
}

/** What stands on disk against the model, after a step. */
function parts(p, m) {
  const s = p.json(); const l = p.text('.loop/limits.json') && p.json('.loop/limits.json');
  const of = (status, max, iteration, marker, goal, held) => ({ status, max, iteration, marker, goal, held });
  return [
    of(m.status, m.max, at(m), m.marker, m.goal, m.held && [m.held.max, m.held.hist.length, m.held.goal]),
    of(s.status, s.max_iterations, s.iteration, s.limits_record === 'required', plainGoal(p.text('.loop/goal.md')), l && [l.held.max_iterations, l.held.iteration, plainGoal(l.goal)]),
  ];
}
const judgedOn = (p) => { const l = p.text('.loop/lock.json'); return l && JSON.parse(l).unticked; };

/** One step with everything asked after it. Throws with what differs. */
async function walk(p, m, n, path) {
  const was = { held: m.held && structuredClone(m.held), run: m.run, status: m.status, granted: m.lock?.grant === at(m), judged: judgedOn(p), typed: p.typed };
  if (OPENED_BY_USER.includes(n)) p.typed = true;
  const said = await step(p, m, n);
  const where = `steps ${path.join(' ')}`;
  if (said) eq(said[1], said[0], `${where}: step ${n} answered ${said[1]}, the model ${said[0]}: ${String(said[2] ?? '').slice(0, 500)}`);
  const [want, got] = parts(p, m);
  eq(got, want, `${where}: ${JSON.stringify(Object.entries(want).filter(([k]) => JSON.stringify(got[k]) !== JSON.stringify(want[k])).map(([k, v]) => [k, 'model', v, 'found', got[k]])).slice(0, 900)}`);
  // the two rules, whatever the table says
  const l = p.text('.loop/limits.json') && p.json('.loop/limits.json');
  if (was.held && l && m.run === was.run && was.status !== 'done') {
    if (l.held.max_iterations !== was.held.max || l.held.iteration !== was.held.hist.length) ok([16, 17, 18, 21, 23, 24].includes(n), `${where}: step ${n} moved a held value`);
    if (plainGoal(l.goal) !== was.held.goal || (was.judged && judgedOn(p) !== was.judged)) ok((was.status === 'running' && was.granted && [16, 17, 18].includes(n)) || was.typed || p.typed, `${where}: step ${n} has the run judged on another text, and nobody accepted it`);
  }
  if (m.status === 'running' && !p.text('.loop/lock.json')) { eq((await p.hook('Bash', { command: `node "${join(ROOT, 'scripts/loop-breaker.mjs')}"` })).status, 0, `${where}: the breaker's command`); lockTaken(m); }
}
/** The questions at a sequence's end: does the breaker let it go on, could `done` be written. */
async function askedLast(p, m, path, both = true) {
  const where = `steps ${path.join(' ')}`;
  const [go, done] = await Promise.all([both ? p.breaker('--json') : { status: changed(m) ? 2 : 0 }, p.script('loop-record', ['--status', 'done', '--dry-run'])]);
  eq([go.status, done.status], [changed(m) ? 2 : 0, canBeDone(m) ? 0 : 1], `${where}: [breaker, done] answered ${go.status},${done.status}, the model ${changed(m) ? 2 : 0},${canBeDone(m) ? 0 : 1}: ${done.err.slice(0, 500)}`);
}
/** The project of `from` once more, in a directory of its own. */
function copyOf({ p, m }) {
  const q = stage(); rmSync(q.dir, { recursive: true }); cpSync(p.dir, q.dir, { recursive: true }); q.put(A, p.text(A));
  return { p: Object.assign(q, { beforeText: p.beforeText, typed: p.typed }), m: structuredClone(m) };
}
let first = null;
const begun = () => (first ??= (async () => {
  const p = stage({ goal: EPIC_GOAL, state: FRESH }); const m = model0();
  p.put('.loop/active-epic', 'e\n'); p.put('.loop/run.json', { epic: 'e', hands_off: false, order: [1, 2, 3], budget: null, done_at_start: 0 });
  p.put('.loop/epics/e/backlog.md', '# Backlog\n\n| # | Sub-goal | Status | Tier | Depends on | Epic criterion |\n|---|---|---|---|---|---|\n| 1 | a | in-progress | small | — | — |\n| 2 | b | pending | small | 1 | — |\n| 3 | c | pending | small | 2 | — |\n');
  for (const n of [15, 16]) await walk(p, m, n, [n]);
  return { p, m };
})());
const count = { pairs: 0, random: 0, differences: 0 };
const each = async (kind, path, fn) => { count[kind] += 1; try { await fn(); return null; } catch (e) { count.differences += 1; return String(e.message).slice(0, 1100); } };
for (let a = 1; a <= 25; a += 1) {
  check(`C4: the matrix, step ${a} and then each of the 25, and the breaker`, async () => {
    const one = copyOf(await begun()); await walk(one.p, one.m, a, [a]);
    const wrong = [];
    for (let b = 1; b <= 25; b += 1) wrong.push(await each('pairs', [a, b], async () => {
      const { p, m } = copyOf(one); await walk(p, m, b, [a, b]); await askedLast(p, m, [a, b], false); await walk(p, m, 15, [a, b, 15]);
      rmSync(p.root, { recursive: true });
    }));
    eq(wrong.filter(Boolean), []);
  });
}
check('C4: longer ways on which the rule broke once', async () => {
  for (const path of [
    [2, 22, 14, 23, 16, 5, 2, 5, 6], [2, 22, 14, 23, 16, 25, 15], [2, 22, 14, 23, 16, 2, 25, 15], // an `open-goal` that is spent does not come true again
    [18, 10, 2, 16, 15], [18, 2, 10, 16, 15], [18, 2, 10, 17, 15], [18, 2, 23, 10, 18, 15],       // an accepted Unlock settles nothing while the run is stopped
    [2, 22, 5, 4, 15, 5, 17], [2, 22, 4, 10, 15, 2, 15], [2, 22, 24, 5, 25, 15], [18, 2, 22, 5, 15, 5, 17], [18, 2, 10, 23, 15, 5, 16],  // one stop, one opening
    [18, 5, 16, 17, 19, 20, 15], [2, 22, 5, 15, 17, 19, 4, 1, 5], [17, 19, 8, 4, 15, 24, 15],
  ]) { const { p, m } = copyOf(await begun()); for (let i = 0; i < path.length; i += 1) await walk(p, m, path[i], path.slice(0, i + 1)); await askedLast(p, m, path); }
});
check('C4: a goal.md changed between the breaker and the next call is not the one the run is judged on', async () => {
  const p = stage(); await goesOn(p, 'begin'); eq(p.text('.loop/lock.json'), null);
  p.put('.loop/goal.md', GOAL.replace('C2 holds', 'C2 nearly holds').replace('`test/b.test.mjs`', '`src/a.mjs`'));
  eq((await p.edit('test/b.test.mjs', 'x', 'y')).status, 2, 'the evidence of the goal it began with');
  const r = await p.pass('C1,C2', 2); eq(r.status, 1, r.all); has(r.err, 'goal.md is not the file this run is judged on');
  p.set({ status: 'stopped-user' }); await stops(p, 'goal.md'); eq((await p.limits('accept')).status, 0); await goesOn(p, 'accepted');
  eq((await p.edit('src/a.mjs', 'x', 'y')).status, 2, 'what the accepted goal names'); eq((await p.pass('C1,C2', 2)).status, 0);
});
let dice = SEED;
const draw = (n) => { dice = (dice + 0x6d2b79f5) | 0; let t = Math.imul(dice ^ (dice >>> 15), 1 | dice); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return 1 + (((t ^ (t >>> 14)) >>> 0) % n); };
const paths = Array.from({ length: RANDOM }, () => Array.from({ length: 6 }, () => draw(25)));
for (let from = 0; from < RANDOM; from += 20) {
  check(`C4: the matrix, random sequences ${from + 1} to ${from + 20} of six, seed ${SEED}`, async () => {
    const wrong = [];
    for (const path of paths.slice(from, from + 20)) wrong.push(await each('random', path, async () => {
      const { p, m } = copyOf(await begun());
      for (let i = 0; i < 6; i += 1) await walk(p, m, path[i], path.slice(0, i + 1));
      await askedLast(p, m, path); rmSync(p.root, { recursive: true });
    }));
    eq(wrong.filter(Boolean), []);
  });
}

// ---------------------------------------------------------------- run them
if (!cases.length) { console.error(`no case is called ${JSON.stringify(only)}`); process.exit(1); }
const failed = [];
const queue = cases.map((c, i) => [i, ...c]);
const lines = [];
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [i, name, fn] = next;
    try { await fn(); lines[i] = `ok    ${name}`; } catch (e) { failed.push(name); lines[i] = `FAIL  ${name}  ${String(e.message).slice(0, 1200)}`; }
  }
}));
for (const top of tops) rmSync(top, { recursive: true, force: true });
console.log(lines.join('\n'));
if (count.pairs || count.random) console.log(`\nmatrix: ${count.pairs} sequences of two and ${count.random} of six (seed ${SEED}) run, ${count.differences} differences`);
console.log(failed.length ? `\n${failed.length} of ${cases.length} checks FAILED` : `\nall ${cases.length} checks passed`);
process.exit(failed.length ? 1 : 0);
