#!/usr/bin/env node
/**
 * boundary-gate — PreToolUse hook on Edit/Write/MultiEdit/NotebookEdit, Agent/Task, Bash/Monitor/PowerShell and Read/Grep/Glob.
 *
 * On Bash, and on a Monitor command, which runs in Bash: refuses the call when Git Bash is switched off for the project
 * (`gitBashOff` in lib.mjs) — on Windows the Bash tool runs in Git Bash, and a
 * project that switched it off runs commands with the PowerShell tool instead.
 * On these and on PowerShell: refuses a command that reaches `.loop/scope/` (below).
 * On all three, while a loop is `running`: refuses a write to a locked file
 * (scripts/loop-lock.mjs), and a call that would show the hidden criteria.
 * Every other shell call passes untouched.
 *
 * While a loop is `running`, mechanically blocks edits to paths protected by a
 * `Do not touch:` line under `## Global boundaries` in .loop/goal.md. Upgrades
 * a Must-not boundary from caught by the verifier (after the violation) to
 * refused (before it), for the edit tools. Deterministic glob match only; fail-open; LOOP_HOOKS_OFF=1 bypass.
 *
 * Boundary syntax in goal.md (backticks optional):
 *   ## Global boundaries
 *   - Do not touch: `src/legacy/**`
 *
 * `.loop/critique/` is blocked in every loop status: the tenth man's verdicts
 * are written by agent-track and loop-critique.mjs, so an edit there is the
 * designer rewriting the review of its own design.
 *
 * `.loop/scope/` is blocked the same way, and so is any shell command that names
 * `.loop/scope` in its text or reaches it by a literal path form
 * (`reachesDir` in scripts/loop-scope.mjs) — reads too: a verifier's scope is
 * written by agent-track at its stop and read by loop-record.mjs, so a hand in
 * between is the implementer supplying the files its own pass rests on. An edit
 * of `.loop/state.json` that would drop a `"scope_record": "required"` the file
 * holds is refused too — the marker is what makes a run record scope.
 *
 * `.loop/hidden-criteria/` is shown to a `loop-verifier` alone while a loop is
 * `running`: a read of it by any tool above, or by a search over a directory
 * above it, is refused, and an edit of it for everyone (hidden.mjs).
 *
 * On Agent/Task: with agent teams on, a plan-critic spawned with `name` runs as a
 * teammate, whose type the hooks see as its name and whose report travels by
 * SendMessage — agent-track records nothing, and the breaker refuses iteration 1
 * of a design the critic approved. Such a spawn is refused before it starts,
 * whether or not teams are on: the hook cannot see that setting reliably, and
 * the plain spawn costs one retry.
 */

import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { readStdinJson, hooksOff, projectOf, loadState, readIfExists, gitBashOff, PLUGIN_ROOT, leave } from './lib.mjs';
import { CRITIQUE_DIR } from '../scripts/loop-critique.mjs';
import { addGate, doneCheck, formatProblems, isVerifier, OVER, reachesDir, realAsFar, SCOPE_DIR, SCOPE_MARKER, snapshotOf, within } from '../scripts/loop-scope.mjs';
import { addChanged, boundsTexts, changedFiles, HIDDEN_DIR, leadingCd, LINKABLE, LOCK_FILE, loopRoot, MAX_GOAL, MAX_MS, namedPlaces, noTouch, openWords, PLACES_MS, repeatsHidden, runningLock, shellWrites } from '../scripts/loop-lock.mjs';
import { commandSearches, hiddenAt, hiddenForCommand, mayRead, payloadOf, searchGlobs, spelledIn, toolShows, withWay } from './hidden.mjs';

const SCOPE_TEXT = `.loop/${SCOPE_DIR}`;
const MARKED = new RegExp(`"${SCOPE_MARKER}"\\s*:\\s*"required"`);
/** The marker as the recorder reads it: the parsed top-level value, not a text match. */
const markedValue = (text) => { try { return JSON.parse(text)?.[SCOPE_MARKER] === 'required'; } catch { return null; } };

