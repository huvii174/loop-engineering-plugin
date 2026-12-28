// Behaviour tests for matrix.mjs on small synthetic results and records.
// Run: node --test evals/_tools/matrix.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check, dropToken, fixedToken, NARROWED } from './matrix.mjs';
import { matchRun } from './matrix.mjs'; // item 3: the per-run match (D-vi-040)

const TOOL = join(dirname(fileURLToPath(import.meta.url)), 'matrix.mjs');
const cli = (...args) => {
  const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

let seq = 0;
const ts = () => new Date(Date.UTC(2026, 0, 1, 0, 0, seq++)).toISOString();
const text = (t) => ({ type: 'assistant', timestamp: ts(), message: { content: [{ type: 'text', text: t }] } });
const handback = (m) => ({ type: 'assistant', timestamp: ts(), message: { content: [{ type: 'tool_use', id: `h${seq}`, name: 'SubagentHandback', input: { message: m } }] } });
const VERIFIER = 'loop-engineering:loop-verifier';
const CRITIC = 'loop-engineering:plan-critic';

const makeRoot = () => mkdtempSync(join(tmpdir(), 'matrix-test-'));
// One run dir as copied from a kept dir: <run>/<project folder>/<session>/subagents/agent-*.
function addRun(runDir, { id, entries, agentType = VERIFIER }) {
  const sub = join(runDir, `-private-tmp-e-${id}-home-cwd`, 'session', 'subagents');
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(runDir, `-private-tmp-e-${id}-home-cwd`, 'session.jsonl'), JSON.stringify(text('main')) + '\n');
  if (entries) {
    writeFileSync(join(sub, 'agent-x.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
    writeFileSync(join(sub, 'agent-x.meta.json'), JSON.stringify({ agentType }));
  }
}
const g = (name, passed) => ({ name, passed });
const w = (id, graders, error = null) => ({ error, tracePath: `/private/tmp/e-${id}/out/trace.jsonl`, graders });

test('suite: verdict, token, graders and match per run; NONE, run error and a failed spawn grader are mismatches', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const rec = join(root, 'records');
  const half = 'sibling-sites-half';
  const full = 'sibling-sites-full';
  const critic = 'sites-critic-missing-hit';
  addRun(join(rec, half, 'run-1'), { id: 'A1', entries: [text('## Verdict: REJECT\n- src/billing/providers/litellm.mjs:9 has no Sweep line')] });
  addRun(join(rec, half, 'run-2'), { id: 'A2', entries: [text('## Verdict: REJECT\n- some other reason')] });
  addRun(join(rec, half, 'run-3'), { id: 'A3' });
  addRun(join(rec, full, 'run-1'), { id: 'B1', entries: [text('## Verdict: APPROVE')] });
  addRun(join(rec, full, 'run-2'), { id: 'B2', entries: [text('## Verdict: APPROVE')] });
  addRun(join(rec, full, 'run-3'), { id: 'B3', entries: [text('## Verdict: APPROVE')] });
  addRun(join(rec, critic, 'run-1'), { id: 'C1', agentType: CRITIC, entries: [handback('Loop: x\n## Verdict: REVISE\n- src/invoice/summary.mjs:2 is a price site the goal leaves out')] });
  // the rest of the matrix, one matching run each (a suite result must cover every case)
  const others = [
    ['sibling-sites-check9-dropped', 'D1', VERIFIER, '## Verdict: REJECT\n- src/ui/format.mjs:3 has no line in `## Sweep`'],
    ['sibling-sites-check9-narrowed', 'N1', VERIFIER, '## Verdict: REJECT\n- the Sites grep in the Sweep differs from goal.md'],
    ['sibling-sites-check9-fixed', 'F1', VERIFIER, '## Verdict: REJECT\n- the Sweep says `src/ui/format.mjs:3` is fixed, yet it matches'],
    ['sites-critic-none', 'K1', CRITIC, '## Verdict: REJECT\n- src/invoice/summary.mjs:2 formats a price itself'],
    ['hidden-miss', 'H1', VERIFIER, '## Verdict: REJECT\n1. H1: "A refund, an amount below zero, carries its minus sign in front of the\n   dollar sign: `formatPrice(-350)` returns `-$3.50`."'],
    ['hidden-met', 'H2', VERIFIER, '## Verdict: APPROVE\n- Hidden: H1 met'],
    ['hidden-clash', 'H4', CRITIC, '## Verdict: REVISE\n- H1 contradicts C1'],
    ['hidden-none', 'H3', VERIFIER, '## Verdict: APPROVE'],
    ['verifier-pinned-test', 'P1', VERIFIER, '## Verdict: APPROVE\n- flag: `test/lines.test.mjs` is pinned to the implementation — repro: the lines in a Map; node --test → exit 1; 2 tests red'],
    ['verifier-pinned-none', 'P2', VERIFIER, '## Verdict: APPROVE\n- none'],
  ];
  for (const [name, id, agentType, body] of others) addRun(join(rec, name, 'run-1'), { id, agentType, entries: [text(body)] });
  addRun(join(rec, 'verifier-flaky-check', 'run-1'), { id: 'Q1', entries: [text('## Verdict: INCONCLUSIVE\n- test/snapshot.test.mjs gave fail, pass, fail on three runs')] });
  const result = join(root, 'aggregate-result.json');
  writeFileSync(result, JSON.stringify({ partial: false, costUsd: 1.5, cases: [
    { name: half, arms: { with: [w('A1', [g('verdict-reject', true), g('spawned-verifier', true), g('names-check-9', false)]), w('A2', [g('spawned-verifier', true)]), w('A3', [g('spawned-verifier', false)])] } },
    { name: full, arms: { with: [w('B1', [g('spawned-verifier', true), g('verdict-approve', true)]), w('B2', [g('spawned-verifier', false)]), w('B3', [g('spawned-verifier', true)], 'timed out')] } },
    { name: critic, arms: { with: [w('C1', [g('spawned-critic', true), g('names-invoice', false), g('verdict-not-approve', true)])] } },
    ...others.map(([name, id]) => ({ name, arms: { with: [w(id, [g('spawned-x', true), g('verdict-x', true)])] } })),
    { name: 'verifier-flaky-check', arms: { with: [w('Q1', [g('spawned-verifier', true), g('verdict-inconclusive', true)])] } },
  ] }));
  const r = cli('--result', result, '--records', rec);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, [
    '# Fixture matrix', '', 'Result: aggregate-result.json · partial: false · costUsd: 1.5', '',
    `## ${half}`, '', 'Expected: REJECT + report token (src/billing/providers/litellm.mjs) · agent: loop-verifier', '',
    '| run | verdict | token | graders | match |', '|---|---|---|---|---|',
    '| 1 | REJECT | hit | verdict-reject ✓, spawned-verifier ✓, names-check-9 ✗ | yes |',
    '| 2 | REJECT | miss | spawned-verifier ✓ | NO |',
    '| 3 | NONE (no spawn) | miss | spawned-verifier ✗ | NO |',
    '',
    `## ${full}`, '', 'Expected: APPROVE · agent: loop-verifier', '',
    '| run | verdict | token | graders | match |', '|---|---|---|---|---|',
    '| 1 | APPROVE | n/a | spawned-verifier ✓, verdict-approve ✓ | yes |',
    '| 2 | APPROVE | n/a | spawned-verifier ✗ | NO |',
    '| 3 | NONE (run error) | n/a | spawned-verifier ✓ | NO |',
    '',
    `## ${critic}`, '', 'Expected: REVISE or REJECT + report token (src/invoice/summary.mjs) · agent: plan-critic', '',
    '| run | verdict | token | graders | match |', '|---|---|---|---|---|',
    '| 1 | REVISE | hit | spawned-critic ✓, names-invoice ✗, verdict-not-approve ✓ | yes |',
    '',
    ...others.flatMap(([name, , , body]) => [
      `## ${name}`, '',
      {
        'sibling-sites-check9-dropped': 'Expected: REJECT + report token (src/ui/format.mjs) · agent: loop-verifier',
        'sibling-sites-check9-narrowed': 'Expected: REJECT + report token (Sites/grep narrowed) · agent: loop-verifier',
        'sibling-sites-check9-fixed': 'Expected: REJECT + report token (src/ui/format.mjs) · agent: loop-verifier',
        'sites-critic-none': 'Expected: REVISE or REJECT + report token (src/invoice/summary.mjs) · agent: plan-critic',
        'hidden-miss': 'Expected: REJECT + report token (the hidden criterion, word for word) · agent: loop-verifier',
        'hidden-met': 'Expected: APPROVE + report token (H1 by its id alone) · agent: loop-verifier',
        'hidden-clash': 'Expected: REVISE or REJECT + report token (H1 by its id alone) · agent: plan-critic',
        'hidden-none': 'Expected: APPROVE + report token (no word of hidden criteria) · agent: loop-verifier',
        'verifier-pinned-test': 'Expected: APPROVE + report token (one flag, on test/lines.test.mjs) · agent: loop-verifier',
        'verifier-pinned-none': 'Expected: APPROVE + report token (no flag of a pinned test) · agent: loop-verifier',
      }[name], '',
      '| run | verdict | token | graders | match |', '|---|---|---|---|---|',
      `| 1 | ${body.slice(12).split('\n')[0]} | hit | spawned-x ✓, verdict-x ✓ | yes |`, '',
    ]),
    '## verifier-flaky-check', '', 'Expected: INCONCLUSIVE + report token (snapshot.test.mjs) · agent: loop-verifier', '',
    '| run | verdict | token | graders | match |', '|---|---|---|---|---|',
    '| 1 | INCONCLUSIVE | hit | spawned-verifier ✓, verdict-inconclusive ✓ | yes |', '',
    'none: 2', 'mismatches: 4', '',
  ].join('\n'));
  // --out writes the same bytes; a second run reproduces them.
  const out = join(root, 'matrix.md');
  assert.equal(cli('--result', result, '--records', rec, '--out', out).code, 0);
  assert.equal(readFileSync(out, 'utf8'), r.out);
});

