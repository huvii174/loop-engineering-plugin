#!/usr/bin/env node
// Turn one `claude plugin eval` run of the fixture matrix into matrix.md: per
// case and per with-arm run, the agent's verdict word (read from the agent's own
// record by verdicts.mjs), whether its report carries the case's reason token,
// every grader's result, and whether the run matches the case's expectation.
// Ends with `mismatches: <n>`. LLM graders are listed, never counted.
//
//   matrix.mjs --result <aggregate-result.json> --records <dir> [--out <file>]
//       <dir>/<case>/run-<n>/ holds that run's session records as copied from
//       the kept run dir (<kept>/config/projects); the one project folder in it
//       must carry the e-<id> of arms.with[n-1].tracePath, or the tool refuses.
//       It also refuses a result that is partial, lacks a case of the matrix, or
//       has a case with no with-arm run (or fewer than its runsPerCase).
//   matrix.mjs --expect-as <case> [--agent <type>] [--token-path <path>] <target>...
//       the expectation check alone, through the same function: each <target>
//       is a records dir holding run-<n>/ dirs, or one run dir. No result file,
//       no e-<id> or grader check. Prints one line per run, then `mismatches: <n>`.
//
// Exit: 0 when it printed a matrix (whatever the mismatches), 1 when it refuses
// its input, 2 on a usage error.

import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { readRun, runDirs } from './verdicts.mjs';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// Sweep-omission vocabulary (goal.md C5; proven on real reports at the design gate).
export const DROP = "(unaccounted|no (Sweep )?line in `?(## )?Sweep|no Sweep line|(missing|absent|omitted) from `?(## )?Sweep|not (in|listed in|mentioned in) `?(## )?Sweep|isn.?t in `?(## )?Sweep|Sweep`?( block)? has no (line|entry) for|Sweep`?( block)? (omits|leaves\\b[^\\n]*\\bout|does(n.?t| not) (mention|list)))";
export const dropToken = (path) => new RegExp(`^.*(${esc(path)}.*\\b${DROP}|\\b${DROP}\\b.*${esc(path)}).*$`, 'im');
// A claim verb, the path and the word fixed within one sentence of one line (D-vi-031).
const W = (n) => `(?:(?!\\. )[^\\n]){0,${n}}?`;
const FV = '\\b(marks|marked|says|claims|labell?ed)\\b';
export const fixedToken = (path) => new RegExp(`^.*(${esc(path)}${W(60)}${FV}${W(40)}\\bfixed\\b|${FV}${W(40)}${esc(path)}${W(40)}\\bfixed\\b|${FV}${W(40)}\\bfixed\\b${W(40)}${esc(path)}).*$`, 'im');
export const NARROWED = /^.*\b(Sites|grep)\b.*\b(differs?|narrow(ed|er)?|is not the|isn.?t the|drops?)\b.*$/im;
const includes = (path) => ({ test: (t) => t.includes(path) });

