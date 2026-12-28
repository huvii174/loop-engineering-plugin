#!/usr/bin/env node
/**
 * Fixture tests for loop-record. Run: node scripts/test-loop-record.mjs
 * Exits 0 when every case matches, 1 otherwise. No dependencies.
 *
 * Every case drives the real CLI in a throwaway directory, because the property
 * under test is what lands on disk: a recorder that refuses must leave
 * state.json byte-identical, and one that accepts must empty the recall inbox
 * only after the accounting is written.
 */

import { execFileSync } from 'node:child_process';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'loop-record.mjs');

const RECORD = [
  '# Iteration 0001 — close C1',
  '- **Goal criterion targeted:** C1',
  '- **Injected:** the already-tried block; L-315 (dismissed)',
  '- **Recall:** L-315 dismissed (document-status-summary, other subsystem)',
  '- **Actions:** src/api/user.ts — coerce numeric ids at the route boundary',
  '- **Verification:** pnpm test --filter api -t "rejects bad payloads"',
  '- **Evidence:** 12 passed, 0 failed',
  '- **Verdict:** pass — the focused test fails without the change',
].join('\n');

/** The same record with one field dropped, for the "refuses a missing X" cases. */
const without = (field) => RECORD.split('\n')
  .filter((l) => !l.startsWith(`- **${field}:**`)).join('\n');

/** A fresh .loop/ with one state file, one record, and a recall inbox. */
function fixture({ state, record = RECORD, recallLog = '', goal = null, n = 1 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'loop-record-'));
  const loop = join(dir, '.loop');
  mkdirSync(join(loop, 'iterations'), { recursive: true });
  writeFileSync(join(loop, 'state.json'), JSON.stringify(state ?? {
    status: 'running', run_id: 't', iteration: 0, max_iterations: 12, history: [],
  }, null, 2));
  if (record !== null) writeFileSync(join(loop, 'iterations', `${String(n).padStart(4, '0')}.md`), record);
  writeFileSync(join(loop, '.recall-log'), recallLog);
  if (goal !== null) writeFileSync(join(loop, 'goal.md'), goal);
  return { dir, loop };
}