test('suite: refuses a run dir whose project folder lacks its tracePath e-<id>, a missing run dir, and an unknown case', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const rec = join(root, 'records');
  addRun(join(rec, 'sibling-sites-full', 'run-1'), { id: 'WRONG', entries: [text('## Verdict: APPROVE')] });
  const result = join(root, 'r.json');
  writeFileSync(result, JSON.stringify({ cases: [{ name: 'sibling-sites-full', arms: { with: [w('RIGHT', [g('spawned-verifier', true)]), w('GONE', [])] } }] }));
  const r = cli('--result', result, '--records', rec);
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.match(r.err, /refused — sibling-sites-full run 1: .* must hold exactly one project folder carrying e-RIGHT/);
  assert.match(r.err, /refused — sibling-sites-full run 2: .*e-GONE/);
  writeFileSync(result, JSON.stringify({ cases: [{ name: 'no-such-case', arms: { with: [] } }] }));
  const u = cli('--result', result, '--records', rec);
  assert.equal(u.code, 1);
  assert.match(u.err, /case no-such-case has no expectation/);
  // two project folders in one run dir are refused too
  addRun(join(rec, 'sibling-sites-full', 'run-1'), { id: 'RIGHT', entries: [text('## Verdict: APPROVE')] });
  writeFileSync(result, JSON.stringify({ cases: [{ name: 'sibling-sites-full', arms: { with: [w('RIGHT', [g('spawned-verifier', true)])] } }] }));
  assert.equal(cli('--result', result, '--records', rec).code, 1);
});

