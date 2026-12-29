#!/usr/bin/env node
/**
 * loop-lock — the files the implementer may not write while a loop runs.
 *
 * While a loop is `running`, `boundary-gate` refuses a write to `.loop/goal.md`
 * and to the evidence it is judged on: every file a criterion's `Evidence:`
 * field names that already existed when the loop started. A file the loop has to
 * edit is excepted under `## Global boundaries`, with its reason:
 *
 *   - Editable: `test/greet.test.mjs` (cases for the new greeting are added)
 *
 * It takes one exact path. A line without a reason excepts nothing, and `.loop/goal.md` cannot be
 * excepted. A directory in `Evidence:` locks nothing: writing a new test beside
 * a locked one stays possible.
 *
 * "When the loop started" is a snapshot, `.loop/lock.json`: the hook writes it
 * at the first tool call of the act phase, with each file's sha256, and
 * refuses a hand edit of it. A test the loop creates is therefore not locked.
 *
 *   node loop-lock.mjs list [--dir .loop]   what would be locked, and the exceptions
 *
 * What a shell command writes is read from its text (`shellWrites`). The forms
 * it knows are a closed list (scripts/test-loop-lock.mjs). A path built at run
 * time, a script made by an earlier command, a formatter, `git stash` and the like pass.
 */

import { accessSync, constants, existsSync, lstatSync, opendirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL, bodiesIn, boxes, braces, citedByCriterion, citingText, CLOSE, criterionBlocks, fold, globMatches, hereStrings, INPUT, isRemote, judgedAs, lexBash, lexPowerShell, localWord, NEW_CALL, NEW_DIR, NEW_FROM, OPEN, OVER, partMatches, PREFIX, PWD_CALL, readFile, readText, realAsFar, REDIRECT, Scope, SEARCH_NAME, SEP, sha256, shaNow, snapshotOf, VARIABLE, within, wrapperEnd } from './loop-scope.mjs';
import { goalOpen, heldGoal, isHeld, LIMITS_FILE, limitsOf } from './loop-limits.mjs';

export const LOCK_FILE = 'lock.json';
/** The locked files known by the name `.loop/…`, not by the real path a citation resolves to. */
export const LINKABLE = ['.loop/goal.md', `.loop/${LOCK_FILE}`, `.loop/${LIMITS_FILE}`, '.loop/state.json'];
const GOAL = '.loop/goal.md';
/** Criteria the implementer does not see (loop-engine skill, Hidden criteria). */
export const HIDDEN_DIR = '.loop/hidden-criteria';
const BRIEF = 'prompt.md';
const MAX_HIDDEN = 500;                                // files; with more the directory counts as one that cannot be read
/** What the loop itself writes under `.loop/`, never locked by a citation. */
const LOOP_OWN = /^\.loop\/(state\.json|lock\.json|limits\.json|cap\.json|run\.json|parallel\.json|active-epic|config\.json|\.[^/]*|prompt\.md|design\.md|(iterations|memory|epics|critique|scope|archive|scratch)(\/|$))/;
const EVIDENCE = new Set(['evidence']);
const BUILD_MS = 2000;                                 // one project's locked set, read or built; past it, goal.md alone
const RESOLVE_MS = 1500;                               // of it, for finding the files the goal names
export const MAX_GOAL = 20 * 1024 * 1024;              // no goal, state or snapshot is longer; a goal that is locks itself and nothing else
const MAX_HASH = 50 * 1024 * 1024;                     // a larger file is locked without its fingerprint

// ---------------------------------------------------------------- the locked set

