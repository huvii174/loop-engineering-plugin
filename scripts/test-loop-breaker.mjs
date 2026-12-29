#!/usr/bin/env node
/**
 * Fixture tests for loop-breaker. Run: node scripts/test-loop-breaker.mjs
 * Exits 0 when every case matches, 1 otherwise. No dependencies.
 */

import { analyze, contextBlock, errorSignature, resolveThresholds, similarity } from './loop-breaker.mjs';
import { recordCritique, recordRuling } from './loop-critique.mjs';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs'; // item 2: the CONTINUE line's plugin version

// Hands-off disputes past two open rounds, settled by the arbiter's ruling.
const OPEN2 = (verdicts = ['REVISE', 'REVISE']) => {
  const records = verdicts.map((v, i) => ({ file: `critique/r${i + 1}.md`, round: i + 1, verdict: v, source: 'hook' }));
  return { run_id: 'r1', records, latest: records[records.length - 1], approved: false,
    revise_rounds: verdicts.filter((v) => v === 'REVISE').length, open_rounds: verdicts.filter((v) => v !== 'APPROVE').length };
};
const RULED = (ruling, extra = {}) => ({ latest: { file: 'critique/a1.md', seq: 1, ruling, judged: 'r2', source: 'hook',
  upheld: { blocker: 0, critical: ruling === 'REDESIGN' ? 1 : 0, major: 2, minor: 1 }, ...extra }, stale: false, ruling });
const S0 = { run_id: 'r1', tier: 'medium', iteration: 0, history: [] };
const ARBITER_CASES = [
  { name: 'arbiter — hands-off, PROCEED on the current hash, hook: the goal starts and the deferred count is named',
    stop: false, warnings: ['ruled PROCEED', '3 finding(s) deferred'],
    state: S0, env: { handsOff: true, critique: OPEN2(), arbiter: RULED('PROCEED') } },
  { name: 'arbiter — hands-off, REDESIGN: stop, naming `stuck — redesign` and `loop-critique.mjs excluded`',
    stop: true, reason: 'tenth-man', detail: ['stuck — redesign', 'loop-critique.mjs excluded'],
    state: S0, env: { handsOff: true, critique: OPEN2(), arbiter: RULED('REDESIGN') } },
  { name: 'arbiter — hands-off, no ruling: stop naming tenth-man-arbiter',
    stop: true, reason: 'tenth-man', detail: ['tenth-man-arbiter'],
    state: S0, env: { handsOff: true, critique: OPEN2(), arbiter: { latest: null, stale: false, ruling: null } } },
  { name: 'arbiter — hands-off, a stale PROCEED (hash mismatch): stop naming design_hash and the arbiter',
    stop: true, reason: 'tenth-man', detail: ['design_hash', 'tenth-man-arbiter'],
    state: S0, env: { handsOff: true, critique: OPEN2(), arbiter: { ...RULED('PROCEED'), stale: true, ruling: null } } },
  { name: 'arbiter — hands-off, a relayed PROCEED without host codex: stop',
    stop: true, reason: 'tenth-man', detail: ['relayed', 'tenth-man-arbiter'],
    state: S0, env: { handsOff: true, critique: OPEN2(), arbiter: RULED('PROCEED', { source: 'relay' }) } },
  { name: 'arbiter — hands-off, a relayed PROCEED with host codex outside Claude Code: the goal starts, with a warning',
    stop: false, warnings: ['ruled PROCEED', 'relayed'],
    state: { ...S0, host: 'codex' }, env: { handsOff: true, critique: OPEN2(), arbiter: RULED('PROCEED', { source: 'relay' }) } },
  { name: 'arbiter — hands-off, an unreadable ruling: stop naming the arbiter',
    stop: true, reason: 'tenth-man', detail: ['unreadable', 'tenth-man-arbiter'],
    state: S0, env: { handsOff: true, critique: OPEN2(), arbiter: RULED('unreadable') } },
  { name: 'arbiter — hands-off, one REJECT + one REVISE are two open rounds: the PROCEED settles it',
    stop: false, warnings: ['ruled PROCEED'],
    state: S0, env: { handsOff: true, critique: OPEN2(['REJECT', 'REVISE']), arbiter: RULED('PROCEED') } },
  { name: 'arbiter — hands-off, one REJECT + one REVISE and no ruling: stop naming the arbiter (two open rounds)',
    stop: true, reason: 'tenth-man', detail: ['tenth-man-arbiter'],
    state: S0, env: { handsOff: true, critique: OPEN2(['REJECT', 'REVISE']), arbiter: { latest: null, stale: false, ruling: null } } },
  { name: 'arbiter — hands-off, ONE open round (REJECT) with a PROCEED on disk: not yet the arbiter\'s — resubmit',
    stop: true, reason: 'tenth-man',
    state: S0, env: { handsOff: true, critique: OPEN2(['REJECT']), arbiter: RULED('PROCEED') } },
  { name: 'arbiter — hands-off, two open rounds then an unreadable latest critic round, a current PROCEED on disk: stop — the newest round is no verdict',
    stop: true, reason: 'tenth-man',
    state: S0, env: { handsOff: true, critique: OPEN2(['REVISE', 'REVISE', 'unreadable']), arbiter: RULED('PROCEED') } },
  { name: 'arbiter — hands-off, two open rounds then an APPROVE that went stale: stop — a stale APPROVE is no verdict, and no arbiter rules it',
    stop: true, reason: 'tenth-man', detail: ['design_hash'],
    state: S0, env: { handsOff: true, critique: { ...OPEN2(['REVISE', 'REVISE', 'APPROVE']), stale: true }, arbiter: RULED('PROCEED') } },
  { name: 'arbiter — hands-off, the design changed after the latest critic round: stop, resubmit to a critic — even with a PROCEED on disk',
    stop: true, reason: 'tenth-man', detail: ['design_hash', 'plan-critic', 'tenth-man-arbiter'],
    state: S0, env: { handsOff: true, critique: { ...OPEN2(), stale: true }, arbiter: RULED('PROCEED') } },
  { name: 'arbiter — interactive (handsOff absent), two open rounds, a hook PROCEED on the current hash: stop — the user rules',
    stop: true, reason: 'tenth-man', detail: ['tenth_man_ruling'],
    state: S0, env: { critique: OPEN2(), arbiter: RULED('PROCEED') } },
  { name: 'arbiter — interactive, REVISE + REJECT and a ruling that resolves: the goal starts (open rounds counted)',
    stop: false,
    state: { ...S0, tenth_man_ruling: 'D-012' }, env: { ruling: true, critique: OPEN2(['REVISE', 'REJECT']), arbiter: RULED('REDESIGN') } },
];

// Item 2 history builders: a pass, a fail, an inconclusive round — each scored and aimed at a criterion.
const IP = (n, cp) => ({ n, intent: `iteration ${n}`, verdict: 'pass', kind: 'criterion', criteria_passed: cp });
const IF = (n, sig, approach) => ({ n, intent: `iteration ${n}`, verdict: 'fail', kind: 'criterion', criteria_passed: 0, error_signature: sig, approach });
const II = (n, cp, kind = 'criterion') => ({ n, intent: `probe ${n}`, verdict: 'inconclusive', kind, criteria_passed: cp });