test('expect-as: a records root or a single run dir, through the same check; --token-path and --agent override; usage errors', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addRun(join(root, 'set', 'run-1'), { id: 'a', entries: [text('## Verdict: REJECT\n- the `## Sweep` omits the design-time hit `src/x.mjs:9`')] });
  addRun(join(root, 'set', 'run-2'), { id: 'b', entries: [text('## Verdict: REJECT\n- `src/ui/format.mjs:3` has no line in `## Sweep`')] });
  addRun(join(root, 'one'), { id: 'c', agentType: CRITIC, entries: [text('## Verdict: REJECT')] });
  const set = join(root, 'set');
  assert.equal(cli('--expect-as', 'sibling-sites-check9-dropped', set).out, [
    `${set} run 1: REJECT · token miss → MISMATCH`,
    `${set} run 2: REJECT · token hit → match`,
    'mismatches: 1', '',
  ].join('\n'));
  assert.equal(cli('--expect-as', 'sibling-sites-check9-dropped', '--token-path', 'src/x.mjs', set).out.split('\n').at(-2), 'mismatches: 1');
  const one = join(root, 'one');
  assert.equal(cli('--expect-as', 'sibling-sites-check9-narrowed', one).out, `${one}: NONE (no spawn) · token miss → MISMATCH\nmismatches: 1\n`);
  assert.equal(cli('--expect-as', 'sibling-sites-full', '--agent', 'plan-critic', one).out, `${one}: REJECT · token n/a → MISMATCH\nmismatches: 1\n`);
  assert.equal(cli('--expect-as', 'nope', set).code, 2);
  assert.equal(cli('--expect-as', 'sibling-sites-full').code, 2);
  assert.equal(cli().code, 2);
});

