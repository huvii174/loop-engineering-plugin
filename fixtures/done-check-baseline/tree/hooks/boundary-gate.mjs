#!/usr/bin/env node
/**
 * boundary-gate — PreToolUse hook on Edit/Write/MultiEdit/NotebookEdit, Agent/Task and Bash.
 *
 * On Bash: refuses the call only when Git Bash is switched off for the project
 * (`gitBashOff` in lib.mjs) — on Windows the Bash tool runs in Git Bash, and a
 * project that switched it off runs commands with the PowerShell tool instead.
 * Every other Bash call passes untouched.
 *
 * While a loop is `running`, mechanically blocks edits to paths protected by a
 * `Do not touch:` line under `## Global boundaries` in .loop/goal.md. Upgrades
 * a Must-not boundary from verifier-caught (after the violation) to impossible
 * (before it). Deterministic glob match only; fail-open; LOOP_HOOKS_OFF=1 bypass.
 *
 * Boundary syntax in goal.md (backticks optional):
 *   ## Global boundaries
 *   - Do not touch: `src/legacy/**`
 *
 * `.loop/critique/` is blocked in every loop status: the tenth man's verdicts
 * are written by agent-track and loop-critique.mjs, so an edit there is the
 * designer rewriting the review of its own design.
 *
 * `.loop/scope/` is blocked the same way, and so is any Bash command whose text
 * names `.loop/scope` (a literal match — reads too): a verifier's scope is
 * written by agent-track at its stop and read by loop-record.mjs, so a hand in
 * between is the implementer supplying the files its own pass rests on. An edit
 * of `.loop/state.json` that would drop a `"scope_record": "required"` the file
 * holds is refused too — the marker is what makes a run record scope.
 *
 * On Agent/Task: with agent teams on, a plan-critic spawned with `name` runs as a
 * teammate, whose type the hooks see as its name and whose report travels by
 * SendMessage — agent-track records nothing, and the breaker refuses iteration 1
 * of a design the critic approved. Such a spawn is refused before it starts,
 * whether or not teams are on: the hook cannot see that setting reliably, and
 * the plain spawn costs one retry.
 */

import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { readStdinJson, hooksOff, loadState, readIfExists, globToRegex, mdSection, gitBashOff, PLUGIN_ROOT } from './lib.mjs';
import { CRITIQUE_DIR } from '../scripts/loop-critique.mjs';
import { SCOPE_DIR, SCOPE_MARKER } from '../scripts/loop-scope.mjs';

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
  const rest = [];
  let at = p;
  while (!existsSync(at) && dirname(at) !== at) { rest.unshift(basename(at)); at = dirname(at); }
  try { return join(realpathSync(at), ...rest); } catch { return p; }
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

async function main() {
  if (hooksOff()) return 0;
  const input = await readStdinJson();
  const cwd = input.cwd || process.cwd();

  if (input.tool_name === 'Bash') {
    const cmd = String(input.tool_input?.command ?? '');
    if (existsSync(join(cwd, '.loop')) && (foldCase ? cmd.toLowerCase() : cmd).includes(SCOPE_TEXT)) {
      process.stderr.write(
        `boundary-gate: this command names ${SCOPE_TEXT} — a verifier's scope is written by the agent-track hook at its stop ` +
        'and read by scripts/loop-record.mjs (--verifier-agent <id>), never by hand: not written, and not read or listed ' +
        'from the shell either. Record the pass with loop-record.mjs; it reports what the scope holds.\n'
      );
      return 2;
    }
    if (!gitBashOff(cwd)) return 0;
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
    const who = isPlanCritic(ti.subagent_type) ? 'plan-critic' : isArbiter(ti.subagent_type) ? 'tenth-man-arbiter' : null;
    if (!existsSync(join(cwd, '.loop')) || !who) return 0;
    if (!isSet(ti.name)) return 0;
    process.stderr.write(
      `boundary-gate: spawn loop-engineering:${who} as a plain subagent — drop \`name\`. ` +
      `With agent teams on, a named spawn runs as a teammate: its report never reaches the agent-track hook, so no ` +
      `${who === 'plan-critic' ? 'tenth-man round' : 'ruling'} is recorded and the breaker refuses iteration 1. Keep subagent_type, ` +
      `model, description and prompt; everything else in the call is unchanged.\n`
    );
    return 2;
  }

  const target = projectPath(cwd, input.tool_input || {});

  const probe = target && foldCase ? target.toLowerCase() : target;
  if (probe && probe.startsWith(`.loop/${CRITIQUE_DIR}/`)) {
    process.stderr.write(
      `boundary-gate: "${target}" is a tenth-man record — written by the agent-track hook or ` +
      `scripts/loop-critique.mjs, never by hand. To answer a REVISE, revise the design and ` +
      `spawn loop-engineering:plan-critic again; its next round is recorded beside this one.\n`
    );
    return 2;
  }
  if (probe && probe.startsWith(`${SCOPE_TEXT}/`)) {
    process.stderr.write(
      `boundary-gate: "${target}" is a verifier's scope — written by the agent-track hook when the verifier stops and ` +
      `read by scripts/loop-record.mjs, never by hand. To back a pass, re-run the verifier.\n`
    );
    return 2;
  }
  if (probe === '.loop/state.json' && ['Edit', 'Write', 'MultiEdit'].includes(input.tool_name)) {
    const before = readIfExists(join(cwd, '.loop', 'state.json'));
    // Marked as the recorder sees it, or as text (a file that does not parse yet).
    const was = before ? (markedValue(before) ?? MARKED.test(before)) : false;
    const after = was ? afterEdit(input.tool_name, input.tool_input || {}, before) : null;
    if (after !== null && markedValue(after) !== true) {
      process.stderr.write(
        `boundary-gate: after this edit .loop/state.json would not parse with a top-level "${SCOPE_MARKER}": "required". The marker makes this run ` +
        'record the files each pass rests on; scripts/loop-record.mjs writes state.json and keeps it. Keep the line.\n'
      );
      return 2;
    }
  }
  if (probe && /^\.loop\/epics\/[^/]+\/rulings\//.test(probe)) {
    process.stderr.write(
      `boundary-gate: "${target}" is a tenth-man ruling in the epic ledger — written by the agent-track hook or ` +
      `scripts/loop-critique.mjs, never by hand. The epic gate reads it with \`loop-critique.mjs deferred\`.\n`
    );
    return 2;
  }

  const state = loadState(cwd);
  if (!state || state.data.status !== 'running') return 0;

  const goal = readIfExists(join(cwd, '.loop', 'goal.md'));
  if (!goal) return 0;
  const section = mdSection(goal, 'Global boundaries');
  if (!section) return 0;

  const globs = [];
  for (const line of section.split('\n')) {
    const m = /do not touch:\s*`?([^`\n]+)`?/i.exec(line);
    if (m) globs.push(m[1].trim());
  }
  if (!globs.length) return 0;

  if (!target) return 0;

  for (const g of globs) {
    if (globToRegex(g).test(target)) {
      process.stderr.write(
        `boundary-gate: "${target}" is protected by a Global boundary in .loop/goal.md ` +
        `(Do not touch: ${g}). This edit is blocked while the loop is running. ` +
        `If the boundary is wrong, update .loop/goal.md deliberately (and record the ` +
        `decision) instead of working around it.\n`
      );
      return 2;
    }
  }
  return 0;
}

main().then((code) => process.exit(code)).catch(() => process.exit(0));
