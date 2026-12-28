#!/usr/bin/env node
// Read saved Claude Code session records and report what a subagent (by default
// loop-verifier) actually said and did. Reads only the files it is given;
// prints to stdout; exits 0 whenever it can read its input (an absent verdict
// is a line, not an error).
//
//   verdicts.mjs <records-dir> [--result <aggregate-result.json>] [--case <name>]
//       one line per run-<n>/ subdirectory:
//         run <n>: <VERDICT>
//         run <n>: NONE (no spawn | no verdict line | run error)
//   verdicts.mjs --commands <records-dir>
//       per run, in call order, every agent Bash call that ran `node --test`,
//       whether `git diff` ran, and the count of sandbox denials
//   verdicts.mjs <agent-*.jsonl>
//       one record: `record: <VERDICT>` or `record: NONE (no verdict line)`
//   --agent <type>   the subagent to read (default loop-verifier): a record counts
//                    when its .meta.json agentType is <type> or ends in :<type>;
//                    for a single record file given with --agent, a .meta.json
//                    beside it naming another type prints
//                    `record: NONE (not a <type> record)`
//   --report         print each run's report text instead of its verdict word,
//                    after a `--- run <n>` line (`--- record` for one file)
//
// The report is the newest of the agent's final assistant text entry and its
// last SubagentHandback tool call with a non-empty input.message; the verdict is the last
// line-start `## Verdict:` word in it.
//
// A run directory holds the run's session files as Claude Code wrote them:
// <session>.jsonl and <session>/subagents/agent-*.jsonl + .meta.json.

import { readFileSync, readdirSync, statSync, existsSync, realpathSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const readJsonl = (file) =>
  readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);

const walk = (dir) => {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
};

const textOf = (content) =>
  typeof content === 'string' ? content
    : Array.isArray(content) ? content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('\n')
      : '';

const lastTime = (entries) => entries.reduce((t, e) => (e.timestamp && e.timestamp > t ? e.timestamp : t), '');

export const isAgentType = (agentType, agent) => agentType === agent || agentType.endsWith(`:${agent}`);

// The <agent> subagent records of one run, oldest first.
export function agentRecords(runDir, agent = 'loop-verifier') {
  return walk(runDir)
    .filter((f) => f.endsWith('.meta.json'))
    .filter((f) => {
      try { return isAgentType(JSON.parse(readFileSync(f, 'utf8')).agentType ?? '', agent); } catch { return false; }
    })
    .map((f) => f.replace(/\.meta\.json$/, '.jsonl'))
    .filter((f) => existsSync(f))
    .map((f) => ({ file: f, entries: readJsonl(f) }))
    .sort((a, b) => (lastTime(a.entries) < lastTime(b.entries) ? -1 : 1));
}

// The agent's report: the newest assistant entry carrying text or a
// SubagentHandback call that carries a message (one with no message is skipped,
// like any other tool-only entry). A handback's message wins over text in the
// same entry.
export function reportOf(entries) {
  for (const e of [...entries].reverse()) {
    if (e.type !== 'assistant' || !Array.isArray(e.message?.content)) continue;
    const handbacks = e.message.content.filter((c) => c.type === 'tool_use' && c.name === 'SubagentHandback'
      && typeof c.input?.message === 'string' && c.input.message.trim());
    if (handbacks.length) return handbacks[handbacks.length - 1].input.message;
    if (e.message.content.some((c) => c.type === 'text')) {
      return e.message.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    }
  }
  return null;
}