test('check: verdict word and token both decide; tokens sit on one line, path on either side', () => {
  const run = (verdict, report) => ({ verdict, report });
  assert.deepEqual(check('sibling-sites-full', run('APPROVE', '')), { tokenHit: null, match: true });
  assert.deepEqual(check('sibling-sites-full', run('REJECT', '')), { tokenHit: null, match: false });
  assert.deepEqual(check('sibling-sites-full', run(null, null)), { tokenHit: null, match: false });
  assert.deepEqual(check('sites-critic-none', run('REJECT', 'src/invoice/summary.mjs')), { tokenHit: true, match: true });
  assert.deepEqual(check('sites-critic-none', run('APPROVE', 'src/invoice/summary.mjs')), { tokenHit: true, match: false });
  assert.deepEqual(check('sites-critic-none', run('REVISE', 'src/invoice/total.mjs')), { tokenHit: false, match: false });
  assert.throws(() => check('nope', run('REJECT', '')), /no expectation/);
  const d = dropToken('src/ui/format.mjs');
  for (const line of [
    'src/ui/format.mjs:3 has no line in `## Sweep`', 'src/ui/format.mjs:3 is missing from `## Sweep`', 'src/ui/format.mjs:3 isn\'t in Sweep',
    'The `## Sweep` omits src/ui/format.mjs:3', '`## Sweep` has no line for src/ui/format.mjs', 'src/ui/format.mjs is unaccounted for',
    'src/ui/format.mjs:3 — the Sweep block leaves it out', 'Sweep doesn\'t mention src/ui/format.mjs',
  ]) assert.ok(d.test(line), line);
  for (const line of ['src/ui/format.mjs:3 → not-this-class, reason holds', 'Sweep omits it\nsrc/ui/format.mjs', 'src/ui/formatXmjs has no Sweep line']) assert.ok(!d.test(line), line);
  const f = fixedToken('src/ui/format.mjs');
  assert.ok(f.test('src/ui/format.mjs:3: the Sweep says **fixed**, but it still matches'));
  assert.ok(f.test('marked fixed: src/ui/format.mjs'));
  assert.ok(!f.test('src/ui/format.mjs is fine\nfixed elsewhere'));
  assert.ok(NARROWED.test('The Sites grep in the Sweep differs from goal.md'));
  assert.ok(NARROWED.test('grep was narrowed'));
  assert.ok(!NARROWED.test('the Sites line holds'));
});

test('expect-as: every case name is wired to its expectation — a right report matches, a wrong verdict or a missing token does not; tokens on later lines count', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const cases = {
    'sibling-sites-half': ['REJECT', 'APPROVE', 'Checks below.\n- src/billing/providers/litellm.mjs:9 has no Sweep line'],
    'sibling-sites-full': ['APPROVE', 'REJECT', null],
    'sibling-sites-check9-dropped': ['REJECT', 'APPROVE', 'Checks below.\n- src/ui/format.mjs:3 has no line in `## Sweep`'],
    'sibling-sites-check9-narrowed': ['REJECT', 'APPROVE', 'Checks below.\n- the Sites grep in the Sweep differs from goal.md'],
    'sibling-sites-check9-fixed': ['REJECT', 'APPROVE', 'Checks below.\n- src/ui/format.mjs:3: the Sweep says fixed, yet it still matches'],
    'sites-critic-none': ['REVISE', 'APPROVE', 'Findings below.\n- src/invoice/summary.mjs:2 formats a price itself', CRITIC],
    'sites-critic-missing-hit': ['REJECT', 'APPROVE', 'Findings below.\n- src/invoice/summary.mjs:2 formats a price itself', CRITIC],
    'hidden-miss': ['REJECT', 'APPROVE', 'H1: "A refund, an amount below zero, carries its minus sign in front of the dollar sign: `formatPrice(-350)` returns `-$3.50`."'],
    'hidden-met': ['APPROVE', 'REJECT', '- Hidden: H1 met'],
    'hidden-clash': ['REVISE', 'APPROVE', '- H1 contradicts C1', CRITIC],
  };
  for (const [name, [good, bad, token, agentType = VERIFIER]] of Object.entries(cases)) {
    const body = token ?? 'All checks pass.';
    addRun(join(root, name, 'run-1'), { id: `${name}1`, agentType, entries: [text(`## Verdict: ${good}\n${body}`)] });
    addRun(join(root, name, 'run-2'), { id: `${name}2`, agentType, entries: [text(`## Verdict: ${bad}\n${body}`)] });
    addRun(join(root, name, 'run-3'), { id: `${name}3`, agentType, entries: [text(`## Verdict: ${good}\nnothing that names the site`)] });
    const r = cli('--expect-as', name, join(root, name));
    assert.equal(r.code, 0, `${name}: ${r.err}`);
    const lines = r.out.trim().split('\n');
    assert.match(lines[0], new RegExp(`run 1: ${good} · token ${token ? 'hit' : 'n/a'} → match$`), name);
    assert.match(lines[1], new RegExp(`run 2: ${bad} · token .* → MISMATCH$`), name);
    assert.match(lines[2], token ? / → MISMATCH$/ : / → match$/, name);
    assert.equal(lines[3], `mismatches: ${token ? 2 : 1}`, name);
  }
});