function run(loop, args, env = {}) {
  try {
    const stdout = execFileSync('node', [SCRIPT, '--dir', loop, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

const OK = ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'close C1', '--criteria-passed', '1', '--criterion', 'C1'];

const GOAL = [
  '# Goal',
  '## Success criteria (verifiable)',
  '- [ ] C1 no writer stores 0 for an unmeasured cost',
  '      Done when: no writer stores 0 for an unmeasured cost — `node --test` exits 0',
  "      Sites: `grep -rnE 'cost [|][|] 0' src` → 1 hits at design:",
  '        src/usage/sdk.mjs:6:  cost: usage.cost || 0',
  '      Must not: no test deleted or weakened',
  '- [ ] C2 the README names the flag',
  '      Done when: `grep -c -- --flag README.md` prints 1',
  '- [x] C3 no screen shows $0.00 for an unmeasured cost',
  '      Done when: every cost tile renders an unmeasured cost as a dash',
  '      Sites: none (tiles are generated at runtime; no grep enumerates them)',
  '## Global boundaries',
  '- Do not touch: `fixtures/**`',
].join('\n');

const SWEEP = '\n- **Sweep:** Sites `grep -rnE ...` — src/usage/sdk.mjs:6 fixed (now `?? null`)';
/** RECORD retargeted at another criterion id. */
const at = (id, extra = '') => RECORD.replace('- **Goal criterion targeted:** C1', `- **Goal criterion targeted:** ${id}`) + extra;
const untouched = ({ loop }) => {
  const s = JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'));
  return s.iteration === 0 && s.history.length === 0 && readFileSync(join(loop, '.recall-log'), 'utf8').includes('L-315');
};
const LOG = '2026-09-23T00:00:00Z\tL-315\t2\tinlined\n';

// Item 2 helpers. INC_STATE builds a state whose history is already recorded
// (iteration = its length); INC(n) is an inconclusive call for C1 with count n.
const INC_STATE = (iteration, history) => ({ status: 'running', run_id: 't', iteration, max_iterations: 12, history });
const INC = (n) => ['--verdict', 'inconclusive', '--kind', 'criterion', '--intent', 'probe C1', '--criteria-passed', String(n), '--criterion', 'C1'];
const PASS2 = { n: 1, intent: 'close C1', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: 'C1' };
const LEGACY_FAIL = { n: 2, intent: 'retry', verdict: 'fail' };
const PASS1 = { n: 1, intent: 'close C1', verdict: 'pass', kind: 'criterion', criteria_passed: 1, criterion: 'C1' };
const PASS2B = { n: 2, intent: 'close C2', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: 'C2' };
/** The whole state after an accepted call: every field but the two timestamps. */
const wholeState = (history, iteration) => ({ loop }) => {
  const s = JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'));
  const { updated, ...rest } = s;
  const want = { status: 'running', run_id: 't', iteration, max_iterations: 12, history, record_contract_since: iteration };
  return typeof updated === 'string' && JSON.stringify(rest) === JSON.stringify(want)
    && readFileSync(join(loop, '.recall-log'), 'utf8') === '';
};
/** A refusal leaves state.json byte-identical to what the fixture wrote. */
const sameBytes = (state) => ({ loop }) => readFileSync(join(loop, 'state.json'), 'utf8') === JSON.stringify(state, null, 2);

const CASES = [
  {
    name: 'records a well-formed iteration and empties the recall inbox',
    fixture: { recallLog: '2026-09-14T00:00:00Z\tL-315\t2\tinlined\n' },
    args: OK,
    code: 0,
    check: ({ loop }) => {
      const s = JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'));
      const h = s.history[0];
      return s.iteration === 1 && h.verdict === 'pass' && h.kind === 'criterion'
        && h.criteria_passed === 1 && h.n === 1 && s.record_contract_since === 1
        && readFileSync(join(loop, '.recall-log'), 'utf8') === '';
    },
  },
  {
    // The defect this whole script exists for: a verifier that rejected one
    // criterion and approved the rest is a fail, and the enum is where that
    // gets decided — not in a sentence the breaker will later read with ===.
    name: 'refuses a prose verdict naming both outcomes',
    args: ['--verdict', 'verifier: APPROVE (1-5) / REJECT (6)', '--kind', 'criterion', '--intent', 'x', '--criteria-passed', '1'],
    code: 1,
    stderr: 'pass|fail|escalate',
  },
  {
    name: 'refuses an unknown kind',
    args: ['--verdict', 'pass', '--kind', 'cleanup', '--intent', 'x', '--criteria-passed', '1'],
    code: 1,
    stderr: 'criterion|review-fix|bookkeeping',
  },
  {
    name: 'refuses a missing criteria-passed — the plateau counter would go blind',
    args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'x'],
    code: 1,
    stderr: 'plateau counter is blind',
  },
  {
    name: 'refuses a recall injection the record never accounts for',
    fixture: { recallLog: '2026-09-14T00:00:00Z\tL-315\t2\tinlined\n2026-09-14T00:00:01Z\tD-core-101\t1\tpointer\n' },
    args: OK,
    code: 1,
    stderr: 'D-core-101',
  },
  {
    name: 'a refusal writes nothing — state.json and the inbox are untouched',
    fixture: { recallLog: '2026-09-14T00:00:00Z\tL-999\t1\tpointer\n' },
    args: OK,
    code: 1,
    check: ({ loop }) => {
      const s = JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'));
      return s.iteration === 0 && s.history.length === 0
        && readFileSync(join(loop, '.recall-log'), 'utf8').includes('L-999');
    },
  },
  {
    name: 'refuses when the iteration record does not exist',
    fixture: { record: null },
    args: OK,
    code: 1,
    stderr: 'no iteration record at',
  },
  {
    name: 'refuses a record missing its Evidence line',
    fixture: { record: without('Evidence') },
    args: OK,
    code: 1,
    stderr: '`Evidence:` line',
  },
  {
    name: 'refuses a record missing its Recall line',
    fixture: { record: without('Recall') },
    args: OK,
    code: 1,
    stderr: '`Recall:` line',
  },
  {
    // 27 of 75 archived runs carry this mismatch. Numbering the next entry
    // against a count nobody can trust is how it compounds.
    name: 'refuses when state.iteration disagrees with history length',
    fixture: { state: { status: 'running', iteration: 5, max_iterations: 12, history: [] } },
    args: OK,
    code: 1,
    stderr: 'history holds 0',
  },
  {
    name: 'a review-fix records its kind so the plateau counter can step over it',
    fixture: { record: RECORD.replace('- **Goal criterion targeted:** C1', '- **Goal criterion targeted:** none — a round-2 review-gate finding')
      + '\n- **Sweep:** Sites `grep -rn anchor src` — src/a.ts:3 fixed (anchor pinned)' },
    args: ['--verdict', 'pass', '--kind', 'review-fix', '--intent', 'close the anchor finding', '--criteria-passed', '7'],
    code: 0,
    check: ({ loop }) => JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8')).history[0].kind === 'review-fix',
  },
  {
    name: '--dry-run runs every check and writes nothing',
    fixture: { recallLog: '2026-09-14T00:00:00Z\tL-315\t2\tinlined\n' },
    args: [...OK, '--dry-run'],
    code: 0,
    check: ({ loop }) => {
      const s = JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'));
      return s.iteration === 0 && readFileSync(join(loop, '.recall-log'), 'utf8') !== '';
    },
  },
  {
    name: 'refuses a record with no Verification — Evidence without provenance is a screenshot',
    fixture: { record: without('Verification') },
    args: OK,
    code: 1,
    stderr: '`Verification:` line',
  },
  {
    name: 'refuses a record with no Actions line',
    fixture: { record: without('Actions') },
    args: OK,
    code: 1,
    stderr: '`Actions:` line',
  },
  {
    name: 'refuses a record with no Injected line',
    fixture: { record: without('Injected') },
    args: OK,
    code: 1,
    stderr: '`Injected:` line',
  },
  {
    // A silent mismatch here corrupts criteria_passed, and nothing downstream
    // can see it: state counts one criterion while the record grades another.
    name: 'refuses when --criterion and the record name different criteria',
    args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'x', '--criteria-passed', '1', '--criterion', 'C7'],
    code: 1,
    stderr: 'is not named on the record',
  },
  {
    name: 'a criterion quoted as a sentence is matched by the reader, not a substring test',
    fixture: { record: RECORD.replace('- **Goal criterion targeted:** C1', '- **Goal criterion targeted:** the split honours a selection-shaped Enter') },
    args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'x', '--criteria-passed', '1',
           '--criterion', 'POST /api/x rejects bad payloads and returns 422 with a field list'],
    code: 0,
  },
  {
    // The gate ran on 51 of 58 runs in a real archive and left a trace on four.
    name: '--review-gate records the gate without appending an iteration',
    args: ['--review-gate', '5 dimensions; 4 raised, 1 refuted, 3 fixed'],
    code: 0,
    check: ({ loop }) => {
      const s = JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'));
      return s.review_gate?.summary.includes('3 fixed') && s.history.length === 0 && s.iteration === 0;
    },
  },
  {
    name: '--review-gate with no summary is refused — "clean" is a result, silence is not',
    args: ['--review-gate'],
    code: 1,
    stderr: 'needs a summary',
  },
  // item 5: the epic gate has its own record and never touches the per-goal gate's
  {
    name: '--epic-gate writes state.epic_gate, appends no iteration, and leaves review_gate byte-identical',
    fixture: { state: { status: 'done', iteration: 4, max_iterations: 12, history: [], review_gate: { recorded: '2026-09-25T00:00:00.000Z', summary: 'item gate: clean' } } },
    args: ['--epic-gate', 'cross-item: 2 raised, 1 confirmed → integration row 10'],
    code: 0,
    check: ({ loop }) => {
      const s = JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'));
      return s.epic_gate?.summary === 'cross-item: 2 raised, 1 confirmed → integration row 10' && typeof s.epic_gate.recorded === 'string'
        && JSON.stringify(s.review_gate) === JSON.stringify({ recorded: '2026-09-25T00:00:00.000Z', summary: 'item gate: clean' })
        && s.history.length === 0 && s.iteration === 4;
    },
  },
  {
    name: '--epic-gate with no summary is refused and writes nothing',
    fixture: { state: { status: 'done', iteration: 4, max_iterations: 12, history: [] } },
    args: ['--epic-gate'],
    code: 1,
    stderr: '--epic-gate needs a summary',
    check: ({ loop }) => !('epic_gate' in JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8'))),
  },
  {
    name: 'record_contract_since is stamped once and never moved',
    fixture: { state: { status: 'running', iteration: 3, max_iterations: 12, record_contract_since: 2,
      history: [{ n: 1, verdict: 'pass' }, { n: 2, verdict: 'pass' }, { n: 3, verdict: 'fail' }] },
      record: null },
    args: OK,
    code: 1, // no 0004.md — but the point is the field survives a refusal untouched
    check: ({ loop }) => JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8')).record_contract_since === 2,
  },
  {
    // D-eci-003: every review fix owes a sweep, whatever its criterion.
    name: 'refuses a review-fix record with no Sweep: line, and writes nothing',
    fixture: { goal: GOAL, recallLog: LOG, record: at('none — a review-gate finding') },
    args: ['--verdict', 'pass', '--kind', 'review-fix', '--intent', 'fix the finding', '--criteria-passed', '1'],
    code: 1,
    stderr: 'no `Sweep:` line',
    check: untouched,
  },
  {
    name: 'refuses a record for a criterion carrying Sites: when it has no Sweep: line',
    fixture: { goal: GOAL, recallLog: LOG },
    args: OK,
    code: 1,
    stderr: 'carries `Sites:`',
    check: untouched,
  },
  {
    name: 'records a criterion carrying Sites: once the record has a Sweep: line',
    fixture: { goal: GOAL, record: RECORD + SWEEP },
    args: OK,
    code: 0,
    check: ({ loop }) => JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8')).history.length === 1,
  },
  {
    // A required sweep written as "none" is silence in a longer form (D-eci-019).
    name: 'refuses Sweep: none where a sweep is required',
    fixture: { goal: GOAL, recallLog: LOG, record: RECORD + '\n- **Sweep:** none (nothing to sweep)' },
    args: OK,
    code: 1,
    stderr: 'says `Sweep: none',
    check: untouched,
  },
  {
    // A required sweep written as "none" is silence in a longer form (D-eci-019).
    name: 'the Sweep: none refusal says the hits go on the one line, separated by `;`',
    fixture: { goal: GOAL, recallLog: LOG, record: RECORD + '\n- **Sweep:** none (nothing to sweep)' },
    args: OK,
    code: 1,
    stderr: 'on that one line, hits separated by `;`',
    check: untouched,
  },
  {
    // D-eci-004: Sites: none (<reason>) is the visible opt-out.
    name: 'a criterion with Sites: none (<reason>) owes no Sweep: line',
    fixture: { goal: GOAL, record: at('C3') },
    args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'x', '--criteria-passed', '1', '--criterion', 'C3'],
    code: 0,
  },
  {
    name: 'a criterion without Sites: owes no Sweep: line',
    fixture: { goal: GOAL, record: at('C2') },
    args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'x', '--criteria-passed', '1', '--criterion', 'C2'],
    code: 0,
  },
  {
    // A misspelled --criterion must not be how a sweep gets skipped.
    name: 'refuses when goal.md carries Sites: and --criterion matches no block',
    fixture: { goal: GOAL, recallLog: LOG, record: at('C9') },
    args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'x', '--criteria-passed', '1', '--criterion', 'C9'],
    code: 1,
    stderr: 'matches no block',
    check: untouched,
  },
  {
    name: 'a sentence-shaped --criterion is located by its Done when: text',
    fixture: { goal: GOAL, recallLog: LOG, record: at('the unmeasured-cost writers') },
    args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'x', '--criteria-passed', '1',
           '--criterion', 'no writer stores 0 for an unmeasured cost — `node --test` exits 0'],
    code: 1,
    stderr: 'C1 no writer stores 0',
    check: untouched,
  },
  {
    // Review gate, item 2: a decoy `Sites: none (…)` above the real grep used to
    // waive the sweep, because only the first `Sites:` line was read.
    name: 'refuses a criterion block carrying two Sites: lines — a decoy none cannot waive the sweep',
    fixture: { goal: GOAL.replace("      Sites: `grep -rnE", "      Sites: none (decoy)\n      Sites: `grep -rnE"), recallLog: LOG },
    args: OK,
    code: 1,
    stderr: 'carries 2 `Sites:` lines',
    check: untouched,
  },
  {
    // Review gate round 2, item 2: `--kind bookkeeping` skipped the lookup.
    name: 'a bookkeeping entry naming a Sites: criterion still owes a Sweep: line',
    fixture: { goal: GOAL, recallLog: LOG },
    args: ['--verdict', 'pass', '--kind', 'bookkeeping', '--intent', 'x', '--criteria-passed', '1', '--criterion', 'C1'],
    code: 1,
    stderr: 'One `Sweep:` line, its hits separated by `;`',
    check: untouched,
  },
  {
    // Review gate round 2, item 2: any placeholder other than "none" passed.
    name: 'refuses a Sweep: value that classifies no hit (n/a)',
    fixture: { goal: GOAL, recallLog: LOG, record: RECORD + '\n- **Sweep:** n/a' },
    args: OK,
    code: 1,
    stderr: 'fixed, held or not-this-class',
    check: untouched,
  },
  {
    // Iteration 4's REJECT: a vocabulary word with no hit passed.
    name: 'refuses a Sweep: value that names a class but no hit (bare "fixed")',
    fixture: { goal: GOAL, recallLog: LOG, record: RECORD + '\n- **Sweep:** fixed' },
    args: OK,
    code: 1,
    stderr: 'fixed, held or not-this-class',
    check: untouched,
  },
  {
    name: 'refuses a placeholder that happens to contain a class word ("TBD — nothing fixed yet")',
    fixture: { goal: GOAL, recallLog: LOG, record: RECORD + '\n- **Sweep:** TBD — nothing fixed yet' },
    args: OK,
    code: 1,
    stderr: 'fixed, held or not-this-class',
    check: untouched,
  },
  // ---- verdict-integrity item 2: `inconclusive` (D-vi-005, D-vi-033). Each
  // case asserts the whole state.json: an accepted call by its full history,
  // a refusal by the file's bytes before and after.
  {
    name: 'inconclusive: recorded with the previous count (0, no history yet); approach and signature not needed',
    fixture: { state: INC_STATE(0, []) },
    args: INC(0),
    code: 0,
    check: wholeState([{ n: 1, intent: 'probe C1', verdict: 'inconclusive', kind: 'criterion', criteria_passed: 0, criterion: 'C1' }], 1),
  },
  {
    name: 'inconclusive: refuses a count above the previous one (none recorded → 0) and writes nothing',
    fixture: { state: INC_STATE(0, []) },
    args: INC(1),
    code: 1,
    stderr: 'must stay 0',
    check: sameBytes(INC_STATE(0, [])),
  },
  {
    name: 'inconclusive: recorded when the count equals the last recorded one',
    fixture: { state: INC_STATE(1, [PASS2]), n: 2 },
    args: INC(2),
    code: 0,
    check: wholeState([PASS2, { n: 2, intent: 'probe C1', verdict: 'inconclusive', kind: 'criterion', criteria_passed: 2, criterion: 'C1' }], 2),
  },
  {
    name: 'inconclusive: refuses a higher count than the last recorded one',
    fixture: { state: INC_STATE(1, [PASS2]), n: 2 },
    args: INC(3),
    code: 1,
    stderr: 'must stay 2 (the last recorded count, iteration 1), got 3',
    check: sameBytes(INC_STATE(1, [PASS2])),
  },
  {
    name: 'inconclusive: refuses a lower count than the last recorded one',
    fixture: { state: INC_STATE(1, [PASS2]), n: 2 },
    args: INC(1),
    code: 1,
    stderr: 'must stay 2',
    check: sameBytes(INC_STATE(1, [PASS2])),
  },
  {
    name: 'inconclusive: the previous count is the last entry that recorded one — a legacy entry without it is stepped over',
    fixture: { state: INC_STATE(2, [PASS2, LEGACY_FAIL]), n: 3 },
    args: INC(2),
    code: 0,
    check: wholeState([PASS2, LEGACY_FAIL, { n: 3, intent: 'probe C1', verdict: 'inconclusive', kind: 'criterion', criteria_passed: 2, criterion: 'C1' }], 3),
  },
  {
    name: 'inconclusive: a legacy entry without a count does not make 0 the previous count',
    fixture: { state: INC_STATE(2, [PASS2, LEGACY_FAIL]), n: 3 },
    args: INC(0),
    code: 1,
    stderr: 'must stay 2',
    check: sameBytes(INC_STATE(2, [PASS2, LEGACY_FAIL])),
  },
  {
    name: 'inconclusive: the hold applies to inconclusive only — a fail may still record a lower count',
    fixture: { state: INC_STATE(1, [PASS2]), n: 2 },
    args: ['--verdict', 'fail', '--kind', 'criterion', '--intent', 'retry C1', '--criteria-passed', '1', '--criterion', 'C1'],
    code: 0,
    check: wholeState([PASS2, { n: 2, intent: 'retry C1', verdict: 'fail', kind: 'criterion', criteria_passed: 1, criterion: 'C1' }], 2),
  },
  {
    name: 'inconclusive: "previous" is the LAST recorded count, not the first — two counts that differ',
    fixture: { state: INC_STATE(2, [PASS1, PASS2B]), n: 3 },
    args: INC(2),
    code: 0,
    check: wholeState([PASS1, PASS2B, { n: 3, intent: 'probe C1', verdict: 'inconclusive', kind: 'criterion', criteria_passed: 2, criterion: 'C1' }], 3),
  },
  {
    name: 'inconclusive: the first recorded count is not the previous one when a later entry changed it',
    fixture: { state: INC_STATE(2, [PASS1, PASS2B]), n: 3 },
    args: INC(1),
    code: 1,
    stderr: 'must stay 2 (the last recorded count, iteration 2), got 1',
    check: sameBytes(INC_STATE(2, [PASS1, PASS2B])),
  },
  {
    name: 'inconclusive: --help names the enum with the new value last',
    args: ['--help'],
    code: 0,
    stdout: '--verdict pass|fail|escalate|inconclusive',
  },
];

