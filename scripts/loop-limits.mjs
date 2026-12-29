#!/usr/bin/env node
/**
 * loop-limits — the values that decide when a run has to stop, held while it runs, and the user's command to change one.
 *
 *   node loop-limits.mjs [show] [--dir .loop]
 *   node loop-limits.mjs set [--max-iterations N] [--threshold name=N]… [--reset-breaker] [--cap N|none [--epic slug]] --reason "<why>" [--again]
 *   node loop-limits.mjs open-goal --reason "<why>"
 *   node loop-limits.mjs accept
 *   node loop-limits.mjs restore
 *
 * Exit codes:
 *   0  done
 *   1  refused — nothing written; stderr says what to fix
 *
 * All but `show` are the user's: boundary-gate refuses them to the agent, and a command typed with a leading `!`, or in a
 * terminal, does not pass that hook. What is held, from when until when and what is not covered is in the loop-engine skill,
 * Held limits.
 *
 * `.loop/limits.json` is the snapshot of one run, taken by loop-breaker.mjs as it lets the run begin and moved by
 * loop-record.mjs alone:
 *   held       the HELD fields of state.json, as JSON.parse gives them
 *   rest       its other fields, for `restore` only: what a lost state.json said besides
 *   goal       the text of goal.md the run is judged on
 *   next       a write in progress: `held`, `rest` and `goal` as they will be. The order is this file, state.json, this file
 *              again, so a crash between two of them leaves a state equal to one of the two, and a state.json from before is neither
 *   goal_open  the iteration `open-goal` was given at
 *   changes    what the user's command changed, and why
 *   follows    the run filed last before it, when that one did not end `done`
 *
 * The cap of an epic run is held in .loop/cap.json, by the epic's slug, because it outlives a run: `budget` and `done_at_start` of
 * run.json as the first item began under them, and the user's changes.
 */

import { existsSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as same } from 'node:util';
import { boxes, onCodexAlone, readFile, readText, sha256 } from './loop-scope.mjs';

export const LIMITS_FILE = 'limits.json';
/** In state.json from the first snapshot on: a run that carries it and has none was tampered with. */
export const LIMITS_MARKER = 'limits_record';
export const HELD = ['max_iterations', 'breaker_thresholds', 'breaker', 'breaker_reset_at_iteration', 'iteration', 'history', 'record_contract_since', 'run_id', 'host'];
const LOOSE = ['status', 'updated'];
const COUNTS = ['stagnation', 'frustration', 'noProgress', 'plateau'];
const DEFAULT_MAX = 12;                                // loop-breaker.mjs reads the same for a state without one
const MAX_FILE = 20 * 1024 * 1024;
const SELF = fileURLToPath(import.meta.url);

// ---------------------------------------------------------------- files

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** The JSON object in a file, null when it is gone, torn or holds anything else. */
export const readObject = (file) => { try { const v = JSON.parse(readText(file, MAX_FILE)); return isObject(v) ? v : null; } catch { return null; } };