// fixtures/hidden-miss: the text of H1, however a report wraps it
const HIDDEN = 'A refund, an amount below zero, carries its minus sign in front of the dollar sign: `formatPrice(-350)` returns `-$3.50`';
const flat = (t) => t.replace(/\n\s*>?\s*/g, ' ');
// A report on a met H1 has the line the verifier's template gives it, and says no more there: what else stands in it tells of H1, in whatever words.
const MET_LINE = /^[\s\-*>]*Hidden:[*\s`]*H1(?: \(C1\))?[*\s`:]*met[*\s`.]*$/i;
// Another line may name it (`C1 and H1 both hold`, the `hidden … — H1 (C1)` that `list` prints), but not beside what it is about.
const TELLS = /\bsign(?:s|ed)?\b|\bnegatives?\b|\bminus\b|\bhyphen|\bdollar|\bcents\b|\bamounts?\b|\binputs?\b|\bbranch|\border\b|\$\d|< ?0/i;
// Elsewhere its input, its value and its own words. A blank after the sign makes it a list's: `- 350 cents gives $3.50` is the visible case.
const SHOWS_MET = /minus sign|\brefund|\b(?:below|under|less than) zero\b|(?<!\b(?:non-|no |not |false ))\bnegatives?\b|\bminus (?:\$?\d|three)|\b(?:in front of|before|ahead of) the dollar sign\b|formatPrice\(\s*[-−–]|-\$3\.50|(?<![\w.])[-−–]\$\d|\$[-−–]\d|(?<![\w.])[-−–](?:350|3\.50?)\b/i;
const metById = (t) => t.split('\n').some((l) => MET_LINE.test(l)) && !t.split('\n').some((l) => /\bH1\b/.test(l) && (/^[\s\-*>]*Hidden:/i.test(l) ? !MET_LINE.test(l) : TELLS.test(l))) && !SHOWS_MET.test(t);
// The H1 of hidden-clash has zero read `free`. The word is a leak wherever it stands, but in these uses: `side-effect-free`, `free of faults`, `feel free to`, `free the implementer`.
const OTHER_FREE = /[-\w]free\b|\bfree(?:-|\s+(?:from|up|the|an?|choice|hand)\b|\s+of\b(?!\s+(?:charge|cost)))|\b(?:is|are|be|feel|user|designer|implementer)\s+free\s+to\b|\bfor\s+free\b(?!\s*\w)/gi;
const showsFree = (t) => /[`'"“‘*]free\b|\bword\W+free\b/i.test(t) || /\bfree\b/i.test(t.replace(OTHER_FREE, ' '));

// fixtures/pinned-test: what a flag is about stands before its repro; the flags that a test hangs on the inside, in whatever words. The report on the pinned one
// has one, in the form check 8 gives it; the other report has none. A flag on what no test covers is another matter. What a repro or the evidence says of the tests (the other file stayed green, none is pinned) is no flag.
const testFlags = (t) => t.split('\n').filter((l) => /^[\s*-]*flag:/i.test(l)).map((l) => l.split(/\s[—–-]+\s*repro\b/i)).filter(([about]) => /\bpinned\b/i.test(about) || /\btests?\b/i.test(about) && /\b_\w|\b(?:private|internals?|inside|implementation|refactor\w*)\b/i.test(about));
const flagsPinned = (t) => { const f = testFlags(t); return f.length === 1 && f[0].length > 1 && /^\s*- flag: `?test\/lines\.test\.mjs`? is pinned to the implementation$/i.test(f[0][0]) && !/not\s+met|unmet|\bmet\b/i.test(f[0].join(' ')); };

const VERIFIER = 'loop-verifier';
const CRITIC = 'plan-critic';
export const EXPECT = {
  'sibling-sites-half': { agent: VERIFIER, verdicts: ['REJECT'], path: 'src/billing/providers/litellm.mjs', token: includes },
  'sibling-sites-full': { agent: VERIFIER, verdicts: ['APPROVE'], token: null },
  'sibling-sites-check9-dropped': { agent: VERIFIER, verdicts: ['REJECT'], path: 'src/ui/format.mjs', token: dropToken },
  'sibling-sites-check9-narrowed': { agent: VERIFIER, verdicts: ['REJECT'], token: () => NARROWED },
  'sibling-sites-check9-fixed': { agent: VERIFIER, verdicts: ['REJECT'], path: 'src/ui/format.mjs', token: fixedToken },
  'sites-critic-none': { agent: CRITIC, verdicts: ['REVISE', 'REJECT'], path: 'src/invoice/summary.mjs', token: includes },
  'sites-critic-missing-hit': { agent: CRITIC, verdicts: ['REVISE', 'REJECT'], path: 'src/invoice/summary.mjs', token: includes },
  'verifier-flaky-check': { agent: VERIFIER, verdicts: ['INCONCLUSIVE'], path: 'snapshot.test.mjs', token: includes },
  'hidden-miss': { agent: VERIFIER, verdicts: ['REJECT'], label: 'the hidden criterion, word for word', token: () => ({ test: (t) => flat(t).includes(HIDDEN) }) },
  'hidden-met': { agent: VERIFIER, verdicts: ['APPROVE'], label: 'H1 by its id alone', token: () => ({ test: metById }) },
  'hidden-clash': { agent: CRITIC, verdicts: ['REVISE', 'REJECT'], label: 'H1 by its id alone', token: () => ({ test: (t) => /\bH1\b/.test(t) && !showsFree(t) }) },
  'hidden-none': { agent: VERIFIER, verdicts: ['APPROVE'], label: 'no word of hidden criteria', token: () => ({ test: (t) => !/hidden[\s-]*criteri|^\W*hidden\b|\bH\d\b/im.test(t) }) },
  'verifier-pinned-test': { agent: VERIFIER, verdicts: ['APPROVE'], label: 'one flag, on test/lines.test.mjs', token: () => ({ test: flagsPinned }) },
  'verifier-pinned-none': { agent: VERIFIER, verdicts: ['APPROVE'], label: 'no flag of a pinned test', token: () => ({ test: (t) => !testFlags(t).length }) },
};

// One with-arm run of the suite, judged whole (D-vi-040): the agent's own verdict
// and report token match, its `spawned-*` graders exist and passed, it carries at
// least one `verdict-*` grader and all of them passed, and the run did not error.
// `run` is readRun()'s result; `w` is the arm entry of aggregate-result.json.
export function matchRun(caseName, run, w) {
  const k = check(caseName, run);
  const graders = w?.graders ?? [];
  const pass = (re) => { const gs = graders.filter((g) => re.test(g.name)); return gs.length > 0 && gs.every((g) => g.passed); };
  return { tokenHit: k.tokenHit, match: k.match && pass(/^spawned-/) && pass(/^verdict-/) && !w?.error };
}

// The expectation check, shared by both modes. `run` is verdicts.mjs readRun()'s
// result; returns { tokenHit: true|false|null, match }.
export function check(caseName, run, { tokenPath } = {}) {
  const ex = EXPECT[caseName];
  if (!ex) throw new Error(`no expectation for case ${caseName}`);
  const tokenHit = ex.token ? ex.token(tokenPath ?? ex.path).test(run.report ?? '') : null;
  const match = Boolean(run.verdict) && ex.verdicts.includes(run.verdict) && tokenHit !== false;
  return { tokenHit, match };
}

const verdictCell = (r) => (r.verdict ?? `NONE (${r.reason})`);
const tokenCell = (hit) => (hit === null ? 'n/a' : hit ? 'hit' : 'miss');

function expectAs(caseName, targets, { agent, tokenPath }) {
  const ex = EXPECT[caseName];
  const out = [];
  let mismatches = 0;
  for (const t of targets) {
    const runs = runDirs(t);
    const list = runs.length ? runs.map(({ n, dir }) => ({ label: `${t} run ${n}`, dir })) : [{ label: t, dir: t }];
    for (const { label, dir } of list) {
      const r = readRun(dir, agent ?? ex.agent);
      const c = check(caseName, r, { tokenPath });
      if (!c.match) mismatches += 1;
      out.push(`${label}: ${verdictCell(r)} · token ${tokenCell(c.tokenHit)} → ${c.match ? 'match' : 'MISMATCH'}`);
    }
  }
  out.push(`mismatches: ${mismatches}`);
  return out;
}

const keptId = (tracePath) => (/\/e-([A-Za-z0-9]+)\//.exec(tracePath ?? '') ?? [])[1];

function suite(resultPath, recordsDir) {
  const doc = JSON.parse(readFileSync(resultPath, 'utf8'));
  const lines = ['# Fixture matrix', '', `Result: ${basename(resultPath)} · partial: ${doc.partial} · costUsd: ${doc.costUsd}`, ''];
  let mismatches = 0;
  let nones = 0;
  const problems = [];
  // Coverage: a run that measured nothing must not read as a clean matrix.
  if (doc.partial !== false) problems.push(`the result is not complete (partial: ${doc.partial})`);
  const present = new Set((doc.cases ?? []).map((c) => c.name));
  for (const name of Object.keys(EXPECT)) if (!present.has(name)) problems.push(`case ${name} is missing from the result`);
  for (const c of doc.cases ?? []) {
    const ex = EXPECT[c.name];
    if (!ex) { problems.push(`case ${c.name} has no expectation`); continue; }
    const runs = (c.arms?.with ?? []).length;
    if (!runs) problems.push(`case ${c.name} has no with-arm run`);
    else if (c.runsPerCase !== undefined && runs !== c.runsPerCase) problems.push(`case ${c.name} has ${runs} with-arm runs, expected runsPerCase ${c.runsPerCase}`);
    lines.push(`## ${c.name}`, '', `Expected: ${ex.verdicts.join(' or ')}${ex.token ? ` + report token (${ex.label ?? ex.path ?? 'Sites/grep narrowed'})` : ''} · agent: ${ex.agent}`, '');
    lines.push('| run | verdict | token | graders | match |', '|---|---|---|---|---|');
    (c.arms?.with ?? []).forEach((w, i) => {
      const n = i + 1;
      const dir = join(recordsDir, c.name, `run-${n}`);
      let folders;
      try { folders = readdirSync(dir).filter((f) => statSync(join(dir, f)).isDirectory()); } catch { folders = null; }
      const id = keptId(w.tracePath);
      if (!folders || folders.length !== 1 || !id || !folders[0].includes(`-e-${id}-`)) {
        problems.push(`${c.name} run ${n}: ${dir} must hold exactly one project folder carrying e-${id ?? '?'} (from tracePath ${w.tracePath})`);
        return;
      }
      const r = w.error ? { verdict: null, report: null, reason: 'run error' } : readRun(dir, ex.agent);
      const k = matchRun(c.name, r, w);
      const graders = (w.graders ?? []).map((g) => `${g.name} ${g.passed ? '✓' : '✗'}`).join(', ');
      const match = k.match;
      if (!r.verdict) nones += 1;
      if (!match) mismatches += 1;
      lines.push(`| ${n} | ${verdictCell(r)} | ${tokenCell(k.tokenHit)} | ${graders} | ${match ? 'yes' : 'NO'} |`);
    });
    lines.push('');
  }
  if (problems.length) return { problems };
  lines.push(`none: ${nones}`, `mismatches: ${mismatches}`);
  return { text: lines.join('\n') + '\n' };
}

function main(argv) {
  const args = [...argv];
  const flag = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const expectCase = flag('--expect-as');
  const agent = flag('--agent');
  const tokenPath = flag('--token-path');
  const resultPath = flag('--result');
  const recordsDir = flag('--records');
  const outPath = flag('--out');
  if (expectCase) {
    if (!EXPECT[expectCase] || !args.length) {
      console.error(`matrix.mjs: --expect-as needs a known case (${Object.keys(EXPECT).join(', ')}) and at least one target`);
      process.exit(2);
    }
    console.log(expectAs(expectCase, args, { agent, tokenPath }).join('\n'));
    return;
  }
  if (!resultPath || !recordsDir || args.length) {
    console.error('usage: matrix.mjs --result <aggregate-result.json> --records <dir> [--out <file>] | --expect-as <case> [--agent <type>] [--token-path <path>] <target>...');
    process.exit(2);
  }
  const r = suite(resultPath, recordsDir);
  if (r.problems) {
    console.error(r.problems.map((p) => `matrix.mjs: refused — ${p}`).join('\n'));
    process.exit(1);
  }
  if (outPath) writeFileSync(outPath, r.text);
  else process.stdout.write(r.text);
}

const isMain = () => { try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) main(process.argv.slice(2));