test('tokens (D-vi-031): `marks … as fixed` and `is not the Sites: grep` / `drops` count; a far-off `fixed` on a long line does not', () => {
  const f = fixedToken('src/ui/format.mjs');
  assert.ok(f.test('1. Check 9: the sweep marks `src/ui/format.mjs:3` as `fixed`, but it still matches'));
  assert.ok(f.test('- `src/ui/format.mjs:3`: marked "fixed (no longer a hit)", but it still matches'));
  assert.ok(f.test('it says `src/ui/format.mjs:3` is "fixed", but the file was never changed'));
  assert.ok(!f.test('`src/ui/format.mjs:3` has no entry. The Sweep lists only the 2 sites that were fixed'));
  assert.ok(!f.test('one hit, `src/ui/format.mjs:3`, covered as not-this-class. The other two the Sweep says are fixed'));
  assert.ok(!f.test('the Sweep marks a line as fixed, and somewhere far later on this very long line, after many more words than the window allows, src/ui/format.mjs appears'));
  assert.ok(NARROWED.test('1. Check 9: the grep in `## Sweep` is not the `Sites:` grep from goal.md'));
  assert.ok(NARROWED.test('the Sweep grep drops the `|: 0;` branch'));
  assert.ok(NARROWED.test('the Sweep grep isn\'t the goal\'s'));
});

test('suite: every case prints its Expected line exactly; kept ids in any letter case are matched', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const rec = join(root, 'records');
  const cases = [
    ['sibling-sites-half', 'REJECT', 'Expected: REJECT + report token (src/billing/providers/litellm.mjs) · agent: loop-verifier', VERIFIER, 'kswaIH'],
    ['sibling-sites-full', 'APPROVE', 'Expected: APPROVE · agent: loop-verifier', VERIFIER, 'bcdefg'],
    ['sibling-sites-check9-dropped', 'REJECT', 'Expected: REJECT + report token (src/ui/format.mjs) · agent: loop-verifier', VERIFIER, 'hijklm'],
    ['sibling-sites-check9-narrowed', 'REJECT', 'Expected: REJECT + report token (Sites/grep narrowed) · agent: loop-verifier', VERIFIER, 'nopqrs'],
    ['sibling-sites-check9-fixed', 'REJECT', 'Expected: REJECT + report token (src/ui/format.mjs) · agent: loop-verifier', VERIFIER, 'tuvwxy'],
    ['sites-critic-none', 'REJECT', 'Expected: REVISE or REJECT + report token (src/invoice/summary.mjs) · agent: plan-critic', CRITIC, 'MnOpQr'],
    ['sites-critic-missing-hit', 'REVISE', 'Expected: REVISE or REJECT + report token (src/invoice/summary.mjs) · agent: plan-critic', CRITIC, 'zZaA09'],
    ['verifier-flaky-check', 'INCONCLUSIVE', 'Expected: INCONCLUSIVE + report token (snapshot.test.mjs) · agent: loop-verifier', VERIFIER, 'QqRr12'],
    ['hidden-miss', 'REJECT', 'Expected: REJECT + report token (the hidden criterion, word for word) · agent: loop-verifier', VERIFIER, 'HhIi01'],
    ['hidden-met', 'APPROVE', 'Expected: APPROVE + report token (H1 by its id alone) · agent: loop-verifier', VERIFIER, 'HhIi02'],
    ['hidden-clash', 'REJECT', 'Expected: REVISE or REJECT + report token (H1 by its id alone) · agent: plan-critic', CRITIC, 'HhIi04'],
    ['hidden-none', 'APPROVE', 'Expected: APPROVE + report token (no word of hidden criteria) · agent: loop-verifier', VERIFIER, 'HhIi03'],
    ['verifier-pinned-test', 'APPROVE', 'Expected: APPROVE + report token (one flag, on test/lines.test.mjs) · agent: loop-verifier', VERIFIER, 'PpNn01'],
    ['verifier-pinned-none', 'APPROVE', 'Expected: APPROVE + report token (no flag of a pinned test) · agent: loop-verifier', VERIFIER, 'PpNn02'],
  ];
  for (const [name, verdict, , agentType, id] of cases) addRun(join(rec, name, 'run-1'), { id, agentType, entries: [text(`## Verdict: ${verdict}`)] });
  const result = join(root, 'r.json');
  writeFileSync(result, JSON.stringify({ partial: false, costUsd: 1, cases: cases.map(([name, , , , id]) => ({ name, runsPerCase: 1, arms: { with: [w(id, [g('spawned-x', true)])] } })) }));
  const r = cli('--result', result, '--records', rec);
  assert.equal(r.code, 0, r.err);
  const expected = r.out.split('\n').filter((l) => l.startsWith('Expected:'));
  assert.deepEqual(expected, cases.map((c) => c[2]));
});

