#!/usr/bin/env node
/**
 * loop-reminder — SessionStart hook.
 *
 * Two context lines a new session must not start without:
 * 1. Open loop (running or stuck) — so the session resumes instead of redoing.
 * 2. Open epic run — `.loop/run.json` with pending items, so the session resumes
 *    the RUNNER (which continues to the next item itself) rather than only the
 *    one loop inside it. Same standing the run-gate blocks on; the two never
 *    disagree because they read the same function.
 * 3. Memory digest — when .loop/memory/ exists, one line naming what the store
 *    holds, so ad-hoc sessions (no slash command) know memory exists, that
 *    relevant entries auto-inject per prompt (memory-recall hook), and where
 *    ad-hoc findings go (scratch/adhoc.md). This is the cheap layer of the
 *    layered recall design; the per-prompt grep is the targeted layer.
 *
 * Never blocks; fail-open; LOOP_HOOKS_OFF=1 bypass.
 */

import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { readStdinJson, hooksOff, projectOf, loadState, readIfExists, runStanding, memoryGitOff, gitBashOff, PLUGIN_ROOT, leave } from './lib.mjs';

const MAX_SLUGS = 8;

/**
 * Is the memory store outside git?
 *
 * The maintenance contract permits **Delete**, and justifies it with "git
 * history is the archive". That sentence is only true of a TRACKED file. A real
 * store of 509 learnings, 547 decisions and 66 solution entries sat entirely
 * untracked — `git ls-files` returned 0 — so every Delete was unrecoverable and
 * nothing said so. One line at session start is the cheapest place to say it.
 *
 * Asked as "is anything under the store tracked?", not "is it ignored?". An
 * un-ignored store nobody ever `git add`ed is just as unrecoverable, and an
 * ignore check calls that one healthy — the easy property standing in for the
 * one that matters, which is the defect this whole warning exists to name.
 *
 * Asked from INSIDE the store, not from the project root. Both shapes are
 * legitimate — the project's own repo tracking `.loop/memory/`, or a repo of its
 * own nested there so a company checkout carries no private notes — and only the
 * first is visible to `git ls-files` run at the root. Asking where the files are
 * answers for both.
 *
 * Outside a repo `git ls-files` exits non-zero, and that stays silent: a project
 * with no git at all has made a different choice, and a hook that lectures it
 * about recoverability every session is noise rather than a signal. A project
 * that switched git off for the store (`memoryGitOff`) made the same choice
 * explicitly, and stays silent for the same reason.
 */
function memoryUntracked(cwd) {
  const memDir = join(cwd, '.loop', 'memory');
  if (!existsSync(memDir) || memoryGitOff(cwd)) return false;
  try {
    const tracked = execFileSync('git', ['ls-files'], { cwd: memDir, encoding: 'utf8' });
    return tracked.trim() === '';
  } catch {
    return false; // no git at all — nothing this hook can usefully say
  }
}

function mdSlugs(dir) {
  try { return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, '')); }
  catch { return []; }
}