/** The text an Edit/Write/MultiEdit would leave in a file whose current text is `before`, or null. */
function afterEdit(tool, ti, before) {
  if (tool === 'Write') return typeof ti.content === 'string' ? ti.content : null;
  const apply = (text, e) => {
    if (typeof e?.old_string !== 'string' || typeof e?.new_string !== 'string') return text;
    return e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
  };
  if (tool === 'Edit') return apply(before, ti);
  if (tool === 'MultiEdit' && Array.isArray(ti.edits)) return ti.edits.reduce(apply, before);
  return null;
}

/** A path with symlinks resolved as far as it exists — the file itself may not yet. */
function real(p) {
  if (p.length > 32_767) return p;                     // longer than a path can be, on any system
  return realAsFar(p);
}

/**
 * The edit target relative to the project, or null when there is none or it
 * lies outside. Resolved, not string-sliced: `./.loop/x`, `src/../.loop/x` and
 * a symlinked tmp prefix all name the same file, and a check that reads them
 * as different paths is a check with a side door.
 */
function projectPath(cwd, ti) {
  const raw = ti.file_path || ti.notebook_path;
  if (!raw) return null;
  const target = relative(real(resolve(cwd)), real(resolve(cwd, String(raw).split('\\').join('/'))))
    .split('\\').join('/');
  if (!target || target.startsWith('..')) return null; // outside the project — not ours to police
  return target;
}

/** Case-insensitive file systems (macOS, Windows) let `.LOOP/` name `.loop/`. */
const foldCase = process.platform === 'darwin' || process.platform === 'win32';

/** `plan-critic`, `loop-engineering:plan-critic` — the namespace varies by install. */
const isPlanCritic = (type) => typeof type === 'string' && /(^|:)plan-critic$/.test(type);
/** `tenth-man-arbiter`, `loop-engineering:tenth-man-arbiter`. */
const isArbiter = (type) => typeof type === 'string' && /(^|:)tenth-man-arbiter$/.test(type);
const isSet = (v) => typeof v === 'string' && v.trim() !== '';

/** The parsed test (verdict-integrity rows 7 and 8): which of `dirs` the command reaches. A throw in it allows: a hook must not block on its own error. */
function reached(tool, cmd, cwd, dirs, names, drop, roots) {
  try { return reachesDir(cmd, cwd, { dirs, names, drop, roots, ps: tool === 'PowerShell' }); } catch { return null; }
}

const TRY_MS = 2000;
const MAX_TRY = 4000;                                  // characters of a command that is tried
let trying = false;

/** `search` when the command passes with the way that refusal names put into it, else `alone`, which names none. So no form of a command is told a way that is then refused. */
function wayOut(input, cmd, ps) {
  const command = trying || cmd.length > MAX_TRY ? cmd : withWay(cmd, ps);
  if (command === cmd) return 'alone';
  const write = process.stderr.write;
  trying = true;
  process.stderr.write = () => true;
  try { return within(TRY_MS, () => decide({ ...input, tool_input: { ...input.tool_input, command } })) === 0 ? 'search' : 'alone'; } catch { return 'alone'; } finally { process.stderr.write = write; trying = false; }
}

const READERS = new Set(['Read', 'Grep', 'Glob']);