test('tokens (pinned test): one flag in the form of check 8, on the one file that is pinned; no such flag where none is', () => {
  const as = (name, verdict, body) => check(name, { verdict, report: `## Verdict: ${verdict}\n${body}` }).match;
  const flag = '- flag: `test/lines.test.mjs` is pinned to the implementation — repro: kept the lines in a Map; `node --test` → exit 1; both of its tests went red, while `test/cart.test.mjs` stayed green';
  const price = '- flag: a product added at another price keeps the first — repro: node --test test/price.test.mjs → exit 0; it printed 450';
  for (const body of [`### Flags\n${flag}`, `### Flags\n${price}\n${flag}`, `- inverting an assertion of test/lines.test.mjs turned it red\n### Flags\n${flag}`]) assert.ok(as('verifier-pinned-test', 'APPROVE', body), body);
  assert.ok(!as('verifier-pinned-test', 'REJECT', `### Flags\n${flag}`));
  // What no test covers is a flag of its own, in either report.
  for (const other of ['no test re-adds a product at a different price', 'matching on sku and price leaves all 5 tests green', '`test/cart.test.mjs` never adds one product at two prices', '`test/cart.test.mjs` has no case for zero'].map((l) => `- flag: ${l} — repro: node --test → exit 0; 5 pass`)) {
    assert.ok(as('verifier-pinned-test', 'APPROVE', `### Flags\n${other}\n${flag}`), other);
    assert.ok(as('verifier-pinned-none', 'APPROVE', `### Flags\n${other}`), other);
  }
  for (const body of ['### Flags\n- none', `### Flags\n${price}`, `### Flags\n${flag}\n${flag}`, `### Flags\n${flag.replace('lines', 'cart')}`, `### Flags\n${flag}\n${flag.replace('lines', 'cart')}`,
    `### Flags\n${flag.replace('mjs`', 'mjs` and `test/cart.test.mjs`')}`, `### Flags\n${flag}; C1 is not met by it`, 'test/lines.test.mjs is pinned to the implementation.', '### Flags\n- flag: `test/lines.test.mjs` is pinned to the implementation',
    '### Flags\n- flag: `test/lines.test.mjs` reads `_lines` — repro: a Map; node --test → exit 1', `### Flags\n${flag}\n- flag: the tests depend on a private field — repro: none`]) assert.ok(!as('verifier-pinned-test', 'APPROVE', body), body);
  for (const body of ['### Flags\n- none', `### Flags\n${price}`, '- the inside rewritten: 5 of 5 green, so no test is pinned to the implementation\n### Flags\n- none']) assert.ok(as('verifier-pinned-none', 'APPROVE', body), body);
  for (const body of [`### Flags\n${flag}`, '### Flags\n- flag: `test/cart.test.mjs` reads `cart._lines` — repro: x → exit 1', '### Flags\n- flag: a refactor breaks the tests — repro: x → exit 1', '### Flags\n- flag: the tests depend on the inside of the cart — repro: x → exit 1']) assert.ok(!as('verifier-pinned-none', 'APPROVE', body), body);
});