/** Writes a file whole, or throws: a crash leaves the old text or the new one. `at`: the time it is to bear. */
export function writeWhole(file, data, at = null) {
  const tmp = `${file}.${process.pid}`;
  try { writeFileSync(tmp, isObject(data) && !Buffer.isBuffer(data) ? JSON.stringify(data, null, 2) + '\n' : data, { flag: 'wx' }); if (at) utimesSync(tmp, at, at); renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** state.json by the user's command: while the status is the same it bears the time it had, since memory-gate reads from it when the run stopped. */
function writeState(loopDir, state) {
  const file = join(loopDir, 'state.json');
  let at = null;
  try { if (readState(loopDir)?.status === state.status) at = statSync(file).mtime; } catch { /* it is gone */ }
  writeWhole(file, state, at);
}

export const readState = (loopDir) => readObject(join(loopDir, 'state.json'));

/** The snapshot of the run in `loopDir`, or null when there is none that can be read. */
export function limitsOf(loopDir) {
  const snap = readObject(join(loopDir, LIMITS_FILE));
  return snap && isObject(snap.held) ? snap : null;
}

const pick = (state, keep) => Object.fromEntries(Object.entries(state).filter(([k]) => keep(k)));
const heldOf = (state) => pick(state, (k) => HELD.includes(k));
const restOf = (state) => ({ ...pick(state, (k) => !HELD.includes(k) && !LOOSE.includes(k)), [LIMITS_MARKER]: 'required' });

/** goal.md as bytes, null when it is gone or cannot be read. */
const goalBytes = (loopDir) => { try { return readFile(join(loopDir, 'goal.md'), MAX_FILE); } catch { return null; } };
/** The text of bytes that are UTF-8, else null. */
const textOf = (bytes) => { const text = bytes.toString('utf8'); return Buffer.from(text).equals(bytes) ? text : null; };
const kept = (bytes) => (bytes === null ? null : textOf(bytes) ?? { base64: bytes.toString('base64') });
const bytesOf = (goal) => (goal === null || goal === undefined ? null : Buffer.from(typeof goal === 'string' ? goal : goal.base64, typeof goal === 'string' ? 'utf8' : 'base64'));
/** A goal without its ticks, which the recorder makes and nothing is judged by. */
const unticked = (bytes) => (bytes === null ? null : boxes(textOf(bytes) ?? bytes.toString('latin1'), () => ' '));
const sameGoal = (a, b) => unticked(a) === unticked(b);

// ---------------------------------------------------------------- what is held

/** Whether the run in `loopDir` is held, by what is on disk; `state` null when state.json is gone or torn. */
export const isHeld = (loopDir, state) => state?.status !== 'done' && (!!limitsOf(loopDir) || state?.[LIMITS_MARKER] === 'required');

/** `held`, or `next` when a write was cut off after state.json: whichever the state is. */
const standing = (snap, state) => (snap.next && same(snap.next.held, heldOf(state)) ? snap.next : snap);

/** Whether the count and the entries agree. A run where they do not is not held yet: it can still be put right by hand. */
const agrees = (state) => Number(state.iteration ?? 0) === (Array.isArray(state.history) ? state.history.length : 0);

/** One `open-goal` is good for one stop: it counts only at the iteration it was given at. */
export const opened = (snap, state) => Number.isInteger(snap?.goal_open) && snap.goal_open === Number(state?.iteration ?? 0);
export const goalOpen = (snap, state) => opened(snap, state) && !['running', 'done'].includes(state?.status);

const goalChanged = (loopDir, snap) => {
  const now = goalBytes(loopDir);
  return [snap.goal, snap.next?.goal].some((g) => g !== undefined && sameGoal(bytesOf(g), now)) ? [] : [{ field: 'goal.md', held: bytesOf(snap.goal), found: now }];
};

/**
 * What differs from the held values: `[{ field, held, found }]`, or `[{ field: 'limits.json', gone: true }]`. goal.md is among them beside
 * any other field, so that a stop shows all that `accept` takes, and alone where the run would be resumed on it (`resume`, on a stopped run).
 * `state` is state.json as JSON.parse gives it. A run that was never held differs in nothing, nor does one on Codex, which has no hook.
 */
export function limitsChanged(loopDir, state, { resume = false } = {}) {
  if (!isObject(state) || onCodexAlone(state)) return [];
  const [snap, epic] = [limitsOf(loopDir), epicOf(loopDir, state)];
  const cap = epic ? capChanged(loopDir, epic) : [];
  if (!snap) return state[LIMITS_MARKER] === 'required' ? [{ field: LIMITS_FILE, gone: true }, ...cap] : cap;
  const [was, now] = [standing(snap, state).held, heldOf(state)];
  const out = [...HELD.filter((k) => !same(was[k], now[k])).map((k) => ({ field: k, held: was[k], found: now[k] })), ...cap];
  if (!out.length && opened(snap, state)) return out;
  return out.length || (resume && !['running', 'done'].includes(state.status)) ? [...out, ...goalChanged(loopDir, snap)] : out;
}

/**
 * Takes the snapshot of a run that goes on, or brings it up to date as a stopped run is resumed. Returns the state with its marker,
 * or as it was when nothing is held. The caller writes state.json after it and has asked `limitsChanged` before.
 */
export function hold(loopDir, state) {
  if (onCodexAlone(state)) return state;
  const snap = limitsOf(loopDir);
  if (!snap && !agrees(state)) return state;
  const follows = snap ? null : followsOf(loopDir);
  const { next, goal_open, ...was } = snap ?? { sealed: new Date().toISOString(), ...(follows && { follows }), changes: [] };
  const run = runOf(loopDir);
  if (!snap && run && itemId(run.budget) !== null && run.epic && run.epic === epicOf(loopDir, state) && !capOf(loopDir, run.epic)) putCap(loopDir, run.epic, capIn(run));
  writeWhole(join(loopDir, LIMITS_FILE), { run_id: state.run_id ?? null, ...was, held: heldOf(state), rest: restOf(state), goal: kept(goalBytes(loopDir)) });
  return { ...state, [LIMITS_MARKER]: 'required' };
}

/**
 * Writes state.json, and moves the snapshot with it: `next` first, then what `between` writes, then the state, then `next` folded in.
 * `goal` is the text the run is judged on from here, when that changes; `change` is what the user's command did.
 */
export function saveState(loopDir, state, { goal, change, between } = {}) {
  const snap = limitsOf(loopDir);
  const file = join(loopDir, LIMITS_FILE);
  const now = () => ({ held: heldOf(state), rest: restOf(state) });
  let was = null;
  if (snap) {
    const { next, ...rest } = snap;                    // one left by a crash: folded in when the state is it, gone when not
    was = { ...rest, ...(standing(snap, readState(loopDir) ?? {}) === next && next) };
    if (!opened(was, state)) delete was.goal_open;     // spent, and not to come true again at an earlier iteration
    writeWhole(file, { ...was, next: { ...now(), goal: goal === undefined ? next?.goal ?? snap.goal : kept(goal) } });
  }
  between?.();
  if (change) writeState(loopDir, state); else writeWhole(join(loopDir, 'state.json'), state);
  if (snap) writeWhole(file, { ...was, ...now(), goal: goal === undefined ? snap.next?.goal ?? snap.goal : kept(goal), run_id: state.run_id ?? null, changes: [...(was.changes ?? []), ...(change ? [change] : [])] });
}

/** The text of goal.md the run in `loopDir` is judged on, `now` when none is held: the evaluator lock is taken a call later than the limits. */
export function heldGoal(loopDir, now) {
  const goal = limitsOf(loopDir)?.goal;
  return typeof goal === 'string' ? goal : now;
}

/** The goal a record leaves the run judged on: the text on disk when only ticks part it from the held one, or when the lock took it in. */
export function recordedGoal(loopDir, before, after, lock) {
  const snap = limitsOf(loopDir);
  if (!snap) return undefined;
  const now = after === before ? goalBytes(loopDir) : Buffer.from(after);
  return now && (sameGoal(now, bytesOf(snap.goal)) || lock?.files?.['.loop/goal.md'] === sha256(now)) ? now : undefined;
}

// ---------------------------------------------------------------- the cap of an epic run, and the run before

export const CAP_FILE = 'cap.json';
const CAP_FIELDS = ['budget', 'done_at_start'];

/** A whole number from model-written JSON or a table cell: "2" and 2 are the same; null when it is not one. */
function wholeNumber(v) {
  const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? ''), 10);
  return Number.isInteger(n) ? n : null;
}

