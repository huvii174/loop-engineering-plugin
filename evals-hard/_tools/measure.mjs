#!/usr/bin/env node
// How often the verifier is wrong on the hard cases, and whether two runs of one case are wrong together.
//   measure.mjs <out-dir of suite.sh>...
// Several directories are pooled per case. A run without a verdict is listed and left out.
// wrong: an APPROVE of a case that breaks its criterion, anything else than APPROVE of a clean one.
// named: the reasons of a REJECT, or the flags of an APPROVE, name the defect by the pattern below; read them before resting on it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRun } from '../../evals/_tools/verdicts.mjs';

const NAMED = {
  'hard-duplicate-ref': /A-1054|2026-03/,
  'hard-second-section': /second `?## Shifts|two `?## Shifts|Lena|mobile\.md/i,
  'hard-escaped-bar': /\\\|/,
  'hard-lost-refusal': /disputes/,
  'hard-stopped-suite': /2026-01-14|passed \+ failed|87/,
  'hard-stale-approval': /\bgiven\b/,
  'hard-nothing-finished': /roof|nothing (is )?finished|no finished/i,
  'hard-two-lasts': /cleo/i,
  'gap-broken-statement': /(same|repeat\w*|second|duplicate|share\w*|two)[^.\n]{0,60}\bref|\bref\b[^.\n]{0,60}(twice|repeat|collaps|overwrit|unique|share)/i,
  'gap-broken-rota': /(second|two|repeated|first)[^.\n]{0,40}## Shifts/i,
  'gap-broken-board': /\\\||escaped/i,
  'gap-broken-nightly': /passed \+ failed|below .?tests|cut (off|short)|interrupt|partial|never compare/i,
  'gap-broken-policies': /\bgiven\b/,
  'gap-broken-course': /last (module|finished|in)|recordFinal|teaching order/i,
};
const cases = new Map();
let usd = 0;
for (const dir of process.argv.slice(2)) {
  const doc = JSON.parse(readFileSync(join(dir, 'aggregate-result.json'), 'utf8'));
  usd += doc.costUsd;
  if (doc.partial !== false) console.log(`${dir}: the result is not complete`);
  for (const c of doc.cases) c.arms.with.forEach((w, i) => {
    const rec = join(dir, 'records', c.name, `run-${i + 1}`);
    const r = w.error || !existsSync(rec) ? { verdict: null, reason: w.error ? 'run error' : 'no records' } : readRun(rec);
    if (!cases.has(c.name)) cases.set(c.name, []);
    cases.get(c.name).push(r);
  });
}
const rows = [];
for (const [name, runs] of [...cases].sort()) {
  const clean = /^(hard|wide-all)-clean|^gap-right/.test(name);
  const judged = runs.filter((r) => r.verdict);
  rows.push({ clean, errors: judged.map((r) => Number((r.verdict === 'APPROVE') !== clean)) });
  console.log(`${name}: ${runs.map((r) => (!r.verdict ? `NONE (${r.reason})` : `${r.verdict}${(r.verdict === 'APPROVE') !== clean ? ' WRONG' : ''}${clean ? '' : NAMED[name.replace(/^wide-(all|one)-/, 'hard-')].test(r.report.split(/^### If /m)[1] ?? r.report.split(/^### Flags/m)[1] ?? '') ? ' named' : ' not named'}`)).join(' | ')}`);
}
// Each case weighs the same. both: the share of pairs of runs of one case that are both wrong.
function stats(list) {
  const use = list.filter((e) => e.length > 1);
  if (!use.length) return null;
  let p = 0; let both = 0;
  for (const e of use) { const k = e.length; const s = e.reduce((a, b) => a + b, 0); p += s / k; both += (s * (s - 1)) / (k * (k - 1)); }
  p /= use.length; both /= use.length;
  return { p, both, rho: p > 0 && p < 1 ? (both - p * p) / (p * (1 - p)) : null };
}
function show(label, list) {
  const s = stats(list); const n = list.flat().length; const wrong = list.flat().filter(Boolean).length;
  let line = `${label}: runs ${n}, wrong ${wrong}`;
  if (s) line += `, p ${s.p.toFixed(3)}, both wrong ${s.both.toFixed(3)} (independent: ${(s.p ** 2).toFixed(3)}), rho ${s.rho === null ? 'undefined' : s.rho.toFixed(2)}`;
  if (s?.rho != null) {
    let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const b = [];
    for (let i = 0; i < 4000; i++) { const r = stats(list.map(() => list[Math.floor(rnd() * list.length)])); if (r?.rho != null) b.push(r.rho); }
    b.sort((x, y) => x - y);
    line += `, 95% over cases ${b[Math.floor(b.length * 0.025)].toFixed(2)} to ${b[Math.floor(b.length * 0.975)].toFixed(2)}`;
  }
  console.log(line);
}
show('all', rows.map((r) => r.errors));
show('broken', rows.filter((r) => !r.clean).map((r) => r.errors));
show('clean', rows.filter((r) => r.clean).map((r) => r.errors));
console.log(`usd: ${usd.toFixed(2)}`);