/** Says that a call would show the hidden criteria, and the way to the rest. */
function refuseHidden(kind) {
  process.stderr.write(
    `boundary-gate: ${HIDDEN_DIR}/ holds criteria of the running loop that the implementer does not see: ` +
    `this call would ${kind === 'write' ? 'change' : 'show'} them, and is blocked for the main session and every subagent${kind === 'write' ? '' : ' but loop-verifier (spawned without `name`)'}. ` +
    (kind === 'grep' ? 'Leave the directory out and run it again: glob "!**/hidden-criteria/**", after any other term of `glob` and a space. ' : '') +
    (kind === 'search' ? 'Leave the directory out, in each search the command runs here, and run it again: --exclude-dir=hidden-criteria for grep, -g "!**/hidden-criteria/**" as the last glob for rg (with --iglob in place of -g when the command has one), before a `--`. ' : '') +
    (kind === 'alone' ? 'It has a form for which no glob to add can be named. One search alone, with no other glob, runs: rg --hidden <pattern> . -g "!**/hidden-criteria/**", or grep -rn <pattern> . --exclude-dir=hidden-criteria. ' : '') +
    (kind === 'command' ? 'A word of it names the directory, by its path, by a wildcard that takes it in or in a text, and each such word is refused: name the other files themselves in place of a wildcard; a text that only names the directory goes into its file with the Write tool. ' : '') +
    'Work to the criteria in .loop/goal.md; the verifier judges the others.\n'
  );
  return 2;
}

/** The locks a call answers to: the project it starts in, and one it names. Two running loops are looked at, not more, for the time each takes. */
function locksFor(...from) {
  const out = [];
  const seen = new Set();
  let tried = 0;
  for (const at of from) {
    if (tried > 1) break;
    const root = at && loopRoot(at);
    if (!root || seen.has(root)) continue;
    seen.add(root);
    try { const l = runningLock(root); if (!l) continue; out.push(l); } catch { /* no lock: fail open */ }
    tried += 1;
  }
  return out;
}

/** Says which locked file a write names, and the way on. One under `Do not touch:` is the user's, from the shell too. */
function refuseLocked(rel, root) {
  if (theirs(root, rel)) return 2;
  let settled = true;                                  // the advice; the refusal does not hang on it
  try {
    const kept = snapshotOf(join(root, '.loop'), loadState(root).data.run_id);
    settled = rel === '.loop/goal.md' || !changedFiles({ ...kept, files: { '.loop/goal.md': kept.files['.loop/goal.md'] } }, root).length;
  } catch { /* no snapshot to compare with */ }
  const what = rel === '.loop/goal.md' ? 'the goal this run is judged by'
    : rel === `.loop/${LOCK_FILE}` ? 'the snapshot of the files this run may not change'
      : 'evidence a criterion of .loop/goal.md is judged on';
  process.stderr.write(
    `boundary-gate: "${rel}" is locked while the loop is running — it is ${what}. This write is blocked for the main session and for every subagent. ` +
    'Change the implementation, not the evidence; a new test beside it is allowed. ' +
    (rel === `.loop/${LOCK_FILE}` ? '' : 'If the file itself has to change, ' + (settled ? '' : 'the user has to settle first what changed in .loop/goal.md with no accepted reason, by a stop and a resume; then ') + 'ask: an `Unlock:` line with the reason in the iteration record, which opens it for one iteration once a ' +
      'loop-verifier accepts the reason (loop-engine skill, Unlocking a file). ') +
    (rel === '.loop/goal.md' ? 'One that has changed already with no accepted reason is the user\'s, by a stop and a resume. ' : '') +
    'A file the loop must edit is declared at design, under "## Global boundaries" in goal.md: ' +
    '- Editable: `<path>` (<reason>). A new goal over a run the user abandons: status `stopped-user`, then loop-archive.mjs run.\n'
  );
  return 2;
}

/** Refuses an edit of a file under one of the goal's `Do not touch:` lines while the loop runs. A goal that takes over a second to read refuses nothing. */
function doNotTouch(cwd, target) {
  const state = loadState(cwd);
  if (!state || state.data.status !== 'running') return false;

  if (!target) return false;
  const g = boundsTexts(join(cwd, '.loop'), state.data, readIfExists(join(cwd, '.loop', 'goal.md'), MAX_GOAL)).map((goal) => noTouch(goal, target, cwd)).find(Boolean);
  if (!g) return false;
  process.stderr.write(
    `boundary-gate: "${target}" is protected by a Global boundary in .loop/goal.md ` +
    `(Do not touch: ${g}). This edit is blocked while the loop is running. ` +
    `No reason a verifier accepts opens it: a boundary that is wrong is the user's to change, ` +
    `with the run stopped, and the run is then resumed.\n`
  );
  return true;
}