/** Trigger lines in an index, else tagged one-liners in the flat legacy file. */
function countEntries(memDir, root, legacyFile) {
  const idx = readIfExists(join(memDir, root, '_index.md'));
  const text = idx !== null ? idx : (legacyFile ? readIfExists(join(memDir, legacyFile)) : null);
  if (!text) return 0;
  return text.split('\n').filter((l) => /^-\s*(?:[LD]-|\[)/.test(l.trim())).length;
}

function memoryDigest(cwd) {
  const memDir = join(cwd, '.loop', 'memory');
  if (!existsSync(memDir)) return '';
  const learnings = countEntries(memDir, 'learnings', 'learnings.md');
  const decisions = countEntries(memDir, 'decisions', 'decisions.md');
  const solutions = mdSlugs(join(memDir, 'solutions'));
  const epics = mdSlugs(join(memDir, 'epics'));
  const slugList = solutions.length
    ? ` (${solutions.slice(0, MAX_SLUGS).join(', ')}${solutions.length > MAX_SLUGS ? ', …' : ''})`
    : '';
  return (
    `[loop-engineering] Project memory: ${learnings} learnings, ${decisions} decisions, ` +
    `${solutions.length} solution entr${solutions.length === 1 ? 'y' : 'ies'}${slugList}, ` +
    `${epics.length} epic rollup${epics.length === 1 ? '' : 's'} under .loop/memory/. ` +
    `Relevant entries auto-inject on each prompt — strong matches arrive with their body, ` +
    `weaker ones with the grep that opens it; account for each injected ID in the run's Recall: line. ` +
    `For deliberate recall read _index.md and grep by [type][area] tag (budget: 5). ` +
    `Capture ad-hoc findings as one-liners in .loop/memory/scratch/adhoc.md; ` +
    `distil with /loop-engineering:memory.\n`
  );
}

async function main() {
  if (hooksOff()) return 0;
  const input = await readStdinJson();
  const cwd = projectOf(input.cwd || process.cwd());

  let out = '';
  const state = loadState(cwd);
  if (state) {
    const { status, iteration = 0, max_iterations = 12, history = [], tier } = state.data;
    if (status === 'running' || status === 'stuck') {
      const last = history[history.length - 1];
      const lastLine = last ? ` Last: iter ${last.n} "${last.intent ?? last.approach ?? ''}" → ${last.verdict}.` : '';
      out +=
        `[loop-engineering] Open loop in this project: status=${status}, ` +
        `iteration ${iteration}/${max_iterations}${tier ? `, tier ${tier}` : ''}.${lastLine} ` +
        `Resume with /loop-engineering:loop (state: .loop/state.json — read it before doing loop work; never redo completed iterations).\n`;
    }
  }
  const run = runStanding(cwd);
  if (run) {
    const flag = run.run.data.hands_off ? ' --hands-off' : '';
    out +=
      `[loop-engineering] Open epic run in this project: "${run.run.data.epic}"` +
      `${run.run.data.hands_off ? ' (hands-off)' : ''}, ${run.done.length} of ${run.order.length} items done, ` +
      `next is item ${run.next.id}. Resume with /loop-engineering:run ${run.run.data.epic}${flag} — ` +
      `it reads .loop/run.json, skips pre-flight, and continues from the first pending item; ` +
      `the run-gate holds the session open until the backlog is done.\n`;
  }
  out += memoryDigest(cwd);
  if (memoryUntracked(cwd)) {
    out +=
      `[loop-engineering] nothing under .loop/memory/ is tracked by git, so a maintenance Delete cannot ` +
      `be recovered. ` +
      `The contract commits .loop/ by default — drop the \`.loop/\` line from .gitignore before the next ` +
      `/loop-engineering:memory pass. To keep run state out while still tracking the store, git cannot ` +
      `un-ignore a child of an ignored directory, so the parent must be \`.loop/*\` + \`!.loop/memory/\` ` +
      `+ \`.loop/memory/scratch/\`. To keep the store out of git on purpose, set ` +
      `\`{"memory":{"git":false}}\` in .loop/config.json (or LOOP_MEMORY_GIT=off) and this line stops.\n`;
  }

  if (gitBashOff(cwd)) {
    out +=
      `[loop-engineering] Git Bash is switched off for this project — the Bash tool is refused. Run commands with ` +
      `the PowerShell tool. Where a step says \`node "$CLAUDE_PLUGIN_ROOT"/scripts/<script>.mjs\`, run ` +
      `\`node "${join(PLUGIN_ROOT, 'scripts')}/<script>.mjs"\` — PowerShell does not expand $CLAUDE_PLUGIN_ROOT.\n`;
  }

  if (out) process.stdout.write(out);
  return 0;
}

main().then(leave).catch(() => process.exit(0));