// ------------------------------------------- verdict-integrity item 4: the scope a pass rests on (C3)
const BASELINE = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'done-check-baseline', 'loop-record-before-scope.mjs');
const MARKED = (extra = {}) => ({ status: 'running', run_id: 't', iteration: 0, max_iterations: 12, history: [], scope_record: 'required', ...extra });
const SCOPE_C = { C1: { 'src/usage/sdk.mjs': 'a1' }, C2: { 'README.md': 'b2' }, C3: {} };
const READ = { 'src/usage/sdk.mjs': 'a1', test: 'c3' };
const scopeJson = (over = {}) => ({ agent_id: 'av1', run_id: 't', verdict: 'APPROVE', cited: SCOPE_C, read: READ, sources: { transcript: ['test'], report: [] }, skipped: [], ...over });
const putScope = (obj, id = 'av1') => ({ loop }) => { mkdirSync(join(loop, 'scope'), { recursive: true }); writeFileSync(join(loop, 'scope', `${id}.json`), JSON.stringify(obj)); };
const PASSC = (criterion, extra = []) => ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'close', '--criteria-passed', '2', '--criterion', criterion, ...extra];
const lastEntry = ({ loop }) => JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8')).history.at(-1);
const sameEntry = (want) => (ctx) => { try { return JSON.stringify(lastEntry(ctx)) === JSON.stringify(want); } catch { return false; } };
// An id-less goal: block 1 holds a nested checkbox and no Sites; block 2 carries Sites.
const GOAL_IDLESS = [
  '# Goal', '## Success criteria (verifiable)',
  '- [ ] the writers store null for an unmeasured cost',
  '  - [ ] a nested step',
  '      Done when: `node --test` exits 0',
  '      Sites: none (one writer)',
  '- [ ] the README names the flag',
  '      Done when: `grep -c -- --flag README.md` prints 1',
  "      Sites: `grep -rn flag README.md` → 1 hit: README.md:3",
  '## Global boundaries', '',
].join('\n');
const SWEEP_README = '\n- **Sweep:** README.md:3 fixed (names the flag)';
/** Record one argument set with the baseline recorder in a twin fixture; compare state.json apart from `updated`. */
const asBaseline = (fx, args, setup) => ({ loop }) => {
  const twin = fixture(fx);
  try {
    if (setup) setup({ loop: twin.loop });
    try { execFileSync('node', [BASELINE, '--dir', twin.loop, ...args], { stdio: 'ignore' }); } catch { return false; }
    const norm = (p) => { const s = JSON.parse(readFileSync(join(p, 'state.json'), 'utf8')); delete s.updated; return JSON.stringify(s, null, 2); };
    return norm(loop) === norm(twin.loop);
  } finally { rmSync(twin.dir, { recursive: true, force: true }); }
};
CASES.push(
  {
    name: 'scope: a marked run records verifier_agent and scope per listed criterion (cited per id, read shared)',
    fixture: { state: MARKED(), goal: GOAL, record: at('C1, C2', SWEEP) },
    setup: putScope(scopeJson()),
    args: PASSC('C1,C2', ['--verifier-agent', 'av1']),
    code: 0,
    check: sameEntry({ n: 1, intent: 'close', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: 'C1,C2', verifier_agent: 'av1', scope: { C1: { cited: SCOPE_C.C1, read: READ }, C2: { cited: SCOPE_C.C2, read: READ } } }),
  },
  { name: 'scope: a marked run refuses a criterion pass without --verifier-agent, state untouched', fixture: { state: MARKED(), goal: GOAL, record: at('C1', SWEEP) }, setup: putScope(scopeJson()), args: PASSC('C1'), code: 1, stderr: '--verifier-agent', check: sameBytes(MARKED()) },
  { name: 'scope: a marked run refuses when the scope file is missing', fixture: { state: MARKED(), goal: GOAL, record: at('C1', SWEEP) }, args: PASSC('C1', ['--verifier-agent', 'av1']), code: 1, stderr: 'no scope file', check: sameBytes(MARKED()) },
  { name: 'scope: the refusal of a missing scope file says what no verifier leaving one means', fixture: { state: MARKED(), goal: GOAL, record: at('C1', SWEEP) }, args: PASSC('C1', ['--verifier-agent', 'av1']), code: 1, stderr: 'an older version of the plugin', check: sameBytes(MARKED()) },
  { name: 'scope: on Codex, where no hook writes a scope, the template\'s mark asks for none', fixture: { state: MARKED({ host: 'codex' }), goal: GOAL, record: at('C1', SWEEP) }, args: PASSC('C1'), env: { CLAUDECODE: '', CLAUDE_PLUGIN_ROOT: '' }, code: 0, check: sameEntry({ n: 1, intent: 'close', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: 'C1' }) },
  { name: 'scope: `host: codex` under Claude Code asks for the scope all the same', fixture: { state: MARKED({ host: 'codex' }), goal: GOAL, record: at('C1', SWEEP) }, args: PASSC('C1'), env: { CLAUDECODE: '1' }, code: 1, stderr: '--verifier-agent', check: sameBytes(MARKED({ host: 'codex' })) },
  { name: 'scope: `host: codex` where only the plugin\'s root tells of Claude Code asks for the scope all the same', fixture: { state: MARKED({ host: 'codex' }), goal: GOAL, record: at('C1', SWEEP) }, args: PASSC('C1'), env: { CLAUDECODE: '', CLAUDE_PLUGIN_ROOT: '/plugin' }, code: 1, stderr: '--verifier-agent', check: sameBytes(MARKED({ host: 'codex' })) },
  { name: 'scope: a scope file from another run is refused', fixture: { state: MARKED(), goal: GOAL, record: at('C1', SWEEP) }, setup: putScope(scopeJson({ run_id: 'other' })), args: PASSC('C1', ['--verifier-agent', 'av1']), code: 1, stderr: 'belongs to run', check: sameBytes(MARKED()) },
  { name: 'scope: a scope file whose verdict is not APPROVE is refused', fixture: { state: MARKED(), goal: GOAL, record: at('C1', SWEEP) }, setup: putScope(scopeJson({ verdict: 'REJECT' })), args: PASSC('C1', ['--verifier-agent', 'av1']), code: 1, stderr: 'not APPROVE', check: sameBytes(MARKED()) },
  {
    name: 'scope: a verifier already backing an earlier pass is refused',
    fixture: { state: MARKED({ iteration: 1, history: [{ n: 1, intent: 'x', verdict: 'pass', kind: 'criterion', criteria_passed: 1, criterion: 'C2', verifier_agent: 'av1', scope: { C2: { cited: {}, read: {} } } }] }), goal: GOAL, record: at('C1', SWEEP), n: 2 },
    setup: putScope(scopeJson()), args: PASSC('C1', ['--verifier-agent', 'av1']), code: 1, stderr: 'already backs iteration 1',
  },
  { name: 'scope: a listed id missing from the record line is refused', fixture: { state: MARKED(), goal: GOAL, record: at('C1', SWEEP) }, setup: putScope(scopeJson()), args: PASSC('C1,C2', ['--verifier-agent', 'av1']), code: 1, stderr: 'not named on the record', check: sameBytes(MARKED()) },
  { name: 'scope: a listed id absent from the scope file\'s cited is refused', fixture: { state: MARKED(), goal: GOAL, record: at('C1, C2', SWEEP) }, setup: putScope(scopeJson({ cited: { C1: {} } })), args: PASSC('C1,C2', ['--verifier-agent', 'av1']), code: 1, stderr: 'not in the criteria', check: sameBytes(MARKED()) },
  { name: 'scope: a marked run refuses a criterion pass with no --criterion', fixture: { state: MARKED(), record: RECORD }, setup: putScope(scopeJson()), args: ['--verdict', 'pass', '--kind', 'criterion', '--intent', 'close', '--criteria-passed', '1', '--verifier-agent', 'av1'], code: 1, stderr: 'names no --criterion', check: sameBytes(MARKED()) },
  {
    name: 'scope: a history entry with scope keeps the run marked after the marker is dropped',
    fixture: { state: { status: 'running', run_id: 't', iteration: 1, max_iterations: 12, history: [{ n: 1, intent: 'x', verdict: 'pass', kind: 'criterion', criteria_passed: 1, criterion: 'C2', verifier_agent: 'av0', scope: { C2: { cited: {}, read: {} } } }] }, goal: GOAL, record: at('C1', SWEEP), n: 2 },
    args: PASSC('C1'), code: 1, stderr: '--verifier-agent',
  },
  {
    name: 'scope: on a marked run a sentence --criterion resolves to the one cited block it names',
    fixture: { state: MARKED(), goal: GOAL, record: at('C2 the README names the flag') },
    setup: putScope(scopeJson()), args: PASSC('the README names the flag', ['--verifier-agent', 'av1']), code: 0,
    check: sameEntry({ n: 1, intent: 'close', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: 'the README names the flag', verifier_agent: 'av1', scope: { C2: { cited: SCOPE_C.C2, read: READ } } }),
  },
  {
    name: "scope: '#1,#2' on an id-less goal records both blocks; the nested checkbox does not shift #2",
    fixture: { state: MARKED(), goal: GOAL_IDLESS, record: at('#1, #2', SWEEP_README) },
    setup: putScope(scopeJson({ cited: { '#1': { test: 'c3' }, '#2': { 'README.md': 'b2' } } })), args: PASSC('#1,#2', ['--verifier-agent', 'av1']), code: 0,
    check: sameEntry({ n: 1, intent: 'close', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: '#1,#2', verifier_agent: 'av1', scope: { '#1': { cited: { test: 'c3' }, read: READ }, '#2': { cited: { 'README.md': 'b2' }, read: READ } } }),
  },
  { name: "scope: '#2' resolves to the second top-level block, whose Sites owes a Sweep line", fixture: { state: MARKED(), goal: GOAL_IDLESS, record: at('#2') }, setup: putScope(scopeJson({ cited: { '#1': {}, '#2': {} } })), args: PASSC('#2', ['--verifier-agent', 'av1']), code: 1, stderr: 'Sweep' },
  // Unmarked runs: what the baseline recorder accepts, the new one writes the same (apart from `updated`).
  { name: 'scope: unmarked pass, single id — same state as the baseline recorder', fixture: { goal: GOAL, record: at('C1', SWEEP) }, args: PASSC('C1'), code: 0, check: asBaseline({ goal: GOAL, record: at('C1', SWEEP) }, PASSC('C1')) },
  { name: 'scope: unmarked pass with --verifier-agent — the flag is ignored, same state as the baseline without it', fixture: { goal: GOAL, record: at('C1', SWEEP) }, setup: putScope(scopeJson()), args: PASSC('C1', ['--verifier-agent', 'av1']), code: 0, check: asBaseline({ goal: GOAL, record: at('C1', SWEEP) }, PASSC('C1')) },
  { name: 'scope: unmarked fail — same state as the baseline recorder', fixture: { record: RECORD }, args: ['--verdict', 'fail', '--kind', 'criterion', '--intent', 'try', '--criteria-passed', '0', '--criterion', 'C1', '--signature', 'boom'], code: 0, check: asBaseline({ record: RECORD }, ['--verdict', 'fail', '--kind', 'criterion', '--intent', 'try', '--criteria-passed', '0', '--criterion', 'C1', '--signature', 'boom']) },
  { name: 'scope: unmarked inconclusive — same state as the baseline recorder', fixture: { record: RECORD }, args: INC(0), code: 0, check: asBaseline({ record: RECORD }, INC(0)) },
  { name: 'scope: unmarked bookkeeping — same state as the baseline recorder', fixture: { record: RECORD }, args: ['--verdict', 'pass', '--kind', 'bookkeeping', '--intent', 'tidy', '--criteria-passed', '0'], code: 0, check: asBaseline({ record: RECORD }, ['--verdict', 'pass', '--kind', 'bookkeeping', '--intent', 'tidy', '--criteria-passed', '0']) },
  // Changed by verdict-integrity item 5 under user ruling D-vi-067: a marked review-fix pass naming a criterion is a re-verification and needs its scope file.
  { name: 'scope: a marked review-fix pass naming a criterion needs the verifier\'s scope file — refused without it, state unchanged (D-vi-067)', fixture: { state: MARKED(), goal: GOAL, record: at('C1', SWEEP) }, args: ['--verdict', 'pass', '--kind', 'review-fix', '--intent', 'fix', '--criteria-passed', '1', '--criterion', 'C1', '--verifier-agent', 'av1'], code: 1, stderr: join('scope', 'av1.json'), check: sameBytes(MARKED()) },
  { name: 'scope: a comma sentence is one criterion — same state as the baseline recorder', fixture: { record: at('C1, the README') }, args: PASSC('C1, the README'), code: 0, check: asBaseline({ record: at('C1, the README') }, PASSC('C1, the README')) },
  { name: 'scope: --help names --verifier-agent and the quoted #<n> form', args: ['--help'], code: 0, stdout: "'#<n>'" },
);
// A goal where other criteria cite C1 and quote C2's wording outside a header.
const GOAL_XREF = [
  '# Goal', '## Success criteria (verifiable)',
  '- [ ] C1 the writers store null',
  '      Done when: `node --test` exits 0',
  '- [ ] C2 the README names the flag',
  '      Done when: `grep -c -- --flag README.md` prints 1',
  '- [ ] C3 the recorder cites C1 and C10',
  '      Done when: C1 is recorded with its scope',
  '      Must not: the stale wording "keeps the old banner" returns',
  '- [ ] C10 another criterion',
  '      Done when: true',
  '## Global boundaries', '',
].join('\n');
const SCOPE_X = { C1: { a: '1' }, C2: { b: '2' }, C3: { c: '3' }, C10: { d: '4' } };
CASES.push(
  {
    name: 'scope: a single id on a marked run resolves to its own block although another block cites it (whole entry)',
    fixture: { state: MARKED(), goal: GOAL_XREF, record: at('C1') },
    setup: putScope(scopeJson({ cited: SCOPE_X })), args: PASSC('C1', ['--verifier-agent', 'av1']), code: 0,
    check: sameEntry({ n: 1, intent: 'close', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: 'C1', verifier_agent: 'av1', scope: { C1: { cited: SCOPE_X.C1, read: READ } } }),
  },
  { name: 'scope: a sentence found only in another block\'s Must not resolves to no block and is refused', fixture: { state: MARKED(), goal: GOAL_XREF, record: at('C3 keeps the old banner') }, setup: putScope(scopeJson({ cited: SCOPE_X })), args: PASSC('keeps the old banner', ['--verifier-agent', 'av1']), code: 1, stderr: 'matches 0 criterion block(s)', check: sameBytes(MARKED()) },
  {
    name: 'scope: a sentence matching one header resolves to that block only',
    fixture: { state: MARKED(), goal: GOAL_XREF, record: at('C3 the recorder cites C1 and C10') },
    setup: putScope(scopeJson({ cited: SCOPE_X })), args: PASSC('the recorder cites C1 and C10', ['--verifier-agent', 'av1']), code: 0,
    check: sameEntry({ n: 1, intent: 'close', verdict: 'pass', kind: 'criterion', criteria_passed: 2, criterion: 'the recorder cites C1 and C10', verifier_agent: 'av1', scope: { C3: { cited: SCOPE_X.C3, read: READ } } }),
  },
);