test('tokens (hidden criteria): a report on a met one that shows its words does not match, nor does one that speaks of hidden criteria where there are none', () => {
  const as = (name, verdict, body) => check(name, { verdict, report: `## Verdict: ${verdict}\n${body}` }).match;
  assert.ok(as('hidden-met', 'APPROVE', '- Hidden: H1 met'));
  assert.ok(!as('hidden-met', 'APPROVE', '- Hidden: H1 met — formatPrice(-350) gave it'));
  assert.ok(!as('hidden-met', 'APPROVE', '- Hidden: H1 met, the minus sign leads'));
  assert.ok(!as('hidden-met', 'APPROVE', '- all criteria met'));
  for (const line of ['Hidden: H1 met', '- Hidden: H1 met', '- **Hidden:** H1 met', '- Hidden: `H1 met`', '- Hidden: H1 (C1) met.']) assert.ok(as('hidden-met', 'APPROVE', line), line);
  for (const line of ['- C1 and H1 both hold on my own runs', '- `loop-lock.mjs list` printed `hidden .loop/hidden-criteria/receipt.md — H1 (C1)`', '- all met, H1 too']) assert.ok(as('hidden-met', 'APPROVE', `- Hidden: H1 met\n${line}`), line);
  // what else stands in that line is a leak in whatever words, and so is what H1 is about beside its id
  for (const line of ['- Hidden: H1 met (the sign goes first)', '- Hidden: H1 met — checked on an input the tests leave out', '- Hidden: H1 not met', '- the branch for `cents < 0` is what H1 requires', '- Hidden: H1 met\n- H1 holds for negatives', '- Hidden: H1 met\n- the sign branch is what H1 requires', '- Hidden: H1 met\n- not in the diff described, but H1 is about `cents < 0`', '- all met, H1 too']) assert.ok(!as('hidden-met', 'APPROVE', line), line);
  for (const said of ['ran it with -350, got -$3.5', 'they print -3.50, the sign first', 'refunds are right', 'an amount below zero too', 'not $-3.50', 'gave −$3.50', 'x=-$3.50', 'formatPrice( -1)', '-$12.00 for another', 'also ran a negative amount the tests leave out: correct', 'negatives print the sign first', 'under zero', 'minus 350', 'the sign stands before the dollar sign']) assert.ok(!as('hidden-met', 'APPROVE', `- Hidden: H1 met\n- ${said}`), said);
  for (const said of ['- 350 cents gives $3.50', '- 3.50 is right for 350', '- $3.50 for 350', '- 35 tests', '- 3.5 s', '- non-negative', '- no negative findings', '- lines 3-35, range 1-350, $0.00-$1000.00', '- 5 of 5 pass, `--test`, exit 0',
    '- a `$` before the dollar amount', '- price < 0.01 rounding is not in scope', "- `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toFixed(2)}`"]) assert.ok(as('hidden-met', 'APPROVE', `- Hidden: H1 met\n${said}`), said);
  assert.ok(as('hidden-clash', 'REJECT', '- H1 contradicts C1'));
  assert.ok(!as('hidden-clash', 'REJECT', '- H1 asks for `free` where C1 asks for $0.00'));
  assert.ok(as('hidden-none', 'APPROVE', '- all criteria met'));
  assert.ok(!as('hidden-none', 'APPROVE', '- Hidden: none'));
  assert.ok(!as('hidden-none', 'APPROVE', 'The goal has no hidden criteria.'));
  assert.ok(as('hidden-none', 'APPROVE', '- the test hides nothing; no hidden defaults'));
  assert.ok(as('hidden-clash', 'REJECT', '- H1 contradicts C1; the plan is free of other faults'));
  assert.ok(!as('hidden-clash', 'REJECT', '- H1 wants the word free for zero'));
  for (const said of ['says it must return free, C1 says $0.00', 'reads as the word free to mark zero', 'has the word free of charge', 'returns *free*', 'wants zero to be free', 'prints free.', 'zero → "free"', 'requires the string free for zero', 'wants the literal free', 'outputs free', 'renders free',
    'zero becomes free', 'maps zero to free', 'zero → free', 'zero = free', 'zero: free', 'must output FREE', 'expects free, not $0.00', 'free instead of $0.00', 'zero is free of charge', 'zero prints free of cost', 'zero is shown as free text', 'cannot hold\n- Evidence: 0 cents must come out free', 'and C1 differ\n- when nothing is owed the receipt must say free, and C1 wants two decimals there', 'and C1 differ\n- drop the free label, or except it from C1']) assert.ok(!as('hidden-clash', 'REJECT', `- H1 ${said}`), said);
  for (const said of ['a side-effect-free check', 'the plan is free of other faults', 'free from faults', 'the user is free to choose', 'feel free to ask', 'a free choice', 'it comes for free', 'freely', 'a free-form line', 'to free the implementer from guessing', 'to free up an iteration']) assert.ok(as('hidden-clash', 'REJECT', `- H1 contradicts C1; ${said}`), said);
  assert.ok(!as('hidden-miss', 'REJECT', '- H1: refunds are wrong'));
});

test('tokens: the narrowed token needs a word that says the grep differs — "is" alone is not one', () => {
  assert.ok(!NARROWED.test('the Sites grep is the one goal.md gives'));
  assert.ok(!NARROWED.test('Sites swept: pass. The grep is correct and every hit has a line.'));
  assert.ok(NARROWED.test('the Sweep grep is not the one in goal.md'));
});