/** `doNotTouch`, given one second. */
function theirs(cwd, target) { try { return within(1000, () => doNotTouch(cwd, target)); } catch { return false; } }

/** The guards of one project's own files against an edit of `abs`: its records, its state and its `Do not touch:` lines. */
function refuseEdit(input, root, abs) {
  const real = projectPath(root, { file_path: abs });
  const named = relative(root, abs).split('\\').join('/');
  for (const target of new Set([real, named.startsWith('..') ? null : named])) if (target && refusePath(input, root, target)) return true; // `.loop` may be a link: the path as named counts too
  return false;
}

function refusePath(input, root, target) {
  const probe = foldCase ? target.toLowerCase() : target;
  if (probe.startsWith(`.loop/${CRITIQUE_DIR}/`)) {
    process.stderr.write(
      `boundary-gate: "${target}" is a tenth-man record — written by the agent-track hook or ` +
      `scripts/loop-critique.mjs, never by hand. To answer a REVISE, revise the design and ` +
      `spawn loop-engineering:plan-critic again; its next round is recorded beside this one.\n`
    );
    return true;
  }
  if (probe.startsWith(`${SCOPE_TEXT}/`)) {
    process.stderr.write(
      `boundary-gate: "${target}" is a verifier's scope — written by the agent-track hook when the verifier stops and ` +
      `read by scripts/loop-record.mjs, never by hand. To back a pass, re-run the verifier.\n`
    );
    return true;
  }
  if (probe === '.loop/state.json' && ['Edit', 'Write', 'MultiEdit'].includes(input.tool_name)) {
    const before = readIfExists(join(root, '.loop', 'state.json'));
    // Marked as the recorder sees it, or as text (a file that does not parse yet).
    const was = before ? (markedValue(before) ?? MARKED.test(before)) : false;
    const after = was ? afterEdit(input.tool_name, input.tool_input || {}, before) : null;
    if (after !== null && markedValue(after) !== true) {
      process.stderr.write(
        `boundary-gate: after this edit .loop/state.json would not parse with a top-level "${SCOPE_MARKER}": "required". The marker makes this run ` +
        'record the files each pass rests on; scripts/loop-record.mjs writes state.json and keeps it. Keep the line.\n'
      );
      return true;
    }
    // verdict-integrity item 5: an edit that makes the run `done` is held to the shared done check —
    // `done` is written by `loop-record.mjs --status done`. An edit that keeps an already-done status is
    // not a transition and is allowed. A throw in the check allows (fail open).
    let wasDone = false;
    try { wasDone = JSON.parse(before ?? '')?.status === 'done'; } catch { wasDone = false; }
    const next = wasDone ? null : afterEdit(input.tool_name, input.tool_input || {}, before ?? '');
    let parsed = null;
    try { parsed = next === null ? null : JSON.parse(next); } catch { parsed = null; }
    if (parsed && typeof parsed === 'object' && parsed.status === 'done') {
      let lines = null;
      let gateOnly = false;
      try {
        const goalText = readIfExists(join(root, '.loop', 'goal.md')) ?? '';
        const check = doneCheck({ state: parsed, goalText, root, files: 'all' });
        addChanged(check, snapshotOf(join(root, '.loop'), parsed.run_id), root, goalText);
        addGate(check, parsed);
        gateOnly = check.problems.every((p) => p.gate);
        if (check.problems.length) lines = formatProblems(check.problems);
      } catch { lines = null; }
      if (lines) {
        process.stderr.write(
          'boundary-gate: this edit makes .loop/state.json "done", but the done check refuses it:\n' +
          lines.map((l) => `  - ${l}`).join('\n') + '\n' +
          'Write done with `node "${CLAUDE_PLUGIN_ROOT}/scripts/loop-record.mjs" --status done`' + (gateOnly ? '.\n' : ', after the re-verification: ' +
          'a fresh loop-verifier on the named criteria, recorded --kind review-fix --criterion <ids> --verifier-agent <id>, and the review gate recorded again when one is on record (--review-gate).\n')
        );
        return true;
      }
    }
  }
  if (/^\.loop\/epics\/[^/]+\/rulings\//.test(probe)) {
    process.stderr.write(
      `boundary-gate: "${target}" is a tenth-man ruling in the epic ledger — written by the agent-track hook or ` +
      `scripts/loop-critique.mjs, never by hand. The epic gate reads it with \`loop-critique.mjs deferred\`.\n`
    );
    return true;
  }

  return theirs(root, target);
}