/** `Editable: <path> (<reason>)` lines of `## Global boundaries`: `[{ path, reason }]`, reason `''` when it has none. */
export function editableLines(goalText) {
  const out = [];
  for (const line of mdBounds(String(goalText ?? ''))) {
    const m = /^\s*-\s*editable:\s*(?:`([^`]+)`|(\S+))/i.exec(line);
    if (!m) continue;
    const rest = line.slice(m[0].length).trim();
    out.push({ path: (m[1] ?? m[2]).trim().replace(/^\.\//, ''), reason: rest.startsWith('(') && rest.endsWith(')') ? rest.slice(1, -1).trim() : '' });
  }
  return out;
}

const OPEN_TO_CITE = (rel) => /^(\.git|node_modules)(\/|$)/.test(rel) || rel === '.loop' || LOOP_OWN.test(rel);

const SOURCE = /^(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|cs?|h|cpp|php|pl|t|sh|ps1|sql|jsonl?|ya?ml|toml|md|txt|csv|html|css|snap)$/i;

/** Whether a word that names nothing on disk reads as the path of a file, and not as `obj.method` or `0.5`. */
function isFileName(word) {
  const name = basename(word);
  const dot = name.lastIndexOf('.');
  return dot > 0 && (word.includes('/') ? /^[A-Za-z]\w{0,7}$/ : SOURCE).test(name.slice(dot + 1));
}

/** Without what a sentence or Markdown puts at the ends of a path: `**x**`, `_x_`, `~~x~~`, `@x`, a full stop. */
function bare(s) {
  let from = 0;
  let to = s.length;
  while (to - from > 1 && s[from] === s[to - 1] && '*_~'.includes(s[from])) { from += 1; to -= 1; }
  while (from < to && s[from] === '@') from += 1;
  while (from < to && '._~?-+/'.includes(s[to - 1])) to -= 1;
  return s.slice(from, to);
}

/**
 * Ways to read a citation that is no file as it stands, each tried on what the one before it left: a command's words, the names a
 * brace list stands for, the runs of characters a path may hold (so `:16-28`, `::name`, `#L10`, quotes and dashes fall away).
 */
const WAYS = [
  (s) => (/\s/.test(s) ? [...(s.match(/"[^"]+"|'[^']+'/g) ?? []).map((q) => q.slice(1, -1)), ...s.split(/\s+/)] : []),
  (s, tick) => (s.includes('{') ? braces(s, tick) : []),
  (s) => (/\\[^\w\s\\/]/.test(s) ? [s.replace(/\\(?=[^\w\s\\/])/g, ''), s.replace(/\\/g, '/')] : []),     // `\$id`, `\[id\]`: escaped for a shell or for Markdown
  (s) => (/[^/]\/+$/.test(s) ? [s.replace(/\/+$/, '')] : []),
  (s) => s.match(/[\p{L}\p{N}\p{M}_.\/\\@+~*?{}[\]-]+/gu) ?? [],
  (s) => [s.replace(/\\/g, '/')],
  (s) => [bare(s)],
  (s) => s.split(/[@+{}[\]]/),
];
const URL_LIKE = /^[a-z][a-z0-9+.-]+:\/\//i;
const REVISION = /^(?:[0-9a-f]{7,40}|HEAD[~^\d]*|main|master|origin\/[\w.-]+):/;                              // `git show <revision>:<path>`: not the file on disk

function pieces(raw, tick) {
  if (REVISION.test(raw)) return [];
  for (const [i, way] of WAYS.entries()) {
    const parts = way(raw, tick).filter((p) => p && p !== raw && (i === 0 || /[./\\]/.test(p)));
    if (parts.length) return parts;
  }
  return [];
}

/** The numbers of the lines that give evidence where no criterion is read: outside `## Success criteria`, on the item's own line or in another field's, `- Evidence:`. */
function unreadEvidence(goalText) {
  const read = new Map();
  for (const b of criterionBlocks(goalText)) for (const l of b.lines.slice(1)) if (/^\s*Evidence\s*:/i.test(l)) read.set(l, (read.get(l) ?? 0) + 1);
  const out = [];
  for (const [i, l] of goalText.split('\n').entries()) {
    if (!/^\s*(?:[-*]\s+)?(?:\*\*)?Evidence\s*:/i.test(l) && !/^\s*(?:-\s*\[[ xX]\]|(?:Done when|Sites|Must not)\s*:).*\sEvidence:/i.test(l)) continue;
    if (read.get(l)) read.set(l, read.get(l) - 1); else out.push(i + 1);
  }
  return out;
}

/** Resolves a citation as the verdict's scope does, but a directory locks nothing, so none is walked. */
class LockScope extends Scope {
  walk = { tick: () => this.tick(), skip: new Set(['node_modules', '.git']) };
  later = [];
  named = new Set();                                   // every citation asked for
  known = null;                                        // those an earlier snapshot has answered
  tick() { if (performance.now() > this.end) throw OVER; }
  absent = new Set();                                  // what reads as a file name and names nothing on disk
  /** Named files first: a slow glob may use up the time left, not theirs. A word with no letter or digit (`*`, `**`) cites nothing. */
  token(raw, base) {
    this.tick();
    if (isRemote(raw) || URL_LIKE.test(raw) || this.named.has(raw) || !/[\p{L}\p{N}]/u.test(raw)) return [];
    this.named.add(raw);
    if (this.known?.has(raw)) return [];
    if (this.later && /[*?]/.test(raw)) { this.later.push([raw, base]); return []; }
    return this.look(raw, base);
  }
  look(raw, base) {
    const rels = super.token(raw, base);
    if (rels.length || existsSync(resolve(base, raw) + (raw.endsWith('/') ? '/' : ''))) return rels;
    const parts = pieces(raw, () => this.tick());
    if (!parts.length && !raw.includes(':') && isFileName(raw)) this.absent.add(raw);
    return parts.flatMap((p) => this.token(p, base));
  }
  resolveAll(goalText, fields) { citedByCriterion(goalText, this, fields); const globs = this.later; this.later = null; for (const g of globs) this.look(...g); }
  record(token, abs) {
    this.tick();
    const c = this.classify(abs);
    if (c.reason) return null;
    try { if (!statSync(c.real).isFile()) return null; } catch { return null; }
    this.found(c.rel);
    return c.rel;
  }
}

/**
 * `{ files: { <rel>: <sha256> }, incomplete, editable: [rel], unreasoned: [path], unused: [path] }` for a goal, from the files on disk now.
 * `named` is every citation read, and one in `known` is not looked up again.
 * Past `ms` the search ends with what it has found (`incomplete`), and a file not yet hashed is locked without its sha256.
 */
export function lockSet(goalText, root, ms = RESOLVE_MS, hard = ms, known = null) {
  const lines = editableLines(goalText);
  const free = new Set(lines.filter((l) => l.reason).map((l) => l.path));
  const scope = new LockScope(root, { excluded: OPEN_TO_CITE });
  scope.end = performance.now() + ms;
  scope.known = known;
  const cited = new Set([GOAL]);
  let incomplete = false;
  scope.found = (rel) => cited.add(rel);
  try { within(hard, () => scope.resolveAll(goalText, EVIDENCE)); } catch { incomplete = true; }           // out of time, or a citation no path can be made of
  const files = {};
  const editable = new Set();
  for (const rel of [...cited].sort()) {
    if (rel !== GOAL && free.has(rel)) { editable.add(rel); continue; }
    try {
      const abs = join(root, rel);
      files[rel] = statSync(abs).size > MAX_HASH || performance.now() > scope.end ? null : sha256(readFile(abs, MAX_HASH));
    } catch { /* gone: nothing to lock */ }
  }
  return {
    files, incomplete, editable: [...editable], named: [...scope.named], absent: [...scope.absent].filter((f) => ![...cited].some((c) => c.endsWith(`/${f}`))),
    unreasoned: lines.filter((l) => !l.reason).map((l) => l.path),
    unused: lines.filter((l) => l.reason && !editable.has(l.path)).map((l) => l.path),
  };
}

/**
 * The files of the hidden criteria with their sha256, `null` for one that cannot be read; `{}` without the directory. The snapshot
 * keeps these and no text of theirs: whoever reads `.loop/lock.json` learns names. They stand apart from the locked files, for no
 * record can open one: what they ask is the user's.
 */
export function hiddenNow(root) {
  const out = {};
  const walk = (rel) => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;                // .DS_Store, an editor's swap file, a directory of drafts
      if (Object.keys(out).length >= MAX_HIDDEN) throw new Error('too many files');
      if (e.isDirectory()) walk(`${rel}/${e.name}`); else out[`${rel}/${e.name}`] = shaNow(join(root, rel, e.name));
    }
  };
  if (!existsSync(join(root, HIDDEN_DIR))) return out;
  try { walk(HIDDEN_DIR); } catch { return { [HIDDEN_DIR]: null }; }
  return out;
}

/** The hidden criteria's files that are not as the snapshot has them: another text, gone, or new. A snapshot from before it kept them judges none. */
export function hiddenChanged(kept, root) {
  if (!kept?.hidden) return [];
  const now = hiddenNow(root);
  return [...new Set([...Object.keys(kept.hidden), ...Object.keys(now)])].filter((f) => !Object.hasOwn(now, f) || now[f] !== kept.hidden[f]).sort();
}
/** `- H1 (C2) — <text>`: a hidden criterion, the visible one it belongs to, its text. */
const HIDDEN_LINE = /^-\s+(H\d+)\s*\(([A-Z]{1,4}-?\d+)\)\s*(?:—|–|-|:)\s*(\S.*)$/;
const WORDS = 8;                                       // so many words in a row of a hidden criterion are its text
const KEY = 6;                                         // letters a run is looked up by
const FEWEST = 3;                                      // fewer are too common to refuse; `list` says that such a one is not held
/** Its words. A sign of a script that is written without blanks between words is one of its own. */
const NO_BLANKS = '\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}\\p{sc=Tibetan}';
const WORD = new RegExp(`(?=[\\p{L}\\p{N}])[${NO_BLANKS}]|(?:(?![${NO_BLANKS}])[\\p{L}\\p{N}])+`, 'gu');
const sign = (code) => (code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ');
/** A text without what a copy in Markdown, HTML or JSON has letters of its own for: escapes, entities, tags, a link's address; full-width forms and capitals too. */
const undressed = (s) => s.replace(/\\u([0-9a-f]{4})/gi, (_, x) => sign(parseInt(x, 16))).replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (_, x, d) => sign(x ? parseInt(x, 16) : Number(d)))
  .replace(/\\[nrt]|<\/?[a-z][a-z0-9]*\s*\/?>|&[a-z]+[0-9]*;|\]\([^()\s]*\)/gi, ' ').normalize('NFKC').toLowerCase();
const words = (s) => undressed(s).match(WORD) ?? [];

const nameOf = (h) => h.id ?? (h.line ? `${h.file}:${h.line}` : h.file);

/** A line that starts something of its own at column 0: a heading, a list item, a table, a quote, a fence, a comment. */
const OWN_LINE = /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|[|>`~<])/;

/**
 * The hidden criteria: `[{ file, id, of, text }]`. An indented line goes on with what stands above it, and so does one at column 0
 * right below it. No line is passed over but a blank one and a heading that names no `H1`: what is not of the form is an entry with
 * `id` null and the `line` it starts at, and a file without one line of the form is one such entry, its whole text, without `line`.
 */
export function hiddenCriteria(root) {
  const out = [];
  for (const file of Object.keys(hiddenNow(root))) {
    let text;
    try { text = readText(join(root, file), MAX_GOAL); } catch { text = ''; }    // a linked directory, or one nobody may read: `list` says it is not held
    const found = [];
    let open = null;
    let below = false;
    text.split(/\r?\n/).forEach((line, i) => {
      const m = HIDDEN_LINE.exec(line);
      const blank = !words(line).length;
      if (m) found.push(open = { file, id: m[1], of: m[2], text: m[3] });
      else if (!blank && open && (/^\s/.test(line) || (below && !OWN_LINE.test(line)))) open.text += `\n${line.trim()}`;
      else if (/^#{1,6}\s/.test(line) && !/\bH\d/.test(line)) open = null;
      else if (!blank) found.push(open = { file, id: null, of: null, text: line, line: i + 1 });
      below = !blank;
    });
    out.push(...(found.some((h) => h.id) ? found : [{ file, id: null, of: null, text }]));
  }
  return out;
}

/**
 * Where a text holds a run of words, as `(run) => line, or 0`. The letters and digits of both are compared as one row, from the start of
 * a word to the end of one: whatever stands between or inside words (a mark, a sign that does not show, a line end) makes no difference.
 */
function finder(text) {
  const [at, lines, parts] = [[], [], []];
  let size = 0;
  String(text ?? '').split('\n').forEach((l, i) => { for (const w of words(l)) { at.push(size); lines.push(i + 1); parts.push(w); size += w.length; } });
  const row = parts.join('');
  const edges = new Set(at).add(size);
  const byStart = new Map();
  at.forEach((from, i) => { const key = row.slice(from, from + KEY); (byStart.get(key) ?? byStart.set(key, []).get(key)).push(i); });
  const holds = (run) => (i) => row.startsWith(run, at[i]) && edges.has(at[i] + run.length);
  return (run) => { const i = (run.length < KEY ? [...at.keys()] : byStart.get(run.slice(0, KEY)) ?? []).find(holds(run)); return i === undefined ? 0 : lines[i]; };
}

/**
 * The hidden criteria a text repeats: `[{ line, name }]`, WORDS words in a row of one, or all of a shorter one, that `known` does not
 * say too. With `whole` a text has to hold all of one. Nothing where there are none.
 */
export function repeatsHidden(root, text, known = '', { whole = false } = {}) {
  if (!existsSync(join(root, HIDDEN_DIR))) return [];
  const [said, open] = [finder(text), finder(known)];
  const out = [];
  for (const h of hiddenCriteria(root)) {
    const w = words(h.text);
    const size = whole ? w.length : Math.min(WORDS, w.length);
    if (size < FEWEST) continue;
    const runs = new Set(w.slice(size - 1).map((_, i) => w.slice(i, i + size).join('')));
    let line = 0;
    for (const run of runs) if ((line = open(run) ? 0 : said(run))) break;
    if (line) out.push({ line, name: nameOf(h) });
  }
  return out;
}

/** What a run says openly, for `repeatsHidden`: goal.md, and the brief while it is as the run found it: the implementer may write there. */
export function openWords(root) {
  const dir = join(root, '.loop');
  const text = (f) => { try { return readText(join(dir, f), MAX_GOAL); } catch { return ''; } };
  let kept = null;
  try { kept = snapshotOf(dir, JSON.parse(text('state.json')).run_id); } catch { /* no run */ }
  return `${text('goal.md')}\n${kept?.brief === undefined || kept.brief === shaNow(join(dir, BRIEF)) ? text(BRIEF) : ''}`;
}
const HIDDEN_WAY = 'What the hidden criteria ask is the user\'s: the user stops the run, restores or keeps the file, and resumes.';

/** What a change of goal.md is judged by: a sha256 of each criterion's text, one of `## Global boundaries`, one of the rest and one of the whole, the boxes left out. */
export function goalParts(goalText) {
  const criteria = {};
  for (const b of criterionBlocks(goalText)) criteria[b.key] = sha256((criteria[b.key] ?? '') + b.text.replace(/^-\s*\[[ xX]\]/, '- [ ]').trimEnd());
  const bounds = [];
  const rest = [];                                     // what every criterion is read under
  let part = rest;
  let listed = false;
  for (const l of goalText.split('\n')) {
    if (/^##\s/.test(l)) { listed = /^##\s+Success criteria\b/i.test(l); part = BOUNDS.test(l) ? bounds : rest; } else if (listed && /^-\s*\[[ xX]\]/.test(l)) part = null; // a criterion, hashed above
    if (part && l.trim()) part.push(l);
  }
  return { criteria, bounds: sha256(bounds.join('\n')), rest: sha256(rest.join('\n')), unticked: sha256(boxes(goalText, () => ' ')) };
}

/** A name the refusal may print: one line, no longer than a path. The snapshot of a cloned project is not ours. */
const printable = (f) => f.length <= 4096 && !/[\x00-\x1f\x7f]/.test(f);

/**
 * The run's locked files, from its snapshot, goal.md always among them. The snapshot is written on first use, and replaces
 * another run's or an unreadable one. Written after iteration 0 (a run begun without the lock), it holds the goal alone: a
 * test on disk by then may be the loop's own. When the goal has changed since (the user amended it while the run was
 * stopped), what it names for the first time is added, and a file the loop has made for an older citation is not.
 * A file whose `Editable:` line was taken away is locked as it stands. With `keep` false nothing is written.
 */
export function lockedFiles(loopDir, state, goalText, { ms = BUILD_MS, keep = true } = {}) {
  const file = join(loopDir, LOCK_FILE);
  const root = dirname(loopDir);
  const run = state.run_id ?? null;
  const goal = sha256(goalText);
  let made = null;                                     // a snapshot to keep
  const read = () => {
    let kept = snapshotOf(loopDir, run);
    if (!kept) {
      const held = heldGoal(loopDir, goalText);        // changed since the breaker let the run begin: the text it began with is the one
      const { files, incomplete, named, editable } = lockSet(held, root);
      if (held !== goalText) files[GOAL] = sha256(held);
      made = { run_id: run, at_iteration: state.iteration ?? 0, ...(incomplete ? { incomplete } : {}), goal: sha256(held), files: state.iteration > 0 ? { [GOAL]: files[GOAL] } : files, named, editable, hidden: hiddenNow(root), brief: shaNow(join(loopDir, BRIEF)), ...goalParts(held) };
      return Object.keys(made.files);
    }
    // Open on an accepted reason, for the one iteration after the record that says so, unless a `Do not touch:` line covers it since. While goal.md is, its text opens no other file.
    const now = Object.entries(kept.granted ?? {}).filter(([, g]) => g?.iteration === state.iteration).map(([f]) => f);
    const open = new Set(now.filter((f) => f === GOAL || !boundsTexts(loopDir, state, goalText).some((text) => underNoTouch(text, f))));
    const free = new Set(open.has(GOAL) ? kept.editable : editableLines(goalText).filter((l) => l.reason).map((l) => l.path));
    if (kept.goal !== goal && !open.has(GOAL)) {
      const { files, named, editable } = lockSet(goalText, root, RESOLVE_MS, RESOLVE_MS, new Set(kept.named));
      const excepted = [...new Set([...(Array.isArray(kept.editable) ? kept.editable : []), ...editable])];
      for (const f of excepted) if (!free.has(f)) try { files[f] = sha256(readFile(join(root, f), MAX_HASH)); } catch { /* gone, or too large to hash */ }
      kept = made = { ...kept, goal, files: { ...files, ...kept.files }, named: [...new Set([...kept.named, ...named])], editable: [...new Set([...excepted, ...Object.keys(kept.files)])].filter((f) => f !== GOAL && free.has(f)) };
    }
    return [GOAL, ...Object.keys(kept.files).filter((f) => f !== GOAL && !free.has(f) && printable(f))].filter((f) => !open.has(f));
  };
  let locked;
  try { locked = within(ms, read); } catch { return [GOAL]; }
  if (made && keep) {
    const tmp = `${file}.${process.pid}`;
    try { writeFileSync(tmp, JSON.stringify(made, null, 2) + '\n', { flag: 'wx' }); renameSync(tmp, file); } catch { rmSync(tmp, { force: true }); } // not kept: taken again next time
  }
  return locked;
}

// ---------------------------------------------------------------- a locked file that changes: the reason, the iteration, the verdicts

const CITE_MS = 10_000;                                // for a command line, not for the hook
const MAX_BEFORE = 200_000;
const GONE = 'gone';                                   // in place of a sha256: the name stays locked

const there = (abs) => { try { lstatSync(abs); return true; } catch { return false; } }; // a link to nothing is there
const plain = (abs) => { try { return lstatSync(abs).isFile(); } catch { return false; } };

/** Of each of `paths`, the criteria whose `Evidence:` names it: `{ <path>: [<key>] }`. One that is gone, or no plain file any more, is looked for by its name in the text; one nobody is found for is everybody's. */
function citing(goalText, root, paths) {
  const out = {};
  const end = performance.now() + CITE_MS;
  const blocks = paths.length ? criterionBlocks(goalText) : [];
  for (const b of blocks) {
    const scope = new LockScope(root, { excluded: OPEN_TO_CITE });
    const found = new Set();
    scope.end = end;
    scope.found = (rel) => found.add(rel);
    try { scope.resolveAll(`## Success criteria\n${b.text}\n`, EVIDENCE); } catch { /* what was found stands */ }
    const text = citingText(b, EVIDENCE);
    for (const p of paths.filter((p) => found.has(p) || (!plain(join(root, p)) && text.includes(basename(p))))) (out[p] ??= []).push(b.key);
  }
  for (const p of paths) out[p] ??= blocks.map((b) => b.key);
  return out;
}

const onlyBoxes = (kept, root) => { try { return goalParts(readText(join(root, GOAL), MAX_GOAL)).unticked === kept.unticked; } catch { return false; } };

/** The locked files whose bytes are not the snapshot's, those open on a reason left out, and of goal.md the boxes. One locked without a sha256 is not judged. */
export function changedFiles(kept, root) {
  return Object.keys(kept?.files ?? {}).filter((f) => kept.files[f] && !Object.hasOwn(kept.granted ?? {}, f) && !(kept.editable ?? []).includes(f) && (shaNow(join(root, f)) ?? GONE) !== kept.files[f] && !(f === GOAL && onlyBoxes(kept, root)));
}

const lost = (kept, parts) => Object.keys(kept.criteria ?? {}).filter((k) => !Object.hasOwn(parts.criteria, k));
/** The criteria a change of goal.md touches: those whose own text is another, or all when one went, anything outside them is, or no criterion is found for the change. */
function reworded(kept, parts) {
  const all = Object.keys(parts.criteria);
  const some = all.filter((k) => lost(kept, parts).length || kept.rest !== parts.rest || kept.bounds !== parts.bounds || kept.criteria?.[k] !== parts.criteria[k]);
  return some.length || kept.unticked === parts.unticked ? some : all;
}
/** The paths a `Do not touch:` line names: those in backticks, or the parts between commas, up to the first remark; and the whole line as one path. */
function untouched(line) {
  const m = /(\*{0,2})do not touch:\1\s*([^\n]*)/i.exec(line);  // a star after it closes the bold that opened before it, or begins a glob
  if (!m) return [];
  const said = m[2];
  const whole = /^`?([^`\n]+)`?/.exec(said)?.[1].trim();
  const ticks = /^(?:[\s,;&+]|and\b|or\b|`[^`]+`)*/i.exec(said)[0].match(/`[^`]+`/g)?.map((t) => t.slice(1, -1).trim()) ?? said.split(/\s[(—–]|\s-\s/)[0].split(/,(?![^{]*\})|\s+and\s+/).map((p) => p.trim()).filter((p) => p && !/\s/.test(p));
  return [...new Set([whole, ...ticks].filter(Boolean))];
}

/** The `Do not touch:` path of the goal that covers `path` (from `root`), or null: a glob, a file, or a directory with all that is in it, however it is written (`./src`, `src/`, `/src`, another letter case where the disk makes no difference). */
export function noTouch(goalText, path, root = null) {
  for (const named of mdBounds(goalText).flatMap(untouched)) {
    let g = named.replace(/\\/g, '/');
    if (root && g.startsWith(`${root}/`)) g = g.slice(root.length + 1);
    g = fold(g.replace(/^(?:\.?\/)+/, ''));
    const all = g.replace(/\/+$/, '');
    if (all && (globMatches(g, fold(path)) || globMatches(`${all}/**`, fold(path)))) return named;
  }
  return null;
}
const underNoTouch = (goalText, path) => noTouch(goalText, path) !== null;

/** How a run goes on when `files` changed with no accepted reason. Nothing can be asked for once goal.md changed so, and one under `Do not touch:` never. The hook refuses the loop's own hand on any, so none is told to put the file back. */
export function wayOn(goalText, files, goalChanged) {
  const theirs = files.filter((f) => goalChanged || underNoTouch(goalText, f));
  return [files.length > theirs.length && 'Ask for it in a record that is no pass on it: an `Unlock:` line and the verifier\'s acceptance; the pass is the record after (loop-engine skill, Unlocking a file).',
    theirs.length && `No reason a verifier accepts covers ${theirs.join(', ')} (${goalChanged ? 'goal.md itself changed so' : 'under a \`Do not touch:\` line'}): ${goalChanged ? 'the user stops the run and runs the breaker, which prints loop-limits.mjs accept and restore for goal.md or takes the text in as it goes on, once any other stop it names is answered (loop-engine skill, Held limits)' : 'the user stops the run, restores or keeps the file, and resumes'}.`].filter(Boolean).join(' ');
}

/** Adds to `check`, doneCheck's answer, the locked files that changed and no verifier accepted: nothing makes a run `done` on them. */
export function addChanged(check, kept, root, goalText) {
  const changed = changedFiles(kept, root);
  for (const path of changed) check.problems.push({ criterion: '*', path, reason: `changed since the run began, with no reason a verifier accepted. ${wayOn(goalText, [path], changed.includes(GOAL))}` });
  for (const path of hiddenChanged(kept, root)) check.problems.push({ criterion: '*', path, reason: `changed since the run began. ${HIDDEN_WAY}` });
  check.ok = !check.problems.length;
}

/** The heading of the boundaries, with or without a remark: `## Global boundaries (user)`. */
const BOUNDS = /^##\s+Global boundaries\s*(?:\([^)]*\)\s*)?$/i;

function mdBounds(goalText) {
  let on = false;
  return goalText.split(/\r?\n/).filter((l) => { if (/^##\s/.test(l)) { on = BOUNDS.test(l); return false; } return on; });
}

/** The text of `buf`, or null when it is not UTF-8: it would not come back as it was. */
const exactText = (buf) => { const text = buf.toString('utf8'); return Buffer.from(text).equals(buf) ? text : null; };

const inexact = (root) => { try { return exactText(readFile(join(root, GOAL), MAX_GOAL)) === null; } catch { return true; } };

const cleaned = (path) => path.replace(/\\/g, '/').replace(/^\.\//, '');

/**
 * The files an iteration record asks for on its `Unlock:` line, "`<path>` (<reason>)" or "`<path>` — <reason>", parted by `;`: `{ asked, rest }`.
 * One with no reason has `reason: null`. `rest`: what of the line, of the lines that go on with it or of a second such line, was read as neither.
 */
export function unlockAsked(record) {
  const at = /^[ \t]*[-*]?[ \t]*\*{0,2}Unlock\*{0,2}[ \t]*:(.*)((?:\r?\n(?![ \t]*(?:\r?\n|#|[-*][ \t]*(?:\*\*|[A-Za-z][\w ]*:)|$)).*)*)/im.exec(record ?? '');
  let text = (at?.[1] ?? '').replace(/^[\s*]+/, '');
  const asked = [];
  if (/^none\b/i.test(text)) text = text.includes('`') ? text.slice(4) : '';
  while (text) {
    const m = /^[\s;]*`([^`]+)`\s*/.exec(text);
    if (!m) break;
    text = text.slice(m[0].length);
    let end = 0;
    if (text[0] === '(') {
      for (let deep = 0; end < text.length; end++) { if (text[end] === '(') deep += 1; if (text[end] === ')' && (deep -= 1) === 0) break; }
      end += 1;
    } else if (/^[—–-]/.test(text)) end = text.search(/;|`[^`]+`\s*[(—–-]|$/);
    const said = text.slice(0, end);
    const reason = said.replace(said[0] === '(' ? /^\(|\)$/g : /^[—–-]+|[\s,]+$/g, '').trim();
    asked.push({ path: cleaned(m[1]), reason: reason || null });
    text = text.slice(end);
    if (text.trim() && !/^\s*;/.test(text)) break;     // a comma, a word: what follows is not guessed at
  }
  const second = (record ?? '').slice(at ? at.index + at[0].length : 0).match(/^[ \t]*[-*]?[ \t]*\*{0,2}Unlock\*{0,2}[ \t]*:.*$/gim) ?? [];
  return { asked, rest: `${text}${at?.[2] ?? ''} ${second.join(' ')}`.replace(/\s+/g, ' ').replace(/^[ ;.]+/, '').trim() };
}

/** The goals whose `Do not touch:` lines hold: the one on disk, and while goal.md is open on a reason the text from before too. */
export function boundsTexts(loopDir, state, goalText) {
  const g = snapshotOf(loopDir, state.run_id)?.granted?.[GOAL];
  return [goalText, g?.iteration === state.iteration ? g?.before : null].filter((text) => typeof text === 'string');
}

const blocksOf = (goalText, keys) => criterionBlocks(goalText).filter((b) => keys.includes(b.key) || keys.includes(`#${b.n}`));
/** The sha256 of each of the criteria `keys` as it reads now, `{ <key>: <sha256> }`: a tick owed to one is owed to that text. */
export function criteriaText(goalText, keys) {
  const { criteria } = goalParts(goalText);
  return Object.fromEntries(blocksOf(goalText, keys).map((b) => [b.key, criteria[b.key]]));
}

/** `goalText` with the boxes of the criteria `keys` ticked, every other byte as it was. */
export function ticked(goalText, keys) {
  const at = new Set(blocksOf(goalText, keys).map((b) => b.n));
  return boxes(goalText, (n, box) => (at.has(n) && box === ' ' ? 'x' : box));
}

/**
 * What the record of iteration `n` does to the lock, worked out before anything is written: `{ problems }`, or `{ lock, unlocked, notes }`
 * with the snapshot to keep. It closes what the last record opened, holds a pass to the evidence as it was locked, and opens what this
 * record asks for and its verifier accepted. `scope` is that verifier's scope file, `keys` the criteria a pass names, `goalNow` the goal ticked.
 */
export function settle({ kept, root, goalText, goalNow, n, pass, keys, asked, scope, agent }) {
  const problems = [];
  const notes = [];
  const approved = (path) => scope?.verdict === 'APPROVE' && Object.hasOwn(scope.opened ?? {}, path) && scope.opened[path] === judgedAs(root, path);
  const lock = { ...kept, files: { ...kept.files } };
  const parts = goalParts(goalText);
  const stale = {};
  const moved = [];
  const why = new Map();                               // of a changed file: the accepted reason, and the text before the first change nobody has judged yet
  for (const [path, g] of Object.entries(kept.granted ?? {})) {
    const now = shaNow(join(root, path));
    if (g.plain && there(join(root, path)) && !plain(join(root, path))) { problems.push(`${path} is open, and a link or a directory stands in its place: put a plain file there, or take it away.`); continue; }
    if (pass && !approved(path)) problems.push(`${path} is open since iteration ${g.iteration}, and ${scope ? 'this verifier did not approve it as it is: verify it as it is now' : 'a pass needs --verifier-agent <id>, the one that judged it'}.`);
    if ((now ?? GONE) === kept.files[path]) continue;
    if (path === GOAL) {
      const gone = lost(kept, parts);
      const back = 'The text as it was is in .loop/lock.json, under granted[".loop/goal.md"].before: put it back. If it is what the user decided, the user stops the run and runs the breaker, which prints loop-limits.mjs accept for it or takes the text in as it goes on (loop-engine skill, Held limits)'; // the run goes on with it from there
      if (gone.length) problems.push(`${GOAL} lost ${gone.join(', ')}: to drop a criterion is the user's decision. ${back}.`);
      if (kept.bounds !== parts.bounds) problems.push(`"## Global boundaries" of ${GOAL} changed: that is the user's decision, not a reason a verifier accepts. ${back}.`);
      stale[GOAL] = reworded(kept, parts);
      Object.assign(lock, parts);
    } else moved.push(path);
    lock.files[path] = now ?? GONE;
    why.set(path, { reason: g.reason, before: kept.changed?.[path] ? kept.changed[path].before : g.inexact ? null : g.before });
  }
  Object.assign(stale, citing(goalText, root, moved));
  delete lock.granted;
  const changed = changedFiles(kept, root);
  if (changed.length) {
    const by = pass ? citing(goalText, root, changed.filter((f) => f !== GOAL)) : {};
    const held = pass ? changed.filter((f) => f === GOAL || (by[f] ?? []).some((k) => !keys.length || keys.includes(k))) : [];
    for (const f of held) problems.push(`${f} is not the file this run is judged on: it changed since the run began, with no reason a verifier accepted. ${wayOn(goalText, [f], changed.includes(GOAL))}`);
    if (!held.length) notes.push(`changed since the run began, with no accepted reason: ${changed.join(', ')}. A pass that rests on it is refused. ${wayOn(goalText, changed, changed.includes(GOAL))}`);
  }
  const hidden = hiddenChanged(kept, root);
  if (hidden.length) (pass ? problems : notes).push(`${hidden.join(', ')} changed since the run began: no pass rests on it. ${HIDDEN_WAY}`);
  if (problems.length) return { problems };
  setChanged(lock, withChanged(kept.changed, stale, why), (path, k) => Object.hasOwn(parts.criteria, k) && !(keys.includes(k) && approved(path)));
  for (const [path, c] of Object.entries(lock.changed ?? {})) if (c.criteria.some((k) => keys.includes(k))) notes.push(`this pass does not settle ${path}, changed and not approved since: name a verifier that approved it as it is (--verifier-agent)`);
  if (goalNow !== goalText) {
    lock.files[GOAL] = sha256(goalNow);
    if (kept.goal === sha256(goalText)) lock.goal = lock.files[GOAL];
  }
  const granted = {};
  for (const { path, reason } of asked) {
    const no = !reason ? 'the record gives no reason for it in parentheses' : !Object.hasOwn(scope?.unlock ?? {}, path) ? ((scope?.unlock_unread ?? []).some((l) => l.includes(path)) ? 'the verifier\'s line on it could not be read: "- `<path>`: accepted — <why>", below every pasted block' : 'the verifier did not accept it') : !Object.hasOwn(lock.files, path) ? 'it is not locked' : underNoTouch(goalText, path) ? 'it is under a `Do not touch:` line' : changed.includes(GOAL) ? 'goal.md changed already, with no reason a verifier accepted: that is the user\'s to settle: at a stop the breaker prints loop-limits.mjs accept and restore for it, or takes the text in as it goes on, and nothing opens before' : null;
    if (no) { notes.push(`not opened: ${path} — ${no}`); continue; }
    let before = path === GOAL ? goalNow : null;       // goal.md is as the snapshot has it: see `no`
    if (before === null && kept.files[path] && !changed.includes(path)) try { before = exactText(readFile(join(root, path), MAX_BEFORE)); } catch { /* gone, or too long to keep */ }
    granted[path] = { iteration: n, verifier: agent, reason: scope.unlock[path], asked: reason, plain: plain(join(root, path)), before, ...(path === GOAL && inexact(root) && { inexact: true }) };
    lock.files[path] ??= shaNow(join(root, path)) ?? GONE; // one locked without a sha256 has it from here, so that what is done to it now is seen
    notes.push(`open for iteration ${n + 1}: ${path}`);
  }
  for (const path of Object.keys(scope?.unlock ?? {})) if (!asked.some((a) => a.path === path)) notes.push(`accepted by the verifier and not opened: ${path} — the record has no \`Unlock:\` line for it`);
  if (Object.keys(granted).length) lock.granted = granted;
  return { lock, unlocked: Object.keys(granted), notes };
}

/** Writes the snapshot whole, or throws. */
export function keepLock(loopDir, lock) {
  const file = join(loopDir, LOCK_FILE);
  const tmp = `${file}.${process.pid}`;
  try { writeFileSync(tmp, JSON.stringify(lock, null, 2) + '\n', { flag: 'wx' }); renameSync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** The snapshot's `changed`, `{ <path>: { reason, stopped, shut, dropped, before, criteria } }`, with the criteria `stale` (`{ <path>: [<key>] }`) to be judged again. A file changed twice before it is judged keeps what is said of both changes. */
function withChanged(was, stale, why) {
  const out = structuredClone(was ?? {});
  for (const [path, keys] of Object.entries(stale)) {
    if (!keys.length) continue;
    const [first, now] = [out[path] ?? {}, why.get(path)];
    const reason = [first.reason, now.reason].filter(Boolean).join('; then: ');
    const dropped = [...new Set([...(first.dropped ?? []), ...(now.dropped ?? [])])];
    out[path] = { ...(reason && { reason }), ...((first.stopped || now.stopped) && { stopped: true }), ...((first.shut || now.shut) && { shut: true }), ...(dropped.length && { dropped }), before: now.before, criteria: [...new Set([...(first.criteria ?? []), ...keys])] };
  }
  return out;
}

/** Puts `changed` in the snapshot with the criteria `left(path, key)` holds back; a file with none left goes. */
function setChanged(lock, changed, left) {
  for (const [path, c] of Object.entries(changed)) { c.criteria = c.criteria.filter((k) => left(path, k)); if (!c.criteria.length) delete changed[path]; }
  if (Object.keys(changed).length) lock.changed = changed; else delete lock.changed;
}

/**
 * A stopped run goes on: what changed meanwhile is the user's, so the snapshot takes it as it is, and the verdicts that rested on it are stale.
 * An open file the goal now forbids is closed and taken in too: goal.md when a criterion or the boundaries went, which no record can close, or, on a run whose limits are held, when it reads otherwise at all, since the user has settled that text; and one a `Do not touch:` line covers. `{ again, changed, dropped }`: the criteria to
 * verify again, the files, the criteria that are gone. The snapshot is written when anything did change.
 */
export function retake(loopDir, state) {
  const kept = snapshotOf(loopDir, state.run_id);
  const root = dirname(loopDir);
  const changed = changedFiles(kept, root);
  const goalText = kept ? readText(join(loopDir, 'goal.md'), MAX_GOAL) : '';
  const parts = goalParts(goalText);
  const lock = { ...kept, files: { ...kept?.files } };
  const shut = Object.keys(kept?.granted ?? {}).filter((f) => (f === GOAL ? (limitsOf(loopDir) && (shaNow(join(root, GOAL)) ?? GONE) !== kept.files[GOAL]) || lost(kept, parts).length || kept.bounds !== parts.bounds : underNoTouch(goalText, f)));
  const hidden = hiddenChanged(kept, root);
  if (!changed.length && !shut.length && !hidden.length) return { again: [], changed, dropped: [] };
  const granted = Object.fromEntries(Object.entries(kept?.granted ?? {}).filter(([f]) => !shut.includes(f)));
  if (Object.keys(granted).length) lock.granted = granted; else delete lock.granted;
  changed.push(...shut.filter((f) => (shaNow(join(root, f)) ?? GONE) !== kept.files[f]));
  const dropped = changed.includes(GOAL) ? lost(kept, parts) : [];
  const stale = citing(goalText, root, changed.filter((f) => f !== GOAL));
  for (const f of changed) lock.files[f] = shaNow(join(root, f)) ?? GONE;
  if (changed.includes(GOAL)) { stale[GOAL] = reworded(kept, parts); Object.assign(lock, parts); }
  if (hidden.length) { lock.hidden = hiddenNow(root); for (const f of hidden) stale[f] = Object.keys(parts.criteria); changed.push(...hidden); }
  setChanged(lock, withChanged(kept.changed, stale, new Map(changed.map((f) => [f, { [shut.includes(f) ? 'shut' : 'stopped']: true, reason: kept.granted?.[f]?.reason, ...(f === GOAL && dropped.length ? { dropped } : {}), before: kept.changed?.[f] ? kept.changed[f].before : (!kept.granted?.[f]?.inexact && kept.granted?.[f]?.before) || null }]))), (_, k) => Object.hasOwn(parts.criteria, k));
  keepLock(loopDir, lock);
  return { again: [...new Set(Object.values(stale).flat())], changed, dropped };
}

/** The project a path belongs to: the nearest directory at or above it with a `.loop/state.json`, or with the limits of a run whose state.json is gone, or null. */
export function loopRoot(from) {
  let at = resolve(from);
  if (at.length > 32_767) return null;                 // longer than a path can be, on any system
  while (!existsSync(join(at, '.loop', 'state.json')) && !existsSync(join(at, '.loop', LIMITS_FILE))) { if (dirname(at) === at) return null; at = dirname(at); }
  return at;
}

/**
 * `{ root, locked, held }` for the project `from` is in while its loop is `running`, else null. The snapshot is held in every status
 * but `done` and `stopped-user`: one made by hand before the run starts would name no file, and a status taken off `running`
 * must not also erase the fingerprints. A run whose limits are `held` (scripts/loop-limits.mjs) keeps goal.md and both snapshots
 * through every stop, and opens the files its criteria cite: goal.md opens on the user's `open-goal` alone.
 */
export function runningLock(from) {
  const root = loopRoot(from);
  if (!root) return null;
  const loopDir = join(root, '.loop');
  let state = null;
  try { state = JSON.parse(readText(join(loopDir, 'state.json'), MAX_GOAL)); } catch (e) { if (!limitsOf(loopDir)) throw e; }
  const held = isHeld(loopDir, state);
  const both = [`.loop/${LOCK_FILE}`, ...(held ? [`.loop/${LIMITS_FILE}`] : [])];
  if (state?.status !== 'running') {
    if (held) return { root, held, locked: [...(goalOpen(limitsOf(loopDir), state) ? [] : [GOAL]), ...both] };
    return state && !['done', 'stopped-user'].includes(state.status) ? { root, locked: [`.loop/${LOCK_FILE}`] } : null;
  }
  const goal = join(loopDir, 'goal.md');
  let text = null;
  try { text = readText(goal, MAX_GOAL); } catch (e) {
    if (snapshotOf(loopDir, state.run_id)?.granted?.[GOAL]?.iteration === state.iteration) text = ''; // open, and moved away: the snapshot says what is held
    else if (e.code === 'ENOENT') return held ? { root, held, locked: both } : null;
  }
  return { root, held, locked: [...(text === null ? [GOAL] : lockedFiles(loopDir, state, text)), ...both] };
}

/** The directory a leading `cd <literal>` goes to, or null: a slice's loop is judged on the slice's own lock. */
export function leadingCd(cmd, cwd) {
  const m = /^\s*(?:set -e[^\S\n]*[;\n]\s*)?(?:cd|Set-Location)\s+(?:"([^"$`]+)"|'([^']+)'|([^\s;&|"'$`()<>*?]+))/i.exec(String(cmd ?? '').slice(0, 5000));
  const to = m && !isRemote(m[1] ?? m[2] ?? m[3]) && resolve(cwd, m[1] ?? m[2] ?? m[3]);
  return to && existsSync(to) ? to : null;
}

/**
 * Directories to look for a project from, for a shell command run outside it: every word of the command as a path.
 * Each is tried from where the command starts and from every directory it goes to. A path built from a variable, or with a space and no quotes, is not seen here. Bounded in words and in time.
 */
export function namedPlaces(cmd, cwd, ms = PLACES_MS) {
  const end = performance.now() + ms;
  const out = [];
  const seen = new Set();
  const text = String(cmd ?? '').slice(0, MAX_TEXT);
  const path = (w) => w.replace(/\\/g, '/').replace(/^~(?=\/|$)/, homedir());
  const from = [resolve(cwd)];                         // the directories the command goes to, each from every one before it
  for (const m of text.matchAll(/(?:^|[\s;&|({])(?:cd|pushd|chdir|sl|Set-Location|Push-Location)\s+(?:"([^"$`]+)"|'([^']+)'|([^\s;&|"'$`()<>*?]+))/gi)) {
    const to = m[1] ?? m[2] ?? m[3];
    if (performance.now() > end || from.length >= 8) break;
    if (to.length <= 1024 && !isRemote(to)) for (const at of [...from]) { const d = resolve(at, path(to)); if (from.length < 8 && !from.includes(d) && existsSync(d)) from.push(d); }
  }
  for (const [word, a, b] of text.matchAll(/"([^"\n]+)"|'([^'\n]+)'|[^\s'"`;|&<>()=,]+/g)) {
    const inside = a ?? b;
    for (const w of inside === undefined ? [word] : [inside.includes(' ') && inside, ...inside.split(/[\s'"`;|&<>()=,]+/)]) {  // in quotes: a path with a space, or a command of its own
      if (performance.now() > end || seen.size >= 2000) return out;
      if (!w || w.length > 1024 || w.startsWith('-') || isRemote(w) || seen.has(w)) continue;
      seen.add(w);
      for (const at of from) {
        const root = loopRoot(resolve(at, path(w)));
        if (root && !out.includes(root)) out.push(root);
        if (isAbsolute(path(w))) break;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- what a shell command writes

export const PLACES_MS = 500;                          // of MAX_MS
export const MAX_MS = 5000;                            // with the scope reader's 8 s and two snapshots, inside the hook's 20 s
const MAX_TEXT = 200_000;
const MAX_VALUES = 32;                                 // texts one shell word or one expression may stand for
const MAX_NAMED = 256;                                 // texts one variable of inline code may hold
const MAX_PLACES = 16;
const MAX_LISTED = 10_000;                             // names read for the source patterns of one command
const MAX_PATH = 4096;                                 // no path is longer
const MAX_PATCH = 2_000_000;                           // characters read from the patch files one command names
const MAX_KEPT = 50_000_000;                           // characters all values together may take
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const CODE = { node: /^-(e|p|pe)$|^--(eval|print)$/, bun: /^-(e|p)$/, deno: /^eval$/, python: /^-c$/, perl: /^-(?:0x[0-9a-fA-F]+(?![0-9a-fA-F])|[acfgilnpstuwWXTUS0-9])*[eE]$/, ruby: /^-[ailnpsvwyS0-9]*e$/, php: /^-r$/ };
const IN_PLACE = { sed: /^-[a-zA-Z]*i|^--in-place/, gsed: /^-[a-zA-Z]*i|^--in-place/, perl: /^-(?:0x[0-9a-fA-F]+(?![0-9a-fA-F])|[acfglnpstuwWXTUS0-9])*i/, ruby: /^-[alnpsvwyS0-9]*i/ }; // no letter before it that takes a value: -Ilib, -MList::Util, -rminitest
const ALL_ARGS = new Set(['tee', 'rm', 'unlink', 'truncate', 'shred']);
const DEST = new Set(['cp', 'install', 'ln', 'rsync', 'ditto', 'mv']);
const PS_ALL = new Set(['set-content', 'sc', 'add-content', 'ac', 'clear-content', 'clc', 'out-file', 'tee-object', 'tee', 'remove-item', 'ri', 'rm', 'del', 'erase', 'rd', 'rmdir',
  'rename-item', 'rni', 'ren']);
const PS_NEW = new Set(['new-item', 'ni']);
const PS_MOVE = new Set(['move-item', 'mi', 'mv', 'move']);
const PS_DEST = new Set(['copy-item', 'cpi', 'cp', 'copy', ...PS_MOVE]);
const PS_VALUE = /^-(?:value|itemtype|type|encoding|filter|include|exclude|name|credential|target|width|stream|delimiter|erroraction|ea|warningaction|wa|informationaction|infa|progressaction|proga|errorvariable|ev|warningvariable|wv|informationvariable|iv|outvariable|ov|outbuffer|ob|pipelinevariable|pv)$/i; // its next word is no path
const PS_CALL = /::(WriteAll\w+|AppendAll\w+|Delete|Move|Copy|Replace|Create|OpenWrite)$/i;

const langOf = (name) => (/^python[\d.]*$/.test(name) ? 'python' : name);
const cmdName = (w) => basename(w).replace(/\.exe$/i, '');

/** Heredoc bodies taken out of a Bash command: `{ text, bodies, live }`, each replaced by a word naming its body. `live`: those the shell reads for `$(…)`. */
function heredocs(cmd, tick) {
  const lines = cmd.split('\n');
  const bodies = [];
  const live = [];
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    tick();
    let from = i + 1;
    const line = lines[i].replace(/(?<!<)<<(-?)[ \t]*(?:\\?([\w.-]+)|'([^']+)'|"([^"]+)")/g, (all, dash, a, b, c) => {
      tick();
      const word = a ?? b ?? c;
      let end = -1;
      for (let j = from; j < lines.length && end < 0; j++) { tick(); if ((dash ? lines[j].replace(/^\t+/, '') : lines[j]) === word) end = j; }
      if (end < 0) return all;
      bodies.push(lines.slice(from, end).join('\n'));
      if (a !== undefined && !all.includes('\\')) live.push(bodies.at(-1).replace(/\\[\s\S]/g, '__')); // `\`` and `\$` run nothing
      from = end + 1;
      return ` \u0002${bodies.length - 1}\u0002 `;
    });
    out.push(line);
    i = from - 1;
  }
  return { text: out.join('\n'), bodies, live };
}

/** PowerShell here-strings as bodies, the same way. */
function psBodies(cmd, tick) {
  const bodies = [];
  const text = hereStrings(cmd, tick, (body) => `\u0002${bodies.push(body) - 1}\u0002`);
  return { text, bodies, live: [] };
}

/** Each of `a` followed by each of `b`, MAX_VALUES at most, none longer than a command may be. */
function pairs(a, b, tick, join = (x, y) => x + y) {
  const out = [];
  for (const x of a) for (const y of b) {
    const v = join(x, y);
    tick(v.length);
    if (v.length <= MAX_TEXT && out.push(v) >= MAX_VALUES) return out;
  }
  return out;
}

/** Every value of a word under `env` (name → values), or [] when a variable in it is unknown. */
function values(word, env, tick) {
  let list = [''];
  let at = 0;
  for (const m of word.matchAll(VARIABLE)) {
    tick();
    const other = !m[2] ? [] : m[2].includes('$') ? values(m[2], env, tick) : [m[2]];
    const set = env.get(m[1] ?? m[3]) ?? (other.length && m[1] !== 'TMPDIR' && process.env[m[1]] ? [process.env[m[1]]] : []); // before its default comes what the shell began with
    const vals = [...set, ...other];
    if (/^\$\{\w+:?=/.test(m[0]) && !env.has(m[1])) assign(env, m[1], [...vals, LOST], true); // the shell may have begun with another
    if (!vals.length) return [];
    const lit = word.slice(at, m.index);
    list = pairs(list, vals, tick, (p, v) => p + lit + v);
    at = m.index + m[0].length;
  }
  const rest = word.slice(at);
  return pairs(list, [rest], tick).map((v) => v.replace(/\u0001/g, '$'));
}

/** The literal words `w` may be: its values, their braces expanded. A word longer than a path is text and stays whole. */
function expand(w, env, tick) {
  tick();
  return w.subst ? [] : values(w.word, env, tick).flatMap((v) => (v.length > MAX_PATH ? [v] : braces(v, tick).map((b) => { tick(b.length); return b; })));
}

/** The words `w` hands to a search: one stays one, also when its text is not known here, and a brace in quotes stays a brace. */
function searchWords(w, env, ps, tick) {
  const known = w.subst ? [] : w.literal || ps ? values(w.word, env, tick) : expand(w, env, tick).flatMap((v) => (!w.quoted && w.word.includes('$') ? v.split(/\s+/).filter(Boolean) : [v])); // a shell may split it
  return known.length ? known : [UNKNOWN];
}

// ---- inline code (node -e, python - <<EOF, …)

/** The arguments of the call whose `(` is at `at`, split at top-level commas. */
function callArgs(code, at, tick) {
  const args = [];
  let depth = 0;
  let from = at + 1;
  const stop = Math.min(code.length, at + 4000);
  for (let i = at; i < stop; i++) {
    tick();
    const c = code[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i += 1; i < stop && code[i] !== c; i++) { tick(); if (code[i] === '\\') i += 1; }
    } else if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') { depth -= 1; if (!depth) { args.push(code.slice(from, i)); return args; } } else if (c === ',' && depth === 1) { args.push(code.slice(from, i)); from = i + 1; }
  }
  return args;
}

const UNKNOWN = '\u0003';                              // a part only the running code knows; a path that holds one is not judged
const JOINS = /^(?:(?:path|posix|os\.path|fs|nodePath)\.)?(?:join|resolve|normalize|abspath|realpath|realpathSync|Path|PurePath|pathlib\.Path|String|str|fspath|expanduser)$/;
const HERE = /^(?:process\.cwd|os\.getcwd|Path\.cwd|pathlib\.Path\.cwd|Deno\.cwd)$/;

/** `expr` cut at the top-level places where `at(i)` gives the length of a separator. */
function cut(expr, at, tick) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < expr.length; i++) {
    tick();
    const c = expr[i];
    if (c === '"' || c === "'" || c === '`') { for (i += 1; i < expr.length && expr[i] !== c; i++) { tick(); if (expr[i] === '\\') i += 1; } continue; }
    if ('([{'.includes(c)) depth += 1; else if (')]}'.includes(c)) depth -= 1;
    const n = depth === 0 ? at(i) : 0;
    if (n) { out.push(expr.slice(from, i)); from = i + n; i += n - 1; }
  }
  out.push(expr.slice(from));
  return out;
}

/** The texts an expression may stand for: literals, known variables, `+`, template parts, path joins. Else UNKNOWN. */
function texts(source, vars, tick, depth = 0) {
  const expr = source.trim();
  if (!expr || expr.length > 4000 || depth > 6) return [UNKNOWN];
  const again = (e) => texts(e, vars, tick, depth + 1);
  const product = (parts, glue) => parts.map(again).reduce((a, b) => pairs(a, b, tick, (x, y) => (x === '' ? y : x + glue + y)));
  const commas = cut(expr, (i) => (expr[i] === ',' ? 1 : 0), tick);
  if (commas.length > 1) return commas.filter((e) => e.trim()).flatMap(again).slice(0, MAX_NAMED);
  const plus = cut(expr, (i) => (expr[i] === '+' ? 1 : 0), tick);
  if (plus.length > 1) return product(plus, '');
  const slash = cut(expr, (i) => (expr[i] === '/' ? 1 : 0), tick);
  if (slash.length > 1) return product(slash, '/');
  const lit = /^(?:[rbfuRBFU]{0,2})(?:'((?:[^'\\]|\\[\s\S])*)'|"((?:[^"\\]|\\[\s\S])*)"|`((?:[^`\\]|\\[\s\S])*)`)$/.exec(expr);
  if (lit) {
    const text = lit[1] ?? lit[2] ?? lit[3];
    const holes = lit[3] !== undefined ? /\$\{([^{}]*)\}/g : /^[rb]?f/i.test(expr) ? /\{([^{}]*)\}/g : null;
    if (!holes) return [text];
    let list = [''];
    let at = 0;
    for (const m of text.matchAll(holes)) { const lit = text.slice(at, m.index); list = pairs(list, again(m[1]), tick, (p, x) => p + lit + x); at = m.index + m[0].length; }
    return list.map((p) => p + text.slice(at));
  }
  if (/^[[({]/.test(expr)) { const inner = callArgs(expr, 0, tick); return inner.length && /[\])}]$/.test(expr) ? inner.filter((e) => e.trim()).flatMap(again) : [UNKNOWN]; }
  const m = /^([A-Za-z_$][\w$.]*)\s*(\(|\[|$)/.exec(expr);
  if (!m) return [UNKNOWN];
  const name = /(?:^|\.)argv(?:\.slice)?$/i.test(m[1]) ? 'argv' : m[1];
  if (m[2] === '(' && name !== 'argv') return HERE.test(name) ? ['.'] : JOINS.test(name) ? product(callArgs(expr, m[0].length - 1, tick).filter((e) => e.trim()), '/') : [UNKNOWN];
  return vars.has(name) ? [...vars.get(name)] : [UNKNOWN];
}

const WRITER = new RegExp([
  String.raw`\b(?:write|append)(?:Text)?File(?:Sync)?\(`, String.raw`\bcreateWriteStream\(`, String.raw`\b(?:rm|unlink|truncate)(?:Sync)?\(`,
  String.raw`\bBun\.write\(`, String.raw`\bfile_put_contents\(`, String.raw`\bFile\.write\(`, String.raw`\bos\.(?:remove|truncate)\(`,
].join('|'), 'g');
const MOVER = /\b(?:rename|copyFile|cp)(?:Sync)?\(|\bos\.(?:rename|replace)\(|\bshutil\.(?:copy\w*|move)\(/g;

/** 1 for every character of `code` inside a string: code quoted as data does not run. A quote left open by its line is no string. */
function quoted(code, tick) {
  const mask = new Uint8Array(code.length);
  const none = new Set();                              // a multi-line quote with no closing one further on
  for (let i = 0; i < code.length; i++) {
    tick();
    const c = code[i];
    if (c === '\\') { i += 1; continue; }
    if (c !== '"' && c !== "'" && c !== '`') continue;
    const q = code.startsWith(c.repeat(3), i) && c !== '`' ? c.repeat(3) : c;
    const many = q.length > 1 || c === '`';
    let j = i + q.length;
    if (none.has(q)) continue;
    for (; j < code.length && !code.startsWith(q, j) && (many || code[j] !== '\n'); j++) { tick(); if (code[j] === '\\') j += 1; }
    if (!code.startsWith(q, j)) { if (many) none.add(q); continue; }
    mask.fill(1, i + q.length, j);
    i = j + q.length - 1;
  }
  return mask;
}

/**
 * The paths inline code writes. Flow-insensitive: a variable is every text it is ever given. `argv` is the shell's
 * arguments. No pattern here may scan the same text again from each start: one regex call cannot read the clock.
 */
function codeWrites(code, argv, tick) {
  const vars = new Map([['argv', new Set(argv)]]);
  const out = [];
  const mask = quoted(code, tick);
  const find = function* (re) { for (const m of code.matchAll(re)) { tick(); if (!mask[m.index]) yield m; } };
  const give = (names, expr) => {
    const t = texts(expr, vars, tick).filter((x) => x.length < 1024 && !x.includes('\n'));                   // a path, not a file's new text
    if (t.length) for (const n of names.match(/[A-Za-z_$][\w$]*/g) ?? []) { tick(); vars.set(n, new Set([...(vars.get(n) ?? []), ...t].slice(0, MAX_NAMED))); }
  };
  /** An expression from `at` to the end of its bracket when it opens one, else to the end of the line. */
  const from = (at) => (/[[({]/.test(code[at] ?? '') ? callArgs(code, at, tick).join(',') : '') || /^[^\n]*/.exec(code.slice(at, at + 4000))[0];
  // `def f(a, b)`, `function f(a, b)`, `const f = (a, b) =>`: a parameter is every argument a call gives it
  const calls = [];
  for (const m of find(/\b(?:def|function)\s{1,20}([A-Za-z_$][\w$]{0,80})\s{0,20}\(([^)]{0,400})\)|\b(?:const|let|var)\s{1,20}([A-Za-z_$][\w$]{0,80})\s{0,20}=\s{0,20}(?:async\s{0,20})?\(([^)]{0,400})\)\s{0,20}=>|\b([A-Za-z_]\w{0,80})\s{0,20}=\s{0,20}lambda\s{1,20}([^:\n]{0,200}):/g)) {
    tick();
    const name = m[1] ?? m[3] ?? m[5];
    const params = (m[2] ?? m[4] ?? m[6]).split(',').map((p) => /[A-Za-z_$][\w$]*/.exec(p)?.[0]);
    for (const c of find(new RegExp(`(?<![\\w$.]|def |function )${name.replace(/\$/g, '\\$')}\\(`, 'g'))) {
      tick();
      callArgs(code, c.index + c[0].length - 1, tick).forEach((a, i) => { if (params[i]) calls.push([params[i], a]); });
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const m of find(/(?:^|[;\n{(]|\b(?:const|let|var)\s)[ \t]{0,80}(\[?[$@]?[A-Za-z_$][\w$, ]{0,200}\]?)\s{0,20}=(?![=>])\s{0,20}([^;\n]*)/g)) { tick(); if (m[2].length < 4000) give(m[1], m[2]); }
    for (const m of find(/\bfor\b/g)) {                                      // `for a, b in …`, `for (const a of …)`
      const head = code.slice(m.index + 3, m.index + 240);
      const mid = /\s(?:in|of)\s/.exec(head);
      if (!mid || !/^[\w$, [\]()\s]+$/.test(head.slice(0, mid.index))) continue;
      const after = m.index + 3 + mid.index + mid[0].length;
      give(head.slice(0, mid.index).replace(/\b(?:const|let|var)\b/, ''), from(after + /^\s*/.exec(code.slice(after, after + 80))[0].length));
    }
    for (const m of find(/([[(][^\n]{0,400}?[\])])\s{0,20}\.forEach\(\s{0,20}\(?\s{0,20}([\w$]{1,80})/g)) { tick(); if (m[1].length < 4000) give(m[2], m[1]); }
    for (const [param, arg] of calls) { tick(); give(param, arg); }
  }
  const add = (expr) => { if (expr) out.push(...texts(expr, vars, tick).filter((x) => !x.includes(UNKNOWN))); };
  for (const m of find(WRITER)) { tick(); add(callArgs(code, m.index + m[0].length - 1, tick)[0]); }
  for (const m of find(MOVER)) { tick(); const a = callArgs(code, m.index + m[0].length - 1, tick); add(a[1]); if (/rename|replace|move/.test(m[0])) add(a[0]); }
  for (const m of find(/(?:(?<![\w$.])([\w$.]{1,200})\.)?\bopen\(/g)) {
    tick();
    const a = callArgs(code, m.index + m[0].length - 1, tick);
    const own = m[1] && !/^(io|codecs|os|fs|File)$/.test(m[1]);              // p.open('w')
    const modes = (own ? a : a.slice(1)).map((x) => /^\s*(?:mode\s*=\s*)?['"]([^'"]*)['"]\s*$/.exec(x)?.[1]);
    if (modes.some((x) => x !== undefined && /^[rwaxbtU+]+$/.test(x) && /[wax+]/.test(x))) add(own ? m[1] : a[0]);
    if (modes.some((x) => /^\+?>{1,2}$/.test(x ?? ''))) add(a[2]);           // perl
    const two = a.length === 2 && /^\s*['"]\+?>{1,2}\s*([^'"\s][^'"]*)['"]\s*$/.exec(a[1]);
    if (two) add(`'${two[1].trim()}'`);
  }
  for (const m of find(/((?<![\w$])[\w$]{1,80}|\))\s{0,20}\.(?:write_text|write_bytes|unlink|open)\(/g)) {
    tick();
    if (/open\($/.test(m[0]) && !/^\s*['"][^'"]*[wax+]/.test(code.slice(m.index + m[0].length, m.index + m[0].length + 20))) continue;
    if (m[1] !== ')') { add(m[1]); continue; }
    let depth = 0;
    let i = m.index;
    for (; i >= 0; i--) { tick(); if (code[i] === ')') depth += 1; else if (code[i] === '(' && !(depth -= 1)) break; }
    while (i > 0 && /[\w$.]/.test(code[i - 1])) { tick(); i -= 1; }           // the call's name: Path('a', 'b') is a join
    add(code.slice(i, m.index + 1));
  }
  return out;
}

const HOME_OF = '\0root';                                // where `env` keeps the project's own directory: no variable has this name
const SETS = '\0sets';                                   // and where it keeps `[name, the values before]` of each assignment
const LOST = '$\u0005';                                 // a value that is not known here, beside others that are
const setsOf = (env) => { if (!env.has(SETS)) env.set(SETS, []); return env.get(SETS); };
/** What a variable holds once this assignment has run; when it may not run, or runs in a shell of its own, what it held as well. */
function assign(env, name, vals, sure) {
  const old = env.get(name);
  setsOf(env).push([name, old]);
  const known = (v) => (v === undefined ? [''] : v.length ? v : [LOST]);
  env.set(name, (sure ? vals : [...new Set([...known(old), ...known(vals)])]).slice(0, MAX_VALUES));
}
/** A shell of its own is over: what it assigned since `size` may be as it was. */
function leaveShell(env, size, tick) {
  const sets = setsOf(env);
  const old = new Map();
  while (sets.length > size) { tick(); const [name, vals] = sets.pop(); old.set(name, vals); }
  for (const [name, vals] of old) { tick(); const now = env.get(name); if (vals === undefined) env.delete(name); else env.set(name, vals); assign(env, name, now, false); }
}
const SHELL_WORD = new Set(['export', 'local', 'declare', 'typeset', 'readonly', 'command', 'builtin', 'noglob', 'nocorrect', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', '!', '{', 'time']); // of `PREFIX`, those after which a `cd` is the shell's own
const TAKES = /^(?:find|xargs|trash|unlink|chmod|chown|chflags|srm|shred|umount)$/; // programs that may take a directory away, beside `rm`, `rmdir`, `mv` and `git clean`

/** For each token whether it stands where a command starts, what command it belongs to, and whether it follows `export` or a kin of it. */
function commandsOf(tokens, tick) {
  const out = [];
  let [first, cmd, decl, into] = [true, '', false, false];
  for (const { word, mark } of tokens) {
    tick();
    if (mark) { out.push({}); into = mark === REDIRECT || mark === INPUT; if (!into) [first, cmd, decl] = [true, '', false]; continue; }
    const lead = first && !into;                       // the word after a `>` is a file, and what comes next may still be the command
    into = false;
    out.push({ lead, cmd, decl });
    if (cmd === 'function') { [first, cmd] = [true, '']; continue; } // its name; the body comes next
    if (!lead) continue;
    if (/^(?:export|local|declare|typeset|readonly)$/.test(word)) decl = true;
    first = PREFIX.has(word) || /^[A-Za-z_]\w*\+?=/.test(word) || word.startsWith('-');
    if (!first) cmd = word || '$';
  }
  return out;
}
const BLOCK = { if: 'if', while: 'loop', until: 'loop', for: 'loop', select: 'loop', case: 'case', '{': '{' };
const ENDS = { fi: 'if', done: 'loop', esac: 'case', '}': '{' };
/**
 * The words that open and close a block, 1 or -1 for each. A closing word counts only where it closes the kind that stands open last:
 * `done)` is a pattern in a `case`. So whatever this reader takes for another word leaves a block open, and a `cd` in it uncertain.
 */
function blockSteps(tokens, tick) {
  const steps = new Map();
  const at = commandsOf(tokens, tick);
  const open = [];
  for (let i = 0; i < tokens.length; i += 1) {
    tick();
    const { word, mark } = tokens[i];
    if (mark === OPEN) open.push('(');
    if (mark === CLOSE && open.at(-1) === '(') open.pop();
    if (mark || !at[i].lead || tokens[i].quoted) continue;
    if (Object.hasOwn(BLOCK, word)) { open.push(BLOCK[word]); steps.set(tokens[i], 1); }
    if (i && (!tokens[i - 1].mark || tokens[i - 1].mark === REDIRECT)) continue; // in `A=1 fi` it is a program's name
    if (Object.hasOwn(ENDS, word) && open.at(-1) === ENDS[word]) { open.pop(); steps.set(tokens[i], -1); }
  }
  return steps;
}
// Programs and builtins that set no variable of the shell: a name among their words is only a word.
const SETS_NONE = /\/|^(?:echo|cd|ls|cat|e?grep|rg|sed|awk|git|gh|node|npm|npx|pnpm|yarn|bun|deno|corepack|python[\d.]*|pip3?|uv|ruby|perl|cargo|go|make|docker|sh|bash|zsh|rm|cp|mv|ln|mkdir|touch|chmod|head|tail|wc|sort|uniq|cut|tr|diff|cmp|test|\[|find|xargs|tar|curl|jq|sleep|true|false|exit|claude)$/;
// Files that by custom set variables and move nothing.
const SETS_VARS = /(?:^|\/)(?:activate|nvm\.sh|\.env(?:\.[\w-]+)*|\.envrc)$/;

/**
 * What makes a `cd` in this text one that is not followed. `any`: a command in it may move the shell, or change what `cd` does, out of
 * sight (a function that moves it or runs what it is handed, `eval`, `source`, a trap, an alias, CDPATH, `cdable_vars`). `names`: the variables it
 * changes otherwise than by `NAME=value`, or may: each that stands as a word of a command that can set one (`read -r T`, `unset T`),
 * with `+=`, or in arithmetic; `vars`: any of them, since the name itself is in a variable (`read $A`). A closed list of what is
 * understood, so that a form nobody thought of keeps the project's directory.
 */
function unread(tokens, ps, tick) {
  const names = new Set();
  const takers = new Set();                            // functions that may take a directory away when they are called
  let any = false;
  let vars = false;
  const add = (n) => names.add(ps ? n.toLowerCase() : n);
  const at = commandsOf(tokens, tick);
  const rest = (i) => { const out = []; for (let k = i + 1; k < tokens.length && !tokens[k].mark; k += 1) { tick(); out.push(tokens[k]); } return out; };
  for (let i = 0; i < tokens.length; i += 1) {
    tick();
    const { word, mark } = tokens[i];
    const { lead, cmd, decl } = at[i];
    if (word && /CDPATH|cdable_?vars/i.test(word)) any = true;
    if (mark === OPEN && tokens[i + 1]?.mark === OPEN) for (let k = i + 2; k < tokens.length && tokens[k].mark !== CLOSE; k += 1) for (const m of (tokens[k].word ?? '').matchAll(/[A-Za-z_]\w*/g)) { tick(); add(m[0]); } // `((T++))`
    if (mark) continue;
    if (!ps && /^[^=]*[$`]/.test(word) && (decl || /^(?:read|unset|let|mapfile|readarray|getopts|vared|integer|float)$/.test(cmd) || (cmd === 'printf' && /^-v/.test(word + tokens[i - 1].word)) || (cmd === 'printf' && tokens[i - 1].word === '-v'))) vars = true;
    if (!word || word.length > MAX_PATH) continue;
    if (ps) {
      if (/^(?:Invoke-Expression|iex|Set-Alias|sal|New-Alias|nal|function)$/i.test(word) || (lead && word === '.') || /\[ref\]/i.test(word)) any = true;
      const v = /^\$\{?(?:\w+:)?(\w+)\}?(.*)$/s.exec(word);
      if (v && (/^(?:[-+*/%?]{1,2}=|\+\+|--)/.test(v[2] || (tokens[i + 1]?.word ?? '')) || /^\$\{?\w+:/.test(word))) add(v[1]);
    } else if (lead) {
      if (/^(?:alias|eval|enable)$/.test(word) || /^[A-Za-z_]\w*=(?:cd|pushd|popd|eval|source|\.|builtin|command)(?:\s|$)/.test(word)) any = true;
      if (word === 'trap') { const last = rest(i).slice(1).map((w) => w.word); any ||= !last.length || last.some((w) => !/^(?:EXIT|0)$/.test(w)); } // what runs when the shell ends moves it for nobody
      if (word === 'source' || word === '.') { const f = tokens[i + 1]?.word ?? ''; if (SETS_VARS.test(f) && tokens.filter((x) => { tick(); return x.word?.endsWith(basename(f)); }).length === 1) vars ||= !/activate$/.test(f); else any = true; }
    }
    const named = ps ? -1 : word === 'function' && lead ? i + 1 : lead && tokens[i + 1]?.mark === OPEN && tokens[i + 2]?.mark === CLOSE && !word.endsWith('=') ? i : -1;
    if (named >= 0) {                                  // what it does it does at each call: its body is read for what a call may change
      const f = tokens[named]?.word ?? '';
      let k = named + 1;
      while (k < tokens.length && tokens[k].mark) { tick(); k += 1; }
      let deep = 0;
      let sub = 0;
      any ||= tokens[k]?.word !== '{' || /^(?:cd|pushd|popd|unset|read|test|\[)$/.test(f) || PREFIX.has(f) || SETS_UP.has(f);
      for (; k < tokens.length; k += 1) {
        tick();
        const b = tokens[k];
        if (b.mark) { if (b.mark === OPEN) sub += 1; if (b.mark === CLOSE && sub) sub -= 1; continue; } // in a `( … )` the shell is another
        if (b.word === '{' && at[k].lead && !b.quoted) { deep += 1; continue; }
        if (b.word === '}' && at[k].lead && !b.quoted) { deep -= 1; if (!deep) break; continue; }
        const set = /^([A-Za-z_]\w*)=/.exec(b.word);
        if (set) { add(set[1]); continue; }
        if (!at[k].lead) continue;
        if (b.word === 'for') add(tokens[k + 1]?.word ?? '');
        if (!sub && (/^(?:cd|pushd|popd|trap)$/.test(b.word) || ((b.subst || /[$`]/.test(b.word)) && !b.word.replace(/\$\{[^}]*\}|\$\([\s\S]*\)|`[^`]*`/g, '').includes('/')))) any = true; // a word with a `/` is a program
        if (/^(?:rm|rmdir|mv|git)$/.test(b.word) || TAKES.test(b.word)) takers.add(f);
      }
      if (deep) any = true;                            // its end was not found
    }
    if (/^(?:declare|typeset|local)$/.test(word) && /^-\w*n/.test(tokens[i + 1]?.word ?? '')) any = true;   // a name for another variable
    const fd = /^\{(\w+)\}$/.exec(word);               // `exec {T}>file`
    if (fd) add(fd[1]);
    if (/^[A-Za-z_]\w*\+=/.test(word)) add(word.slice(0, word.indexOf('+')));
    if (cmd === 'let' || word.includes('$((') || word.includes('$[') || word.includes('::=')) for (const m of word.matchAll(/[A-Za-z_]\w*/g)) { tick(); add(m[0]); }
    if (!ps && cmd === 'for' && at[i - 1].lead && tokens[i + 1]?.word === 'in' && rest(i + 1).length) continue; // `for T in a b`: the reader has its values
    if (lead || (!ps && (SETS_NONE.test(cmd) || (cmd === 'for' && !at[i - 1].lead)))) continue;
    const own = /^(?:-v)?([A-Za-z_]\w*)(?:$|\[|=|[-+*/%]=|\+\+|--)/.exec(word);
    if (own) add(own[1]);
  }
  return { any, vars, names, takers };
}
const UNREAD = '\0unread';                               // where `env` keeps it, for the shells inside this one

/** Whether every variable of a word is one whose value is known here: set by `NAME=value` in this text and nothing else, used whole. */
function followed(word, env, ps, tick) {
  const { names, vars } = env.get(UNREAD) ?? { names: new Set() };
  for (const m of word.matchAll(VARIABLE)) {
    tick();
    const name = m[1] ?? m[3];
    if (!/^\$(?:\w+$|\{\w+(?:\}$|:\?|%\/\}$))/.test(m[0]) && !(name === 'TMPDIR' && !ps && m[2])) return false;
    if (vars || names.has(ps ? name.toLowerCase() : name)) return false;
    if (!env.has(name) && !(ps ? /^home$/i : /^(?:HOME|TMPDIR)$/).test(name)) return false;
  }
  return true;
}
const SETS_UP = new Set(['mkdir', 'cp', 'rsync', 'ditto', 'rm']);
const RSYNC_VALUE = /^(?:-[ef]|--(?:exclude|include|exclude-from|include-from|files-from|filter|rsh|chmod|chown))$/;
/** `a` as the shell reads it in `place`. */
const under = (place, a) => resolve(place, a.replace(/^~(?=\/|$)/, homedir()));

/**
 * What is on the disk once the commands read so far have run: what is there now, `made` and `jobs`, less what is `gone`.
 * `dir(at)`: 2 a directory is there, 1 it may be, 0 it is not. `works(name, args, plain, place)`: whether a set-up has all it
 * needs — what it reads is there, and where it writes there is a directory to write in. `drop(at, sure)`: a command takes
 * it away, or, not `sure`, may.
 */
let serial = 0;                                        // two `mktemp -d` make two directories
const isNew = (at) => /^\/\u0004new\d+$/.test(at);
function disks(made, jobs, gone, tick) {
  const lost = (at) => { let x = at.startsWith(NEW_DIR) ? gone.get(NEW_DIR) ?? 0 : 0; if (gone.size) for (let d = at; ; d = dirname(d)) { tick(); x = Math.max(x, gone.get(d) ?? 0, gone.get(join(dirname(d), '*')) ?? 0); if (d === dirname(d)) break; } return x; }; // 2 it is, 1 it may be
  const stat = (at) => { tick(); try { return statSync(at); } catch { return null; } };
  const may = (at, how) => { try { accessSync(at, how); return true; } catch { return false; } };
  const fresh = (at) => { const up = dirname(at); return /^[^\u0004]*\u0004\d+$/.test(basename(at)) && dir(up) === 2 && (made.has(up) || up.startsWith(NEW_DIR) || may(up, constants.W_OK)); }; // `mktemp -d x/y.XXXX` made it, if `x` is there
  const dir = (at) => {
    if (made.has(at)) return made.get(at) !== undefined ? 0 : jobs.has(at) ? 1 : 2;
    if (at.startsWith(NEW_DIR)) return isNew(at) ? 2 - lost(at) : 0;
    if (fresh(at)) return 2 - lost(at);
    return !stat(at)?.isDirectory() || !may(at, constants.X_OK) ? 0 : 2 - lost(at);
  };
  const there = (at) => (made.has(at) ? !jobs.has(at) : at.startsWith(NEW_DIR) ? isNew(at) && !lost(at) : !!stat(at) && !lost(at));
  const file = (at) => (made.has(at) ? made.get(at) !== undefined : !at.startsWith(NEW_DIR) && lost(at) < 2 && stat(at)?.isDirectory() === false);
  // a directory at `at` that takes a new name; with `deep`, one that can be made there
  const room = (at, deep) => {
    for (let d = at; ; d = dirname(d)) {
      tick();
      if (dir(d) === 2) return made.has(d) || d.includes('\u0004') || (d === at && deep) || may(d, constants.W_OK);
      if (!deep || there(d) || file(d) || d === dirname(d)) return false;
    }
  };
  const filed = new Set();                             // where a copy of one file made a file
  const works = (name, args, plain, place) => {
    const has = (flag) => args.some((a) => { tick(); return flag.test(a); });
    if (name === 'rm') return has(/^-\w*f/) && (has(/^-\w*[rR]/) || !plain.some((a) => dir(under(place, a)) || /[*?[]/.test(a)));
    if (name === 'mkdir') return plain.every((a) => { const at = under(place, a); return has(/^-\w*p/) ? room(at, true) : !there(at) && dir(at) === 0 && room(dirname(at), false); });
    const words = name === 'rsync' ? args.filter((a, i) => { tick(); return !a.startsWith('-') && !RSYNC_VALUE.test(args[i - 1] ?? ''); }) : plain;
    const to = words.length > 1 ? under(place, words.at(-1)) : '';
    if (!to || (name === 'rsync' && words.some((a) => /^[^/]*:/.test(a)))) return false;
    const from = words.slice(0, -1).flatMap((a) => (/[*?[]/.test(a) ? (matched(a, [place], tick) ?? [null]).map((f) => f && join(under(place, dirname(a)), f)) : [under(place, a)]));
    const all = name === 'ditto' || has(name === 'cp' ? /^-\w*[aRr]/ : /^-\w*[ar]/);
    if (!from.every((f) => f && there(f) && (dir(f) === 0 || (all && !`${to}${sep}`.startsWith(`${f}${sep}`))))) return false; // a directory is not copied into itself
    if (name === 'ditto') return room(to, true);
    if (dir(to) === 2) return room(to, false);
    if (from.length === 1 && dir(from[0]) === 0) filed.add(to);
    return from.length === 1 && (file(to) ? dir(from[0]) === 0 : room(dirname(to), false));
  };
  const drop = (at, sure) => {
    const wild = at.search(/[*?[]/);
    const top = wild < 0 ? at : dirname(`${at.slice(0, wild)}x`);
    for (const d of made.keys()) { tick(); if (d !== at && !d.startsWith(top === sep ? sep : `${top}${sep}`)) continue; if (sure && wild < 0) { made.delete(d); jobs.delete(d); } else jobs.add(d); }
    gone.set(wild < 0 ? at : join(top, '*'), sure && wild < 0 ? 2 : 1);
    if (!at.startsWith(NEW_DIR) && ['/tmp', '/private/tmp', '/var/tmp', resolve(tmpdir())].includes(wild < 0 ? at : top)) gone.set(NEW_DIR, 1);
  };
  return { dir, works, drop, filed };
}

/** The files a unified diff changes: its `---`/`+++`/rename lines, with and without the first part. */
function patchFiles(text, tick) {
  const out = new Set();
  for (const m of text.matchAll(/^(?:---|\+\+\+|rename (?:from|to)|diff --git \S+) ([^\t\n]+)/gm)) { tick(); if (m[1].length <= MAX_PATH) out.add(m[1]).add(m[1].replace(/^[^/]+\//, '')); }
  return out;
}

/**
 * The words a shell command writes to: `{ path, places, under }`. `places` are the directories it may be
 * relative to: where the command starts, then every `cd` before it. `under` marks a word that also covers
 * what is beneath it (rm, a move's source, git). `made` holds the text of each file the command itself writes from a
 * heredoc, so that a script it makes and then runs is read as inline code is, and the directories it makes.
 * `jobs` are those of these directories that may not be there after all: a background job makes them, or a command that may
 * not run (all of them where the whole text is one, `shaky`). `gone` are the paths it takes away.
 * Each `grep` and `rg` comes out too, as `{ search: { name, args, places, piped } }`.
 */
function* writes(cmd, places, env, ps, tick, depth = 0, made = new Map(), jobs = new Set(), shaky = false, gone = new Map()) {
  const { text, bodies, live } = ps ? psBodies(cmd, tick) : heredocs(cmd, tick);
  const bodyOf = (w) => { const m = /^\u0002(\d+)\u0002$/.exec(w); return m ? bodies[Number(m[1])] : undefined; };
  const tokens = (ps ? lexPowerShell : lexBash)(text.replace(/\$"/g, '"').replace(PWD_CALL, '${PWD}').replace(ps ? /(?!)/ : NEW_CALL, () => `${NEW_DIR}${serial += 1}`).replace(ps ? /(?!)/ : NEW_FROM, (_, at) => `${at}\u0004${serial += 1}`), tick, ALL);
  if (depth < 4) for (const b of live) for (const inner of bodiesIn(b, tick, true)) yield* writes(inner, places, env, ps, tick, depth + 1, made, jobs, true, gone);
  const outer = env.get(UNREAD);
  const here0 = unread(tokens, ps, tick);
  env.set(UNREAD, { any: here0.any || !!outer?.any, vars: here0.vars || !!outer?.vars, names: new Set([...here0.names, ...(outer?.names ?? [])]), takers: new Set([...here0.takers, ...(outer?.takers ?? [])]) });
  tokens.push({ mark: SEP });
  let blind = false;                                   // a redirection goes to a place that is not known here
  let seg = [];
  let redirect = false;
  let into = [];
  let input = false;
  let source = [];
  let held = [];                                       // a `$(…)` or `<(…)` a redirection names: its commands run too
  let first = true;
  const outside = [];                                  // where the shell stood before each `(` that is open
  let back = null;                                     // the one to go back to, once the command before the `)` is read
  let [begin, start] = [null, true];                   // where the shell stood before this `&&` chain: an `&` after it runs the whole chain in a shell of its own
  let array = null;                                    // the name whose `=(…)` is being read
  let pipe = false;                                    // the command before hands over what it prints
  let either = false;                                  // after `&&` or `||`: this command may not run
  let after = null;                                    // PowerShell: a writer waiting for the parenthesis after it
  const been = [...places];                            // every place so far, for `cd -`
  let nest = 0;                                        // open `if`, `for`, `{` …: what stands in one may not run
  let leave = null;                                    // the places a `cd … &&` left: where the shell stands once that chain is over, if it failed
  let other = false;                                   // after `||`: this command runs in place of the one before
  let sound = true;                                    // nothing before this one in its `&&` chain is likely to fail
  const blocks = ps ? null : blockSteps(tokens, tick);
  const murky = !ps && text.includes('$(') && /(?:^|[\n;&|({!]|\b(?:do|then|else|if|elif|while|until|time))[ \t]*case\s/.test(text); // the `)` of a pattern ends a `$(` for the reader: which `cd` stands where is not known
  let closed = false;                                  // the `(…)` before this command is over
  let opened = false;                                  // this command stands before a `(`, and what follows it in there
  let cases = 0;                                       // open `case`s: a `)` in one ends a pattern
  let linked = false;                                  // the command makes a link: a path that is not there yet may lead back
  let risky = shaky;                                   // this command may not run
  const disk = disks(made, jobs, gone, tick);
  const near = isRemote(places[0]) ? (w) => w : localWord; // a project on a share is named by its share
  for (const t of tokens) {
    tick();
    if (leave?.over) { places = [...new Set([...places, ...leave.places])].slice(0, MAX_PLACES); env.set('PWD', [...places]); leave = null; }
    if (back) { places = back.places; first = back.first; for (const [k, v] of [['PWD', back.pwd], ['OLDPWD', back.old]]) if (v) env.set(k, v); else env.delete(k); if (back.chain) [begin, start, nest, cases, shaky] = back.chain; leave = back.leave; leaveShell(env, back.sets, tick); if (back.job) for (const d of [...made.keys()].slice(back.size)) if (made.get(d) === undefined) jobs.add(d); back = null; }
    const here = () => ({ places, first, pwd: env.get('PWD'), old: env.get('OLDPWD'), leave, size: made.size, sets: setsOf(env).length });
    if (t.mark && t.mark !== REDIRECT && t.mark !== INPUT) {
      if (start) begin = here();
      start = false;
      for (const w of ps ? [] : seg) { tick(); const step = blocks.get(w) ?? 0; nest += step; if (/^(?:case|esac)$/.test(w.word)) cases += step; }
      if (!ps && t.mark === OPEN) { outside.push({ ...here(), chain: [begin, start, nest, cases, shaky] }); leave = null; start = true; opened = true; } else if (t.mark === CLOSE && (ps || cases <= 0)) back = outside.pop() ?? null; // the `)` of a pattern in a `case` closes nothing
      else if (t.mark === SEP) { if (t.back) back = nest > 0 ? { ...begin, places: [...new Set([...begin.places, ...places])], pwd: [...new Set([...(begin.pwd ?? []), ...(env.get('PWD') ?? [])])], leave, job: true } : { ...begin, job: true }; start = nest <= 0 && !t.either && !t.pipe; }
    }
    if (t.mark === REDIRECT) { redirect = true; input = false; continue; } // `<>` opens for both
    if (t.mark === INPUT) { input = true; redirect = false; continue; }
    if (!t.mark) {
      if ((input || redirect) && t.subst) held.push(t);
      if (input) { input = false; if (!t.subst) source.push(...values(t.word, env, tick).map(near)); } else if (redirect) { redirect = false; const vals = t.subst ? [] : values(t.word, env, tick).map(near); blind ||= !vals.length; for (const v of vals) { into.push(v); yield { path: v, places }; } } else seg.push(t);
      continue;
    }
    redirect = false;
    input = false;
    const words = seg;
    const files = into;
    const run = held.length ? [...words, ...held] : words;
    held = [];
    const read = source;                                // what `<` gives it to read
    seg = [];
    into = [];
    source = [];
    let maybe = either;
    const instead = other;
    risky = shaky || murky || nest > 0 || instead || maybe;
    if (!maybe) sound = true;
    if (closed || words.some((w) => /^(?:!|\}|fi|done|esac)$/.test(w.word) || (w.subst && /^\w+=/.test(w.word)))) sound = false; // what stands in a block or a `$(…)` may fail
    closed = t.mark === CLOSE;
    if (opened) { shaky = shaky || nest > 0 || maybe; nest = 0; cases = 0; opened = false; }
    either = !!t.either;
    other = either && !t.and;
    if (leave && !t.and && !t.pipe && t.mark !== OPEN) leave.over = true;
    const piped = pipe || read.length > 0 || run !== words;
    pipe = !!t.pipe;
    // $(…) and `…` bodies run too
    if (!ps && depth < 4) for (const w of run) if (w.subst) for (const inner of bodiesIn(w.word, tick, true)) { const [pwd, old, sets] = [env.get('PWD'), env.get('OLDPWD'), setsOf(env).length]; yield* writes(inner, places, env, ps, tick, depth + 1, made, jobs, risky, gone); leaveShell(env, sets, tick); env.set('PWD', pwd); if (old) env.set('OLDPWD', old); else env.delete('OLDPWD'); }
    if (array) { env.set(array, [...env.get(array), ...words.flatMap((w) => expand(w, env, tick))].slice(0, MAX_VALUES)); if (t.mark === CLOSE) array = null; continue; }
    let k = 0;
    let shell = true;                                  // no `env`, `nice`, `sudo` before the command: a `cd` is the shell's own
    const now = [];                                    // `T=x` before a command, which holds for that command alone
    for (; k < words.length; k++) {
      tick();
      const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(words[k].word);
      if (words[k].word === 'function') { k += 1; continue; }                                                // and its name
      if (!a) { if (!PREFIX.has(cmdName(words[k].word))) break; maybe ||= /^(?:then|do|else)$/.test(words[k].word); shell &&= SHELL_WORD.has(words[k].word); k = wrapperEnd(words, k, tick); continue; }
      if (t.mark === OPEN && k === words.length - 1 && !a[2] && !ps) { array = a[1]; assign(env, array, [], true); break; }
      const vals = words[k].subst ? [] : values(a[2], env, tick);
      now.push([a[1], env.get(a[1])]);
      if (!ps && a[2].includes('\u0004') && !(vals.length && vals.every((v) => places.every((p) => { tick(); return disk.dir(under(p, v)) === 2; })))) { sound = false; vals.push(''); } // `mktemp -d` has no place for it: the name stays empty
      assign(env, a[1], followed(a[2], env, ps, tick) || !vals.length ? vals : [...vals, LOST], !maybe && !risky && !piped && !pipe);
    }
    if (array) continue;
    const w0 = words[k];
    if (!w0) { blind = false; continue; }
    for (const [n, old] of ps ? [] : now) { const v = env.get(n); assign(env, n, old ?? [''], true); assign(env, n, v, false); }
    if (w0.word === 'for' && words[k + 2]?.word === 'in') {
      assign(env, words[k + 1].word, words.slice(k + 3).flatMap((w) => expand(w, env, tick).flatMap((v) => (w.word.includes('$') ? v.split(/\s+/) : [v]))), !(shaky || murky || nest > 1 || instead || maybe) && words.length > k + 3 && !piped && !pipe); // a shell may split what a variable holds
      continue;
    }
    const own = [];                                    // for each argument, the word it is a value of
    const args = words.slice(k + 1).flatMap((w, i) => expand(w, env, tick).map((v) => { own.push(k + 1 + i); return near(v); }));
    const after1 = (i) => args.filter((_, j) => { tick(); return own[j] === own[i] + 1; });                  // every value of the word after an option
    const last = (i) => (i < 0 ? [] : words[own[i]].word.includes('$') ? values(words[own[i]].word, env, tick).map((v) => near(v.length > MAX_PATH ? v : braces(v, tick).at(-1))) : [args[i]]); // what the last word may be: each of its values, of its braces the last
    const name = ps ? cmdName(w0.word).toLowerCase() : cmdName(values(w0.word, env, tick)[0] ?? '');
    const at = (test) => args.findIndex((a) => { tick(); return test(a); });  // the first argument that passes, or -1
    const plain = args.filter((a) => { tick(); return !a.startsWith('-') && bodyOf(a) === undefined; });
    // A set-up that can work is taken to work: `rm -rf x && mkdir -p x && cp -R . x && cd x`. After any other command a `cd` may
    // not run (a clone that is there already, an archive that is not), and the shell goes on where it was.
    const works = name === 'cd' || name === 'set' || name === 'export' || (SETS_UP.has(name) && plain.length > 0 && plain.every((a) => a.length <= MAX_PATH) && places.every((p) => { tick(); return disk.works(name, args, plain, p); }));
    const told = !blind && files.every((f) => f === '/dev/null'); // no redirection of its own can fail
    blind = false;
    if (instead || !works || !told) sound = false;
    const doubt = shaky || murky || nest > 0 || !sound;  // the directory this one makes may not be there
    const body = bodyOf(args[at((a) => bodyOf(a) !== undefined)] ?? '');
    if (body !== undefined && name === 'cat') for (const f of files) if (f.length <= MAX_PATH) for (const p of places) { tick(); made.set(resolve(p, f), body); }
    const script = () => places.map((p) => made.get(resolve(p, plain[0] ?? read[0] ?? ''))).find((x) => x !== undefined);
    if (!ps && name === 'popd') { places = [...new Set([...places, ...been, ...(env.get(HOME_OF) ?? [])])].slice(0, MAX_PLACES); env.set('PWD', [...places]); sound = false; continue; } // back to one of the places before
    if (name === 'cd' && !shell) { sound = false; continue; } // `env cd x` moves a program, not the shell
    if (name === 'cd' || name === 'pushd') {
      const back = args[0] === '-';
      const to = plain[0] ?? (words.length === k + 1 && name === 'cd' ? '~' : undefined);
      const said = words.slice(k + 1);
      const lost = !back && (to === undefined || (name === 'pushd' && /^[+-]/.test(to)) || env.get(UNREAD).any || (/^~/.test(to) && env.has('HOME')) || (process.env.CDPATH && !ps && !/^[./~]/.test(to))
        || said.some((w) => !followed(w.word, env, ps, tick)) || plain.some((a) => /[$`]|^~[^/]/.test(a) || (/\s/.test(a) && said.some((w) => !w.quoted && w.word.includes('$'))))
        || (!ps && args.some((a) => a.startsWith('-') && !/^-(?:[LP]+|-)$/.test(a)))); // where it leads is not known here
      const all = (plain.length > 1 || (lost && to) ? plain : back || !to ? [] : [to]).filter((a) => a.length <= MAX_PATH).flatMap((a) => places.map((p) => under(p, a)));
      const is = new Map((back ? been : all).map((p) => [p, disk.dir(p)]));
      const next = (back ? been : all).filter((p) => is.get(p) > 0);
      const firm = next.length > 0 && [...is.values()].every((x) => x === 2);
      const dirs = said.filter((w) => !w.word.startsWith('-'));
      const either1 = !ps && dirs.length === 1 && !/[*?[]|(?<!\$)\{/.test(dirs[0].word); // several values of one word: it goes to one of them
      const sure = (name === 'cd' || !ps) && t.mark === SEP && !back && !lost && (plain.length <= 1 || either1) && !piped && !t.pipe && !t.back && told; // the commands after it stand there
      const runs = ps ? first : nest <= 0 && !instead && !murky && (!maybe || sound);                                               // nothing before it can keep it from running
      const were = places;
      if (!ps && (!sure || !firm)) sound = false;
      if (sure && runs && next.length) places = [...new Set([...next, ...places.filter((p) => (plain.length ? plain : [to]).some((a) => { tick(); return is.get(under(p, a)) !== 2; }))])]; // where it may not be there, the shell may stay
      else if (sure && !ps && t.and && !instead && !murky && !linked && all.length) { leave = { places: [...new Set([...(leave?.places ?? []), ...places])] }; places = next.length ? next : all; } // the rest of the chain runs there or not at all
      else places = [...new Set([...places, ...next, ...(sure && !linked ? all : [])])].slice(0, MAX_PLACES);
      if (lost) places = [...new Set([...places, ...been, ...(env.get(HOME_OF) ?? []).filter((r) => been.some((p) => p === r || p.startsWith(r + sep)))])].slice(0, MAX_PLACES); // anywhere it was, or the project's own directory
      been.push(...were.slice(0, MAX_PLACES - been.length));
      env.set('PWD', [...places]);
      const old = sure && runs && firm ? [] : env.get('OLDPWD'); // a `cd` that fails leaves it
      if (old) env.set('OLDPWD', [...new Set([...old, ...were])]);
      first = false;
      continue;
    }
    if (name === 'mkdir') {
      for (const a of new Set(plain)) if (a.length <= MAX_PATH) for (const p of places) { tick(); for (let d = under(p, a); disk.dir(d) < 2 && d !== dirname(d); d = dirname(d)) { tick(); if (doubt && made.has(d)) break; made.set(d, undefined); if (doubt) jobs.add(d); else jobs.delete(d); } }
      continue;
    }
    if (!ps && /^(?:rm|rmdir|mv)$/.test(name)) for (const a of name === 'mv' ? plain.slice(0, -1) : plain) if (a.length <= MAX_PATH) for (const p of places) disk.drop(under(p, a), name === 'rm' && works && !doubt);
    if (!ps && (TAKES.test(name) || (name === 'git' && args.includes('clean')))) for (const a of plain) if (a.length <= MAX_PATH) for (const p of places) disk.drop(under(p, a), false);
    if (!ps && /^(?:rm|find|mv|rmdir)$/.test(name)) for (const w of words.slice(k + 1)) if (/^\$\{?(?:HOME|TMPDIR)\b/.test(w.word) && !values(w.word, env, tick).length) disk.drop(w.word.replace(/^\$\{?(HOME|TMPDIR)\}?/, (_, n) => (n === 'HOME' ? homedir() : resolve(tmpdir()))), false);
    if (!ps && (name === 'xargs' || env.get(UNREAD).takers.has(name) || (/^(?:rm|find|git)$/.test(name) && words.slice(k + 1).some((w) => w.subst || !followed(w.word, env, ps, tick))))) disk.drop('/*', false); // what it takes away is not known here
    if (!(name === 'rm' && !ps) && name !== 'set') first = false;
    // what this one command writes
    const from0 = () => [...new Set([...places, ...been])]; // a .NET call reads a path from where the process began, whatever `cd` said
    if (after) { for (const v of [...(/::Copy$/i.test(after) ? [] : values(w0.word, env, tick)), ...args]) yield { path: v, places: from0(), under: true }; after = false; continue; }
    if (ps) {
      after = [w0.word, ...args].find((a) => { tick(); return PS_CALL.test(a); }) ?? null;      // Copy only reads its first
      const of = (flag) => { const i = at((a) => flag.test(a)); return i < 0 ? [] : after1(i); };
      const paths = args.filter((a, i) => { tick(); return !a.startsWith('-') && bodyOf(a) === undefined && !PS_VALUE.test(args[i - 1] ?? ''); });
      if (PS_ALL.has(name)) for (const a of paths) yield { path: a, places, under: true };
      if (PS_NEW.has(name)) { const child = of(/^-name$/i); for (const a of paths.length ? paths : ['.']) for (const c of child.length ? child : ['']) yield { path: c ? `${a}/${c}` : a, places }; } // a directory that is there stays as it is
      if (PS_DEST.has(name)) {
        const said = of(/^-dest(?:ination)?$/i);
        const dests = said.length ? said : paths.length > 1 ? last(args.lastIndexOf(paths.at(-1))) : [];
        const from = paths.filter((a) => { tick(); return !dests.includes(a); });
        if (PS_MOVE.has(name)) for (const s of from) yield { path: s, places, under: true };
        for (const dest of dests) if (dest) yield* landing(dest, from, places, tick);
      }
    } else {
      if (IN_PLACE[name] && at((a) => IN_PLACE[name].test(a)) >= 0) for (const a of plain) yield { path: a, places };
      if (/^g?awk$/.test(name) && args.includes('inplace')) for (const a of plain) yield { path: a, places };
      if (ALL_ARGS.has(name)) for (const a of plain) yield { path: a, places, under: name === 'rm' };
      if (DEST.has(name)) {
        const t1 = at((a) => a === '-t' || a === '--target-directory');
        const long = args[at((a) => a.startsWith('--target-directory='))];
        const dests = t1 >= 0 ? after1(t1) : long ? last(args.indexOf(long)).map((a) => a.slice(19)) : plain.length > 1 ? last(args.lastIndexOf(plain.at(-1))) : [];
        const from = plain.filter((a) => { tick(); return !dests.includes(a); });
        if (name === 'mv') for (const s of from) yield { path: s, places, under: true };
        for (const dest of dests) if (dest) yield* landing(dest, from, places, tick);
        if (name === 'ln') linked = true;
        for (const dest of dests) if (dest && dest.length <= MAX_PATH && /^(?:cp|rsync|ditto)$/.test(name)) for (const p of places) { const d = under(p, dest); if (!made.has(d)) { made.set(d, disk.filed.has(d) ? '' : undefined); if (doubt) jobs.add(d); } else if (!doubt) jobs.delete(d); } // it is there now
      }
      if (name === 'dd') for (const a of args) if (a.startsWith('of=')) yield { path: a.slice(3), places };
    }
    if (SEARCH_NAME.test(name)) yield { search: { name: name.toLowerCase(), args: words.slice(k + 1).flatMap((w) => searchWords(w, env, ps, tick)).map(near), places, piped } };
    if (name === 'xargs') {                              // the words it adds are not known here
      const g = wrapperEnd(words, k, tick) + 1;
      const run = cmdName(words[g]?.word ?? '').toLowerCase();
      if (SEARCH_NAME.test(run)) yield { search: { name: run, args: [...words.slice(g + 1).flatMap((w) => searchWords(w, env, ps, tick)).map(near), UNKNOWN], places } };
    }
    if (name === 'git') yield* gitWrites(args, own, body, places, bodyOf, tick, read);
    if (name === 'patch' && at((a) => /^(?:--dry-run|--check|-C)$/.test(a)) < 0) { for (const a of plain) yield { path: a, places }; for (const f of patchFiles(body ?? textOf([...plain, ...read], places, tick), tick)) yield { path: f, places }; }
    if (name === 'eval' && !ps && depth < 4) yield* writes(args.join(' '), places, env, false, tick, depth + 1, made, jobs, risky, gone);
    if (SHELLS.has(name) && depth < 4) {
      const c = at((a) => /^-[a-z]*c$/.test(a));
      const inner = c >= 0 ? bodyOf(args[c + 1] ?? '') ?? args[c + 1] : body ?? script();
      if (inner) yield* writes(inner, places, new Map([...env, [SETS, []]]), false, tick, depth + 1, made, jobs, risky, gone);
    }
    const flag = CODE[langOf(name)];
    if (flag) {
      const c = at((a) => flag.test(a));
      const given = c >= 0 ? codeText(words, k + 1, flag, env, tick) : null;
      const code = given === null ? body ?? script() : bodyOf(given) ?? given;
      if (code) for (const p of codeWrites(code, args.slice(c + 1).filter((a) => a !== code && bodyOf(a) === undefined), tick)) yield { path: p, places };
    }
  }
}

/** The inline code after its flag, with the shell variables known here put in and the others left alone. */
function codeText(words, from, flag, env, tick) {
  const at = words.findIndex((w, i) => { tick(); return i >= from && flag.test(w.word); });
  const w = words[at + 1]?.word ?? '';
  return w.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (m, a, b) => { tick(); return env.get(a ?? b)?.[0] ?? m; }).replace(/\u0001/g, '$');
}

/** The text of the patch files a command names, each read once, up to MAX_PATCH characters in all. */
function textOf(files, places, tick) {
  let out = '';
  const seen = new Set();
  for (const f of files) {
    tick();
    if (f.length > MAX_PATH) continue;
    for (const p of places) {
      tick();
      const abs = resolve(p, f);
      if (seen.has(abs) || out.length > MAX_PATCH) continue;
      seen.add(abs);
      try { out += readText(abs, MAX_PATCH) + '\n'; } catch { /* not a file here */ }
    }
  }
  return out;
}

/** What a copy or a move writes at its end: `dest`, or each source's name in it when it is a directory. What else is in there stays. */
function* landing(dest, from, places, tick) {
  yield { path: dest, places };
  for (const s of from) for (const n of matched(s, places, tick) ?? [basename(s)]) yield { path: `${dest}/${n}`, places };
}

/** The names a pattern in a word's last part stands for now, or null when it has none, matches nothing, or the command has had its MAX_LISTED names: the pattern itself is then judged. */
function matched(word, places, tick) {
  const last = basename(word);
  if (!/[*?[]/.test(last) || /[*?[]/.test(dirname(word)) || word.length > MAX_PATH) return null;
  const out = [];
  for (const p of places) {
    let dir;
    try { dir = opendirSync(resolve(p, dirname(word))); } catch { continue; }
    try { for (let e; (e = dir.readSync());) { tick(); if ((tick.listed += 1) > MAX_LISTED) return null; if (partMatches(last, e.name, tick)) out.push(e.name); } } finally { dir.closeSync(); }
  }
  return out.length ? out : null;
}

function* gitWrites(args, own, body, places, bodyOf, tick, read) {
  let i = 0;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    tick();
    if (args[i] === '-C' && i + 1 < args.length) { const from = places; places = []; for (const w = own[i + 1]; own[i + 1] === w && i + 1 < args.length; i += 1) { tick(); if (args[i + 1].length <= MAX_PATH) places.push(...from.map((p) => resolve(p, args[i + 1])).filter((p) => p.length <= MAX_PATH)); } places = [...new Set(places)].slice(0, MAX_PLACES); } else if (args[i] === '-c') i += 1;
  }
  const [verb, ...rest] = args.slice(i);
  const plain = rest.filter((a) => { tick(); return !a.startsWith('-') && bodyOf(a) === undefined; });
  if (verb === 'apply' || verb === 'am') { if (!rest.some((a) => /^--(check|stat|numstat|cached)$/.test(a))) for (const f of patchFiles(body ?? textOf([...plain, ...read], places, tick), tick)) yield { path: f, places }; return; }
  if (verb === 'rm' && rest.includes('--cached')) return;
  if (verb === 'restore' && (rest.includes('--staged') || rest.includes('-S')) && !(rest.includes('--worktree') || rest.includes('-W'))) return;
  if (verb === 'checkout' && rest.some((a) => /^(?:-b|-B|--orphan)$/.test(a))) return;                      // a new branch, whatever its name
  if (verb === 'mv' && plain.length > 1) {
    const to = own[args.lastIndexOf(plain.at(-1))];
    for (const s of plain.slice(0, -1)) yield { path: s, places, under: true };
    for (const dest of plain.filter((a) => { tick(); return own[args.lastIndexOf(a)] === to; })) yield* landing(dest, plain.filter((a) => a !== dest), places, tick);
    return;
  }
  if (['checkout', 'restore', 'rm'].includes(verb)) for (const a of plain) yield { path: a, places, under: true };
}


/**
 * The first locked file (root-relative) a Bash, Monitor or PowerShell command writes by a form listed above, or null.
 * Two clocks: `ms` is read between steps, `hard` stops the reader wherever it is. Past either, or on text over the limit, the answer is null: a hook that outlasts its timeout refuses nothing.
 */
export function shellWrites(cmd, { cwd, root, locked, ps = false, ms = MAX_MS, hard = ms }) {
  const end = performance.now() + ms;
  let kept = 0;
  const tick = (chars = 0) => { kept += chars; if (kept > MAX_KEPT || performance.now() > end) throw OVER; };
  tick.listed = 0;                                     // directory entries read so far
  const text = String(cmd ?? '');
  if (!locked.length || text.length > MAX_TEXT) return null;
  let top;
  const relOf = (abs) => fold(relative(top, abs).split(sep).join('/'));
  const near = isRemote(root) ? (w) => w : localWord;
  const targets = [];
  const wild = /[*?[]/;
  const hit = (w) => {
    tick();
    const p = near(w.path.replace(/^~(?=\/|$)/, homedir()).replace(/^(?:file:\/\/|FileSystem::)/, ''));
    if (!p || p.length > MAX_PATH) return null;
    for (const place of w.places) {
      tick();
      if (wild.test(p)) {
        const parts = relOf(resolve(realAsFar(place, tick), p)).split('/');
        const m = targets.find(({ key }) => { tick(); const n = key.split('/'); return (w.under ? n.length >= parts.length : n.length === parts.length) && parts.every((x, k) => partMatches(x, n[k], tick)); });
        if (m) return m.rel;
        continue;
      }
      const rel = relOf(realAsFar(resolve(place, p), tick));
      const m = targets.find(({ key }) => { tick(); return rel === key || (w.under && (rel === '' || key.startsWith(`${rel}/`))); });
      if (m) return m.rel;
    }
    return null;
  };
  const read = () => {
    top = realAsFar(resolve(root), tick);
    for (const rel of locked) { tick(); targets.push({ rel, key: fold(rel) }); }
    // `.loop`, or one of these two in it, may be a link; evidence is already named by its real path
    for (const rel of LINKABLE) if (locked.includes(rel)) { const key = relOf(realAsFar(join(top, rel), tick)); if (key !== fold(rel)) targets.push({ rel, key }); }
    for (const w of writes(text, [resolve(cwd)], new Map([['PWD', [resolve(cwd)]], [HOME_OF, [resolve(root)]]]), ps, tick)) {
      const m = w.search ? null : hit(w);
      if (m) return m;
    }
    return null;
  };
  try { return within(hard, read); } catch (e) { if (e === OVER) return null; throw e; }
}

/** The `grep` and `rg` calls of a Bash or PowerShell command, each with its arguments and the directories it may run in. Bounded like `shellWrites`; past a bound, those found so far. */
export function shellSearches(cmd, { cwd, ps = false, ms = MAX_MS, hard = ms }) {
  const end = performance.now() + ms;
  let kept = 0;
  const tick = (chars = 0) => { kept += chars; if (kept > MAX_KEPT || performance.now() > end) throw OVER; };
  tick.listed = 0;
  const text = String(cmd ?? '');
  const out = [];
  if (!/grep|\brg\b/i.test(text) || text.length > MAX_TEXT) return out;
  try { within(hard, () => { for (const w of writes(text, [resolve(cwd)], new Map([['PWD', [resolve(cwd)]]]), ps, tick)) if (w.search) out.push(w.search); }); } catch (e) { if (e !== OVER) throw e; }
  return out;
}

// ---------------------------------------------------------------- command line

function main(argv) {
  const [cmd, ...rest] = argv.slice(2);
  const at = rest.indexOf('--dir');
  const dir = resolve(at >= 0 ? rest[at + 1] ?? '.loop' : '.loop');
  if (cmd !== 'list') { process.stdout.write('usage: node loop-lock.mjs list [--dir .loop]\n'); return cmd === '--help' || cmd === undefined ? 0 : 1; }
  let goal;
  try { goal = readText(join(dir, 'goal.md')); } catch { process.stderr.write(`loop-lock: no goal.md in ${dir}\n`); return 1; }
  const { files, incomplete, editable, unreasoned, unused, absent } = lockSet(goal, dirname(dir));
  // The hook goes by its snapshot, or takes one now. With no hook (Codex), or no run it would act on, by what the goal names.
  let state = null;
  try { state = JSON.parse(readText(join(dir, 'state.json'), MAX_GOAL)); } catch { /* a design with no run yet */ }
  const hooked = state && state.host !== 'codex' && !['done', 'stopped-user'].includes(state.status);
  const locked = hooked ? lockedFiles(dir, state, goal, { keep: false }) : Object.keys(files);
  const { granted = {}, changed = {} } = (hooked && snapshotOf(dir, state.run_id)) || {};
  let held = {};                                       // the snapshot's own files: an Editable line for one of them has its effect
  try { const kept = JSON.parse(readText(join(dir, LOCK_FILE), MAX_GOAL)); if (hooked && kept.run_id === (state.run_id ?? null)) held = kept.files ?? {}; } catch { /* none */ }
  for (const f of locked) if (!Object.hasOwn(granted, f)) process.stdout.write(`locked    ${f}\n`);
  const kept = (before, at) => (typeof before === 'string' ? `its text before: lock.json, ${at}.before` : 'its text before was not kept: compare with version control');
  const atStop = hooked && state.status !== 'running' && isHeld(dir, state) && !goalOpen(limitsOf(dir), state);
  for (const [f, g] of Object.entries(granted)) process.stdout.write(`opened    ${f} — ${f === GOAL && atStop ? 'and shut while the run is stopped (loop-engine skill, Held limits)' : locked.includes(f) ? 'and shut since, by a \`Do not touch:\` line' : 'until the next record'}; the reason accepted: ${g.reason || 'none given'}; ${changed[f] ? 'its text before: see its `changed` line' : kept(g.inexact ? null : g.before, `granted["${f}"]`)}\n`);
  for (const [f, c] of Object.entries(changed)) process.stdout.write(`changed   ${f} — ${c.criteria.join(', ')} to be judged again; ${[c.stopped && 'it was found changed when the stopped run went on, with no accepted reason', c.shut && 'it was open when the run stopped, and shut as it went on: no accepted reason covers more than the one given here', c.dropped && `it lost ${c.dropped.join(', ')}`, (c.reason || !c.stopped) && `the reason accepted${c.stopped ? ' for another change of it' : ''}: ${c.reason || 'none given'}`].filter(Boolean).join('; ')}; ${kept(c.before, `changed["${f}"]`)}\n`);
  for (const f of Object.keys(files)) if (!locked.includes(f) && !Object.hasOwn(granted, f)) process.stdout.write(`open      ${f} — named in Evidence:, but not in this run's snapshot: it was made, or the lock came, after the run began\n`);
  for (const f of [...editable, ...unused.filter((f) => Object.hasOwn(held, f))]) process.stdout.write(`editable  ${f}\n`);
  for (const f of unreasoned) process.stdout.write(`no reason ${f} — an Editable line needs its reason in parentheses; the file stays locked\n`);
  for (const f of unused) if (!Object.hasOwn(held, f)) process.stdout.write(`no effect ${f} — not a file an Evidence: field names; an Editable line takes one exact path, no glob or directory\n`);
  for (const f of absent) process.stdout.write(`absent    ${f} — named in Evidence:, but no such file; one made after the loop starts stays open\n`);
  const keys = criterionBlocks(goal).map((b) => b.key);
  const hidden = hiddenCriteria(dirname(dir));
  for (const f of Object.keys(hiddenNow(dirname(dir)))) {
    const own = hidden.filter((h) => h.file === f && h.id);
    process.stdout.write(`hidden    ${f} — ${own.length ? own.map((h) => `${h.id} (${h.of})`).join(', ') : 'no line "- H1 (C1) — …": the whole file is judged with every criterion'}\n`);
    if (own.length) for (const h of hidden) if (h.file === f && !h.id) process.stdout.write(`no effect ${f}:${h.line} — not a line "- H1 (C1) — …": it has no id, and is judged with every criterion\n`);
    for (const h of hidden) if (h.file === f && words(h.text).length < FEWEST) process.stdout.write(`no effect ${f} — ${nameOf(h)} has fewer than three words that can be read: a record or a payload that repeats it is not refused\n`);
    for (const h of own) if (!keys.includes(h.of)) process.stdout.write(`no effect ${f} — ${h.id} belongs to ${h.of}, which goal.md does not have\n`);
  }
  for (const f of hiddenChanged(hooked && snapshotOf(dir, state.run_id), dirname(dir))) process.stdout.write(`changed   ${f} — hidden criteria, changed since the run began: no pass is recorded\n`);
  for (const r of repeatsHidden(dirname(dir), goal, '', { whole: true })) process.stdout.write(`shown     goal.md:${r.line} — holds the text of hidden ${r.name}\n`);
  for (const n of unreadEvidence(goal)) process.stdout.write(`unread    goal.md:${n} — this Evidence: locks nothing; it is read on a line of its own in a "- [ ]" item under "## Success criteria"\n`);
  // A check named only elsewhere in a criterion is open to the implementer: the designer moves it to Evidence:.
  const known = new Set([...Object.keys(files), ...editable]);
  const seen = new Set();
  const scope = new LockScope(dirname(dir), { excluded: OPEN_TO_CITE });
  scope.end = performance.now() + RESOLVE_MS;
  scope.found = (rel) => { if (!known.has(rel)) seen.add(rel); };
  try { scope.resolveAll(goal); } catch { /* what was found is shown */ }
  for (const f of [...seen].sort()) process.stdout.write(`open      ${f} — cited by a criterion, but not in its Evidence: field\n`);
  if (incomplete) process.stdout.write('incomplete: the Evidence: globs took too long to resolve; name the files\n');
  return 0;
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) process.exitCode = main(process.argv);