const CASES = [
  {
    name: 'healthy — a fail after a pass does not trip anything',
    stop: false,
    state: { iteration: 3, max_iterations: 12, history: [
      { n: 1, approach: 'add zod schema', verdict: 'fail', error_signature: 'ZodError at /src/api/user.ts:12:5' },
      { n: 2, approach: 'coerce numeric ids', verdict: 'pass' },
      { n: 3, approach: 'add rate limit', verdict: 'fail', error_signature: 'TypeError: not a function' },
    ] },
  },
  {
    name: 'stagnation — same error 3x despite differing timestamps/paths/addresses',
    stop: true, reason: 'stagnation',
    state: { iteration: 5, max_iterations: 12, history: [
      { n: 1, approach: 'a', verdict: 'pass' },
      { n: 2, approach: 'patch handler', verdict: 'fail', error_signature: '2026-07-29T01:02:03Z ZodError at /src/api/user.ts:12:5 addr 0x7ffee' },
      { n: 3, approach: 'patch middleware', verdict: 'fail', error_signature: '2026-07-29T02:11:44Z ZodError at /app/src/api/user.ts:88:2 addr 0xdeadbeef' },
      { n: 4, approach: 'patch validator', verdict: 'fail', error_signature: '2026-07-29T03:00:00Z ZodError at ./user.ts:4:9 addr 0x1' },
    ] },
  },
  {
    name: 'frustration — same approach reworded 3x, each failing differently',
    stop: true, reason: 'frustration',
    state: { iteration: 4, max_iterations: 12, history: [
      { n: 1, approach: 'retry the failing migration script', verdict: 'fail', error_signature: 'E1: table missing' },
      { n: 2, approach: 'retry the failing migration script again', verdict: 'fail', error_signature: 'E2: column type mismatch' },
      { n: 3, approach: 'retry  the failing  migration script', verdict: 'fail', error_signature: 'E3: deadlock detected' },
    ] },
  },
  {
    name: 'no-progress — 5 distinct failures from 5 distinct approaches',
    stop: true, reason: 'no-progress',
    // Note: signatures must differ in WORDS, not digits — normalization maps
    // every number to '#', so "failure 1".."failure 5" would collapse into one
    // signature and trip stagnation instead (correctly).
    state: { iteration: 6, max_iterations: 12, history: [
      { n: 1, approach: 'alpha path rewrite of the parser entry', verdict: 'fail', error_signature: 'table missing' },
      { n: 2, approach: 'beta strategy using the cache layer', verdict: 'fail', error_signature: 'column type mismatch' },
      { n: 3, approach: 'gamma rewrite of the query builder', verdict: 'fail', error_signature: 'deadlock detected' },
      { n: 4, approach: 'delta refactor moving the transaction', verdict: 'fail', error_signature: 'permission denied' },
      { n: 5, approach: 'epsilon patch on the retry wrapper', verdict: 'fail', error_signature: 'connection reset' },
    ] },
  },
  {
    name: 'max-iterations — budget reached',
    stop: true, reason: 'max-iterations',
    state: { iteration: 12, max_iterations: 12, history: [{ n: 1, approach: 'x', verdict: 'pass' }] },
  },
  {
    name: 'escalate entries are excluded from the counters',
    stop: false,
    state: { iteration: 4, max_iterations: 12, history: [
      { n: 1, approach: 'run suite', verdict: 'fail', error_signature: 'same boom' },
      { n: 2, approach: 'run suite', verdict: 'escalate', error_signature: 'same boom' },
      { n: 3, approach: 'run suite', verdict: 'escalate', error_signature: 'same boom' },
    ] },
  },
  {
    name: 'breaker_reset_at_iteration clears a prior streak',
    stop: false,
    state: { iteration: 5, max_iterations: 12, breaker_reset_at_iteration: 3, history: [
      { n: 1, approach: 'p', verdict: 'fail', error_signature: 'boom' },
      { n: 2, approach: 'p', verdict: 'fail', error_signature: 'boom' },
      { n: 3, approach: 'p', verdict: 'fail', error_signature: 'boom' },
      { n: 4, approach: 'new idea entirely', verdict: 'fail', error_signature: 'different' },
    ] },
  },
  {
    name: 'plateau — passing verdicts but criteria-met count flat for 4 iterations',
    stop: true, reason: 'plateau',
    state: { iteration: 6, max_iterations: 12, history: [
      { n: 1, approach: 'implement criterion one', verdict: 'pass', criteria_passed: 1 },
      { n: 2, approach: 'refactor helpers for clarity', verdict: 'pass', criteria_passed: 1 },
      { n: 3, approach: 'polish logging around the handler', verdict: 'pass', criteria_passed: 1 },
      { n: 4, approach: 'tidy configuration defaults', verdict: 'pass', criteria_passed: 1 },
      { n: 5, approach: 'adjust naming in module', verdict: 'pass', criteria_passed: 1 },
    ] },
  },
  {
    name: 'healthy growth — passing verdicts with rising criteria_passed do not trip plateau',
    stop: false,
    state: { iteration: 5, max_iterations: 12, history: [
      { n: 1, approach: 'criterion one work', verdict: 'pass', criteria_passed: 1 },
      { n: 2, approach: 'criterion two work', verdict: 'pass', criteria_passed: 2 },
      { n: 3, approach: 'criterion three attempt', verdict: 'fail', error_signature: 'e', criteria_passed: 2 },
      { n: 4, approach: 'criterion three fixed', verdict: 'pass', criteria_passed: 3 },
    ] },
  },
  {
    name: 'entries without criteria_passed never trip plateau (backward compatible)',
    stop: false,
    state: { iteration: 5, max_iterations: 12, history: [1, 2, 3, 4].map((n) => ({
      n, approach: `distinct passing increment number ${'abcd'[n - 1]}`, verdict: 'pass',
    })) },
  },
  {
    name: 'genuinely different approaches do NOT trip frustration',
    stop: false,
    state: { iteration: 4, max_iterations: 12, history: [
      { n: 1, approach: 'add zod schema at the route boundary', verdict: 'fail', error_signature: 'e1' },
      { n: 2, approach: 'coerce numeric ids inside the persistence layer', verdict: 'fail', error_signature: 'e2' },
      { n: 3, approach: 'replace the ORM call with a raw query', verdict: 'fail', error_signature: 'e3' },
    ] },
  },
  {
    name: 'bookkeeping pass does not reset a failure streak (stagnation still trips)',
    stop: true, reason: 'stagnation',
    state: { iteration: 6, max_iterations: 12, history: [
      { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'ZodError missing field', criteria_passed: 0 },
      { n: 2, approach: 'record the iteration and tidy memory', verdict: 'pass', criteria_passed: 0 },
      { n: 3, approach: 'patch the middleware', verdict: 'fail', error_signature: 'ZodError missing field', criteria_passed: 0 },
      { n: 4, approach: 'update the design notes', verdict: 'pass', criteria_passed: 0 },
      { n: 5, approach: 'patch the validator', verdict: 'fail', error_signature: 'ZodError missing field', criteria_passed: 0 },
    ] },
  },
  {
    name: 'a pass that closes a criterion DOES reset the streak',
    stop: false,
    counters: { trailing_fails: 1, stagnation: 1 },
    state: { iteration: 5, max_iterations: 12, history: [
      { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'ZodError missing field', criteria_passed: 0 },
      { n: 2, approach: 'patch the middleware', verdict: 'fail', error_signature: 'ZodError missing field', criteria_passed: 0 },
      { n: 3, approach: 'fix the schema properly', verdict: 'pass', criteria_passed: 1 },
      { n: 4, approach: 'patch the validator', verdict: 'fail', error_signature: 'ZodError missing field', criteria_passed: 1 },
    ] },
  },
  {
    name: 'a FAIL is never transparent, whatever its criteria_passed says',
    stop: true, reason: 'stagnation',
    state: { iteration: 4, max_iterations: 12, history: [
      { n: 1, approach: 'x', verdict: 'fail', error_signature: 'boom', criteria_passed: 0 },
      { n: 2, approach: 'y', verdict: 'fail', error_signature: 'boom', criteria_passed: 0 },
      { n: 3, approach: 'z', verdict: 'fail', error_signature: 'boom', criteria_passed: 0 },
    ] },
  },
  {
    name: 'a pass without criteria_passed still resets the streak (backward compatible)',
    stop: false,
    counters: { trailing_fails: 1, bookkeeping: 0 },
    state: { iteration: 5, max_iterations: 12, history: [
      { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'boom' },
      { n: 2, approach: 'patch the middleware', verdict: 'fail', error_signature: 'boom' },
      { n: 3, approach: 'something that worked', verdict: 'pass' },
      { n: 4, approach: 'patch the validator', verdict: 'fail', error_signature: 'boom' },
    ] },
  },
  {
    name: 'advisory one short of stagnation — warns without stopping',
    stop: false,
    advisories: ['stagnation'],
    state: { iteration: 3, max_iterations: 12, history: [
      { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'boom' },
      { n: 2, approach: 'patch the middleware', verdict: 'fail', error_signature: 'boom' },
    ] },
  },
  {
    name: 'advisory one short of frustration — warns without stopping',
    stop: false,
    advisories: ['frustration'],
    state: { iteration: 3, max_iterations: 12, history: [
      { n: 1, approach: 'retry the failing migration script', verdict: 'fail', error_signature: 'E1: table missing' },
      { n: 2, approach: 'retry the failing migration script again', verdict: 'fail', error_signature: 'E2: column mismatch' },
    ] },
  },
  {
    name: 'a healthy loop raises no advisory',
    stop: false,
    advisories: [],
    state: { iteration: 3, max_iterations: 12, history: [
      { n: 1, approach: 'criterion one work', verdict: 'pass', criteria_passed: 1 },
      { n: 2, approach: 'criterion two work', verdict: 'pass', criteria_passed: 2 },
    ] },
  },

  // ------------------------------------------------- thresholds, not counters
  {
    name: 'legacy `breaker` thresholds are still honoured on their own',
    stop: true, reason: 'stagnation',
    warnings: [],
    state: { iteration: 3, max_iterations: 12, breaker: { stagnation: 2 }, history: [
      { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'ZodError missing field' },
      { n: 2, approach: 'patch the middleware', verdict: 'fail', error_signature: 'ZodError missing field' },
    ] },
  },
  {
    name: '`breaker_thresholds` wins when both spellings are present, with a warning',
    stop: false,
    warnings: ['breaker_thresholds'],
    // legacy would trip at 2; the preferred field says 9, so the loop continues.
    state: { iteration: 3, max_iterations: 12,
      breaker: { stagnation: 2 }, breaker_thresholds: { stagnation: 9 }, history: [
        { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'ZodError missing field' },
        { n: 2, approach: 'patch the middleware', verdict: 'fail', error_signature: 'ZodError missing field' },
      ] },
  },
  {
    name: 'zeroed thresholds ("reset my counters") fall back to defaults instead of stopping',
    stop: false,
    warnings: ['stagnation', 'frustration', 'noProgress', 'plateau', 'thresholds, not counters'],
    // The real-run shape: a brand-new run whose breaker block was zeroed. Every
    // `counter >= threshold` used to read true against an empty history.
    state: { iteration: 0, max_iterations: 14, history: [],
      breaker: { stagnation: 0, frustration: 0, noProgress: 0, plateau: 0, similarity: 0.85 } },
  },
  {
    name: 'negative thresholds fall back to defaults with a warning',
    stop: false,
    warnings: ['stagnation'],
    state: { iteration: 2, max_iterations: 12, breaker_thresholds: { stagnation: -3 }, history: [
      { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'ZodError missing field' },
    ] },
  },
  {
    name: 'a non-numeric threshold falls back to the default with a warning',
    stop: false,
    warnings: ['plateau'],
    state: { iteration: 2, max_iterations: 12, breaker_thresholds: { plateau: null }, history: [
      { n: 1, approach: 'criterion one work', verdict: 'pass', criteria_passed: 1 },
    ] },
  },
  {
    // similarity 0 makes THREE DIFFERENT approaches read as "the same approach
    // retried 3x" — a wrongful stuck whose detail message lies. Refused like
    // the count thresholds, not obeyed.
    name: 'similarity: 0 is refused for the default; different approaches do not trip frustration',
    stop: false,
    warnings: ['similarity'],
    state: { iteration: 3, max_iterations: 12, breaker_thresholds: { similarity: 0 }, history: [
      { n: 1, approach: 'add a zod schema at the route boundary', verdict: 'fail', error_signature: 'e1 alpha' },
      { n: 2, approach: 'rewrite the parser in the service layer', verdict: 'fail', error_signature: 'e2 beta' },
      { n: 3, approach: 'switch the client to form encoding', verdict: 'fail', error_signature: 'e3 gamma' },
    ] },
  },
  {
    name: 'similarity above 1 is refused — it would silently disable the frustration breaker',
    stop: true, reason: 'frustration',
    warnings: ['similarity'],
    state: { iteration: 3, max_iterations: 12, breaker_thresholds: { similarity: 7 }, history: [
      { n: 1, approach: 'retry the flaky migration exactly as before', verdict: 'fail', error_signature: 'e1 alpha' },
      { n: 2, approach: 'retry the flaky migration exactly as before', verdict: 'fail', error_signature: 'e2 beta' },
      { n: 3, approach: 'retry the flaky migration exactly as before', verdict: 'fail', error_signature: 'e3 gamma' },
    ] },
  },
  {
    name: 'a non-object thresholds value falls back wholesale with a warning',
    stop: false,
    warnings: ['must be an object'],
    state: { iteration: 1, max_iterations: 12, breaker_thresholds: 'aggressive', history: [
      { n: 1, approach: 'first attempt', verdict: 'fail', error_signature: 'e1' },
    ] },
  },
  {
    name: 'a misspelled threshold key warns instead of silently reverting to the default',
    stop: false,
    warnings: ['stagnaton'],
    state: { iteration: 1, max_iterations: 12, breaker_thresholds: { stagnaton: 9 }, history: [
      { n: 1, approach: 'first attempt', verdict: 'fail', error_signature: 'e1' },
    ] },
  },
  {
    name: 'empty history with default thresholds trips nothing',
    stop: false,
    advisories: [],
    counters: { trailing_fails: 0, stagnation: 0, frustration: 0 },
    state: { iteration: 0, max_iterations: 12, history: [] },
  },
  {
    name: 'a threshold of 1 on an empty history raises no advisory and does not throw',
    stop: false,
    advisories: [],
    // `counters.stagnation === t.stagnation - 1` is 0 === 0 here: the advisory
    // used to fire and dereference fails[0] on an empty streak.
    state: { iteration: 0, max_iterations: 12, history: [],
      breaker_thresholds: { stagnation: 1, frustration: 1, noProgress: 1, plateau: 1 } },
  },
  {
    name: 'a threshold of 1 stops on the first failure, with the signature in the detail',
    stop: true, reason: 'stagnation',
    state: { iteration: 2, max_iterations: 12, breaker_thresholds: { stagnation: 1 }, history: [
      { n: 1, approach: 'patch the handler', verdict: 'fail', error_signature: 'ZodError missing field' },
    ] },
  },

  // ---- verdict normalization (history written before loop-record.mjs) ------
  {
    // The real shape from run-2026-08-29-759-5: two consecutive verifier
    // REJECTs recorded as prose, which `=== 'fail'` scored as zero failures.
    name: 'legacy prose REJECTs are counted as failures, with a warning naming each',
    stop: false,
    counters: { trailing_fails: 2 },
    warnings: ['pass|fail|escalate', 'loop-record.mjs'],
    state: { iteration: 2, max_iterations: 12, history: [
      { n: 1, approach: 'anchor on the saved offsets', verdict: 'verifier: REJECT (criterion 3) / APPROVE (1,2,4,5)', error_signature: 'offsets stale after reload' },
      { n: 2, approach: 'recompute on mount', verdict: 'verifier: REJECT (criterion 3 again, via mutation test)', error_signature: 'remount drops the decoration' },
    ] },
  },
  {
    name: 'a verdict naming both outcomes reports the worse one — a REJECT is a fail',
    stop: false,
    counters: { trailing_fails: 1 },
    state: { iteration: 1, max_iterations: 12, history: [
      { n: 1, approach: 'macroize the handlers', verdict: 'verifier: APPROVE (1-5) / REJECT (6)' },
    ] },
  },
  {
    name: 'legacy "self-verified green" reads as a pass and closes a failure streak',
    stop: false,
    counters: { trailing_fails: 0 },
    state: { iteration: 2, max_iterations: 12, history: [
      { n: 1, approach: 'first attempt', verdict: 'fail', error_signature: 'boom' },
      { n: 2, approach: 'second attempt', verdict: 'self-verified green', criteria_passed: 1 },
    ] },
  },
  {
    // An unreadable verdict is an unverifiable attempt, which `escalate`
    // already means — and countable() drops those, so a guess cannot invent a
    // failure streak out of a record nobody can read.
    // `escalate` entries are dropped by countable(), so the fail at n=1 stays
    // the newest countable entry: 1, not 2 (an invented failure) and not 0 (a
    // silent pass closing the streak). An unreadable verdict must do neither.
    name: 'an empty verdict is escalate — it neither invents a failure nor closes the streak',
    stop: false,
    counters: { trailing_fails: 1 },
    warnings: ['not pass|fail|escalate'],
    state: { iteration: 2, max_iterations: 12, history: [
      { n: 1, approach: 'first attempt', verdict: 'fail', error_signature: 'boom' },
      { n: 2, approach: 'second attempt', verdict: '' },
    ] },
  },
  {
    name: 'under the record contract a prose verdict is refused, not coerced',
    stop: true, reason: 'unreadable-record',
    state: { iteration: 2, max_iterations: 12, record_contract_since: 1, history: [
      { n: 1, verdict: 'pass', criteria_passed: 1, kind: 'criterion' },
      { n: 2, verdict: 'verifier: APPROVE — all 5 criteria met', criteria_passed: 1, kind: 'criterion' },
    ] },
  },

  // ---- plateau vs the review gate ----------------------------------------
  {
    // run-2026-09-03-759-36: every criterion verifier-APPROVED, then three
    // iterations closing review-gate findings. The criteria count is flat by
    // construction while those run; counting them punishes the thorough gate.
    name: 'plateau steps over review-fix iterations',
    stop: false,
    counters: { plateau: 1, review_fixes: 3 },
    advisories: ['review-fix'],
    state: { iteration: 8, max_iterations: 16, history: [
      { n: 1, verdict: 'pass', criteria_passed: 7, kind: 'criterion' },
      { n: 2, verdict: 'pass', criteria_passed: 7, kind: 'review-fix' },
      { n: 3, verdict: 'pass', criteria_passed: 7, kind: 'review-fix' },
      { n: 4, verdict: 'pass', criteria_passed: 7, kind: 'review-fix' },
    ] },
  },
  {
    name: 'plateau still trips when the flat iterations aimed at criteria',
    stop: true, reason: 'plateau',
    state: { iteration: 4, max_iterations: 12, history: [
      { n: 1, verdict: 'pass', criteria_passed: 7, kind: 'criterion' },
      { n: 2, verdict: 'pass', criteria_passed: 7, kind: 'criterion' },
      { n: 3, verdict: 'pass', criteria_passed: 7, kind: 'criterion' },
      { n: 4, verdict: 'pass', criteria_passed: 7, kind: 'criterion' },
    ] },
  },
  {
    name: 'a review-fix that fails counts as a failure like any other',
    stop: true, reason: 'stagnation',
    state: { iteration: 3, max_iterations: 12, history: [
      { n: 1, verdict: 'fail', kind: 'review-fix', approach: 'a', error_signature: 'anchor lost on toggle' },
      { n: 2, verdict: 'fail', kind: 'review-fix', approach: 'b', error_signature: 'anchor lost on toggle' },
      { n: 3, verdict: 'fail', kind: 'review-fix', approach: 'c', error_signature: 'anchor lost on toggle' },
    ] },
  },

  // ---- the design gate, re-read from state --------------------------------
  {
    name: 'a numeric confidence under 95 with no assumptions refuses to run',
    stop: true, reason: 'design-gate',
    state: { iteration: 0, max_iterations: 12, confidence_at_design: 85, history: [] },
  },
  {
    name: 'the numbered-assumption escape hatch clears the gate under 95',
    stop: false,
    state: { iteration: 0, max_iterations: 12, confidence_at_design: 85,
      assumptions: ['the importer owns dedupe', 'ids are stable across reload'], history: [] },
  },
  {
    name: 'a prose confidence warns rather than stopping — that run is already history',
    stop: false,
    warnings: ['not a number', 'confidence_note'],
    state: { iteration: 0, max_iterations: 12,
      confidence_at_design: 'hands-off: no interview; 6 numbered assumptions', history: [] },
  },
  {
    name: 'a confidence at the gate raises nothing',
    stop: false,
    warnings: [],
    state: { iteration: 0, max_iterations: 12, confidence_at_design: 95, history: [] },
  },
  {
    name: 'tenth man — a medium goal with no recorded verdict does not start',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'medium', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [], latest: null, approved: false, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — a hook-captured APPROVE lets a large goal start, silently',
    stop: false, warnings: [],
    state: { run_id: 'r1', tier: 'large', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }, { file: 'critique/r2.md', round: 2, verdict: 'APPROVE', source: 'hook' }], latest: { file: 'critique/r2.md', round: 2, verdict: 'APPROVE', source: 'hook' }, approved: true, revise_rounds: 1 } },
  },
  {
    name: 'tenth man — a relayed APPROVE starts a Codex goal and says it was relayed',
    stop: false, warnings: ['relayed'],
    state: { run_id: 'r1', host: 'codex', tier: 'medium', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'relay' }], latest: { file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'relay' }, approved: true, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — a relayed APPROVE with host codex, but the breaker runs under Claude Code: no verdict',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', host: 'codex', tier: 'medium', iteration: 0, history: [] },
    env: { claudeCode: true, critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'relay' }], latest: { file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'relay' }, approved: true, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — a relayed APPROVE on a host with hooks is no verdict',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'medium', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'relay' }], latest: { file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'relay' }, approved: true, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — a stale APPROVE — the design changed after it — is no verdict',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'medium', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'hook' }], latest: { file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'hook' }, approved: false, stale: true, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — the latest round is REVISE: resubmit before starting',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'medium', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }], latest: { file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }, approved: false, revise_rounds: 1 } },
  },
  {
    name: 'tenth man — one REVISE plus a ruling is not the spent bound: the ruling waits for round 2',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'medium', iteration: 0, tenth_man_ruling: 'D-012', history: [] },
    env: { critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }], latest: { file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }, approved: false, revise_rounds: 1 } },
  },
  {
    name: 'tenth man — two REVISE rounds and a ruling that resolves on disk: the goal starts',
    stop: false,
    state: { run_id: 'r1', tier: 'medium', iteration: 0, tenth_man_ruling: 'D-012', history: [] },
    env: { ruling: true, critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }, { file: 'critique/r2.md', round: 2, verdict: 'REVISE', source: 'hook' }], latest: { file: 'critique/r2.md', round: 2, verdict: 'REVISE', source: 'hook' }, approved: false, revise_rounds: 2 } },
  },
  {
    name: 'tenth man — two REVISE rounds and a ruling ID with no decision behind it: no start',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'medium', iteration: 0, tenth_man_ruling: 'D-012', history: [] },
    env: { ruling: false, critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }, { file: 'critique/r2.md', round: 2, verdict: 'REVISE', source: 'hook' }], latest: { file: 'critique/r2.md', round: 2, verdict: 'REVISE', source: 'hook' }, approved: false, revise_rounds: 2 } },
  },
  {
    name: 'tenth man — two REVISE rounds under hands-off, no ruling: the runner stops, naming the arbiter',
    stop: true, reason: 'tenth-man', detail: ['tenth-man-arbiter'],
    state: { run_id: 'r1', tier: 'small', iteration: 0, history: [] },
    env: { handsOff: true, critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'REVISE', source: 'hook' }, { file: 'critique/r2.md', round: 2, verdict: 'REVISE', source: 'hook' }], latest: { file: 'critique/r2.md', round: 2, verdict: 'REVISE', source: 'hook' }, approved: false, revise_rounds: 2 } },
  },
  {
    name: 'tenth man — a small goal may skip the critic when not hands-off',
    stop: false,
    state: { run_id: 'r1', tier: 'small', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [], latest: null, approved: false, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — hands-off owes the critic on every tier, trivial included',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'trivial', iteration: 0, history: [] },
    env: { handsOff: true, critique: { run_id: 'r1', records: [], latest: null, approved: false, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — a missing tier rounds up to medium',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [], latest: null, approved: false, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — an unreadable latest record is no verdict',
    stop: true, reason: 'tenth-man',
    state: { run_id: 'r1', tier: 'medium', iteration: 0, history: [] },
    env: { critique: { run_id: 'r1', records: [{ file: 'critique/r1.md', round: 1, verdict: 'APPROVE', source: 'hook' }, { file: 'critique/r2.md', round: 2, verdict: 'unreadable', source: 'hook' }], latest: { file: 'critique/r2.md', round: 2, verdict: 'unreadable', source: 'hook' }, approved: false, revise_rounds: 0 } },
  },
  {
    name: 'tenth man — a run already past iteration 0 is not re-priced',
    stop: false,
    state: { run_id: 'r1', tier: 'medium', iteration: 2, history: [
      { n: 1, approach: 'a', verdict: 'pass' }, { n: 2, approach: 'b', verdict: 'pass' },
    ] },
    env: { critique: { run_id: 'r1', records: [], latest: null, approved: false, revise_rounds: 0 } },
  },
  // ---- verdict-integrity item 2: `inconclusive` (D-vi-005, D-vi-032, D-vi-033).
  {
    name: 'inconclusive: extends the no-progress chain, shows its own count, and is outside the plateau window',
    stop: false,
    counters: { trailing_fails: 1, inconclusive: 1, plateau: 1, stagnation: 0, frustration: 0, bookkeeping: 0 },
    state: { iteration: 2, record_contract_since: 1, history: [IP(1, 1), II(2, 1)] },
  },
  {
    name: 'inconclusive: a pass after it closes the chain, as after a fail',
    stop: false,
    counters: { trailing_fails: 0, inconclusive: 1 },
    state: { iteration: 3, record_contract_since: 1, history: [IF(1, 'boom', 'try a'), II(2, 0), IP(3, 1)] },
  },
  {
    name: 'inconclusive: escalate stays outside every counter while inconclusive is counted',
    stop: false,
    counters: { trailing_fails: 2, stagnation: 1, inconclusive: 1 },
    state: { iteration: 3, record_contract_since: 1, history: [IF(1, 'boom', 'try a'), { n: 2, intent: 'x', verdict: 'escalate', kind: 'criterion', criteria_passed: 0 }, II(3, 0)] },
  },
  {
    name: 'inconclusive: stepped over by stagnation and frustration — fail A, inconclusive, fail A counts 2',
    stop: false,
    advisories: ['stagnation', 'frustration'],
    counters: { trailing_fails: 3, stagnation: 2, frustration: 2, inconclusive: 1 },
    state: { iteration: 3, record_contract_since: 1, history: [IF(1, 'boom: x is undefined', 'patch the loader'), II(2, 0), IF(3, 'boom: x is undefined', 'patch the loader')] },
  },
  {
    name: 'inconclusive: four in a row reach no-progress - 1 — the advisory, no stop',
    stop: false,
    advisories: ['no-progress'],
    counters: { trailing_fails: 4, stagnation: 0, frustration: 0, inconclusive: 4 },
    state: { iteration: 4, record_contract_since: 1, history: [II(1, 0), II(2, 0), II(3, 0), II(4, 0)] },
  },
  {
    name: 'inconclusive: four mixed fails and one inconclusive trip no-progress, the detail naming the inconclusive round',
    stop: true, reason: 'no-progress',
    detail: ['5 consecutive failures or inconclusive rounds with no pass in between (1 inconclusive)'],
    counters: { trailing_fails: 5, inconclusive: 1 },
    state: { iteration: 5, record_contract_since: 1, history: [IF(1, 'TypeError a', 'approach one'), IF(2, 'RangeError b', 'a second idea'), IF(3, 'SyntaxError c', 'third path taken'), IF(4, 'EvalError d', 'fourth distinct try'), II(5, 0)] },
  },
  {
    name: 'inconclusive: five plain fails keep the 1.4.1 no-progress detail',
    stop: true, reason: 'no-progress',
    detail: ['5 consecutive failures with no pass in between (each failing differently)'],
    counters: { trailing_fails: 5, inconclusive: undefined },
    state: { iteration: 5, record_contract_since: 1, history: [IF(1, 'TypeError a', 'approach one'), IF(2, 'RangeError b', 'a second idea'), IF(3, 'SyntaxError c', 'third path taken'), IF(4, 'EvalError d', 'fourth distinct try'), IF(5, 'URIError e', 'fifth unrelated go')] },
  },
  {
    name: 'inconclusive: does not break a flat run — three flat passes, inconclusive, a fourth flat pass trips plateau',
    stop: true, reason: 'plateau',
    counters: { plateau: 4, inconclusive: 1 },
    state: { iteration: 5, record_contract_since: 1, history: [IP(1, 1), IP(2, 1), IP(3, 1), II(4, 1), IP(5, 1)] },
  },
  {
    name: 'inconclusive: its count never moves the bookkeeping baseline (a hand-written lower count is ignored)',
    stop: false,
    counters: { bookkeeping: 1, inconclusive: 1 },
    state: { iteration: 3, record_contract_since: 1, history: [IP(1, 1), II(2, 0), IP(3, 1)] },
  },
  {
    name: 'inconclusive: before the record contract the word keeps its 1.4.1 coercion (escalate, warned)',
    stop: false,
    warnings: ['not pass|fail|escalate'],
    counters: { trailing_fails: 0, inconclusive: undefined },
    state: { iteration: 1, history: [{ n: 1, intent: 'x', verdict: 'inconclusive', criteria_passed: 0 }] },
  },
  {
    name: 'inconclusive: read as the new verdict only at or after record_contract_since',
    stop: false,
    warnings: ['not pass|fail|escalate'],
    counters: { trailing_fails: 1, inconclusive: 1 },
    state: { iteration: 2, record_contract_since: 2, history: [{ n: 1, intent: 'x', verdict: 'inconclusive', criteria_passed: 0 }, II(2, 0)] },
  },
  ...ARBITER_CASES,
];

const UNITS = [
  ['signature collapses timestamps', () => errorSignature('2026-07-29T01:02:03Z boom') === errorSignature('2026-07-29T09:59:00Z boom')],
  ['signature collapses paths to basenames', () => errorSignature('at /a/b/user.ts:1:2 failed') === errorSignature('at ./user.ts:99:1 failed')],
  ['signature distinguishes real differences', () => errorSignature('ZodError missing') !== errorSignature('TypeError missing')],
  ['similarity is 1 for identical text', () => similarity('run the migration script', 'run the migration script') === 1],
  ['similarity ignores short-string containment', () => similarity('fix', 'fix the parser') < 0.85],
  ['thresholds: an absent breaker block yields the defaults',
    () => resolveThresholds({}).thresholds.stagnation === 3 && resolveThresholds({}).warnings.length === 0],
  ['thresholds: a zeroed field is refused but its siblings survive', () => {
    const { thresholds } = resolveThresholds({ breaker_thresholds: { stagnation: 0, frustration: 7 } });
    return thresholds.stagnation === 3 && thresholds.frustration === 7;
  }],
  ['thresholds: similarity is a ratio, not a count — 0.5 passes through untouched',
    () => resolveThresholds({ breaker_thresholds: { similarity: 0.5 } }).thresholds.similarity === 0.5],
  ['thresholds: a non-object breaker block is ignored, not crashed on',
    () => resolveThresholds({ breaker: 'reset' }).thresholds.stagnation === 3],
  ['thresholds: overrides beat both spellings', () => {
    const state = { breaker: { stagnation: 2 }, breaker_thresholds: { stagnation: 9 } };
    return resolveThresholds(state, { stagnation: 5 }).thresholds.stagnation === 5;
  }],
  ['context block survives an empty history', () => contextBlock({ iteration: 0, history: [] }).includes('first attempt')],
  ['context block carries the state.json warning into the next prompt',
    () => contextBlock({ iteration: 0, history: [], breaker: { stagnation: 0 } }).includes('WARNING (state.json)')],
  // ---- verdict-integrity item 2: the printed forms of `inconclusive`
  ['inconclusive: the no-progress advisory names the inconclusive rounds when the chain holds one', () => {
    const v = analyze({ iteration: 4, record_contract_since: 1, history: [IF(1, 'a', 'one'), IF(2, 'b', 'two two'), IF(3, 'c', 'three x'), II(4, 0)] });
    return (v.advisories ?? []).find((a) => a.reason === 'no-progress')?.detail === '4 consecutive failures or inconclusive rounds with no pass in between (1 inconclusive) — one more trips the breaker. Consider a smaller increment or a probe that yields evidence instead of a fix.';
  }],
  ['inconclusive: the no-progress advisory keeps its 1.4.1 text when the chain holds none', () => {
    const v = analyze({ iteration: 4, record_contract_since: 1, history: [IF(1, 'a', 'one'), IF(2, 'b', 'two two'), IF(3, 'c', 'three x'), IF(4, 'd', 'four four')] });
    return (v.advisories ?? []).find((a) => a.reason === 'no-progress')?.detail === '4 consecutive failures with no pass in between — one more trips the breaker. Consider a smaller increment or a probe that yields evidence instead of a fix.';
  }],
  ['inconclusive: --context marks it [inconclusive] (even as a review-fix), lists it under the streak, counts it on the status line', () => {
    const c = contextBlock({ iteration: 3, record_contract_since: 1, history: [IF(1, 'boom', 'patch'), II(2, 0), II(3, 0, 'review-fix')] });
    return c.includes('- [inconclusive] iter 2: probe 2') && c.includes('- [inconclusive] iter 3: probe 3')
      && c.includes('### Current failure streak\n- 1x boom\n- 2x inconclusive (no verdict reached)')
      && c.includes('| bookkeeping 0 | review-fixes 1 | inconclusive 2');
  }],
  ['inconclusive: --context keeps the [bookkeeping] mark for a transparent pass beside an inconclusive round', () => {
    const c = contextBlock({ iteration: 3, record_contract_since: 1, history: [IP(1, 1), II(2, 1), IP(3, 1)] });
    return c.includes('- [pass] iter 1: iteration 1') && c.includes('- [inconclusive] iter 2: probe 2') && c.includes('- [bookkeeping] iter 3: iteration 3');
  }],
  ['inconclusive: --context prints no failure-streak block when the chain is empty', () => {
    const c = contextBlock({ iteration: 2, record_contract_since: 1, history: [II(1, 0), IP(2, 1)] });
    return c.includes('- [inconclusive] iter 1: probe 1') && !c.includes('### Current failure streak');
  }],
  ['inconclusive: --context status line and streak block read as on 1.4.1 when there is none', () => {
    const c = contextBlock({ iteration: 2, record_contract_since: 1, history: [IF(1, 'boom', 'patch'), IF(2, 'boom', 'patch')] });
    return c.includes('### Current failure streak\n- 2x boom') && !c.includes('inconclusive') && /\| review-fixes 0\n/.test(c + '\n');
  }],
];

let failed = 0;
for (const [label, fn] of UNITS) {
  const ok = fn();
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}`);
}
for (const c of CASES) {
  let v;
  try {
    v = analyze(c.state, {}, c.env ?? {});
  } catch (e) {
    failed++;
    console.log(`FAIL  ${c.name} (threw ${e.message})`);
    continue;
  }
  const got = (v.advisories ?? []).map((a) => a.reason).filter((r) => r !== 'bookkeeping');
  const advisoriesOk = !c.advisories
    || (got.length === c.advisories.length && c.advisories.every((r) => got.includes(r)));
  const countersOk = !c.counters
    || Object.entries(c.counters).every(([k, want]) => v.counters[k] === want);
  // `warnings: []` asserts silence; a list asserts each fragment is mentioned.
  const warnings = v.warnings ?? [];
  const warningsOk = !c.warnings
    || (c.warnings.length ? c.warnings.every((frag) => warnings.some((w) => w.includes(frag))) : warnings.length === 0);
  // `detail: [...]` asserts each fragment appears in the stop's detail.
  const detailOk = !c.detail || c.detail.every((frag) => String(v.detail ?? '').includes(frag));
  const ok = v.stop === c.stop && (!c.reason || v.reason === c.reason) && advisoriesOk && countersOk && warningsOk && detailOk;
  if (!ok) failed++;
  const detail = ok ? '' : ` (got stop=${v.stop} reason=${v.reason} advisories=[${got}] counters=${JSON.stringify(v.counters)} warnings=${JSON.stringify(warnings)} detail=${JSON.stringify(v.detail ?? '')})`;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${c.name}${detail}`);
}