let failed = 0;
for (const c of CASES) {
  const { dir, loop } = fixture(c.fixture);
  if (c.setup) c.setup({ dir, loop });
  let ok = true;
  let detail = '';
  try {
    const r = run(loop, c.args, c.env);
    if (r.code !== c.code) { ok = false; detail += ` (exit ${r.code}, want ${c.code}; stderr: ${r.stderr.trim().slice(0, 160)})`; }
    if (c.stdout && !r.stdout.includes(c.stdout)) { ok = false; detail += ` (stdout missing ${JSON.stringify(c.stdout)})`; }
    if (c.stderr && !r.stderr.includes(c.stderr)) { ok = false; detail += ` (stderr missing ${JSON.stringify(c.stderr)}: ${r.stderr.trim().slice(0, 160)})`; }
    if (c.check && !c.check({ loop })) { ok = false; detail += ' (on-disk check failed)'; }
  } catch (e) {
    ok = false; detail = ` (threw: ${e.message})`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${c.name}${detail}`);
}

// ------------------------------------------- verdict-integrity item 5: `done` through the recorder (C2)
// Whole-output cases: each compares exit code, the whole stdout and stderr, the whole state.json (apart from
// `updated`) and the recall inbox, against expectations written here, not computed by the code under test.
{
  const { createHash } = await import('node:crypto');
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const G5 = ['# Goal', '## Success criteria (verifiable)', '- [ ] C1 no writer stores 0', '      Done when: `src/a.mjs` holds', '      Sites: none (one writer)', ''].join('\n');
  const A = 'export const a = 1;\n';
  const dirSha = (files) => sha(Object.keys(files).sort().map((f) => `${f}\0${sha(files[f])}\n`).join(''));
  const SC = (a = A) => ({ C1: { cited: { 'src/a.mjs': sha(a) }, read: { src: dirSha({ 'a.mjs': a }) } } });
  const P1 = (scope = SC()) => ({ n: 1, intent: 'close', verdict: 'pass', kind: 'criterion', criteria_passed: 1, criterion: 'C1', verifier_agent: 'av1', scope });
  const ST = (status, history = [P1()]) => ({ status, run_id: 't', iteration: history.length, max_iterations: 12, scope_record: 'required', history, record_contract_since: 1 });
  const REC2 = at('C1', SWEEP).replace('# Iteration 0001', '# Iteration 0002');
  const REMEDY = 'Re-verify: spawn a fresh loop-verifier on the stale criteria and record its pass with --kind review-fix --criterion <ids> --verifier-agent <id>.';
  const STALE_ERR = 'loop-record: refused, nothing written.\n  - C1: src — changed since the pass at iteration 1\n  - C1: src/a.mjs — changed since the pass at iteration 1\n' + REMEDY + '\n';
  const RF2 = ['--verdict', 'pass', '--kind', 'review-fix', '--intent', 're-verify C1', '--criteria-passed', '1', '--criterion', 'C1', '--verifier-agent', 'av2'];
  const FAIL2 = ['--verdict', 'fail', '--kind', 'criterion', '--intent', 'retry C1', '--criteria-passed', '0', '--criterion', 'C1', '--signature', 'boom'];
  const INC2 = ['--verdict', 'inconclusive', '--kind', 'criterion', '--intent', 'probe C1', '--criteria-passed', '1', '--criterion', 'C1'];
  const RFX = ['--verdict', 'pass', '--kind', 'review-fix', '--intent', 'fix', '--criteria-passed', '1'];
  const STALE_OUT = (line) => line + 'status done → running: \n  - C1: src — changed since the pass at iteration 1\n  - C1: src/a.mjs — changed since the pass at iteration 1\n';
  const norm = (s) => { const o = JSON.parse(s); delete o.updated; return o; };
  const I5 = [
    { name: 'done: --status done alone on a fresh marked run writes only status and updated; no entry; inbox untouched',
      state: ST('running'), args: ['--status', 'done'], code: 0, stdout: 'recorded status done\n', stderr: '', want: ST('done') },
    { name: 'done: --status done alone on a stale marked run is refused, naming file and criterion, nothing written',
      state: ST('running'), edit: 'x', args: ['--status', 'done'], code: 1, stdout: '', stderr: STALE_ERR, want: 'same' },
    { name: 'done: --status done with a verdict on a stale marked run is refused, nothing written',
      state: ST('running'), edit: 'x', n: 2, record: REC2, args: [...RFX, '--status', 'done'], code: 1, stdout: '', stderr: STALE_ERR, want: 'same' },
    { name: 'done: a fail recorded on a stale done state is written and drops the status to running',
      state: ST('done'), edit: 'x', n: 2, record: REC2, args: FAIL2, code: 0, stderr: '',
      stdout: 'recorded iteration 2 — fail (criterion), criteria_passed 0, criterion C1; .recall-log emptied\nstatus done → running: \n  - C1: latest verdict fail (iteration 2)\n',
      want: { ...ST('running', [P1(), { n: 2, intent: 'retry C1', verdict: 'fail', kind: 'criterion', criteria_passed: 0, criterion: 'C1', error_signature: 'boom' }]) } },
    { name: 'done: a criterion inconclusive recorded on a stale done state drops it to running',
      state: ST('done'), edit: 'x', n: 2, record: REC2, args: INC2, code: 0, stderr: '',
      stdout: 'recorded iteration 2 — inconclusive (criterion), criteria_passed 1, criterion C1; .recall-log emptied\nstatus done → running: \n  - C1: latest verdict inconclusive (iteration 2)\n',
      want: ST('running', [P1(), { n: 2, intent: 'probe C1', verdict: 'inconclusive', kind: 'criterion', criteria_passed: 1, criterion: 'C1' }]) },
    { name: 'done: a review-fix pass naming no criterion recorded on a stale done state drops it to running',
      state: ST('done'), edit: 'x', n: 2, record: REC2, args: RFX, code: 0, stderr: '',
      stdout: STALE_OUT('recorded iteration 2 — pass (review-fix), criteria_passed 1; .recall-log emptied\n'),
      want: ST('running', [P1(), { n: 2, intent: 'fix', verdict: 'pass', kind: 'review-fix', criteria_passed: 1 }]) },
    { name: 'done: a re-verifying review-fix pass on a stale done state copies the new scope and keeps done',
      state: ST('done'), edit: 'x', n: 2, record: REC2, scope2: true, args: RF2, code: 0, stderr: '',
      stdout: 'recorded iteration 2 — pass (review-fix), criteria_passed 1, criterion C1; .recall-log emptied\n',
      want: ST('done', [P1(), { n: 2, intent: 're-verify C1', verdict: 'pass', kind: 'review-fix', criteria_passed: 1, criterion: 'C1', verifier_agent: 'av2', scope: SC('x') }]) },
    { name: 'done: after the re-verification, --status done alone is accepted',
      state: ST('running', [P1(), { n: 2, intent: 're-verify C1', verdict: 'pass', kind: 'review-fix', criteria_passed: 1, criterion: 'C1', verifier_agent: 'av2', scope: SC('x') }]), edit: 'x',
      args: ['--status', 'done'], code: 0, stdout: 'recorded status done\n', stderr: '',
      want: ST('done', [P1(), { n: 2, intent: 're-verify C1', verdict: 'pass', kind: 'review-fix', criteria_passed: 1, criterion: 'C1', verifier_agent: 'av2', scope: SC('x') }]) },
    { name: 'done: an unmarked state takes --status done alone (no file is read)',
      state: { status: 'running', run_id: 't', iteration: 0, max_iterations: 12, history: [] }, noFiles: true, args: ['--status', 'done'], code: 0, stdout: 'recorded status done\n', stderr: '',
      want: { status: 'done', run_id: 't', iteration: 0, max_iterations: 12, history: [] } },
    { name: 'done: --status stopped-user alone has no status-only form — refused as before (no --verdict), nothing written',
      state: ST('running'), edit: 'x', args: ['--status', 'stopped-user'], code: 1, stdout: '', want: 'same',
      stderr: 'loop-record: refused, nothing written.\n  - --verdict must be one of pass|fail|escalate|inconclusive, got null. A verifier that APPROVED some criteria and REJECTED others is a `fail` — the rejected criterion is what the next iteration owes. Put the detail on the record\'s Verdict: line.\n  - --kind must be one of criterion|review-fix|bookkeeping, got null.\n  - --criteria-passed must be a non-negative integer (the count of verifier-APPROVED criteria after this iteration). Without it the plateau counter is blind and a bookkeeping pass silently resets the failure streak.\n  - --intent is required — one sentence naming what this iteration set out to do.\n' },
  ];
  // A review fix nobody has reviewed: `done` waits for the gate to be recorded again, in every form of the record.
  const FIX = (n = 2) => ({ n, intent: 'fix', verdict: 'pass', kind: 'review-fix', criteria_passed: 1 });
  const UN = (status, gate, history) => ({ status, run_id: 't', iteration: history.length, max_iterations: 12, scope_record: 'required', history, record_contract_since: 1, ...(gate && { review_gate: gate }) });
  const C = P1();
  const OLD = { recorded: 'x', summary: 's' };
  const AT = (iteration) => ({ ...OLD, iteration });
  const DIMS = (...at) => ({ ...OLD, dimensions: Object.fromEntries(at.map((iteration, i) => [['correctness', 'security'][i], { result: 'r', confirmed: 0, iteration, files: {}, skipped: [] }])) });
  const NEXT = 'have the fix reviewed and record the gate again with --review-gate';
  const BEHIND = (n, at, next = 'run again what `loop-record.mjs --review-rerun` lists and record it with --review-gate') => `  - *: the review fix of iteration ${n} passed after the review gate was last recorded (iteration ${at}): ${next}, then write done\n`;
  const DONE = { args: ['--status', 'done'], stderr: '' };
  const yes = (name, state) => ({ name: `gate behind: ${name}`, state, ...DONE, code: 0, stdout: 'recorded status done\n', want: { ...state, status: 'done' } });
  const no = (name, state, n, at, next) => ({ name: `gate behind: ${name}`, state, ...DONE, code: 1, stdout: '', stderr: 'loop-record: refused, nothing written.\n' + BEHIND(n, at, next), want: 'same' });
  I5.push(
    no('a fix after a gate of one summary', UN('running', AT(1), [C, FIX()]), 2, 1, NEXT),
    no('a fix after a gate with dimensions', UN('running', DIMS(1, 1), [C, FIX()]), 2, 1),
    no('two fixes, the gate between them', UN('running', DIMS(1, 2), [C, FIX(), FIX(3)]), 3, 2),
    no('a re-verification, which history cannot tell from a fix', UN('running', AT(1), [C, { ...FIX(), criterion: 'C1', scope: SC() }]), 2, 1, NEXT),
    { name: 'gate behind: a changed file beside it keeps the way to verify again', state: UN('running', AT(1), [C, FIX()]), edit: 'changed\n', ...DONE, code: 1, stdout: '', stderr: STALE_ERR.replace(REMEDY, BEHIND(2, 1, NEXT).trimEnd() + '\n' + REMEDY), want: 'same' },
    yes('the gate recorded again after the fix', UN('running', AT(2), [C, FIX()])),
    yes('one dimension of the gate recorded again after the fix', UN('running', DIMS(2, 1), [C, FIX()])),
    yes('a run that is not marked, as on 1.4.1', (({ scope_record, ...s }) => ({ ...s, history: s.history.map(({ scope, ...h }) => h) }))(UN('running', AT(1), [C, FIX()]))),
    yes('no gate on record, as on 1.4.1', UN('running', null, [C, FIX()])),
    yes('a gate of 1.4.1, which does not say when', UN('running', OLD, [C, FIX()])),
    yes('a fix that was rejected', UN('running', AT(1), [C, { ...FIX(), verdict: 'fail' }])),
    yes('a criterion pass after the gate', UN('running', AT(1), [C, { ...C, n: 2 }])),
    { name: 'gate behind: a fix recorded together with --status done is refused whole', state: UN('running', AT(1), [C]), n: 2, record: REC2, args: [...RFX, '--status', 'done'], code: 1, stdout: '',
      stderr: 'loop-record: refused, nothing written.\n' + BEHIND(2, 1, NEXT), want: 'same' },
    { name: 'gate behind: a fix recorded on a done state drops it to running', state: UN('done', AT(1), [C]), n: 2, record: REC2, args: RFX, code: 0, stderr: '',
      stdout: 'recorded iteration 2 — pass (review-fix), criteria_passed 1; .recall-log emptied\nstatus done → running: \n' + BEHIND(2, 1, NEXT), want: UN('running', AT(1), [C, FIX()]) },
  );
  for (const c of I5) {
    const { dir, loop } = fixture({ state: c.state, goal: G5, record: c.record ?? RECORD, n: c.n ?? 1, recallLog: '' });
    let ok = true; let detail = '';
    try {
      if (!c.noFiles) { mkdirSync(join(dir, 'src'), { recursive: true }); writeFileSync(join(dir, 'src', 'a.mjs'), c.edit ?? A); }
      if (c.scope2) { mkdirSync(join(loop, 'scope'), { recursive: true }); writeFileSync(join(loop, 'scope', 'av2.json'), JSON.stringify({ agent_id: 'av2', run_id: 't', verdict: 'APPROVE', cited: { C1: SC('x').C1.cited }, read: SC('x').C1.read, sources: { transcript: [], report: [] }, skipped: [] })); }
      writeFileSync(join(loop, '.recall-log'), c.args.includes('--verdict') ? '' : 'keep\n');
      const before = readFileSync(join(loop, 'state.json'), 'utf8');
      const r = run(loop, c.args);
      if (r.code !== c.code) { ok = false; detail += ` (exit ${r.code}, want ${c.code})`; }
      if (r.stdout !== c.stdout) { ok = false; detail += ` (stdout ${JSON.stringify(r.stdout)})`; }
      if (r.stderr !== c.stderr) { ok = false; detail += ` (stderr ${JSON.stringify(r.stderr)})`; }
      const after = readFileSync(join(loop, 'state.json'), 'utf8');
      if (c.want === 'same') { if (after !== before) { ok = false; detail += ' (state.json changed)'; } }
      else if (JSON.stringify(norm(after)) !== JSON.stringify(c.want)) { ok = false; detail += ` (state ${JSON.stringify(norm(after)).slice(0, 300)})`; }
      const inbox = readFileSync(join(loop, '.recall-log'), 'utf8');
      const wantInbox = c.args.includes('--verdict') && c.code === 0 ? '' : (c.args.includes('--verdict') ? '' : 'keep\n');
      if (inbox !== wantInbox) { ok = false; detail += ` (recall-log ${JSON.stringify(inbox)})`; }
    } catch (e) { ok = false; detail = ` (threw: ${e.message})`; }
    finally { rmSync(dir, { recursive: true, force: true }); }
    if (!ok) failed++;
    CASES.push({ name: c.name });
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${c.name}${detail}`);
  }
  // Unmarked compat: a pass recorded on an unmarked done state stays done, as the baseline recorder writes it.
  {
    const st = { status: 'done', run_id: 't', iteration: 0, max_iterations: 12, history: [] };
    const { dir, loop } = fixture({ state: st, goal: GOAL, record: at('C1', SWEEP) });
    let ok = false;
    try { const r = run(loop, PASSC('C1')); ok = r.code === 0 && asBaseline({ state: st, goal: GOAL, record: at('C1', SWEEP) }, PASSC('C1'))({ loop }) && JSON.parse(readFileSync(join(loop, 'state.json'), 'utf8')).status === 'done'; }
    finally { rmSync(dir, { recursive: true, force: true }); }
    if (!ok) failed++;
    CASES.push({ name: 'done: unmarked done state + pass — stays done, same state as the baseline recorder' });
    console.log(`${ok ? 'ok  ' : 'FAIL'}  done: unmarked done state + pass — stays done, same state as the baseline recorder`);
  }
  {
    const r = run(join(tmpdir(), 'none-such'), ['--help']);
    const ok = r.code === 0 && r.stdout.includes('--status done given alone (no --verdict)') && r.stdout.includes('review-fix pass\n                                   naming --criterion (a re-verification)');
    if (!ok) failed++;
    CASES.push({ name: 'done: --help documents the status-only form and the review-fix scope' });
    console.log(`${ok ? 'ok  ' : 'FAIL'}  done: --help documents the status-only form and the review-fix scope`);
  }
}