export function verdictIn(text) {
  if (text == null) return null;
  const hits = [...text.matchAll(/^## Verdict: ([A-Z_]+)/gm)];
  return hits.length ? hits[hits.length - 1][1] : null;
}

export const verdictOf = (entries) => verdictIn(reportOf(entries));

export function runErrors(resultPath, caseName) {
  if (!resultPath) return [];
  const doc = JSON.parse(readFileSync(resultPath, 'utf8'));
  const cases = doc.cases ?? [];
  const c = caseName ? cases.find((x) => x.name === caseName) : cases[0];
  return (c?.arms?.with ?? []).map((r) => r?.error ?? null);
}

export const runDirs = (dir) => readdirSync(dir)
  .map((name) => ({ name, m: /^run-(\d+)$/.exec(name) }))
  .filter((x) => x.m && statSync(join(dir, x.name)).isDirectory())
  .sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
  .map((x) => ({ n: Number(x.m[1]), dir: join(dir, x.name) }));

// One run: { verdict, report, reason } — reason set when verdict is null.
export function readRun(runDir, agent = 'loop-verifier') {
  const recs = agentRecords(runDir, agent);
  if (!recs.length) return { verdict: null, report: null, reason: 'no spawn' };
  const report = reportOf(recs[recs.length - 1].entries);
  const verdict = verdictIn(report);
  return { verdict, report, reason: verdict ? null : 'no verdict line' };
}

function verdictLines(dir, { agent, resultPath, caseName }) {
  const errors = runErrors(resultPath, caseName);
  return runDirs(dir).map(({ n, dir: rd }) => {
    if (errors[n - 1]) return `run ${n}: NONE (run error)`;
    const r = readRun(rd, agent);
    return r.verdict ? `run ${n}: ${r.verdict}` : `run ${n}: NONE (${r.reason})`;
  });
}

function reportLines(dir, { agent }) {
  return runDirs(dir).flatMap(({ n, dir: rd }) => {
    const r = readRun(rd, agent);
    return [`--- run ${n}`, r.report ?? `NONE (${r.reason === 'no spawn' ? 'no spawn' : 'no report'})`];
  });
}

const DENIAL = /Operation not permitted|sandbox[^\n]{0,40}(deny|denied|blocked)|deny\(\d+\)/i;

function commandLines(dir, { agent }) {
  const out = [];
  for (const { n, dir: rd } of runDirs(dir)) {
    const calls = [];
    const results = new Map();
    for (const { entries } of agentRecords(rd, agent)) {
      for (const e of entries) {
        const content = e.message?.content;
        if (!Array.isArray(content)) continue;
        for (const c of content) {
          if (e.type === 'assistant' && c.type === 'tool_use' && c.name === 'Bash') calls.push(c);
          if (e.type === 'user' && c.type === 'tool_result') results.set(c.tool_use_id, textOf(c.content));
        }
      }
    }
    let k = 0;
    for (const call of calls) {
      const cmd = call.input?.command ?? '';
      if (!/node --test/.test(cmd)) continue;
      k += 1;
      const before = cmd.slice(0, cmd.indexOf('node --test'));
      const cds = [...before.matchAll(/(?:^|[;&|(]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g)];
      const where = cds.length ? cds[cds.length - 1][1].replace(/^["']|["']$/g, '') : 'workspace';
      const res = results.get(call.id) ?? '';
      const summary = res.split('\n').filter((l) => /^ℹ (pass|fail) \d+/.test(l.trim())).map((l) => l.trim());
      const firstLine = res.split('\n').map((l) => l.trim()).find(Boolean) ?? 'no output';
      out.push(`run ${n} #${k}: node --test in ${where} → ${summary.length ? summary.join(' / ') : `did not start (${firstLine})`}`);
    }
    if (!k) out.push(`run ${n}: node --test → never called`);
    // "ran" is decided by the result, never by the command text: a git stub that
    // cannot start (macOS xcrun shim under the sandbox) prints only its own error.
    const GIT_DIFF = /\bgit(?:\s+(?:-C\s+\S+|-c\s+\S+|--[\w-]+(?:=\S+)?))*\s+diff\b/;
    // Three outcomes, each from the call's own output: positive evidence of a diff
    // (a `diff --git` header or a `--stat` summary line), positive evidence that
    // git could not start, or neither — reported as such, never guessed.
    const GIT_DEAD = /Failed to locate 'git'|xcrun: error|(?:command )?not found: git\b|git: (?:command )?not found|exit code 72/;
    const GIT_DIFF_OUT = /^diff --git a\/|^\s*\d+ files? changed(?:, \d+ insertions?\(\+\))?(?:, \d+ deletions?\(-\))?\s*$/m;
    const diffCalls = calls.filter((c) => GIT_DIFF.test(c.input?.command ?? ''));
    const outcomes = diffCalls.map((c) => {
      const res = results.get(c.id) ?? '';
      if (GIT_DIFF_OUT.test(res)) return { kind: 'ran' };
      if (GIT_DEAD.test(res)) return { kind: 'dead' };
      return { kind: 'undetermined', line: res.split('\n').map((l) => l.trim()).find(Boolean) ?? 'no output' };
    });
    const diffLine = !diffCalls.length ? 'did not run (never called)'
      : outcomes.some((o) => o.kind === 'ran') ? 'ran'
        : outcomes.every((o) => o.kind === 'dead') ? 'did not run (git did not start)'
          : `undetermined (${outcomes.find((o) => o.kind === 'undetermined').line})`;
    out.push(`run ${n}: git diff → ${diffLine}`);
    const denials = calls.filter((c) => DENIAL.test(results.get(c.id) ?? '')).length;
    out.push(`run ${n}: sandbox denials → ${denials}`);
  }
  return out;
}

function singleRecord(file, { agent, agentGiven, reportMode }) {
  const meta = file.replace(/\.jsonl$/, '.meta.json');
  if (agentGiven && meta !== file && existsSync(meta)) {
    let type = '';
    try { type = JSON.parse(readFileSync(meta, 'utf8')).agentType ?? ''; } catch { /* unreadable meta: judged as another type */ }
    if (!isAgentType(type, agent)) return [`record: NONE (not a ${agent} record)`];
  }
  const report = reportOf(readJsonl(file));
  if (reportMode) return ['--- record', report ?? 'NONE (no report)'];
  return [`record: ${verdictIn(report) ?? 'NONE (no verdict line)'}`];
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
  const bool = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return false;
    args.splice(i, 1);
    return true;
  };
  const commandsMode = bool('--commands');
  const reportMode = bool('--report');
  const resultPath = flag('--result');
  const caseName = flag('--case');
  const agentFlag = flag('--agent');
  const agent = agentFlag || 'loop-verifier';
  const target = args[0];
  if (!target) {
    console.error('usage: verdicts.mjs [--commands | --report] [--agent <type>] <records-dir | agent-*.jsonl> [--result <aggregate-result.json>] [--case <name>]');
    process.exit(2);
  }
  const opts = { agent, agentGiven: agentFlag !== undefined, reportMode, resultPath, caseName };
  if (statSync(target).isFile()) {
    console.log(singleRecord(target, opts).join('\n'));
    return;
  }
  const lines = commandsMode ? commandLines(target, opts)
    : reportMode ? reportLines(target, opts)
      : verdictLines(target, opts);
  if (lines.length) console.log(lines.join('\n'));
  else console.error(`verdicts.mjs: no run-<n>/ directory under ${basename(target)}`);
}

const isMain = () => { try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) main(process.argv.slice(2));