// ------------------------------------------------- end to end: the real CLI on disk
const BREAKER = join(dirname(fileURLToPath(import.meta.url)), 'loop-breaker.mjs');
let e2e = 0;
const e2eCheck = (label, ok, detail = '') => { e2e++; if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label}${ok || !detail ? '' : ` (${detail})`}`); };
const NO_CC = { ...process.env, CLAUDECODE: '' };
const breakerOn = (dir) => spawnSync(process.execPath, [BREAKER, '--state', join(dir, 'state.json')], { encoding: 'utf8', env: NO_CC });
const REV = '## Verdict: REVISE\n\n### Findings\n- **Finding 1 (major):** a\n- **Finding 2 (minor):** b\n';
const REJ = '## Verdict: REJECT\n\n### Findings\n- **Finding 1 (critical):** c\n';
{
  // (i) hands-off: two REVISE + a hook PROCEED → CONTINUE; a design edit after it → stale stop.
  const root = mkdtempSync(join(tmpdir(), 'loop-breaker-arb-'));
  const dir = join(root, '.loop');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ status: 'designed', run_id: 'run-h', tier: 'medium', iteration: 0, hands_off: true, history: [] }));
  writeFileSync(join(dir, 'goal.md'), '# Goal\nG\n');
  writeFileSync(join(dir, 'design.md'), '# Design\nD\n');
  recordCritique(dir, REV, { source: 'hook' });
  recordCritique(dir, REV, { source: 'hook' });
  const before = breakerOn(dir);
  e2eCheck('e2e (i): hands-off, two REVISE and no ruling → exit 1 naming tenth-man-arbiter', before.status === 1 && /tenth-man-arbiter/.test(before.stderr), before.stderr);
  recordRuling(dir, '## Ruling: PROCEED\n\n### Findings ruled\n- r2#1 — UPHELD — major — a holds\n- r2#2 — UPHELD — minor — b holds\n', { source: 'hook' });
  const go = breakerOn(dir);
  e2eCheck('e2e (i): hands-off, two REVISE + a hook PROCEED a1.md → exit 0 CONTINUE, deferred count on stderr',
    go.status === 0 && /^CONTINUE/.test(go.stdout) && /2 finding\(s\) deferred/.test(go.stderr), `${go.status} ${go.stdout}${go.stderr}`);
  writeFileSync(join(dir, 'design.md'), '# Design\nD, edited after the ruling\n');
  const stale = breakerOn(dir);
  e2eCheck('e2e (i): a one-line design.md edit after the PROCEED → exit 1 naming design_hash and tenth-man-arbiter',
    stale.status === 1 && /design_hash/.test(stale.stderr) && /tenth-man-arbiter/.test(stale.stderr), `${stale.status} ${stale.stdout}${stale.stderr}`);
  rmSync(root, { recursive: true, force: true });
}
{
  // (iii) hands-off: the design is rewritten after r2 and an arbiter then rules
  // PROCEED on it — no critic read that design, so the goal does not start.
  const root = mkdtempSync(join(tmpdir(), 'loop-breaker-arb3-'));
  const dir = join(root, '.loop');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ status: 'designed', run_id: 'run-k', tier: 'medium', iteration: 0, hands_off: true, history: [] }));
  writeFileSync(join(dir, 'goal.md'), '# Goal\nG\n');
  writeFileSync(join(dir, 'design.md'), '# Design\nD\n');
  recordCritique(dir, REV, { source: 'hook' });
  recordCritique(dir, REV, { source: 'hook' });
  writeFileSync(join(dir, 'design.md'), '# Design\nD rewritten after r2, never seen by a critic\n');
  recordRuling(dir, '## Ruling: PROCEED\n\n### Findings ruled\n- r2#1 — UPHELD — major — a holds\n- r2#2 — UPHELD — minor — b holds\n', { source: 'hook' });
  const r = breakerOn(dir);
  e2eCheck('e2e (iii): hands-off, a design edit between r2 and a PROCEED → exit 1 naming design_hash, no CONTINUE',
    r.status === 1 && /design_hash/.test(r.stderr) && !/CONTINUE/.test(r.stdout), `${r.status} ${r.stdout}${r.stderr}`);
  rmSync(root, { recursive: true, force: true });
}
{
  // (iv) hands-off: a PROCEED on r2, then a third critic round on the same
  // design. The critique is current; only the ruling's own standing (it judged
  // r2, not r3) can refuse it — this case isolates rulingStanding's staleness.
  const root = mkdtempSync(join(tmpdir(), 'loop-breaker-arb4-'));
  const dir = join(root, '.loop');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ status: 'designed', run_id: 'run-m', tier: 'medium', iteration: 0, hands_off: true, history: [] }));
  writeFileSync(join(dir, 'goal.md'), '# Goal\nG\n');
  writeFileSync(join(dir, 'design.md'), '# Design\nD\n');
  recordCritique(dir, REV, { source: 'hook' });
  recordCritique(dir, REV, { source: 'hook' });
  recordRuling(dir, '## Ruling: PROCEED\n\n### Findings ruled\n- r2#1 — UPHELD — major — a holds\n- r2#2 — UPHELD — minor — b holds\n', { source: 'hook' });
  e2eCheck('e2e (iv): the PROCEED on r2 alone → exit 0 (control)', breakerOn(dir).status === 0);
  recordCritique(dir, REV, { source: 'hook' });
  const r = breakerOn(dir);
  e2eCheck('e2e (iv): a third critic round after the PROCEED on the same design → exit 1 naming tenth-man-arbiter (the ruling judged r2)',
    r.status === 1 && /tenth-man-arbiter/.test(r.stderr) && !/CONTINUE/.test(r.stdout), `${r.status} ${r.stdout}${r.stderr}`);
  rmSync(root, { recursive: true, force: true });
}
{
  // (ii) interactive: r1 REVISE + r2 REJECT; a ruling written between them is not the ruling of r2.
  const root = mkdtempSync(join(tmpdir(), 'loop-breaker-rule-'));
  const dir = join(root, '.loop');
  mkdirSync(join(dir, 'memory', 'decisions'), { recursive: true });
  writeFileSync(join(dir, 'state.json'), JSON.stringify({ status: 'designed', run_id: 'run-i', tier: 'medium', iteration: 0, tenth_man_ruling: 'D-900', history: [] }));
  const t0 = Date.now();
  recordCritique(dir, REV, { source: 'hook', now: new Date(t0 - 120_000) });
  recordCritique(dir, REJ, { source: 'hook', now: new Date(t0 - 30_000) });
  const decision = join(dir, 'memory', 'decisions', 'durable.md');
  writeFileSync(decision, '### D-900 · active · 2026-11-06\n**Decision:** ship as designed\n');
  const between = (t0 - 60_000) / 1000;
  utimesSync(decision, between, between);
  const early = breakerOn(dir);
  e2eCheck('e2e (ii): interactive REVISE→REJECT, a ruling written between them → exit 1 (rulingResolves counts REJECT)',
    early.status === 1 && /tenth_man_ruling/.test(early.stderr), `${early.status} ${early.stderr}`);
  const after = Date.now() / 1000;
  utimesSync(decision, after, after);
  const late = breakerOn(dir);
  e2eCheck('e2e (ii): the same heading written after r2 → exit 0', late.status === 0 && /^CONTINUE/.test(late.stdout), `${late.status} ${late.stdout}${late.stderr}`);
  rmSync(root, { recursive: true, force: true });
}
/** A history put on disk by hand under a run that has begun is the user's to accept. */
const accepted = (dir) => e2eCheck('the user accepts the history put there by hand', spawnSync(process.execPath, [join(dirname(BREAKER), 'loop-limits.mjs'), 'accept', '--dir', dir], { encoding: 'utf8', env: NO_CC }).status === 0, dir);
{
  // verdict-integrity item 2: the default-mode CONTINUE line, whole, with and without an inconclusive round.
  const version = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.claude-plugin', 'plugin.json'), 'utf8')).version;
  const root = mkdtempSync(join(tmpdir(), 'loop-breaker-inc-'));
  const dir = join(root, '.loop');
  mkdirSync(dir, { recursive: true });
  const stage = (history) => writeFileSync(join(dir, 'state.json'), JSON.stringify({ status: 'running', run_id: 'run-inc', tier: 'small', iteration: history.length, max_iterations: 12, record_contract_since: 1, history }));
  stage([IP(1, 1), IF(2, 'boom', 'patch')]);
  const plain = breakerOn(dir);
  e2eCheck('e2e (inconclusive): CONTINUE line without an inconclusive round is the 1.4.1 line',
    plain.status === 0 && plain.stdout === `CONTINUE [plugin v${version}] — iteration 2/12, stagnation 1, frustration 1, consecutive fails 1, criteria-flat 1, bookkeeping 0, review-fixes 0\n`, JSON.stringify(plain.stdout));
  stage([IP(1, 1), IF(2, 'boom', 'patch'), II(3, 1)]);
  accepted(dir);
  const inc = breakerOn(dir);
  e2eCheck('e2e (inconclusive): CONTINUE line with one appends ", inconclusive 1"',
    inc.status === 0 && inc.stdout === `CONTINUE [plugin v${version}] — iteration 3/12, stagnation 1, frustration 1, consecutive fails 2, criteria-flat 1, bookkeeping 0, review-fixes 0, inconclusive 1\n`, JSON.stringify(inc.stdout));
  rmSync(root, { recursive: true, force: true });
}

{
  // verdict-integrity item 4: scope_record, verifier_agent and scope change nothing the breaker prints.
  const root = mkdtempSync(join(tmpdir(), 'loop-breaker-scope-'));
  const dir = join(root, '.loop');
  mkdirSync(dir, { recursive: true });
  const base = { status: 'running', run_id: 'run-scope', tier: 'small', iteration: 2, max_iterations: 12, record_contract_since: 1 };
  const plainH = [IP(1, 1), IF(2, 'boom', 'patch')];
  const scopedH = [{ ...IP(1, 1), verifier_agent: 'av1', scope: { C1: { cited: { 'src/a.mjs': 'x' }, read: { test: 'y' } } } }, IF(2, 'boom', 'patch')];
  const out = (state, args) => { writeFileSync(join(dir, 'state.json'), JSON.stringify(state)); accepted(dir); return spawnSync(process.execPath, [BREAKER, '--state', join(dir, 'state.json'), ...args], { encoding: 'utf8', env: NO_CC }); };
  for (const args of [['--json'], []]) {
    const a = out({ ...base, history: plainH }, args);
    const b = out({ ...base, scope_record: 'required', history: scopedH }, args);
    e2eCheck(`e2e (scope): ${args.join(' ') || 'default'} output is byte-identical with and without scope fields`, a.status === b.status && a.stdout === b.stdout && a.stderr === b.stderr, `${a.stdout}\n---\n${b.stdout}`);
  }
  rmSync(root, { recursive: true, force: true });
}

console.log(failed === 0 ? `\nall ${UNITS.length + CASES.length + e2e} checks passed` : `\n${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