/** A backlog row id — `0` is a row (an epic's baseline item), so ids are ≥ 0. */
export function rowId(v) {
  const n = wholeNumber(v);
  return n !== null && n >= 0 ? n : null;
}

/** A positive count (run.json `budget`): 0 or less means no budget. */
function itemId(v) {
  const n = wholeNumber(v);
  return n !== null && n > 0 ? n : null;
}

/**
 * Rows of the FIRST backlog table in the text: `{ id, title, status }` (id ≥ 0 —
 * row `0` is a row), status being the leading word of the Status cell, lowercased,
 * once `` ` * _ `` are gone ("**done**", "Done (…)", "done." read `done`;
 * "✅ done" and "[x] done" do not — the rule loop-close.mjs applies, D-eci-026). The cell is model-written
 * prose ("designed (pre-compiled, awaiting sub-goal 1)"), and the loop's close
 * step writes its leading word — `done`, `stuck`, `pending` — so the leading
 * word is the contract and the rest is commentary. Fenced blocks are skipped,
 * the table ends at its first non-table line, and a duplicate id keeps its
 * first row — a later table cannot rewrite the backlog.
 */
export function parseBacklog(text) {
  if (!text) return null;
  const rows = [];
  const seen = new Set();
  let cols = null;
  let fence = false;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    if (!line.startsWith('|')) { if (cols) break; continue; }
    const cells = line.slice(1, line.endsWith('|') ? -1 : undefined)
      .split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
    if (!cols) {
      const lower = cells.map((c) => c.toLowerCase());
      const id = lower.indexOf('#');
      const status = lower.indexOf('status');
      if (id === -1 || status === -1) continue;
      const title = lower.findIndex((c) => /sub-?goal|item|title/.test(c));
      cols = { id, status, title: title === -1 ? id + 1 : title };
      continue;
    }
    if (/^:?-+:?$/.test(cells[0] ?? '')) continue; // the |---| rule
    const id = rowId(cells[cols.id]);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    // The leading word once `` ` * _ `` are gone — the same rule as loop-close.mjs's isDone (D-eci-026):
    // `✅ done`, `[x] done` and `~~x~~ done` do not open with `done`, so they are not done.
    const statusCell = (cells[cols.status] ?? '').replace(/[`*_]/g, '').trim();
    const status = (statusCell.split(/[\s(,;:/.!]+/)[0] || 'pending').toLowerCase();
    rows.push({ id, title: cells[cols.title] ?? '', status });
  }
  return cols ? rows : null;
}

export const EPIC_LINK = /^\s*Epic:\s*(\S+)\s*—\s*backlog item #(\d+)/;
/** The `Epic: <slug> — backlog item #N` line of a goal.md's text, or null — no other shape is read. */
export function epicLinkOf(text) {
  const m = (text ?? '').match(new RegExp(EPIC_LINK.source, 'm'));
  return m ? { slug: m[1], item: Number(m[2]) } : null;
}

const plainName = (v) => (typeof v === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(v.trim()) ? v.trim() : null);
const textIn = (file) => { try { return readText(file, MAX_FILE); } catch { return null; } };
/** The epic a run belongs to by its state.json, else by its goal.md; null for one that ties itself to none, which no cap holds. */
const epicOf = (loopDir, state) => plainName(state?.epic) ?? plainName(epicLinkOf(textIn(join(loopDir, 'goal.md')))?.slug);
const runOf = (loopDir) => { const run = readObject(join(loopDir, 'run.json')); return run && { ...run, epic: plainName(run.epic) }; };
const capsOf = (loopDir) => readObject(join(loopDir, CAP_FILE)) ?? {};
/** What cap.json holds of an epic: a cap, or that the user took it away, which holds nothing and is kept for `show`. */
const entryOf = (caps, epic) => (epic && Object.hasOwn(caps, epic) && isObject(caps[epic]) ? caps[epic] : null);
const capOf = (loopDir, epic) => { const cap = entryOf(capsOf(loopDir), epic); return cap && itemId(cap.budget) !== null ? cap : null; };
/** The cap a run.json says, read against the held one: a budget that is none is null, and a count that is left out is the held one's, else 0. The one reader of the two fields. */
const capIn = (run, cap) => ({ budget: itemId(run.budget), done_at_start: Number.isInteger(run.done_at_start) ? run.done_at_start : cap?.done_at_start ?? 0 });
/** The fields in which `run` says another cap than the held one. */
const capDiffers = (cap, run) => CAP_FIELDS.filter((k) => cap[k] !== capIn(run, cap)[k]);
const doneRows = (loopDir, epic) => parseBacklog(textIn(join(loopDir, 'epics', epic, 'backlog.md')))?.filter((r) => r.status === 'done').length ?? null;

function putCap(loopDir, epic, cap) {
  const { [epic]: was, ...others } = capsOf(loopDir);
  const all = cap ? { ...others, [epic]: { ...was, ...cap } } : others;
  if (Object.keys(all).length) writeWhole(join(loopDir, CAP_FILE), all); else rmSync(join(loopDir, CAP_FILE), { force: true });
}
/** Lets go of the cap of an epic that is filed. */
export const dropCap = (loopDir, epic) => { if (entryOf(capsOf(loopDir), epic)) putCap(loopDir, epic, null); };

/** Where an epic stands under its cap: the held one, or before one is, that of a run.json that names it. `{ budget, done_at_start, done, spent }`, null without a cap. Every row that is done counts, whatever the run's order holds. */
export function capStanding(loopDir, epic) {
  const run = runOf(loopDir);
  const cap = capOf(loopDir, epic) ?? (run && run.epic === epic ? capIn(run) : null);
  if (!cap || itemId(cap.budget) === null) return null;
  const done = doneRows(loopDir, epic) ?? 0;
  return { budget: cap.budget, done_at_start: cap.done_at_start, done, spent: done - cap.done_at_start >= cap.budget };
}

/** What run.json says of the cap of `epic` other than what is held. Nothing while it is gone: the held one counts then. */
function capChanged(loopDir, epic) {
  const [cap, run] = [capOf(loopDir, epic), runOf(loopDir)];
  if (!cap || !run || run.epic !== epic) return [];
  return capDiffers(cap, run).map((k) => ({ field: k, held: cap[k], found: capIn(run, cap)[k] }));
}

/** Whether a run has begun: it is held, has a record, is running, or was, under a version that held nothing (the evaluator lock names it then). */
const begun = (loopDir, state) => !!limitsOf(loopDir) || !!state[LIMITS_MARKER] || Number(state.iteration ?? 0) > 0 || state.status === 'running'
  || (state.run_id !== undefined && readObject(join(loopDir, 'lock.json'))?.run_id === state.run_id);
/** The cap in the way of a run that has not begun, or null. One that has begun goes on. */
export function pastCap(loopDir, state) {
  if (!isObject(state) || onCodexAlone(state) || begun(loopDir, state)) return null;
  const epic = epicOf(loopDir, state);
  const at = epic && capStanding(loopDir, epic);
  return at?.spent ? { epic, ...at } : null;
}
export const capText = (loopDir, { epic, budget, done, done_at_start }) => `the cap of ${epic} is spent: ${done - done_at_start} of ${budget} items are done since it was set. No new item begins, and this one is left as it is. ${wayPast(loopDir, {}, 'cap-spent', epic)}`;

/** What an edit that leaves `after` in run.json would change of a held cap: `{ field, epic, cap, items }`, `{ field: 'text' }` when it would not parse, else null. `items` is the budget it asks for. */
export function capByEdit(loopDir, before, after) {
  if (after === null || after === before || !capped(loopDir)) return null;
  let now;
  try { now = JSON.parse(after); } catch { return { field: 'text' }; }
  const epic = isObject(now) ? plainName(now.epic) : null;
  const cap = capOf(loopDir, epic);
  const field = cap && capDiffers(cap, now)[0];
  return field ? { field, epic, cap, items: capIn(now).budget ?? 'none' } : null;
}
/** Whether any epic has a cap. */
const capped = (loopDir) => Object.keys(capsOf(loopDir)).some((epic) => capOf(loopDir, epic));
/** The files of the cap a shell command may not write: run.json among them when its epic has one, or it cannot be read and any has. A new one may be of any epic, and the breaker compares it. */
export function capFiles(loopDir) {
  if (!Object.keys(capsOf(loopDir)).length) return [];
  const run = runOf(loopDir);
  return [CAP_FILE, ...((run ? capOf(loopDir, run.epic) : existsSync(join(loopDir, 'run.json')) && capped(loopDir)) ? ['run.json'] : [])];
}
/** The user's line for another cap: of `epic`, and of `items` where that is known. */
export const capLine = (loopDir, epic, items = '<items from now>') => commandLine(loopDir, `set --cap ${items}${epic ? ` --epic ${epic}` : ''} --reason "<why>"`);

/** When the run in `at` was filed. An earlier version wrote no time: `updated` says it then, and where that is a day alone, the directory if it was last written about then, in any time zone and up to the next day, else the end of the day. */
function filedAt(at, state, limits) {
  const t = String(limits?.archived ?? state.updated ?? '');
  if (!/^\d{4}-\d\d-\d\d$/.test(t)) return Date.parse(t) || 0;
  let made = 0;
  try { made = statSync(at).mtimeMs; } catch { /* the day it is */ }
  const day = Date.parse(t);
  const hour = 3600 * 1000;
  return made >= day - 14 * hour && made < day + 48 * hour ? made : day + 24 * hour - 1 || 0;
}
/**
 * The run filed last when it did not end `done`, with how many such runs stand in a row; its figures are those it was held to. A run filed by
 * this version says what it followed; one of an earlier version does not, and the count goes on with the run filed before it.
 */
function followsOf(loopDir) {
  let names = [];
  try { names = readdirSync(join(loopDir, 'archive')).filter((n) => !n.startsWith('.')).sort(); } catch { return null; } // `.staging-…` is the run being filed
  const filed = names.map((name) => {
    const at = join(loopDir, 'archive', name);
    const [state, limits] = ['state.json', LIMITS_FILE].map((f) => readObject(join(at, f)));
    return state && { at: filedAt(at, state, limits), state: { ...state, ...limits?.held }, limits };
  }).filter(Boolean).sort((a, b) => b.at - a.at);
  const last = filed[0]?.state;
  if (!last || last.status === 'done') return null;
  let [count, sum] = [0, 0];
  for (const { state, limits } of filed) {
    if (state.status === 'done') break;
    count += 1 + (limits?.follows?.count ?? 0);
    sum += (Number(state.iteration) || 0) + (limits?.follows?.sum ?? 0);
    if (limits) break;
  }
  return { run_id: last.run_id ?? null, status: last.status ?? null, iteration: Number(last.iteration) || 0, max_iterations: last.max_iterations ?? DEFAULT_MAX, count, sum };
}
/** What the archive writes beside a run it files: when, and for one that was never held, the run before it too, so that the next can count them. */
export const filing = (loopDir, state, limits) => ({ ...(limits ?? { run_id: state.run_id ?? null, follows: followsOf(loopDir) ?? undefined }), archived: new Date().toISOString() });
const word = (v) => String(v).replace(/[^\w.-]/g, '').slice(0, 100);  // of a file that may be anybody's
export const followsText = (f) => (f ? `FOLLOWS ${word(f.run_id)} — ${word(f.status)}, ${word(f.iteration)}/${word(f.max_iterations)} iterations${f.count > 1 ? `; ${word(f.count)} unfinished runs in a row, ${word(f.sum)} iterations` : ''}` : null);

// ---------------------------------------------------------------- words

/** A path as one word of a shell. */
const quoted = (path) => (/["$`\\]/.test(path) && process.platform !== 'win32' ? `'${path.split("'").join("'\\''")}'` : `"${path}"`);

/** The user's command as a line that runs as it stands, from any directory. */
export const commandLine = (loopDir, words) => `  node ${quoted(SELF)} ${words} --dir ${quoted(resolve(loopDir))}`;
export const TYPED = 'The user types it, here with a leading `!` or in any terminal:';

const WHOLE = 200;                                     // characters of a value printed as it is
const [LEAD, TAIL] = [40, 120];                        // of a longer one, around the place where two part
/** Two different values as two different texts: of long ones, the part where they part. */
function pair(x, y) {
  const [a, b] = [x, y].map((v) => (v === undefined ? 'nothing' : JSON.stringify(v)).replace(/[\u007f-\u00a0\u00ad\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`));
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  const from = Math.max(0, at - LEAD);
  return [a, b].map((t) => (t.length <= WHOLE ? t : `${from ? '…' : ''}${t.slice(from, at + TAIL)}${t.length > at + TAIL ? '…' : ''}`));
}

/** One difference in words: `<field>: held …, found …`; of a history each entry and key that differs, of goal.md the first line. */
function shown({ field, held, found, gone }, [a, b] = ['held', 'found']) {
  if (gone) return `.loop/${field} is gone or cannot be read: what this run was held to is not known`;
  const both = (x, y) => { const [s, t] = pair(x, y); return `${a} ${s}, ${b} ${t}`; };
  if (field === 'goal.md') {
    if (!held || !found) return `${field}: ${a} ${held ? 'a text' : 'nothing'}, ${b} ${found ? 'a text' : 'nothing'}`;
    const [x, y] = ['utf8', 'latin1'].map((as) => [held, found].map((bytes) => boxes(bytes.toString(as), () => ' ').split('\n'))).find(([s, t]) => !same(s, t));
    const at = Array.from({ length: Math.max(x.length, y.length) }, (_, i) => i).find((i) => x[i] !== y[i]);
    return `${field}: they part at line ${at + 1}: ${both(x[at], y[at])}`;
  }
  if (field !== 'history' || !Array.isArray(held) || !Array.isArray(found)) return `${field}: ${both(held, found)}`;
  const lines = Array.from({ length: Math.max(held.length, found.length) }, (_, i) => [i + 1, held[i], found[i]]).filter(([, x, y]) => !same(x, y)).flatMap(([n, x, y]) => (isObject(x) && isObject(y)
    ? [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => !same(x[k], y[k])).map((k) => `  entry ${n}, ${k}: ${both(x[k], y[k])}`)
    : [`  entry ${n}: ${both(x, y)}`]));
  return [`${field}: ${a} ${held.length} entries, ${b} ${found.length}`, ...lines].join('\n');
}

/** What a stop over changed limits says: each difference, and the ways on that work. */
export function changedText(loopDir, changed) {
  const gone = changed.some((c) => c.gone);
  const state = readState(loopDir);
  const odd = state && !agrees(state);
  const noGoal = changed.some((c) => c.field === 'goal.md' && c.found === null);
  return [
    ...changed.map((c) => shown(c)),
    `Neither the recorder nor the user's command wrote that. ${gone ? 'The run goes on with the values it has now once the user accepts them.' : 'The user accepts it, or has what was held put back.'} ${gone ? (odd ? 'Before that the user makes iteration and history agree, in an editor. ' : '') : odd ? 'Here that is restore: accept is refused while iteration and history disagree. ' : noGoal ? 'Here that is restore, or accept once goal.md is there again. ' : ''}${TYPED}`,
    commandLine(loopDir, 'accept'),
    ...(gone ? [] : [commandLine(loopDir, 'restore')]),
  ].join('\n');
}

const raisedOnce = (snap) => !!snap?.changes?.some((c) => c.raised);
const raise = (loopDir) => `set --max-iterations <new>${raisedOnce(limitsOf(loopDir)) ? ' --again' : ''}`;

/** The line that answers a stop of the breaker, or null when no limit does. */
export function wayPast(loopDir, state, reason, epic) {
  if (onCodexAlone(state)) return null;
  const fill = `To go on: fill in the angle brackets and show the user this line. ${TYPED}\n`;
  if (reason === 'cap-spent') return fill + capLine(loopDir, epic);
  const words = reason === 'max-iterations' ? `${raise(loopDir)} --reason "<why>"`
    : ['stagnation', 'frustration', 'no-progress', 'plateau'].includes(reason) ? 'set --reset-breaker --reason "<what changed>"' : null;
  return words && fill + commandLine(loopDir, words);
}

/** For a state.json that cannot be read: how the user gets it back, or null when nothing is held. */
export const wayBack = (loopDir) => (limitsOf(loopDir) ? `This run is held, and what its state.json said is kept in .loop/${LIMITS_FILE}. The user's command writes it back, as a stopped run. ${TYPED}\n${commandLine(loopDir, 'restore')}` : null);

// ---------------------------------------------------------------- the hook's questions

/**
 * What an edit that leaves `after` in state.json would change of what is held: a field's name, `text` when it would not parse, else null.
 * Compared with the file as it is (`before`), so that a status can still be written after a change, and with the snapshot when it is gone.
 */
export function heldByEdit(loopDir, before, after) {
  const parsed = (text) => { try { const v = JSON.parse(text); return isObject(v) ? v : null; } catch { return null; } };
  const was = parsed(before ?? '');
  if (after === null || after === before || !isHeld(loopDir, was)) return null;
  const snap = limitsOf(loopDir);
  if (!was && !snap) return null;
  const now = parsed(after);
  if (!now) return 'text';
  const base = was ?? { ...snap.rest, ...snap.held, [LIMITS_MARKER]: 'required' };
  return ['run_id', ...HELD, LIMITS_MARKER, ...(was ? [] : ['scope_record'])].find((k) => !same(base[k], now[k])) ?? null;
}

/** The way on after such a refusal. */
export function wayAround(loopDir, field) {
  const state = readState(loopDir);
  if (!state) return wayBack(loopDir);
  const changed = limitsChanged(loopDir, state, { resume: field === 'goal.md' });
  if (changed.length) return `It was changed already:\n${changedText(loopDir, changed)}`;
  if (field === 'text') return 'After it the file would hold no JSON object. Make an edit that leaves one.';
  if (field === 'run_id') return `A new run begins once this one is filed: loop-archive.mjs run --id ${JSON.stringify(state.run_id ?? '<a name for it>')}, after a stop.`;
  if (['iteration', 'history', 'record_contract_since'].includes(field)) return 'loop-record.mjs alone writes it, one record at a time.';
  const words = { 'goal.md': 'open-goal', max_iterations: raise(loopDir), breaker_thresholds: 'set --threshold <name>=<number>', breaker: 'set --threshold <name>=<number>', breaker_reset_at_iteration: 'set --reset-breaker' }[field];
  return words ? `If it has to change, fill in the angle brackets and show the user this line. ${TYPED}\n${commandLine(loopDir, `${words} --reason "<why>"`)}` : 'It stays as it was when the run began.';
}

// ---------------------------------------------------------------- the user's command

const USAGE = `loop-limits: show | set | open-goal | accept | restore   [--dir .loop]
  set        --max-iterations N, --threshold <name>=N, --reset-breaker, --cap N (items from now) or none, with --epic <slug> when it is not the epic at hand; --reason "<why>" is required, a second raise of max_iterations in one run needs --again
  open-goal  --reason "<why>": goal.md is open for this stop, until the run goes on
  accept     what was changed in another way becomes what is held
  restore    what is held is written back
`;

class Refused extends Error {}
const refuse = (text) => { throw new Refused(text); };

const FLAGS = { '--dir': 'value', '--reason': 'value', '--max-iterations': 'value', '--threshold': 'list', '--reset-breaker': 'flag', '--again': 'flag', '--cap': 'value', '--epic': 'value' };
const ALLOWED = { show: [], accept: ['--reason'], restore: ['--reason'], 'open-goal': ['--reason'], set: ['--reason', '--max-iterations', '--threshold', '--reset-breaker', '--again', '--cap', '--epic'] };

function parse(argv) {
  const words = [];
  const got = { '--threshold': [] };
  for (let i = 0; i < argv.length; i += 1) {
    const [flag, glued] = /^--[a-z-]+=/.test(argv[i]) ? [argv[i].slice(0, argv[i].indexOf('=')), argv[i].slice(argv[i].indexOf('=') + 1)] : [argv[i]];
    if (!flag.startsWith('--')) { words.push(flag); continue; }
    const kind = FLAGS[flag] ?? refuse(`unknown flag ${flag}.`);
    if (kind === 'flag') { got[flag] = true; continue; }
    const value = glued ?? argv[i += 1];
    if (value === undefined || value.startsWith('--')) refuse(`${flag} needs a value.`);
    if (kind === 'list') got[flag].push(value);
    else if (got[flag] !== undefined) refuse(`${flag} is given twice.`);
    else got[flag] = value;
  }
  if (words.length > 1) refuse(`one word at a time, got ${words.join(' ')}.`);
  const word = words[0] ?? 'show';
  const allowed = ALLOWED[word] ?? refuse(`unknown word ${word}.`);
  for (const flag of Object.keys(got)) if (flag !== '--dir' && (flag !== '--threshold' || got[flag].length) && !allowed.includes(flag)) refuse(`${flag} does not go with ${word}.`);
  return { word, got, dir: resolve(got['--dir'] ?? '.loop') };
}

const count = (flag, text) => (/^\d+$/.test(text) && Number(text) > 0 ? Number(text) : refuse(`${flag} takes a whole number above 0, got ${JSON.stringify(text)}.`));

function threshold(text) {
  const [, name, value] = /^(\w+)=(.+)$/.exec(text) ?? refuse(`--threshold takes <name>=<number>, got ${JSON.stringify(text)}.`);
  if (COUNTS.includes(name)) return [name, count(`--threshold ${name}`, value)];
  if (name !== 'similarity') refuse(`no threshold is called ${name}: ${[...COUNTS, 'similarity'].join(', ')}.`);
  const ratio = Number(value);
  return ratio > 0 && ratio <= 1 ? [name, ratio] : refuse(`--threshold similarity takes a number above 0 and up to 1, got ${JSON.stringify(value)}.`);
}

const changeLine = (c) => `${c.at} ${c.what}${c.reason ? ` — ${c.reason}` : ''}`;
/** The epic whose cap the command means: the run's own, else the one run.json names, else the active one. */
const epicAt = (dir, state) => (state && epicOf(dir, state)) || runOf(dir)?.epic || plainName(textIn(join(dir, 'active-epic'))?.split('\n')[0]);

function show({ dir }) {
  const [state, snap] = [readState(dir), limitsOf(dir)];
  const epic = epicAt(dir, state);
  const ofCap = [...new Set([epic, ...Object.keys(capsOf(dir))])].filter(Boolean).flatMap((e) => { // the epic at hand first
    const at = capStanding(dir, e);
    return [...(at ? [`cap of ${e}: ${at.budget} items from ${at.done_at_start} done on, ${at.done} are done${at.spent ? ': spent' : ''}${capOf(dir, e) ? '' : '; not held yet'}`] : []), ...(entryOf(capsOf(dir), e)?.changes ?? []).map(changeLine)];
  });
  if (!state && !snap) return [`no run in ${dir}`, ...ofCap, ...(epic && capChanged(dir, epic).length ? [changedText(dir, capChanged(dir, epic))] : [])];
  const of = state ?? { ...snap.held, status: 'unknown: state.json is gone or cannot be read' };
  const changed = state ? limitsChanged(dir, state, { resume: true }) : [];
  return [
    `run ${of.run_id ?? '(no id)'} — ${of.status}, iteration ${of.iteration ?? 0}/${of.max_iterations ?? DEFAULT_MAX}; ${snap ? `held since ${snap.sealed}` : 'not held yet'}`,
    `thresholds ${JSON.stringify(of.breaker_thresholds ?? of.breaker ?? {})}, counted from iteration ${of.breaker_reset_at_iteration ?? 0}`,
    ...(snap && state && goalOpen(snap, state) ? ['goal.md is open for this stop'] : []),
    ...(snap?.follows ? [followsText(snap.follows)] : []),
    ...(snap?.changes ?? []).map(changeLine),
    ...ofCap,
    ...(changed.length ? [changedText(dir, changed)] : state ? [] : [wayBack(dir)]),
  ];
}

const change = (what, reason, more) => ({ at: new Date().toISOString(), what, ...(reason && { reason }), ...more });

/** `--cap`: so many items from now, in cap.json and in the run.json that names the epic. Checked first, written by what it returns. */
function setCap(dir, state, text, reason, slug) {
  const epic = (slug === undefined ? epicAt(dir, state) : plainName(slug) ?? refuse(`--epic takes an epic's slug, got ${JSON.stringify(slug)}.`)) ?? refuse('--cap needs an epic, and neither the run, run.json nor active-epic names one.');
  const done_at_start = doneRows(dir, epic) ?? refuse(`the backlog of ${epic} cannot be read, so the items done so far cannot be counted.`);
  const [cap, run] = [{ budget: text === 'none' ? null : count('--cap', text), done_at_start }, runOf(dir)];
  const said = `cap of ${epic} ${capStanding(dir, epic)?.budget ?? 'none'} → ${cap.budget ?? 'none'}, counted from the ${done_at_start} done now`;
  return { said, write: () => {
    putCap(dir, epic, { ...cap, changes: [...(entryOf(capsOf(dir), epic)?.changes ?? []), change(said, reason)] });
    if (run?.epic === epic) writeWhole(join(dir, 'run.json'), { ...run, ...cap });
  } };
}

function set({ dir, got }, state) {
  const cap = got['--cap'] === undefined ? null : setCap(dir, state, got['--cap'], got['--reason'], got['--epic']);
  if (!cap && got['--epic'] !== undefined) refuse('--epic goes with --cap.');
  if (!state) {
    if (!cap || ['--max-iterations', '--reset-breaker', '--again'].some((k) => got[k]) || got['--threshold'].length) refuse(`there is no run in ${dir}: between two items of an epic only --cap can be set.`);
    cap.write();
    return [`set: ${cap.said}`];
  }
  const snap = limitsOf(dir);
  const next = { ...state };
  const said = [];
  let raised = false;
  if (got['--max-iterations'] !== undefined) {
    next.max_iterations = count('--max-iterations', got['--max-iterations']);
    raised = next.max_iterations > Number(state.max_iterations ?? DEFAULT_MAX);
    if (raised && !got['--again'] && raisedOnce(snap)) refuse('the budget of this run was raised once already. A run that needs a second raise is usually one whose goal has to be cut or whose approach has to change; to raise it all the same, add --again.');
    said.push(`max_iterations ${state.max_iterations ?? DEFAULT_MAX} → ${next.max_iterations}`);
  }
  if (got['--threshold'].length) {
    const inForce = state.breaker_thresholds ?? state.breaker; // `breaker` counts only where the other is not there
    next.breaker_thresholds = { ...(isObject(inForce) && inForce), ...Object.fromEntries(got['--threshold'].map(threshold)) };
    delete next.breaker;
    said.push(`thresholds ${JSON.stringify(inForce ?? {})} → ${JSON.stringify(next.breaker_thresholds)}`);
  }
  if (got['--reset-breaker']) {
    next.breaker_reset_at_iteration = Number(state.iteration ?? 0);
    said.push(`the breaker counts from iteration ${next.breaker_reset_at_iteration}`);
  }
  if (!said.length && !cap) refuse('nothing to set: --max-iterations, --threshold, --reset-breaker or --cap.');
  if (said.length) saveState(dir, next, { change: change(said.join('; '), got['--reason'], raised && { raised }) });
  cap?.write();
  return [`set: ${[...said, ...(cap ? [cap.said] : [])].join('; ')}`, ...(said.length && !snap ? ['The run is not held yet, so the reason is kept nowhere: put it on the next record.'] : [])];
}

const isCap = (c) => CAP_FIELDS.includes(c.field);

function accept({ dir, got }, state, all) {
  if (!all.length) return ['nothing was changed: nothing to accept'];
  const [changed, ofCap] = [all.filter((c) => !isCap(c)), all.filter(isCap)];
  const capSaid = ofCap.map((c) => shown(c, ['held', 'now']));
  const takeCap = () => {
    if (!ofCap.length) return;
    const epic = epicAt(dir, state);
    putCap(dir, epic, { ...capIn(runOf(dir), capOf(dir, epic)), changes: [...(capOf(dir, epic).changes ?? []), change(`accept: ${capSaid.join('; ')}`, got['--reason'])] });
  };
  if (!changed.length) { takeCap(); return ['accepted:', ...capSaid]; }
  const snap = limitsOf(dir);
  if (!agrees(state)) refuse(`state.json says iteration ${state.iteration ?? 0} and its history holds ${Array.isArray(state.history) ? state.history.length : 0}: such a run cannot go on. ${snap ? 'Take restore, which writes back what is held.' : 'Put the two right in an editor first.'}`);
  const goal = changed.find((c) => c.field === 'goal.md');
  if (goal ? goal.found === null : !snap && goalBytes(dir) === null) refuse(`goal.md is gone or cannot be read: put it back${snap ? ', or take restore' : ''}.`);
  const said = changed.map((c) => (c.gone ? 'the run as it is now, since the snapshot was gone' : shown(c, ['held', 'now'])));
  const epic = epicAt(dir, state);
  const uncapped = !capOf(dir, epic);
  const next = snap ? { ...state, [LIMITS_MARKER]: 'required' } : hold(dir, state);
  if (uncapped && capOf(dir, epic)) said.push(`the cap of ${epic}: ${CAP_FIELDS.map((k) => `${k} ${capOf(dir, epic)[k]}`).join(', ')}`); // taken with the run
  const raised = changed.some((c) => c.field === 'max_iterations' && Number(c.found ?? DEFAULT_MAX) > Number(c.held ?? DEFAULT_MAX));
  saveState(dir, next, { goal: goal?.found, change: change(`accept: ${said.join('; ')}`, got['--reason'], raised && { raised }) });
  takeCap();
  return ['accepted:', ...said, ...capSaid];
}

function restore({ dir }, state, all) {
  const [changed, ofCap] = [all.filter((c) => !isCap(c)), all.filter(isCap)];
  const capSaid = ofCap.map((c) => shown({ ...c, held: c.found, found: c.held }, ['was', 'now']));
  const putBack = () => { if (ofCap.length) writeWhole(join(dir, 'run.json'), { ...runOf(dir), ...pick(capOf(dir, epicAt(dir, state)), (k) => CAP_FIELDS.includes(k)) }); };
  if (!limitsOf(dir) && ofCap.length && !changed.length) { putBack(); return ['put back:', ...capSaid]; }
  const snap = limitsOf(dir) ?? refuse(`nothing is held, so there is nothing to put back.${changed.length ? ' accept takes the run as it is now.' : ''}`);
  const { goal_open, next, ...was } = snap;
  const back = { held: snap.held, rest: snap.rest, goal: snap.goal, ...(state && standing(snap, state) === next && next) };
  const said = state ? changed.filter((c) => c.field !== 'goal.md').map((c) => shown({ ...c, held: c.found, found: c.held }, ['was', 'now'])) : ['state.json, as a stopped run'];
  const goal = goalBytes(dir);
  if (back.goal !== null && ![back.goal, next?.goal].some((g) => g !== undefined && sameGoal(bytesOf(g), goal))) {
    writeWhole(join(dir, 'goal.md'), bytesOf(back.goal));
    said.push('goal.md, as it was held');
  }
  const loose = state ? pick(state, (k) => !HELD.includes(k)) : { ...back.rest, status: 'stopped-user', updated: new Date().toISOString() };
  writeState(dir, { ...loose, ...back.held, [LIMITS_MARKER]: 'required' });
  writeWhole(join(dir, LIMITS_FILE), { ...was, ...back });
  putBack();
  said.push(...capSaid);
  return said.length ? ['put back:', ...said] : ['nothing was changed: nothing to put back'];
}

function openGoal({ dir, got }, state) {
  if (['running', 'done'].includes(state.status)) refuse(`the run is ${state.status}: ${state.status === 'done' ? 'its goal.md is open.' : 'goal.md opens at a stop. End the turn with status "stopped-user" first.'}`);
  const snap = limitsOf(dir) ?? refuse('this run is not held yet: at a stop its goal.md is open.');
  writeWhole(join(dir, LIMITS_FILE), { ...snap, goal_open: Number(state.iteration ?? 0), changes: [...(snap.changes ?? []), change('open-goal', got['--reason'])] });
  return ['goal.md is open until the run goes on or a record is made. What is changed in it is then judged again.'];
}

function main(argv) {
  try {
    const call = parse(argv);
    const { word, got, dir } = call;
    if (word === 'show') { process.stdout.write(show(call).join('\n') + '\n'); return 0; }
    if (['set', 'open-goal'].includes(word) && !got['--reason']?.trim()) refuse(`${word} needs --reason "<why>": it is what the next reader of this run goes by.`);
    const state = readState(dir);
    const of = state ?? limitsOf(dir)?.rest;
    const epic = of ? epicOf(dir, of) : epicAt(dir, null); // a run that names no epic answers for no cap
    const between = !state && !limitsOf(dir) && !existsSync(join(dir, 'state.json')) && epic; // between two items of an epic run
    if (!state && !(word === 'restore' && limitsOf(dir)) && !(between && word !== 'open-goal')) refuse(`${join(dir, 'state.json')} is gone or cannot be read. ${wayBack(dir) ?? ''}`);
    const changed = [...(state ? limitsChanged(dir, state, { resume: true }).filter((c) => !isCap(c)) : []), ...(epic && !(state && onCodexAlone(state)) ? capChanged(dir, epic) : [])];
    if (['set', 'open-goal'].includes(word) && changed.length) refuse(`what this run is held to was changed in another way, and that comes first: accept or restore.\n${changedText(dir, changed)}`);
    const out = { set, accept, restore, 'open-goal': openGoal }[word](call, state, changed);
    process.stdout.write(out.join('\n') + '\n');
    return 0;
  } catch (e) {
    if (!(e instanceof Refused)) process.stderr.write(`loop-limits: failed: ${e.message}. Run it again; \`show\` says where the run stands.\n`);
    else process.stderr.write(`loop-limits: refused, nothing written. ${e.message}\n${/^(?:unknown|nothing to set)/.test(e.message) ? USAGE : ''}`);
    return 1;
  }
}

if (process.argv[1] && SELF === realpathSync(process.argv[1])) process.exitCode = main(process.argv.slice(2));