/** The whole decision, whatever the input, ends inside the hook's 20 s: one killed at its timeout refuses nothing either, only later. */
const TOTAL_MS = 17_000;

async function main() {
  if (hooksOff()) return 0;
  const input = await readStdinJson();
  try { return within(TOTAL_MS, () => decide(input)); } catch (e) { if (e === OVER) return 0; throw e; }
}

function decide(input) {
  const cwd = input.cwd || process.cwd();
  const home = projectOf(cwd);
  const inside = (abs) => existsSync(join(home, '.loop')) && projectPath(home, { file_path: abs }); // a project inside this one is a fixture; one outside it, a worktree or a neighbour, is asked for its own files

  if (READERS.has(input.tool_name)) {
    const kind = mayRead(input) ? null : toolShows(input.tool_name, input.tool_input || {}, cwd);
    return kind ? refuseHidden(kind) : 0;
  }

  if (['Bash', 'Monitor', 'PowerShell'].includes(input.tool_name)) {
    const cmd = String(input.tool_input?.command ?? '');
    const raw = input.tool_name === 'PowerShell' ? cmd.replace(/\\/g, '/') : cmd;
    const spelled = existsSync(join(home, '.loop')) && (foldCase ? raw.toLowerCase() : raw).includes(SCOPE_TEXT);
    const inBash = input.tool_name === 'Bash' || (input.tool_name === 'Monitor' && typeof input.tool_input?.command === 'string');
    const bashOff = !spelled && inBash && gitBashOff(home); // refused below in any case, so nothing is parsed for it
    const places = [leadingCd(cmd, cwd), ...namedPlaces(cmd, cwd)];
    let there = [];                                    // projects with hidden criteria, whoever asks
    try { there = hiddenForCommand(cmd, cwd); } catch { /* none known */ }
    const hidden = mayRead(input) ? [] : there;
    const globs = there.length ? searchGlobs(there) : null;
    const start = hidden.length && !loopRoot(cwd) ? places[0] ?? cwd : cwd; // outside any run the command's first `cd` says whose hidden criteria it reads, a project inside this directory's too
    const hit = spelled || bashOff ? null : reached(input.tool_name, cmd, start, hidden.length ? [SCOPE_TEXT, HIDDEN_DIR] : [SCOPE_TEXT], hidden.flatMap((h) => (h.files ?? []).map((f) => `${HIDDEN_DIR}/${f}`)), globs?.drop, [start, cwd, loopRoot(cwd), ...places.map((p) => p && loopRoot(p)).filter((r) => r && !inside(r))].filter(Boolean));
    // What no glob can settle comes first, so that the way a search's refusal names is open once it is taken.
    if (hit === HIDDEN_DIR || (hidden.length && !spelled && !hit && spelledIn(raw) > globs.spelled)) return refuseHidden('command');
    if (spelled || hit) {
      process.stderr.write(
        `boundary-gate: this command names ${SCOPE_TEXT} — a verifier's scope is written by the agent-track hook at its stop ` +
        'and read by scripts/loop-record.mjs (--verifier-agent <id>), never by hand: not written, and not read or listed ' +
        'from the shell either. Record the pass with loop-record.mjs; it reports what the scope holds.\n'
      );
      return 2;
    }
    if (!bashOff) {
      const ps = input.tool_name === 'PowerShell';
      const locks = locksFor(cwd, ...places);
      for (const { root, locked } of locks) {
        let rel = null;
        try { rel = shellWrites(cmd, { cwd, root, locked, ps, ms: (MAX_MS - PLACES_MS) / locks.length }); } catch { rel = null; }
        if (rel) return refuseLocked(rel, root);
      }
      const kinds = hidden.map((h) => commandSearches(h, cmd, cwd, ps));
      if (kinds.includes('command')) return refuseHidden('command');
      if (kinds.includes('search')) return refuseHidden(wayOut(input, cmd, ps));
      return 0;
    }
    process.stderr.write(
      'boundary-gate: Git Bash is switched off for this project ({"shell":{"gitBash":false}} in .loop/config.json, ' +
      'or LOOP_GIT_BASH=off). Run this command with the PowerShell tool instead. For a plugin script: ' +
      `node "${join(PLUGIN_ROOT, 'scripts', '<script>.mjs')}" <args> — the absolute path, since PowerShell does not ` +
      'expand "$CLAUDE_PLUGIN_ROOT".\n'
    );
    return 2;
  }

  if (input.tool_name === 'Agent' || input.tool_name === 'Task') {
    const ti = input.tool_input || {};
    if (isVerifier(ti.subagent_type) && existsSync(join(home, HIDDEN_DIR))) {
      const open = openWords(home);
      const shown = payloadOf(input, cwd, home).flatMap(({ where, text }) => repeatsHidden(home, text, open).map((s) => ({ ...s, where })));
      if (shown.length) {
        process.stderr.write(`boundary-gate: the payload holds the text of a hidden criterion: ${shown.map((s) => `${s.name} in ${s.where}, line ${s.line}`).join(', ')}. Name it by its id; the verifier reads the file itself.\n`);
        return 2;
      }
    }
    const who = isPlanCritic(ti.subagent_type) ? 'plan-critic' : isArbiter(ti.subagent_type) ? 'tenth-man-arbiter' : null;
    if (!existsSync(join(home, '.loop')) || !who) return 0;
    if (!isSet(ti.name)) return 0;
    process.stderr.write(
      `boundary-gate: spawn loop-engineering:${who} as a plain subagent — drop \`name\`. ` +
      `With agent teams on, a named spawn runs as a teammate: its report never reaches the agent-track hook, so no ` +
      `${who === 'plan-critic' ? 'tenth-man round' : 'ruling'} is recorded and the breaker refuses iteration 1. Keep subagent_type, ` +
      `model, description and prompt; everything else in the call is unchanged.\n`
    );
    return 2;
  }

  const named = input.tool_input?.file_path || input.tool_input?.notebook_path;
  if (named) {
    const abs = resolve(cwd, String(named).split('\\').join('/'));
    for (const root of new Set([home, loopRoot(cwd), inside(abs) ? null : loopRoot(dirname(abs))])) if (root && refuseEdit(input, root, abs)) return 2;
    if (hiddenAt(cwd, abs)) return refuseHidden('write');
    for (const { root, locked } of locksFor(cwd, dirname(abs))) {
      const rel = projectPath(root, { file_path: abs });
      const same = (a, b) => (foldCase ? a.toLowerCase() === b.toLowerCase() : a === b);
      const hit = (rel && locked.find((l) => same(l, rel))) || LINKABLE.find((l) => locked.includes(l) && same(real(join(root, l)), real(abs))); // `.loop`, or one of the two in it, may be a link
      if (hit) return refuseLocked(hit, root);
    }
  }
  return 0;
}

main().then(leave).catch(() => process.exit(0));