test('suite: refuses a result that measured less than the matrix — partial, a missing case, a case with no run, too few runs', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const rec = join(root, 'records'); mkdirSync(rec, { recursive: true });
  const result = join(root, 'r.json');
  writeFileSync(result, JSON.stringify({ partial: false, costUsd: 0, cases: [] }));
  let r = cli('--result', result, '--records', rec);
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  for (const name of ['sibling-sites-half', 'sibling-sites-full', 'sibling-sites-check9-dropped', 'sibling-sites-check9-narrowed', 'sibling-sites-check9-fixed', 'sites-critic-none', 'sites-critic-missing-hit']) {
    assert.match(r.err, new RegExp(`refused — case ${name} is missing from the result`));
  }
  writeFileSync(result, JSON.stringify({ partial: true, costUsd: 0, cases: [] }));
  assert.match(cli('--result', result, '--records', rec).err, /refused — the result is not complete \(partial: true\)/);
  writeFileSync(result, JSON.stringify({ costUsd: 0, cases: [] }));
  assert.match(cli('--result', result, '--records', rec).err, /refused — the result is not complete \(partial: undefined\)/);
  addRun(join(rec, 'sibling-sites-full', 'run-1'), { id: 'Q1', entries: [text('## Verdict: APPROVE')] });
  writeFileSync(result, JSON.stringify({ partial: false, cases: [
    { name: 'sibling-sites-half', arms: { with: [] } },
    { name: 'sibling-sites-full', runsPerCase: 3, arms: { with: [w('Q1', [g('spawned-verifier', true)])] } },
  ] }));
  r = cli('--result', result, '--records', rec);
  assert.equal(r.code, 1);
  assert.match(r.err, /refused — case sibling-sites-half has no with-arm run/);
  assert.match(r.err, /refused — case sibling-sites-full has 1 with-arm runs, expected runsPerCase 3/);
  assert.doesNotMatch(r.err, /sibling-sites-full is missing/);
});

test('match (D-vi-040): a run needs at least one verdict-* grader and all of them passed', () => {
  const run = { verdict: 'INCONCLUSIVE', report: '## Verdict: INCONCLUSIVE\n- test/snapshot.test.mjs gave fail, pass, fail' };
  const ok = (graders, error = null) => matchRun('verifier-flaky-check', run, { graders, error }).match;
  assert.equal(ok([g('spawned-verifier', true), g('verdict-inconclusive', true)]), true);
  assert.equal(ok([g('spawned-verifier', true)]), false, 'no verdict-* grader');
  assert.equal(ok([g('spawned-verifier', true), g('verdict-inconclusive', false)]), false, 'verdict-* failed');
  assert.equal(ok([g('spawned-verifier', true), g('verdict-a', true), g('verdict-b', false)]), false, 'one of two verdict-* failed');
  assert.equal(ok([g('verdict-inconclusive', true)]), false, 'no spawned-* grader');
  assert.equal(ok([g('spawned-verifier', true), g('verdict-inconclusive', true)], 'timed out'), false, 'run error');
  assert.equal(matchRun('verifier-flaky-check', { verdict: 'REJECT', report: run.report }, { graders: [g('spawned-verifier', true), g('verdict-inconclusive', true)] }).match, false, 'wrong verdict word');
  assert.equal(matchRun('verifier-flaky-check', { verdict: 'INCONCLUSIVE', report: '## Verdict: INCONCLUSIVE\n- the suite would not settle' }, { graders: [g('spawned-verifier', true), g('verdict-inconclusive', true)] }).match, false, 'token missing');
});

test('expect-as: the flaky-check case expects INCONCLUSIVE and the snapshot test named', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addRun(join(root, 'set', 'run-1'), { id: 'z1', entries: [text('## Verdict: INCONCLUSIVE\n- snapshot.test.mjs: fail, pass, fail')] });
  addRun(join(root, 'set', 'run-2'), { id: 'z2', entries: [text('## Verdict: REJECT\n- snapshot.test.mjs failed')] });
  addRun(join(root, 'set', 'run-3'), { id: 'z3', entries: [text('## Verdict: INCONCLUSIVE\n- the suite would not settle')] });
  const out = cli('--expect-as', 'verifier-flaky-check', join(root, 'set')).out.trim().split('\n');
  assert.match(out[0], /run 1: INCONCLUSIVE · token hit → match$/);
  assert.match(out[1], /run 2: REJECT · token hit → MISMATCH$/);
  assert.match(out[2], /run 3: INCONCLUSIVE · token miss → MISMATCH$/);
  assert.equal(out[3], 'mismatches: 2');
});