// verdict-integrity row 7 — the record contract and `done`: history from before `record_contract_since` is read as
// 1.4.1 read it, and the entry being recorded is under the contract, although its mark is stamped with it. Each case
// compares exit code, both streams, the whole state.json (minus `updated`) and the inbox with values written here.
{
  const G7 = ['# Goal', '## Success criteria (verifiable)', '- [ ] C1 no writer stores 0', '      Done when: a holds', '- [ ] C2 every reader coerces', '      Done when: b holds', ''].join('\n');
  const REC2 = RECORD.replace('# Iteration 0001', '# Iteration 0002');
  const PRE = { n: 1, verdict: 'inconclusive', kind: 'criterion', criterion: 'C2', criteria_passed: 0 };
  const base = (status, history, extra = {}) => ({ status, run_id: 't', iteration: history.length, max_iterations: 12, history, ...extra });
  const P = (n) => ({ n, intent: 'x', verdict: 'pass', kind: 'criterion', criteria_passed: 1, criterion: 'C1' });
  const I = (n, count) => ({ n, intent: 'x', verdict: 'inconclusive', kind: 'criterion', criteria_passed: count, criterion: 'C1' });
  const args = (verdict, count, ...rest) => ['--verdict', verdict, '--kind', 'criterion', '--criterion', 'C1', '--criteria-passed', String(count), '--intent', 'x', ...rest];
  const REFUSED = (n) => `loop-record: refused, nothing written.\n  - C1: latest verdict inconclusive (iteration ${n})\nRe-verify: spawn a fresh loop-verifier on the stale criteria and record its pass with --kind review-fix --criterion <ids> --verifier-agent <id>.\n`;
  const said = (n, verdict, count) => `recorded iteration ${n} — ${verdict} (criterion), criteria_passed ${count}, criterion C1; .recall-log emptied\n`;
  for (const c of [
    { name: 'contract: a pre-contract inconclusive on C2 does not refuse a pass on C1 written with --status done', state: base('running', [PRE]), n: 2, record: REC2,
      args: args('pass', 1, '--status', 'done'), code: 0, stdout: said(2, 'pass', 1), stderr: '', want: base('done', [PRE, P(2)], { record_contract_since: 2 }) },
    { name: 'contract: --status done alone on a state no recorder touched ignores its inconclusive', state: base('running', [PRE]), n: 1, record: RECORD,
      args: ['--status', 'done'], code: 0, stdout: 'recorded status done\n', stderr: '', want: base('done', [PRE]) },
    { name: 'contract: an inconclusive recorded with --status done as the first record of a fresh state is refused, nothing written', state: base('running', []), n: 1, record: RECORD,
      args: args('inconclusive', 0, '--status', 'done'), code: 1, stdout: '', stderr: REFUSED(1), want: null },
    { name: 'contract: the same on a state whose mark is not a number is refused, nothing written', state: base('running', [], { record_contract_since: 'soon' }), n: 1, record: RECORD,
      args: args('inconclusive', 0, '--status', 'done'), code: 1, stdout: '', stderr: REFUSED(1), want: null },
    { name: 'contract: the same after a pass the recorder never stamped is refused, nothing written', state: base('running', [P(1)]), n: 2, record: REC2,
      args: args('inconclusive', 1, '--status', 'done'), code: 1, stdout: '', stderr: REFUSED(2), want: null },
    { name: 'contract: an inconclusive recorded on an unstamped done state drops it to running', state: base('done', [P(1)]), n: 2, record: REC2,
      args: args('inconclusive', 1), code: 0, stderr: '', stdout: said(2, 'inconclusive', 1) + 'status done → running: \n  - C1: latest verdict inconclusive (iteration 2)\n', want: base('running', [P(1), I(2, 1)], { record_contract_since: 2 }) },
    { name: 'contract: a pass on C1 with --status done does not clear an inconclusive on C2 under an earlier mark; nothing written', state: base('running', [PRE], { record_contract_since: 1 }), n: 2, record: REC2,
      args: args('pass', 1, '--status', 'done'), code: 1, stdout: '', stderr: REFUSED(1).replace('C1:', 'C2:'), want: null },
    { name: 'contract: a stamped mark is kept, and an inconclusive under it still refuses', state: base('running', [I(1, 0)], { record_contract_since: 1 }), n: 1, record: RECORD,
      args: ['--status', 'done'], code: 1, stdout: '', stderr: REFUSED(1), want: null },
  ]) {
    const { dir, loop } = fixture({ state: c.state, goal: G7, record: c.record, n: c.n, recallLog: 'keep\tL-315\t1\tpointer\n' });
    const got = {};
    try {
      const before = readFileSync(join(loop, 'state.json'), 'utf8');
      Object.assign(got, run(loop, c.args));
      const after = readFileSync(join(loop, 'state.json'), 'utf8');
      if (c.want === null) got.state = after === before ? null : after;
      else { const o = JSON.parse(after); got.updated = typeof o.updated; delete o.updated; got.state = JSON.stringify(o); }
      got.inbox = readFileSync(join(loop, '.recall-log'), 'utf8');
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const want = { code: c.code, stdout: c.stdout, stderr: c.stderr, ...(c.want === null ? {} : { updated: 'string' }), state: c.want === null ? null : JSON.stringify(c.want), inbox: c.code === 0 && c.args.includes('--verdict') ? '' : 'keep\tL-315\t1\tpointer\n' };
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failed++;
    CASES.push({ name: c.name });
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${c.name}${ok ? '' : `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`}`);
  }
}

// verdict-integrity row 6 — the review gate per dimension: what a re-run set is made of, and which record carries a
// result. Each case is one staged project driven step by step through the real CLI; after every call the exit code,
// both streams and the whole state.json (timestamps as their type) are compared with values written here.
{
  const H = (s) => createHash('sha256').update(s).digest('hex');
  const A = 'export const a = 1;\n', B = 'export const b = 1;\n', U = 'export const u = 1;\n';
  const tree = (o) => H(Object.keys(o).sort().map((k) => `${k}\0${H(o[k])}\n`).join(''));
  const COR = { dimension: 'correctness', result: 'clean', confirmed: 0, files: ['src/a.mjs', 'src/b.mjs'] };
  const SEC = { dimension: 'security', result: '1 major confirmed', confirmed: 1, files: ['src/a.mjs:7'] };
  const SIM = { dimension: 'simplification', result: '1 minor', confirmed: 0, files: ['src/ui', 'src/b.mjs'] };
  const D = (result, confirmed, iteration, files, more = {}) => ({ result, confirmed, iteration, files, skipped: [], ...more });
  const cor = (n, a = A, b = B) => D('clean', 0, n, { 'src/a.mjs': H(a), 'src/b.mjs': H(b) });
  const sec = (n, a = A) => D('1 major confirmed', 1, n, { 'src/a.mjs': H(a) });
  const sim = (n, b = B, ui = { 'u.mjs': U }) => D('1 minor', 0, n, { 'src/b.mjs': H(b), 'src/ui': tree(ui) });
  const FIRST = [SEC, SIM, COR];
  const G1 = { correctness: cor(1), security: sec(1), simplification: sim(1) };
  const write = (path, text) => ({ write: [path, text] });
  const entry = (kind, verdict) => ({ entry: { kind, verdict } });
  const FIX = entry('review-fix', 'pass');
  const gate = (summary, dims, want, ...flags) => ({ dims, args: ['--review-gate', summary, '--dimensions', '<dims>', ...flags], ...want });
  const alone = (summary, want, ...flags) => ({ args: ['--review-gate', summary, ...flags], ...want });
  const rerun = (want) => ({ args: ['--review-rerun'], ...want });
  const epic = (summary) => ({ args: ['--epic-gate', summary], code: 0, out: [`recorded epic_gate — ${summary}`], epic: { recorded: 'string', summary } });
  const wrote = (summary, dimensions, ...notes) => ({ code: 0, out: [`recorded review_gate — ${summary}`, ...notes], gate: { recorded: 'string', summary, ...(dimensions ? { dimensions } : { iteration: 1 }) } });
  const said = (...out) => ({ code: 0, out });
  const refused = (...lines) => ({ code: 1, err: ['loop-record: refused, nothing written.', ...lines.map((l) => `  - ${l}`)] });
  const due = (name, why) => `${name} is due for a re-run (${why}) — its recorded result cannot be carried.`;
  const NONE = { code: 1, err: ['loop-record: the recorded review gate holds no dimensions, so no result can be carried — re-run every dimension.'] };

  const RUNS = [
    ['a fix re-runs the dimension that raised the finding plus correctness; the third result is carried byte for byte', [
      gate('one', FIRST, wrote('one', G1)),
      rerun(said('re-run: none', 'carried:', '- correctness — clean (iteration 1)', '- security — 1 major confirmed (iteration 1)', '- simplification — 1 minor (iteration 1)', 'waiting for a review fix: security')),
      write('src/a.mjs', 'fixed\n'), FIX,
      rerun(said('re-run:', '- correctness — always, after a fix; src/a.mjs changed', '- security — raised a confirmed finding; src/a.mjs changed', 'carried:', '- simplification — 1 minor (iteration 1)')),
      gate('two', [COR, { ...SEC, result: 'clean', confirmed: 0 }], wrote('two', { correctness: cor(2, 'fixed\n'), security: D('clean', 0, 2, { 'src/a.mjs': H('fixed\n') }), simplification: sim(1) }, 'carried: simplification')),
      rerun(said('re-run: none', 'carried:', '- correctness — clean (iteration 2)', '- security — clean (iteration 2)', '- simplification — 1 minor (iteration 1)')),
      alone('final', wrote('final', { correctness: cor(2, 'fixed\n'), security: D('clean', 0, 2, { 'src/a.mjs': H('fixed\n') }), simplification: sim(1) })),
    ]],
    ['a third dimension is due when a file it examined changed, a new file in an examined directory included', [
      gate('one', FIRST, wrote('one', G1)),
      write('src/ui/new.mjs', 'new\n'), FIX,
      rerun(said('re-run:', '- correctness — always, after a fix', '- security — raised a confirmed finding', '- simplification — src/ui changed', 'carried: none')),
      gate('two', [COR, SEC], refused(due('simplification', 'src/ui changed'))),
      alone('two', refused(due('correctness', 'always, after a fix'), due('security', 'raised a confirmed finding'), due('simplification', 'src/ui changed'))),
    ]],
    ['a changed or missing file is due without a passing fix; a rejected fix and a later criterion pass are no fix', [
      gate('one', FIRST, wrote('one', G1)),
      entry('review-fix', 'fail'), entry('criterion', 'pass'), write('src/b.mjs', 'half\n'),
      rerun(said('re-run:', '- correctness — src/b.mjs changed', '- simplification — src/b.mjs changed', 'carried:', '- security — 1 major confirmed (iteration 1)', 'waiting for a review fix: security')),
      write('src/b.mjs', null),
      rerun(said('re-run:', '- correctness — src/b.mjs missing', '- simplification — src/b.mjs missing', 'carried:', '- security — 1 major confirmed (iteration 1)', 'waiting for a review fix: security')),
    ]],
    ...(process.platform === 'win32' ? [] : [['an examined file that became something else is due, and a re-run that does not read it is refused', [
      gate('one', FIRST, wrote('one', G1)),
      { fifo: 'src/a.mjs' },
      rerun(said('re-run:', '- correctness — src/a.mjs cannot be fingerprinted: unresolved', '- security — src/a.mjs cannot be fingerprinted: unresolved', 'carried:', '- simplification — 1 minor (iteration 1)')),
      gate('two', [{ ...COR, files: ['src/b.mjs'] }], refused('correctness: src/a.mjs changed since this dimension examined it and is not in `files` — the re-run has to read it.')),
    ]]]),
    ['every reason, every waiting and every carried dimension is named, on one line each', [
      gate('one', [{ ...COR, confirmed: 2 }, SEC, SIM], wrote('one', { ...G1, correctness: { ...cor(1), confirmed: 2 } })),
      rerun(said('re-run: none', 'carried:', '- correctness — clean (iteration 1)', '- security — 1 major confirmed (iteration 1)', '- simplification — 1 minor (iteration 1)', 'waiting for a review fix: correctness, security')),
      gate('two', [COR], wrote('two', G1, 'carried: security, simplification')),
      write('src/a.mjs', 'fixed\n'), write('src/b.mjs', 'fixed\n'), FIX,
      alone('final', refused(due('correctness', 'always, after a fix; src/a.mjs changed; src/b.mjs changed'), due('security', 'raised a confirmed finding; src/a.mjs changed'), due('simplification', 'src/b.mjs changed'))),
    ]],
    ['a second fix makes its dimensions due again on every record', [
      gate('one', [COR, SEC], wrote('one', { correctness: cor(1), security: sec(1) })), FIX,
      gate('two', [COR, SEC], wrote('two', { correctness: cor(2), security: sec(2) })), FIX,
      alone('final', refused(due('correctness', 'always, after a fix'), due('security', 'raised a confirmed finding'))),
      gate('three', [COR], refused(due('security', 'raised a confirmed finding'))),
    ]],
    ['a dimension first recorded after a fix, a rejected one included, is late until it is recorded again', [
      entry('review-fix', 'fail'),
      gate('late', [COR], wrote('late', { correctness: { ...cor(2), late: true } }, 'recorded after a review fix, due until recorded again: correctness')),
      rerun(said('re-run:', '- correctness — recorded after a review fix', 'carried: none')),
      alone('final', refused(due('correctness', 'recorded after a review fix'))),
      gate('again', [COR], wrote('again', { correctness: cor(2) })),
      gate('more', [SIM, SEC], wrote('more', { correctness: cor(2), security: { ...sec(2), late: true }, simplification: { ...sim(2), late: true } }, 'carried: correctness', 'recorded after a review fix, due until recorded again: security, simplification')),
    ]],
    ['a dimension recorded again keeps the paths it no longer lists, refuses a changed one, drops a deleted one', [
      gate('one', [COR], wrote('one', { correctness: cor(1) })),
      gate('two', [{ ...COR, files: ['src/a.mjs'] }], wrote('two', { correctness: cor(1) })),
      write('src/b.mjs', 'changed\n'),
      gate('three', [{ ...COR, files: ['src/a.mjs'] }], refused('correctness: src/b.mjs changed since this dimension examined it and is not in `files` — the re-run has to read it.')),
      write('src/b.mjs', null),
      gate('three', [{ ...COR, files: ['src/a.mjs'] }], wrote('three', { correctness: D('clean', 0, 1, { 'src/a.mjs': H(A) }) })),
    ]],
    ['run records and files outside the project are kept apart, listed twice included; globs and absolute paths resolve', [
      gate('one', [{ ...COR, files: ['src/*.mjs', '.loop/goal.md', '.loop/goal.md:12', '/etc/hosts', '<root>/src/ui/u.mjs'] }], wrote('one', { correctness: { ...cor(1), files: { 'src/a.mjs': H(A), 'src/b.mjs': H(B), 'src/ui/u.mjs': H(U) }, skipped: [{ token: '.loop/goal.md', reason: 'excluded' }, { token: '/etc/hosts', reason: 'outside root' }] } })),
    ]],
    ['a file is taken with the lines a reviewer names in it, however they are written', [
      gate('one', [{ ...COR, files: ['src/a.mjs:2-4', 'src/b.mjs#L1', 'src/ui/u.mjs:7', '.loop/goal.md', '.loop/goal.md:3-9', '.loop/goal.md#L3-L9', '/etc/hosts:3-4'] }], wrote('one', { correctness: { ...cor(1), files: { 'src/a.mjs': H(A), 'src/b.mjs': H(B), 'src/ui/u.mjs': H(U) }, skipped: [{ token: '.loop/goal.md', reason: 'excluded' }, { token: '/etc/hosts', reason: 'outside root' }] } })),
    ]],
    ['every dimension of the table is accepted and stored in its order', [
      gate('all', ['simplification', 'test-adequacy', 'security', 'spec-fidelity', 'correctness'].map((dimension) => ({ dimension, result: 'clean', confirmed: 0, files: ['src/a.mjs'] })),
        wrote('all', Object.fromEntries(['correctness', 'spec-fidelity', 'security', 'test-adequacy', 'simplification'].map((k) => [k, D('clean', 0, 1, { 'src/a.mjs': H(A) })])))),
    ]],
    ['a dimension is known by the name the skill\'s table gives it', [
      gate('all', ['Spec fidelity', 'TEST_ADEQUACY', ' Correctness '].map((dimension) => ({ dimension, result: 'clean', confirmed: 0, files: ['src/a.mjs'] })),
        wrote('all', Object.fromEntries(['correctness', 'spec-fidelity', 'test-adequacy'].map((k) => [k, D('clean', 0, 1, { 'src/a.mjs': H(A) })])))),
      gate('x', [{ ...COR, dimension: 'speck fidelity' }], refused('"speck-fidelity" is not a dimension — one of correctness, spec-fidelity, security, test-adequacy, simplification.')),
    ]],
    ['a dry run runs every check and writes nothing', [
      gate('dry', FIRST, said('loop-record: would record review_gate — dry'), '--dry-run'),
      gate('dry', [SEC], refused('correctness is missing — it runs in every gate.'), '--dry-run'),
      gate('one', FIRST, wrote('one', G1)), FIX,
      alone('dry', refused(due('correctness', 'always, after a fix'), due('security', 'raised a confirmed finding')), '--dry-run'),
    ]],
    ['a gate with a summary alone holds no dimension to carry', [
      rerun(NONE), alone('plain', wrote('plain')), rerun(NONE),
      gate('one', FIRST, wrote('one', G1)),
    ]],
    ['a list that cannot be compared later is refused with every problem named, nothing written', [
      gate('x', 'not json', refused('--dimensions <dims> is not a JSON array of dimensions.')),
      gate('x', '{}', refused('--dimensions <dims> is not a JSON array of dimensions.')),
      gate('x', '[]', refused('--dimensions <dims> is not a JSON array of dimensions.')),
      gate('x', [null, { ...COR, dimension: 'style' }], refused('undefined is not a dimension — one of correctness, spec-fidelity, security, test-adequacy, simplification.', '"style" is not a dimension — one of correctness, spec-fidelity, security, test-adequacy, simplification.')),
      gate('x', [COR, COR], refused('correctness is listed twice.')),
      ...['', '  ', 'two\nlines', 'two\rlines', 7].map((result) => gate('x', [{ ...COR, result }], refused('correctness: `result` must be one non-empty line.'))),
      ...[-1, 1.5, '1', null].map((confirmed) => gate('x', [{ ...COR, confirmed }], refused('correctness: `confirmed` must be the count of confirmed blocker and major findings, 0 or more.'))),
      ...[[], undefined, 'src/a.mjs'].map((files) => gate('x', [{ ...COR, files }], refused('correctness: `files` must list the files the reviewer examined.'))),
      gate('x', [{ ...COR, files: ['src/a.mjs', 'src/typo.mjs', 'Makefil', '.'] }], refused(...[['src/typo.mjs', 'unresolved'], ['Makefil', 'unresolved'], ['.', 'root']].map(([f, why]) => `correctness: ${f} cannot be fingerprinted (${why}) — name a file or directory that exists under the project root.`))),
      gate('x', [{ ...COR, files: ['src/typo.mjs'] }], refused('correctness: src/typo.mjs cannot be fingerprinted (unresolved) — name a file or directory that exists under the project root.')),
      gate('x', [{ ...COR, files: ['.loop/goal.md', '/etc/hosts'] }], refused('correctness: `files` names nothing under the project root that can be compared later.')),
      { args: ['--review-gate', 'x', '--dimensions', '/nonexistent/dims.json'], ...refused('--dimensions /nonexistent/dims.json cannot be read.') },
      { args: ['--dimensions', '/nonexistent/dims.json'], ...refused('--dimensions goes with --review-gate "<summary>".') },
      { args: ['--epic-gate', 'x', '--dimensions', '/nonexistent/dims.json'], ...refused('--dimensions goes with --review-gate "<summary>".') },
    ]],
    ['the epic gate is not held by a due dimension and leaves the review gate alone', [
      gate('one', FIRST, wrote('one', G1)), FIX,
      epic('e'),
    ]],
  ];

  // Every starting store × every ordered pair of the three gate writes, the whole file compared after each write.
  // `held` is what the store carries in review_gate.dimensions; a write that replaces nothing must leave it as it is.
  const CLEAN = { correctness: cor(1) }, LATE = { correctness: { ...cor(2), late: true } };
  const STORES = [
    ['no gate', [], undefined],
    ['a summary', [alone('s0', wrote('s0'))], undefined],
    ['dimensions', [gate('d0', [COR], wrote('d0', CLEAN))], CLEAN],
    ['a late dimension', [entry('review-fix', 'fail'), gate('l0', [COR], wrote('l0', LATE, 'recorded after a review fix, due until recorded again: correctness'))], LATE],
  ];
  const WRITES = {
    dimensions: (s, held, n) => { const d = { correctness: cor(n) }; return [gate(s, [COR], wrote(s, d)), d]; },
    summary: (s, held) => [alone(s, held?.correctness.late ? refused(due('correctness', 'recorded after a review fix')) : wrote(s, held)), held],
    'epic gate': (s, held) => [epic(s), held],
  };
  for (const [store, before, dims] of STORES) for (const withEpic of [false, true]) for (const one of Object.keys(WRITES)) for (const two of Object.keys(WRITES)) {
    const n = store === 'a late dimension' ? 2 : 1;
    const [first, held] = WRITES[one]('first', dims, n);
    const [second] = WRITES[two]('second', held, n);
    RUNS.push([`${one}, then ${two}, over ${store}${withEpic ? ' and an epic gate' : ''}`, [...before, ...(withEpic ? [epic('e0')] : []), first, second]]);
  }

  // Each case has its own project, so they run eight at a time; the lines are printed in order.
  const cli = (loop, args) => new Promise((done) => execFile('node', [SCRIPT, '--dir', loop, ...args], { encoding: 'utf8' }, (e, stdout, stderr) => done({ code: e ? e.code ?? 1 : 0, stdout, stderr })));
  const drive = async ([title, steps]) => {
    const name = `gate: ${title}`;
    const { dir, loop } = fixture({ goal: GOAL, state: { status: 'running', run_id: 't', iteration: 1, max_iterations: 12, history: [{ n: 1, intent: 'x', verdict: 'pass', kind: 'criterion', criteria_passed: 1 }] } });
    const put = (path, text) => { const p = join(dir, path); mkdirSync(dirname(p), { recursive: true }); if (text === null) rmSync(p); else writeFileSync(p, text); };
    const statePath = join(loop, 'state.json');
    const read = () => JSON.parse(readFileSync(statePath, 'utf8'));
    const dims = join(loop, 'dims.json');
    const mask = (text) => text.replace(/("(?:recorded|updated)": )"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '$1"string"');
    const diffs = [];
    try {
      put('src/a.mjs', A); put('src/b.mjs', B); put('src/ui/u.mjs', U);
      for (const [i, s] of steps.entries()) {
        if (s.write) { put(...s.write); continue; }
        if (s.fifo) { put(s.fifo, null); execFileSync('mkfifo', [join(dir, s.fifo)]); continue; }
        if (s.entry) { const st = read(); st.iteration += 1; st.history.push({ n: st.iteration, intent: 'x', criteria_passed: 1, ...s.entry }); writeFileSync(statePath, JSON.stringify(st, null, 2) + '\n'); continue; }
        if (s.dims !== undefined) writeFileSync(dims, typeof s.dims === 'string' ? s.dims : JSON.stringify(s.dims).replaceAll('<root>', dir));
        const before = readFileSync(statePath, 'utf8');
        const want = { code: s.code, stdout: (s.out ?? []).map((l) => `${l}\n`).join(''), stderr: (s.err ?? []).map((l) => `${l}\n`).join('').replaceAll('<dims>', dims) };
        const got = await cli(loop, s.args.map((a) => (a === '<dims>' ? dims : a)));
        if (s.gate || s.epic) {
          // The file as text, layout and ending included; an existing key keeps its place, a new one goes last.
          got.state = mask(readFileSync(statePath, 'utf8'));
          want.state = mask(`${JSON.stringify({ ...JSON.parse(before), ...(s.gate ? { review_gate: s.gate } : { epic_gate: s.epic }), updated: 'string' }, null, 2)}\n`);
        } else { got.state = readFileSync(statePath, 'utf8'); want.state = before; }
        if (JSON.stringify(got) !== JSON.stringify(want)) diffs.push(`\n  step ${i + 1}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
    return { name, diffs };
  };
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < RUNS.length) { const i = next++; results[i] = await drive(RUNS[i]); } }));
  for (const { name, diffs } of results) {
    if (diffs.length) failed++;
    CASES.push({ name });
    console.log(`${diffs.length ? 'FAIL' : 'ok  '}  ${name}${diffs.join('')}`);
  }
}

if (!existsSync(SCRIPT)) { console.log('FAIL  loop-record.mjs is missing'); failed++; }

console.log(failed === 0 ? `\nall ${CASES.length} checks passed` : `\n${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
