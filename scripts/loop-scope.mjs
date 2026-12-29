#!/usr/bin/env node
/**
 * loop-scope — the files a verifier's verdict rests on, fingerprinted.
 *
 * A `pass` is only as current as the files it was judged on. When a
 * `loop-verifier` stops, the agent-track hook calls `buildScope` here and
 * writes `.loop/scope/<agent_id>.json`; `loop-record.mjs --verifier-agent <id>`
 * copies it into the history entry. The fingerprints are taken at the
 * verifier's stop, by code the implementer does not drive, so neither half can
 * be supplied by hand:
 *
 *   cited — per criterion block of `.loop/goal.md`, every file or directory its
 *           `Done when:` / `Evidence:` / `Sites:` fields cite;
 *   read  — every file or directory the verifier read: its transcript's Read,
 *           Grep and Glob inputs and Bash and PowerShell tokens, unioned with the `## Files
 *           read` block of its own report.
 *
 * Fingerprint: a regular file → sha256 of its bytes; a directory → sha256 of
 * the sorted `<relative path>\0<sha256>\n` lines of the regular files beneath it
 * (symlinks not followed). Paths are relative to the project root. Nothing under
 * `.loop/`, `.git/` or `node_modules/` (root-relative) is recorded, and never the
 * root itself. A token that cannot be recorded goes to `skipped` with its reason
 * — never silently dropped, because a stale-verdict check reads an unrecorded
 * file as "not covered", not as "unchanged". No rule here looks at a file
 * extension: what a criterion cites decides its scope (D-vi-006).
 */

import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { runInNewContext } from 'node:vm';

export const SCOPE_DIR = 'scope';
export const SCOPE_MARKER = 'scope_record';
/** A run on Codex outside Claude Code, where the plugin has no hook: nothing that rests on one is asked of it. */
export const onCodexAlone = (state, env = process.env) => state?.host === 'codex' && env.CLAUDECODE !== '1' && !env.CLAUDE_PLUGIN_ROOT;
/** Whether each pass of a run has to bring its scope: it says so, or one did already. On Codex no hook writes a scope, so what the state template says asks for nothing there. */
export const isMarked = (state, env = process.env) => (state?.[SCOPE_MARKER] === 'required' && !onCodexAlone(state, env)) || (Array.isArray(state?.history) && state.history.some((h) => h && typeof h === 'object' && h.scope));
export const MAX_FILES = 5000;
export const MAX_BYTES = 50 * 1024 * 1024;
export const BUDGET_MS = 20_000;
const EXCLUDED_TOP = new Set(['.loop', '.git', 'node_modules']);
export const ID_PATTERN = /^[A-Z]{1,4}-?\d+$/;

/** `<loopDir>/scope/<agentId>.json` — the one place a verifier's scope is written. */
export function scopeFile(loopDir, agentId) {
  return join(loopDir, SCOPE_DIR, `${agentId}.json`);
}

/** `loop-verifier`, `loop-engineering:loop-verifier`. */
export function isVerifier(type) {
  return typeof type === 'string' && /(^|:)loop-verifier$/.test(type);
}

// ---------------------------------------------------------------- goal.md

/** `s` without the characters of `set` at its end, and at its start too with `both`. By index: `/[…]+$/` costs the square of a long run. */
function trimSet(s, set, both = true) {
  let from = 0;
  let to = s.length;
  while (both && from < to && set.includes(s[from])) from += 1;
  while (to > from && set.includes(s[to - 1])) to -= 1;
  return s.slice(from, to);
}

/**
 * The criterion blocks of a goal: every `- [ ]` / `- [x]` item at column 0
 * directly under `## Success criteria`, up to the next `## ` heading. Nested
 * checkbox lines belong to the block above them. `key` is the first token after
 * the checkbox when it is id-shaped (`C3`, `AC1`, `D-12`, trailing `—`, `:` or
 * `.` dropped), else `#<n>` (1-based position). The recorder resolves `#<n>`
 * through this same function, so both count blocks the same way.
 */
export function criterionBlocks(goalText) {
  const lines = String(goalText ?? '').split('\n');
  const blocks = [];
  let inSection = false;
  for (const line of lines) {
    if (/^##\s/.test(line)) {
      inSection = /^##\s+Success criteria\b/i.test(line);
      continue;
    }
    if (!inSection) continue;
    const box = /^-\s*\[[ xX]\]/.exec(line);
    if (box) {
      const header = line.slice(box[0].length).trimStart(); // by index: `\s*(.*)$` tries every split of a run of blanks
      const n = blocks.length + 1;
      const first = trimSet(header.trim().split(/\s+/)[0] ?? '', '—:.', false);
      const key = ID_PATTERN.test(first) ? first : `#${n}`;
      blocks.push({ n, key, header, lines: [line] });
    } else if (blocks.length) {
      blocks[blocks.length - 1].lines.push(line);
    }
  }
  return blocks.map((b) => ({ ...b, text: b.lines.join('\n') }));
}

const FIELD = /^\s*(Done when|Evidence|Sites|Must not)\s*:/i;
const CITING = new Set(['done when', 'evidence', 'sites']);

/** The text of a block's `Done when:`, `Evidence:` and `Sites:` fields, or of the `fields` named (each runs to the next field line). */
export function citingText(block, fields = CITING) {
  const out = [];
  let current = null;
  for (const line of block.lines.slice(1)) {
    const f = FIELD.exec(line);
    if (f) current = f[1].toLowerCase();
    if (current && fields.has(current)) out.push(line);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- fingerprints

const MAX_READ = 2 ** 31 - 1;

/**
 * A regular file's bytes, up to `max`: throws for anything else. Every read a hook reaches goes through here. A device or a
 * FIFO has size 0 and no end, and no deadline stops a read that blocks. Read in pieces, so that `within` can end a long one.
 */
export function readFile(path, max = MAX_READ) {
  if (!statSync(path).isFile()) throw new Error(`not a regular file: ${path}`);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)); // it may have been replaced since
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`not a regular file: ${path}`);
    const parts = [];
    for (let size = 0; ;) {
      const part = Buffer.allocUnsafe(1 << 20);
      const n = readSync(fd, part, 0, part.length, null);
      if (!n) return Buffer.concat(parts, size);
      size += n;
      if (size > max) throw new Error(`too large: ${path}`);
      parts.push(part.subarray(0, n));
    }
  } finally { closeSync(fd); }
}
export const readText = (path, max) => readFile(path, max).toString('utf8');

export function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function realOrNull(p) {
  try { return realpathSync(p); } catch { return null; }
}

function walkFiles(dir, base, acc, limits) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (acc.over) return;
    const abs = join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) walkFiles(abs, base, acc, limits);
    else if (e.isFile()) {
      let size = 0;
      try { size = lstatSync(abs).size; } catch { continue; }
      acc.files.push(abs);
      acc.bytes += size;
      if (acc.files.length > limits.files || acc.bytes > limits.bytes) acc.over = true;
    }
  }
}

/**
 * sha256 of a regular file, or of a directory's tree. Returns `{ sha }`, or
 * `{ skip: 'too large' }` past the file/byte caps.
 */
export function fingerprint(abs, limits = { files: MAX_FILES, bytes: MAX_BYTES }) {
  const st = statSync(abs);
  if (st.isFile()) return { sha: sha256(readFile(abs)) };
  if (!st.isDirectory()) return { skip: 'unresolved' };
  const acc = { files: [], bytes: 0, over: false };
  walkFiles(abs, abs, acc, limits);
  if (acc.over) return { skip: 'too large' };
  const rows = acc.files
    .map((f) => [relative(abs, f).split(sep).join('/'), sha256(readFile(f))])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([p, h]) => `${p}\0${h}\n`)
    .join('');
  return { sha: sha256(rows) };
}

// ---------------------------------------------------------------- tokens → paths

const PATHISH = (t) => t.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(t);
const GLOBBY = (t) => /[*?]/.test(t);

/** Where in a file: `:16`, `:16-28`, `:16:3`, `#L10-L20`. */
export const LINES = /(?::\d+(?:-\d+)?(?::\d+)?|#L\d+(?:-L?\d+)?)$/;

/** Expand a glob (`*`, `?`, `**`) against `base`; absolute paths of every match. */
export function expandGlob(pattern, base, { tick = () => {}, skip = null } = {}) {
  const absPattern = isAbsolute(pattern) ? pattern : join(base, pattern);
  const parts = absPattern.split('/');
  let start = '/';
  let i = 1;
  while (i < parts.length && !GLOBBY(parts[i])) { start = join(start, parts[i]); i += 1; }
  const rest = parts.slice(i);
  const out = [];
  const step = (dir, segs) => {
    tick();
    if (!segs.length) { out.push(dir); return; }
    const [seg, ...more] = segs;
    if (seg === '**') {
      step(dir, more);
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) { tick(); if (e.isDirectory() && !e.isSymbolicLink() && !skip?.has(e.name)) step(join(dir, e.name), segs); }
      return;
    }
    if (!GLOBBY(seg)) {
      const next = join(dir, seg);
      if (existsSync(next)) step(next, more);
      return;
    }
    const units = seg.split('');
    const one = (unit, c) => unit === '?' || unit === c;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      tick();
      if (e.name.startsWith('.') && !seg.startsWith('.')) continue;
      if (!starMatch(units, one, e.name, tick)) continue;
      step(join(dir, e.name), more);
    }
  };
  step(start, rest);
  return [...new Set(out)];
}

/**
 * A scope accumulator: resolves tokens against the root, fingerprints what it
 * may record, and lists everything else in `skipped`.
 */
export class Scope {
  constructor(root, { now = Date.now, budgetMs = BUDGET_MS, limits, excluded = (rel) => EXCLUDED_TOP.has(rel.split('/')[0]) } = {}) {
    this.excluded = excluded;
    this.root = resolve(root);
    this.rootReal = realOrNull(this.root) ?? this.root;
    this.now = now;
    this.started = now();
    this.budgetMs = budgetMs;
    this.limits = limits ?? { files: MAX_FILES, bytes: MAX_BYTES };
    this.hashes = new Map();
    this.skipped = new Map();
  }

  skip(token, reason) {
    const k = `${token}\u0000${reason}`;
    if (!this.skipped.has(k)) this.skipped.set(k, { token, reason });
  }

  /** Classify one absolute path: `{ rel }` to record, or `{ reason }`. */
  classify(abs) {
    const real = realOrNull(abs);
    if (!real) return { reason: 'unresolved' };
    if (real === this.rootReal) return { reason: 'root' };
    const rel = relative(this.rootReal, real);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return { reason: 'outside root' };
    const relPosix = rel.split(sep).join('/');
    if (this.excluded(relPosix)) return { reason: 'excluded' };
    return { rel: relPosix, real };
  }

  /** Record `rel` (fingerprinting it once); returns the rel path or null. */
  record(token, abs) {
    const c = this.classify(abs);
    if (c.reason) { this.skip(token, c.reason); return null; }
    if (this.hashes.has(c.rel)) return c.rel;
    if (this.now() - this.started > this.budgetMs) { this.skip(token, 'budget'); return null; }
    let f;
    try { f = fingerprint(c.real, this.limits); } catch { this.skip(token, 'unresolved'); return null; }
    if (f.skip) { this.skip(token, f.skip); return null; }
    this.hashes.set(c.rel, f.sha);
    return c.rel;
  }

  /**
   * Resolve a token against `base` (an absolute directory). A token that names
   * nothing is listed as `unresolved` when it looks like a path, ignored
   * otherwise. Returns the rel paths recorded.
   */
  token(raw, base) {
    const tok = String(raw).replace(LINES, '');
    if (!tok) return [];
    if (GLOBBY(tok)) {
      let hits;
      try { hits = expandGlob(tok, base, this.walk ?? { tick: () => { if (this.now() - this.started > this.budgetMs) throw this; } }); } catch (e) { if (e !== this) throw e; this.skip(tok, 'budget'); return []; }
      if (!hits.length) { if (PATHISH(tok)) this.skip(tok, 'unresolved'); return []; }
      return hits.map((h) => this.record(tok, h)).filter(Boolean);
    }
    const abs = isAbsolute(tok) ? tok : join(base, tok);
    const lexical = relative(this.rootReal, resolve(abs)).split(sep).join('/');
    if (this.excluded(lexical)) { this.skip(tok, 'excluded'); return []; }
    if (!existsSync(abs)) { if (PATHISH(tok)) this.skip(tok, 'unresolved'); return []; }
    const rel = this.record(tok, abs);
    return rel ? [rel] : [];
  }

  pick(rels) {
    const out = {};
    for (const r of [...new Set(rels)].sort()) if (this.hashes.has(r)) out[r] = this.hashes.get(r);
    return out;
  }

  skippedList() {
    return [...this.skipped.values()].sort((a, b) => (a.token < b.token ? -1 : a.token > b.token ? 1 : a.reason < b.reason ? -1 : 1));
  }
}

/** Does `path` match the glob? Supports **, *, ? on forward-slash paths. */
export function globMatches(glob, path) {
  const parts = [];                                    // a literal, or ONE / SOME (within a segment) / ANY (across segments)
  for (let i = 0; i < glob.length; i++) {
    if (glob[i] === '*' && glob[i + 1] === '*') { i += glob[i + 2] === '/' ? 2 : 1; if (parts.at(-1) !== 'ANY') parts.push('ANY'); } else if (glob[i] === '*') parts.push('SOME'); else if (glob[i] === '?') parts.push('ONE'); else parts.push(glob[i]);
    if (parts.length > 4 * path.length + 64) return false; // more to match than there is path
  }
  // `at[k]`: the parts so far can end at character k. A regex tries every split of a run of stars; this reads each cell once.
  let at = Array.from({ length: path.length + 1 }, (_, k) => k === 0);
  for (const p of parts) {
    const next = new Array(path.length + 1).fill(false);
    for (let k = 0; k <= path.length; k++) {
      if (p === 'ANY' || p === 'SOME') next[k] = at[k] || (k > 0 && next[k - 1] && (p === 'ANY' || path[k - 1] !== '/'));
      else if (k > 0) next[k] = at[k - 1] && (p === 'ONE' ? path[k - 1] !== '/' : path[k - 1] === p);
    }
    at = next;
  }
  return at[path.length];
}

/** (a): `{ <key>: [rel paths] }` for every criterion block of the goal. */
export function citedByCriterion(goalText, scope, fields = CITING) {
  const out = {};
  for (const b of criterionBlocks(goalText)) {
    const text = citingText(b, fields);
    const tokens = new Set();
    for (const m of text.matchAll(/`([^`\n]+)`/g)) tokens.add(m[1].trim());
    for (const t of text.split(/\s+/)) tokens.add(t);
    const rels = [];
    for (let t of tokens) {
      t = trimSet(trimSet(t, '`,;:()').replace(/:\d+$/, ''), ',;:()');
      if (!t) continue;
      rels.push(...scope.token(t, scope.root));
    }
    out[b.key] = rels;
  }
  return out;
}

// ---------------------------------------------------------------- report

/** The `- <path>` lines of the report's `## Files read` section. */
export function filesReadBlock(report) {
  const text = String(report ?? '');
  const m = /^##\s+Files read\s*$/im.exec(text);
  if (!m) return [];
  const after = text.slice(m.index + m[0].length).split('\n');
  const out = [];
  for (const line of after) {
    if (/^#{1,6}\s/.test(line) || /^```/.test(line)) break;
    const p = /^\s*[-*]\s(?!`+$)([^]+)$/.exec(line)?.[1].trim().replace(/^`/, '').replace(/`$/, '').trim();
    if (p !== undefined && !p.includes('`')) out.push(p);
  }
  return out;
}

/** The word after the report's `## Verdict:`. */
export function verdictWord(report) {
  return (/^#{1,3}\s*Verdict:\s*([A-Za-z_]+)/m.exec(String(report ?? '')) ?? [])[1] ?? null;
}

// ---------------------------------------------------------------- transcript

/** Entries of a JSONL transcript; unparseable lines skipped. */
export function readTranscript(path) {
  const raw = readFileSync(path, 'utf8');
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* partial line */ }
  }
  return out;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
  return '';
}

/** The `## Project root` of the verifier's first user message, if any. */
export function payloadRoot(entries) {
  for (const e of entries) {
    if (e?.type !== 'user') continue;
    const text = textOf(e.message?.content);
    if (!text) continue;
    const m = /^##\s+Project root\s*\n+\s*`?([^`\n]+?)`?\s*$/m.exec(text);
    return m ? m[1].trim() : null;
  }
  return null;
}

/** Every tool_use block of the assistant entries, in order, deduplicated by id. */
export function toolUses(entries) {
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    if (e?.type !== 'assistant') continue;
    const content = e.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b?.type !== 'tool_use') continue;
      if (b.id && seen.has(b.id)) continue;
      if (b.id) seen.add(b.id);
      out.push(b);
    }
  }
  return out;
}

// ---------------------------------------------------------------- bash

export const SEP = 'sep';
export const OPEN = 'open';
export const CLOSE = 'close';
/** Given only to a caller that asks for it (`redirects`): the next word is what an output redirection writes. */
export const REDIRECT = 'redirect';
/** The same for what an input redirection reads. */
export const INPUT = 'input';

/** The number of an open file before `<` or `>`: part of the redirection, no word of the command. */
const isFd = (word) => word.length < 6 && /^\d+$/.test(word);

/** `redirects` of a lexer that reads for the hidden criteria (hooks/hidden.mjs). What is new for them stands behind it: the locks and `.loop/scope` answer as they did. */
export const ALL = 'all';

/** The `)` of the `(` at `from`, those in quotes counted: how the locks and `.loop/scope` are read. */
function bareClose(s, from, tick) {
  let depth = 0;
  let k = from;
  for (; k < s.length; k++) { tick(); if (s[k] === '(') depth++; else if (s[k] === ')') { depth--; if (!depth) break; } }
  return k;
}

/** The same, none in quotes counted. `esc` is the shell's escape. */
function closeOf(s, from, tick, esc = '\\') {
  let depth = 0;
  let k = from;
  for (; k < s.length; k++) {
    tick();
    if (s[k] === esc) k += 1;
    else if (s[k] === "'" || s[k] === '"') { const q = s[k]; const escapes = q === '"' || (esc === '\\' && s[k - 1] === '$'); for (k += 1; k < s.length && s[k] !== q; k++) { tick(); if (escapes && s[k] === esc) k += 1; } } else if (s[k] === '(') depth += 1;
    else if (s[k] === ')') { depth -= 1; if (!depth) break; }
  }
  return Math.min(k, s.length);
}

/**
 * Split a Bash command into words and control marks, honouring quotes:
 * separators (newline, `;`, `&&`, `||`, `|`, `&`) and `<`, `>` outside quotes
 * end a word; `(` and `)` outside quotes open and close a subshell; `$(…)` and
 * backticks stay inside their word. Quotes are removed from the word text; a
 * word that held a `$(…)` or backtick is flagged `subst`, one with a brace in
 * quotes or escaped, which the shell leaves alone, `literal`. With `redirects`, a `>`, `>>`
 * or `>|` also leaves a REDIRECT mark, and a `<` an INPUT mark. With `ALL`, a word that held quotes is `quoted`,
 * one whose wildcards all stand in them `still`, a `<(…)` is a word that holds a `$(…)`, and a SEP says what it was. `tick` is the clock of a caller that has one.
 */
export function lexBash(cmd, tick = () => {}, redirects = false) {
  const all = redirects === ALL;
  const s = String(cmd);
  const out = [];
  let word = '';
  let has = false;
  let subst = false;
  let quotedVar = false;
  let quoted = false;
  let literal = false;
  let open = false;                                    // a wildcard outside quotes, which the shell expands
  const push = () => { if (has) { out.push(literal ? { word, subst, literal } : { word, subst }); if (all && quoted) Object.assign(out.at(-1), { quoted }, !open && WILD.test(word) ? { still: true } : {}); } open = false; word = ''; has = false; subst = false; quotedVar = false; quoted = false; literal = false; };
  let i = 0;
  while (i < s.length) {
    tick();
    const c = s[i];
    if (all && c === '$' && s[i + 1] === "'") {                                                       // `$'…'`: a quote may stand escaped in it
      let k = i + 2;
      for (; k < s.length && s[k] !== "'"; k++) { tick(); if (s[k] === '\\') k += 1; }
      const text = s.slice(i + 2, k);
      word += text.replace(/\$/g, '\u0001'); has = true; quoted = true; literal ||= text.includes('{'); i = k + 1;
      continue;
    }
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      const end = j < 0 ? s.length : j;
      word += s.slice(i + 1, end).replace(/\$/g, '\u0001');
      has = true; quoted = true; literal ||= s.slice(i, end).includes('{');
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let buf = '';
      while (j < s.length && s[j] !== '"') {
        tick();
        if (s[j] === '\\' && j + 1 < s.length) { buf += all && s[j + 1] === '$' ? '\u0001' : s[j + 1]; j += 2; continue; }
        if (s[j] === '$' && s[j + 1] === '(') {
          const k = all ? closeOf(s, j + 1, tick) : bareClose(s, j + 1, tick);
          buf += s.slice(j, k + 1); subst = true; j = k + 1; continue;
        }
        if (s[j] === '`') { const k = s.indexOf('`', j + 1); const e = k < 0 ? s.length : k; buf += s.slice(j, e + 1); subst = true; j = e + 1; continue; }
        buf += s[j]; j += 1;
      }
      word += buf; has = true; quoted = true; literal ||= /(?<!\$)\{/.test(buf); i = j + 1;
      continue;
    }
    if (c === '\\' && i + 1 < s.length) {
      if (s[i + 1] === '\n') { i += 2; continue; }
      word += all && s[i + 1] === '$' ? '\u0001' : s[i + 1]; has = true; quoted = true; literal ||= s[i + 1] === '{'; i += 2; continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      const k = all ? closeOf(s, i + 1, tick) : bareClose(s, i + 1, tick);
      word += s.slice(i, k + 1); has = true; subst = true; i = k + 1;
      continue;
    }
    if (c === '`') {
      const k = s.indexOf('`', i + 1);
      const e = k < 0 ? s.length : k;
      word += s.slice(i, e + 1); has = true; subst = true; i = e + 1;
      continue;
    }
    if (c === ' ' || c === '\t') { push(); i += 1; continue; }
    if (all && (((c === '<' || c === '>') && s[i + 1] === '(') || (c === '(' && word === '=' && !quoted))) { // `<(…)`, `>(…)`, zsh's `=(…)`: one word, read as a `$(…)`
      if (c !== '(') push();
      const from = c === '(' ? i : i + 1;
      const k = closeOf(s, from, tick);
      word = `$${s.slice(from, k)})`; has = true; subst = true; i = k + 1;
      continue;
    }
    if (redirects && c === '&' && s[i + 1] === '>') { push(); i += 1; continue; }                               // `&>`
    if (c === '\n' || c === ';' || c === '|' || c === '&') { push(); out.push({ mark: SEP, ...(!all || c === ';' || c === '\n' ? {} : s[i + 1] === c ? { either: true, and: c === '&' } : { [c === '|' ? 'pipe' : 'back']: true }) }); i += (s[i + 1] === c && (c === '|' || c === '&' || c === ';')) || (all && c === '|' && s[i + 1] === '&') ? 2 : 1; continue; } // `|&` is one pipe
    if (c === '<' || c === '>') {
      if (redirects && !quoted && isFd(word)) { word = ''; has = false; }                                    // the 2 of `2>`
      push();
      if (redirects && c === '>' && s[i - 1] !== '>') out.push({ mark: REDIRECT });
      if (redirects && c === '<') out.push({ mark: INPUT });
      i += redirects && c === '>' && /[|&]/.test(s[i + 1] ?? '') ? 2 : 1;
      continue;
    }
    if (c === '(') { push(); out.push({ mark: OPEN }); i += 1; continue; }
    if (c === ')') { push(); out.push({ mark: CLOSE }); i += 1; continue; }
    if (c === '#' && !has) {
      const k = s.indexOf('\n', i);
      i = k < 0 ? s.length : k;
      continue;
    }
    word += c; has = true; open ||= WILD.test(c); i += 1;
  }
  push();
  return out;
}

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const UNRESOLVED = Symbol('unresolved');
/** `$x`, `${x}`, `${x[@]}`, `${x%…}` (read as `$x`) and `${x:-other}`: the name, and what it stands for when it has no value. */
export const VARIABLE = /\$(?:\{([A-Za-z_]\w*|\d)(?:\[[@*]\]|:?[-=]([^{}]*)|[%#/^,:][^{}]*)?\}|([A-Za-z_]\w*))/g;

/**
 * Substitute `$NAME` / `${NAME}` from `env` in one pass. Returns the text, or
 * UNRESOLVED when a variable is unknown or itself unresolved. Single-quoted `$`
 * (marked \u0001 by the lexer) is literal.
 */
function substitute(text, env, cwd, defaults = false) {
  let unresolved = false;
  const out = text.replace(defaults ? VARIABLE : /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (m, a, x, y) => {
    const [b, other] = defaults ? [y, x] : [x];
    const name = a ?? b;
    if (name === 'PWD' && typeof cwd === 'string') return cwd;
    const v = env.get(name) ?? (defaults && other !== undefined ? substitute(other, env, cwd) : undefined);
    if (v === undefined || v === UNRESOLVED) { unresolved = true; return m; }
    return v;
  });
  if (unresolved) return UNRESOLVED;
  return out.replace(/\u0001/g, '$');
}

/**
 * The paths one Bash command reads. `env` carries `NAME=value` assignments
 * across the transcript's commands (one pass, a `$(…)` or backtick value leaves
 * the name unresolved); `cd` sets the base of the following relative tokens,
 * inside a subshell only for that subshell; after a `cd` to an unresolved or
 * outside target, only path-looking tokens are listed, as `unresolved` or
 * `outside root`. `lex` is the shell's lexer.
 */
export function bashPaths(cmd, scope, env, lex = lexBash) {
  const words = lex(cmd, () => {});
  const rels = [];
  const stack = [];
  let cwd = scope.root;               // a string, or { lost: 'unresolved' | 'outside root' }
  let seg = [];
  const flush = () => {
    if (!seg.length) return;
    let k = 0;
    // leading assignments (prefix or bare), and `export NAME=v`
    if (seg[k]?.word === 'export') k += 1;
    while (k < seg.length && ASSIGN.test(seg[k].word)) {
      const [, name, value] = ASSIGN.exec(seg[k].word);
      if (seg[k].subst) env.set(name, UNRESOLVED);
      else {
        const v = substitute(value, env, typeof cwd === 'string' ? cwd : undefined);
        env.set(name, v === UNRESOLVED ? UNRESOLVED : v);
      }
      k += 1;
    }
    const rest = seg.slice(k);
    seg = [];
    if (!rest.length) return;
    if (rest[0].word === 'cd') {
      const target = rest[1];
      if (!target) { cwd = { lost: 'outside root' }; return; }
      const t = target.subst ? UNRESOLVED : substitute(target.word, env, typeof cwd === 'string' ? cwd : undefined);
      if (t === UNRESOLVED) { cwd = { lost: 'unresolved' }; return; }
      const abs = isAbsolute(t) ? t : (typeof cwd === 'string' ? join(cwd, t) : null);
      if (!abs) return;
      const real = realOrNull(abs);
      if (!real) { cwd = { lost: 'unresolved' }; return; }
      const rel = relative(scope.rootReal, real);
      cwd = rel.startsWith('..') || isAbsolute(rel) ? { lost: 'outside root' } : (rel ? join(scope.rootReal, rel) : scope.rootReal);
      return;
    }
    for (const w of rest) {
      if (w.subst) continue;
      const t = substitute(w.word, env, typeof cwd === 'string' ? cwd : undefined);
      if (t === UNRESOLVED) { scope.skip(w.word.replace(/\u0001/g, '$'), 'unresolved'); continue; }
      if (!t || t.startsWith('-')) continue;
      if (typeof cwd !== 'string' && !isAbsolute(t)) {
        if (PATHISH(t)) scope.skip(t, cwd.lost);
        continue;
      }
      rels.push(...scope.token(t, typeof cwd === 'string' ? cwd : scope.root));
    }
  };
  for (const w of words) {
    if (w.mark === SEP) { flush(); continue; }
    if (w.mark === OPEN) { flush(); stack.push(cwd); continue; }
    if (w.mark === CLOSE) { flush(); if (stack.length) cwd = stack.pop(); continue; }
    seg.push(w);
  }
  flush();
  return rels;
}

// ---------------------------------------------------------------- powershell

/** Here-strings replaced by an empty string, or by what `keep` makes of their text: their lines are data, not words of the command. */
export function hereStrings(cmd, tick, keep = () => "''") {
  const lines = String(cmd).split(/\r?\n/);
  const open = { "'": true, '"': true };                // false once no closing line is left for that quote
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    tick();
    const m = /^(.*)@(['"])[ \t]*$/.exec(lines[i]);
    let end = -1;
    if (m && open[m[2]]) {
      for (let j = i + 1; j < lines.length && end < 0; j++) { tick(); if (lines[j].startsWith(`${m[2]}@`)) end = j; }
      open[m[2]] = end > 0;
    }
    if (end < 0) { out.push(lines[i]); continue; }
    lines[end] = `${m[1]}${keep(lines.slice(i + 1, end).join('\n'))}${lines[end].slice(2)}`;
    i = end - 1;                                       // the closing line may open the next one
  }
  return out.join('\n');
}

const PS_CD = new Set(['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location']);
const PS_POP = new Set(['popd', 'pop-location']);
const PS_DEPTH = 8;                                    // every level reads its text again, so nesting is bounded

/**
 * A PowerShell command in `lexBash`'s terms, so that `bashPaths` and the scope guard read it with the rules they have:
 * `\` becomes `/`, a backtick escapes, `,` ends a word, `-Name:value` is its value, `$Name = value` and `$env:Name = value`
 * become `NAME=value`. Braces and parentheses only separate: a `Set-Location` inside them lasts. `Push-Location` and
 * `Pop-Location` are what opens and closes a place to come back to. The commands of a `$(…)` inside double quotes follow
 * their segment, down to `PS_DEPTH`; the word that held it keeps no text, only `subst`. `tick` is the guard's clock; it has no
 * default, so a caller that forgets it fails at once.
 */
export function lexPowerShell(cmd, tick, redirects = false, depth = 0) {
  const all = redirects === ALL;
  const s = hereStrings(cmd, tick);
  const out = [];
  let seg = [];
  let inner = [];
  let word = '';
  let has = false;
  let subst = false;
  let quoted = false;
  const push = () => {
    if (has) {
      const value = quoted ? null : /^-[A-Za-z]\w*:(.+)$/s.exec(word);
      const text = (value ? value[1] : word)
        .replace(/\$(?:\{(?:(env):|(?:global|script|local|private):)?(\w+)\}|(?:(env):|(?:global|script|local|private):)?(\w+))/gi,
          (_, e1, a, e2, b) => `\${${e1 || e2 ? 'ENV_' : ''}${(a ?? b).toUpperCase()}}`);
      seg.push({ word: text, subst, bare: !quoted });
    }
    word = ''; has = false; subst = false; quoted = false;
  };
  const flush = () => {
    push();
    const words = seg;
    seg = [];
    const name = /^\$\{(\w+)\}(?:=(.*))?$/s.exec(words[0]?.word ?? '');
    if (all && name && name[2] === undefined && words[1]?.word.toLowerCase() === 'in') words.splice(0, 2, { word: 'for', subst: false }, { word: name[1], subst: false }, { word: 'in', subst: false }); // `foreach ($x in a, b)`
    else if (name && name[2] !== undefined) words[0].word = `${name[1]}=${name[2]}`;
    else if (all && name && words[1]?.word === '=' && words[2]?.bare && /^[A-Za-z.\/]/.test(words[2].word) && !/^join-path$/i.test(words[2].word)) words.splice(0, 2); // a word without quotes is a command: what it prints is no value known here
    else if (name && words[1]?.word === '=' && words[2]) words.splice(0, 3, { word: `${name[1]}=${words[2].word}`, subst: words[2].subst });
    if (redirects && /^\w+=join-path$/i.test(words[0]?.word ?? '')) {
      const j = joined(words.slice(1));
      if (j) words.splice(0, words.length, { ...j, word: `${words[0].word.slice(0, -9)}${j.word}` });
    }
    const verb = words[0]?.word?.toLowerCase();
    if (PS_POP.has(verb)) out.push({ mark: CLOSE });
    else if (PS_CD.has(verb)) {
      if (verb.startsWith('push')) out.push({ mark: OPEN });
      out.push({ word: 'cd', subst: false }, words.slice(1).find((w) => !w.mark && !/^-[A-Za-z]/.test(w.word)) ?? { word: '~', subst: true });
    } else for (const w of words) { tick(); out.push(w.mark ? w : w.subst ? { word: /^\w+=/.exec(w.word)?.[0] ?? '', subst: true } : w); }
    out.push({ mark: SEP });
    const bodies = inner;
    inner = [];
    if (depth < PS_DEPTH) for (const body of bodies) for (const w of lexPowerShell(body, tick, redirects, depth + 1)) out.push(w);
  };
  /** The path the words after `Join-Path` make, or null when one is no plain word. */
  const joined = (words) => (words.some((w) => w.mark) ? null : { word: words.filter((w) => !w.word.startsWith('-')).map((w) => w.word).join('/'), subst: words.some((w) => w.subst) });
  let joins = redirects && depth < PS_DEPTH;           // off after one that cannot be read, so none is read twice over
  const closing = (from) => (all ? closeOf(s, from + 1, tick, '`') : bareClose(s, from + 1, tick)); // the `)` of the `$(` at `from`
  let i = 0;
  while (i < s.length) {
    tick();
    const c = s[i];
    if (c === "'") {
      for (i += 1; i < s.length; i += 1) {
        tick();
        if (s[i] === "'") { if (s[i + 1] !== "'") break; i += 1; }
        word += s[i] === '$' ? '\u0001' : s[i] === '\\' ? '/' : s[i];
      }
      has = true; quoted = true; i += 1;
    } else if (c === '"') {
      for (i += 1; i < s.length; i += 1) {
        tick();
        if (s[i] === '"') { if (s[i + 1] !== '"') break; word += '"'; i += 1; continue; }
        if (s[i] === '`' && i + 1 < s.length) { i += 1; word += s[i] === '$' ? '\u0001' : s[i]; continue; }
        if (s[i] === '$' && s[i + 1] === '(') { const k = closing(i); inner.push(s.slice(i + 2, k)); subst = true; i = k; continue; }
        word += s[i] === '\\' ? '/' : s[i];
      }
      has = true; quoted = true; i += 1;
    } else if (c === '`') {
      if (s[i + 1] === '\n') { push(); i += 2; continue; }
      if (i + 1 < s.length) { word += s[i + 1] === '$' ? '\u0001' : s[i + 1]; has = true; }
      i += 2;
    } else if (c === '<' && s[i + 1] === '#') {
      const k = s.indexOf('#>', i + 2);
      push(); i = k < 0 ? s.length : k + 2;
    } else if (c === '#' && !has) {
      const k = s.indexOf('\n', i);
      i = k < 0 ? s.length : k;
    } else if (c === '$' && s[i + 1] === '{') {
      const k = s.indexOf('}', i);
      const e = k < 0 ? s.length : k + 1;
      word += s.slice(i, e); has = true; i = e;
    } else if (joins && !has && (c === '(' || c === '$') && /^\$?\(\s{0,20}join-path\s/i.test(s.slice(i, i + 33))) { // a path the outer command is given
      const open = c === '$' ? i + 1 : i;
      const k = closing(open - 1);
      const words = k < s.length ? lexPowerShell(s.slice(open + 1, k), tick, redirects, depth + 1) : [];
      const j = words.length ? joined(words.slice(1, -1)) : null;
      if (j) { seg.push(j); i = k + 1; } else joins = false;
    } else if (all && depth < PS_DEPTH && (c === '(' || (/[$@]/.test(c) && s[i + 1] === '(')) && seg.some((w) => SEARCH_NAME.test(w.word ?? ''))) { // a value given to a search: its command goes on after it
      const from = c === '(' ? i : i + 1;
      const k = closeOf(s, from, tick, '`');
      inner.push(s.slice(from + 1, k)); has = true; subst = true; i = k + 1;
    } else if (c === '$' && s[i + 1] === '(') { flush(); i += 2; }
    else if (/[\n;|&(){}]/.test(c)) { flush(); i += 1; }
    else if (c === '>' && !quoted && (word === '*' || (redirects && isFd(word)))) { word = ''; has = false; } // `*>` is every stream
    else if (/[\s,<>]/.test(c)) { push(); if (redirects && c === '>' && s[i - 1] !== '>') seg.push({ mark: REDIRECT }); i += all && c === '>' && s[i + 1] === '&' ? 2 : 1; }
    else { word += c === '\\' ? '/' : c; has = true; i += 1; }
  }
  flush();
  return out;
}

/** (b) from the transcript: Read / Grep / Glob inputs and shell tokens, in order. */
export function readFromTranscript(entries, scope) {
  const env = new Map();
  const psEnv = new Map();
  const rels = [];
  for (const t of toolUses(entries)) {
    const input = t.input ?? {};
    if (t.name === 'Read' && typeof input.file_path === 'string') rels.push(...scope.token(input.file_path, scope.root));
    else if (t.name === 'Grep' && typeof input.path === 'string') rels.push(...scope.token(input.path, scope.root));
    else if (t.name === 'Glob') {
      const base = typeof input.path === 'string' ? (isAbsolute(input.path) ? input.path : join(scope.root, input.path)) : scope.root;
      if (typeof input.path === 'string') rels.push(...scope.token(input.path, scope.root));
      if (typeof input.pattern === 'string') {
        const pat = /^[^*?]*$/.test(input.pattern) || input.pattern.includes('/') ? input.pattern : `**/${input.pattern}`;
        for (const h of expandGlob(pat, base)) { const r = scope.record(input.pattern, h); if (r) rels.push(r); }
      }
    } else if (t.name === 'Bash' && typeof input.command === 'string') rels.push(...bashPaths(input.command, scope, env));
    else if (t.name === 'PowerShell' && typeof input.command === 'string') rels.push(...bashPaths(input.command, scope, psEnv, lexPowerShell));
  }
  return rels;
}

// ---------------------------------------------------------------- the record

/**
 * Up to which of `lines` a report may be pasted output: its last line with a fence mark, or all of it unless every such mark is in a block
 * that opens and closes at the margin, the closing mark as long as the opening one or longer and alone on its line. Markdown takes a fence
 * in a list, a quote or after a line of HTML for another one than it looks, so those shapes are not read, rather than read as Markdown does.
 */
function pastedTo(lines) {
  let open = null;
  let html = false;
  let last = -1;
  for (const [i, line] of lines.entries()) {
    if (!open && /^\s*</.test(line)) html = true;
    if (!/```|~~~/.test(line)) continue;
    last = i;
    if (open) {
      if (!/^ {0,3}(?:`+|~+)[ \t]*$/.test(line) || !line.trimStart().startsWith(open)) continue;
      if (line[0] === ' ') return Infinity;
      open = null;
      continue;
    }
    open = /^(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1] ?? null;
    if (!open || html) return Infinity;
  }
  return open ? Infinity : last;
}

/**
 * A verifier's answer in its `### Unlock` section, "- `<path>`: accepted — <why>" or "refused — <why>": `{ accepted: { <path>: <why> }, unread }`.
 * A path it also refuses is not accepted. `unread`: the lines of such a section in no such shape, and those that may be pasted output.
 */
export function unlockBlock(report) {
  const said = new Map();
  const unread = [];
  const lines = String(report ?? '').split(/\r\n|\n|\r/);
  const pasted = pastedTo(lines);
  let on = false;
  for (const [i, line] of lines.entries()) {
    if (/^#{1,6}\s/.test(line)) { on = /^#{2,4}\s+Unlock\s*$/i.test(line); continue; }
    const answer = on && i > pasted && /^\s{0,3}[-*]\s+`([^`]+)`\s*:\s*(?:\*\*)?(accepted|refused)(?:\*\*)?(?:\s+(?:—|–|--?)\s+(.*))?\s*$/i.exec(line);
    const m = answer && (answer[2].toLowerCase() === 'refused' || answer[3]?.trim()) ? answer : null; // no reason, no acceptance
    const path = m && m[1].replace(/\\/g, '/').replace(/^\.\//, '');
    if (on && !m && line.trim()) unread.push(line.trim());
    if (m) said.set(path, said.get(path) === null || m[2].toLowerCase() !== 'accepted' ? null : (m[3] ?? '').trim());
  }
  return { accepted: Object.fromEntries([...said].filter(([, why]) => why !== null)), unread };
}

/** `.loop/lock.json` when it is this run's snapshot (scripts/loop-lock.mjs writes it), else null. */
export function snapshotOf(loopDir, runId) {
  let kept = null;
  try { kept = JSON.parse(readText(join(loopDir, 'lock.json'), 20 * 1024 * 1024)); } catch { return null; }
  return kept?.run_id === (runId ?? null) && kept.files && typeof kept.files === 'object' && Array.isArray(kept.named) ? kept : null;
}

/** The sha256 of a file as it is now, null when it is gone or cannot be read. */
export function shaNow(abs) { try { return sha256(readFile(abs)); } catch { return null; } }

/** `goalText` with the box of its n-th criterion set to `to(n, box)`, every other byte as it was. */
export function boxes(goalText, to) {
  let inside = false;
  let n = 0;
  return goalText.split('\n').map((l) => {
    if (/^##\s/.test(l)) inside = /^##\s+Success criteria\b/i.test(l);
    return inside ? l.replace(/^(-\s*\[)([ xX])\]/, (_, a, box) => `${a}${to(n += 1, box)}]`) : l;
  }).join('\n');
}

/** What a verifier is held to have judged of a locked file: its sha256 now, for goal.md with the boxes left out, since the recorder ticks them. */
export function judgedAs(root, path) {
  if (path !== '.loop/goal.md') return shaNow(join(root, path));
  try { return sha256(boxes(readText(join(root, path)), () => ' ')); } catch { return null; }
}

/**
 * Build the scope object the hook writes. `root` is the judged project's root;
 * `entries` the verifier transcript's entries (null when unreadable); `report`
 * its final report text.
 */
export function buildScope({ root, entries, report, agentId, runId, iteration, goalText, now, budgetMs }) {
  const scope = new Scope(root, { now, budgetMs });
  const citedRels = citedByCriterion(goalText ?? '', scope);
  const transcriptRels = entries ? readFromTranscript(entries, scope) : [];
  const reportRels = [];
  for (const p of filesReadBlock(report)) reportRels.push(...scope.token(p, scope.root));
  const cited = {};
  for (const [k, rels] of Object.entries(citedRels)) cited[k] = scope.pick(rels);
  const out = {
    agent_id: agentId,
    run_id: runId ?? null,
    verdict: verdictWord(report),
    cited,
    read: scope.pick([...transcriptRels, ...reportRels]),
    sources: {
      transcript: [...new Set(transcriptRels)].filter((r) => scope.hashes.has(r)).sort(),
      report: [...new Set(reportRels)].filter((r) => scope.hashes.has(r)).sort(),
    },
    skipped: scope.skippedList(),
  };
  if (!entries) out.transcript_unavailable = true;
  const unlock = unlockBlock(report);
  if (unlock.unread.length) out.unlock_unread = unlock.unread;
  if (Object.keys(unlock.accepted).length) { out.unlock = unlock.accepted; out.at_iteration = iteration ?? null; }                 // it answers the record that comes next, no later one
  const kept = snapshotOf(join(root, '.loop'), runId);                                                       // what this verifier saw of the files that are open, or changed and not yet approved
  const open = [...new Set([...Object.keys(kept?.granted ?? {}), ...Object.keys(kept?.changed ?? {})])];
  if (open.length) out.opened = Object.fromEntries(open.map((p) => [p, judgedAs(root, p)]));
  return out;
}

// ---------------------------------------------------------------- may this run be done?

const ID_SHAPED = 24;

/**
 * A `--criterion` value read as a list: comma-separated ids or `#<n>`, or a lone
 * `#<n>`. Null when it is not one (a single id or a sentence).
 */
export function criterionList(criterion) {
  if (!criterion) return null;
  const c = String(criterion);
  const isPos = (e) => /^#\d+$/.test(e);
  if (!c.includes(',')) return isPos(c.trim()) ? [c.trim()] : null;
  const parts = c.split(',').map((e) => e.trim());
  return parts.every((e) => ID_PATTERN.test(e) || isPos(e)) ? parts : null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The criterion keys a history entry's `criterion` value names, read as the
 * recorder reads it: a list, a single id, or a sentence matching exactly one
 * block of goal.md by its header (short values, as a word) or its header or
 * `Done when:` line (long values). A sentence matching none or several names
 * only itself.
 */
export function criterionKeys(value, goalText, blocks = criterionBlocks(goalText)) {
  if (value === undefined || value === null || value === '') return [];
  const list = criterionList(value);
  if (list) return list;
  const c = String(value);
  if (ID_PATTERN.test(c.trim())) return [c.trim()];
  const lower = c.toLowerCase();
  const word = new RegExp(`(^|[^\\w])${escapeRe(c)}([^\\w]|$)`, 'i');
  const hits = blocks.filter((b) => {
    const done = (/^[^\S\r\n\u2028\u2029]*Done when\s*:(.*)$/im.exec(b.text) ?? [])[1] ?? '';
    return c.length <= ID_SHAPED ? word.test(b.header) : b.header.toLowerCase().includes(lower) || done.toLowerCase().includes(lower);
  });
  return hits.length === 1 ? [hits[0].key] : [c];
}

/** The name a criterion goes by: `#<n>` is the n-th one, whatever id it has. */
export const criterionName = (key, blocks) => (/^#\d+$/.test(key) ? blocks[Number(key.slice(1)) - 1]?.key ?? key : key);

/** What `path` under `root` holds now: `{ sha }`, `{ missing: true }`, or `{ skip }` when it cannot be fingerprinted. */
export function currentPrint(root, path) {
  const abs = join(root, path);
  if (!existsSync(abs)) return { missing: true };
  try { return fingerprint(abs); } catch (e) { return { skip: e.code || e.message }; }
}

const DECIDING = new Set(['pass', 'fail', 'inconclusive']);

/**
 * Whether a run may be `done` (verdict-integrity item 5). Rules:
 *   R1 marked = isMarked;
 *   R2 an entry names the keys criterionKeys reads from its `criterion`;
 *   R3 walking history in order: a pass of any kind satisfies the keys it names;
 *      a criterion-kind inconclusive unsatisfies them (every run); on a marked
 *      run a criterion-kind fail unsatisfies them; review-fix, bookkeeping and
 *      escalate fail/inconclusive change nothing; a criterion-kind inconclusive
 *      naming nothing is a run-level problem (`*`) until any later pass; an inconclusive
 *      from before state.record_contract_since (absent: every entry; no `n`: always)
 *      changes nothing, by the test loop-breaker.mjs coerces it with;
 *   R4 on a marked run every goal block must be satisfied, and a goal with no
 *      block is a problem;
 *   R5 files 'all' on a marked run: every path in each satisfying pass's
 *      scope[key].cited and .read is re-fingerprinted under `root` (size caps,
 *      no time budget); a differing, missing or unfingerprintable path is a
 *      problem, and so is a satisfying pass with no scope for the key.
 *   R6 a criterion is not met while the run's snapshot says that evidence it rests on, or its own text, changed and no verifier approved it since; and no
 *      run is done while a locked file is open on an accepted reason (`lock`: the snapshot, scripts/loop-lock.mjs).
 * `skipped` tokens are never read. Returns { ok, problems: [{criterion, path?, reason}] }.
 */
export function doneCheck({ state, goalText, root, files = 'all', lock = snapshotOf(join(root, '.loop'), state?.run_id) }) {
  const history = Array.isArray(state?.history) ? state.history : [];
  const marked = isMarked(state);
  const blocks = criterionBlocks(goalText);
  const latest = new Map();
  let bare = null;
  const mark = Number(state?.record_contract_since);
  const contractFrom = Number.isFinite(mark) ? mark : Infinity;
  history.forEach((h, i) => {
    if (!h || typeof h !== 'object' || !DECIDING.has(h.verdict)) return;
    if (h.verdict === 'inconclusive' && Number(h.n ?? 0) < contractFrom) return;
    const n = Number.isFinite(Number(h.n)) ? Number(h.n) : i + 1;
    if (h.verdict === 'pass') bare = null;
    if (h.verdict === 'inconclusive' && h.kind === 'criterion' && !h.criterion) { bare = n; return; }
    for (const k of criterionKeys(h.criterion, goalText, blocks)) {
      if (h.verdict === 'pass') latest.set(k, { sat: true, entry: h, n });
      else if (h.kind !== 'criterion') continue;
      else if (h.verdict === 'inconclusive') latest.set(k, { sat: false, reason: `latest verdict inconclusive (iteration ${n})` });
      else if (marked) latest.set(k, { sat: false, reason: `latest verdict fail (iteration ${n})` });
    }
  });

  const problems = [];
  if (bare !== null) problems.push({ criterion: '*', reason: `latest verdict inconclusive with no criterion (iteration ${bare})` });
  for (const [k, s] of latest) if (!s.sat) problems.push({ criterion: k, reason: s.reason });
  const stale = new Map();
  for (const { key } of blocks) {
    const path = Object.keys(lock?.changed ?? {}).find((f) => lock.changed[f].criteria?.includes(key));
    if (path) { stale.set(key, path); problems.push({ criterion: key, path, reason: 'changed, and no verifier has approved it since: record a pass with the --verifier-agent that did' }); }
  }
  for (const [path, g] of Object.entries(lock?.granted ?? {})) problems.push({ criterion: '*', path, reason: `open since iteration ${g.iteration} on an accepted reason — record the iteration that changed it first` });
  if (marked) {
    if (!blocks.length) problems.push({ criterion: '*', reason: 'no criterion blocks in goal.md' });
    const hashes = new Map();
    const current = (path) => {
      if (!hashes.has(path)) hashes.set(path, currentPrint(root, path));
      return hashes.get(path);
    };
    for (const b of blocks) {
      const s = latest.get(b.key);
      if (!s) { problems.push({ criterion: b.key, reason: 'no pass names it' }); continue; }
      if (!s.sat || files !== 'all') continue;
      const sc = s.entry.scope?.[b.key];
      if (!sc || typeof sc !== 'object') { problems.push({ criterion: b.key, reason: `pass at iteration ${s.n} recorded no scope` }); continue; }
      const seen = new Set([stale.get(b.key)]);
      for (const half of [sc.cited, sc.read]) {
        for (const [path, sha] of Object.entries(half && typeof half === 'object' ? half : {})) {
          const now = current(path);
          let reason = null;
          if (now.missing) reason = 'missing';
          else if (now.skip) reason = `cannot be fingerprinted: ${now.skip}`;
          else if (now.sha !== sha) reason = `changed since the pass at iteration ${s.n}`;
          if (reason && !seen.has(path)) { seen.add(path); problems.push({ criterion: b.key, path, reason }); }
        }
      }
    }
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  problems.sort((a, b) => cmp(a.criterion, b.criterion) || cmp(a.path ?? '', b.path ?? ''));
  return { ok: problems.length === 0, problems };
}

/**
 * Why a run may not become `done` though its criteria are met: a review fix passed after the review gate was last recorded, so
 * nobody has reviewed the fix. Null for a run that is not marked, when none did, when no gate is on record, and for a gate
 * recorded before 1.5.0 with no dimensions, which does not say at which iteration it stood.
 */
export function gateBehind(state) {
  const gate = state?.review_gate;
  if (!gate || typeof gate !== 'object' || !isMarked(state)) return null;
  const at = [gate.iteration, ...Object.values(gate.dimensions ?? {}).map((d) => d?.iteration)].filter(Number.isInteger);
  const fix = at.length && [...(state.history ?? [])].reverse().find((h) => h?.kind === 'review-fix' && h.verdict === 'pass' && Number(h.n) > Math.max(...at));
  if (!fix) return null;
  const next = Object.keys(gate.dimensions ?? {}).length ? 'run again what `loop-record.mjs --review-rerun` lists and record it with --review-gate' : 'have the fix reviewed and record the gate again with --review-gate';
  return { criterion: '*', gate: true, reason: `the review fix of iteration ${fix.n} passed after the review gate was last recorded (iteration ${Math.max(...at)}): ${next}, then write done` };
}

/** Adds to `check`, doneCheck's answer, the review gate that is behind: asked wherever something becomes `done`, a run or a backlog row. */
export function addGate(check, state) { const g = gateBehind(state); if (g) { check.problems.push(g); check.ok = false; } }

/** One line per problem: `<criterion>: <path> — <reason>` (path omitted when absent). */
export function formatProblems(problems) {
  return problems.map((p) => (p.path ? `${p.criterion}: ${p.path} — ${p.reason}` : `${p.criterion}: ${p.reason}`));
}

// ---------------------------------------------------------------- does a command name .loop/scope?

const FOLD = process.platform === 'darwin' || process.platform === 'win32';
/** A path as the file system compares it. */
export const fold = (s) => (FOLD ? s.toLowerCase() : s);
// A command may be anything, and one that outlasts the hook's 20 s timeout is not refused at all. So the test reads the
// clock (`tick`) at every heredoc, word, brace product, directory entry and try, and counts what it keeps; past either
// bound the answer is `false` and the hook's raw-text test stands alone. Between two readings lies one word, one path or
// one pass of the lexer or of a regex. A clock, not a count of steps: a count is only as good as its list of steps.
const MAX_MS = 8000;
const MAX_KEPT = 20_000_000;                           // characters in the words kept
const MAX_TEXT = 100_000;                              // characters: outside heredoc bodies for Bash, whose lexer reads no clock; all of them for PowerShell
const MAX_WORD = 4096;                                 // no path is longer; also what a variable may grow to
const MAX_BASES = 32;
const MAX_BRACE_WORDS = 64;                            // stops further expansion; the last list may be longer, up to 16 times
export const OVER = Symbol('over');

let until = Infinity;                                  // the end of the `within` this code runs in

/**
 * `f()`, stopped after `ms` whatever it is doing, a pattern that backtracks included: throws OVER. Needs no `tick` of `f`.
 * One inside another ends before it, so that the inner caller can still answer.
 */
export function within(ms, f) {
  const outer = until;
  const now = performance.now();
  const end = Math.min(now + ms, outer - 50);
  if (end < now) throw OVER;
  until = end;
  try { return runInNewContext('f()', { f }, { timeout: Math.max(1, Math.ceil(end - now)) }); } catch (e) { throw e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? OVER : e; } finally { until = outer; }
}
const ANSI = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' };

/** `$'…'` decoded into a plain quoted word, `$"…"` into `"…"`, heredoc bodies dropped. */
function plainQuotes(cmd, tick) {
  const lines = String(cmd).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    tick();
    out.push(lines[i]);
    const m = /(?<!<)<<(-?)[ \t]*(?:\\?([\w.-]+)|'([^']+)'|"([^"]+)")/.exec(lines[i]);
    if (!m) continue;
    const word = m[2] ?? m[3] ?? m[4];
    const end = lines.findIndex((l, j) => tick() ?? (j > i && (m[1] ? l.replace(/^\t+/, '') : l) === word));
    if (end > 0) i = end;                              // no closing line: a shift or quoted text, not a heredoc
  }
  return out.join('\n')
    .replace(/\$'((?:[^'\\]|\\[\s\S])*)'/g, (_, t) => `'${t.replace(/\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|([0-7]{1,3})|([\s\S]))/g,
      (_m, x, u, o, c) => (x || u ? String.fromCharCode(parseInt(x ?? u, 16)) : o ? String.fromCharCode(parseInt(o, 8)) : ANSI[c] ?? c)).replace(/'/g, '')}'`)
    .replace(/\$"/g, '"');
}

/** Where a word's first innermost `{…,…}` opens and closes, or null. */
function braceIn(word, tick) {
  let open = -1;
  let comma = false;
  for (let i = 0; i < word.length; i++) {
    tick();
    const c = word[i];
    if (c === '{') { open = i; comma = false; }
    else if (c === ',') comma = true;
    else if (c === '}') { if (open >= 0 && comma) return [open, i]; open = -1; }
  }
  return null;
}

/** Comma braces, nested ones too. */
export function braces(word, tick) {
  let list = [word];
  for (let again = true; again && list.length < MAX_BRACE_WORDS;) {
    again = false;
    list = list.flatMap((w) => {
      tick();
      const at = braceIn(w, tick);
      if (!at) return [w];
      again = true;
      const parts = w.slice(at[0] + 1, at[1]).split(',');
      return parts.map((p) => tick() ?? w.slice(0, at[0]) + p + w.slice(at[1] + 1));
    });
  }
  return list.slice(0, 16 * MAX_BRACE_WORDS);
}

/** The text of a word's `$(…)`, to the last `)`, with `each` to the one that closes it, and of its backticks, left to right. By index: a pattern would read to the end from each `$(`. */
export function* bodiesIn(word, tick, each = false) {
  const last = word.lastIndexOf(')');
  const closed = (at) => { if (!each) return last; const k = closeOf(word, at, tick); return k < word.length ? k : last; };
  let open = word.indexOf('$(');
  for (let i = 0; ;) {
    tick();
    if (open >= 0 && open < i) open = word.indexOf('$(', i);
    const from = word.indexOf('`', i);
    const to = from < 0 ? -1 : word.indexOf('`', from + 1);
    if (open >= 0 && last > open + 1 && (to < 0 || open < from)) { const k = closed(open + 1); yield word.slice(open + 2, k); i = k + 1; }
    else if (to >= 0) { yield word.slice(from + 1, to); i = to + 1; }
    else return;
  }
}

/** Words that may stand before the program of a simple command, each with its options that take the next word. */
export const PREFIX = new Map([['sudo', /^-[ugCDhpRrTU]$/], ['nice', /^-n$/], ['env', /^-[uCS]$/], ['exec', /^-a$/], ['time', /^-[fo]$/], ['stdbuf', /^-[ioe]$/], ['ionice', /^-[cnp]$/], ['caffeinate', /^-[tw]$/], ['timeout', /^(?:-[ks]|--signal|--kill-after)$/],
  ...['export', 'local', 'declare', 'typeset', 'readonly', 'command', 'builtin', 'nohup', 'noglob', 'nocorrect', 'setsid', 'then', 'do', 'else', 'if', 'elif', 'while', 'until', '!', '{'].map((w) => [w, null])]);
const XARGS_VALUE = /^-[nPILsEadJR]$/;

/** The last word of what stands before the program at `words[k]`: its options, their values, and the time of a `timeout`. */
export function wrapperEnd(words, k, tick) {
  const name = basename(words[k].word);
  const valued = name === 'xargs' ? XARGS_VALUE : PREFIX.get(name);
  let at = k;
  while (words[at + 1]?.word.startsWith('-')) { tick(); at += valued?.test(words[at + 1].word) ? 2 : 1; }
  return name === 'timeout' ? at + 1 : at;
}

export const SEARCH_NAME = /(?:^|[\\/])(?:(?:[efzug]?grep)|(rg))(?:\.exe)?$/i;
/** The options that take a value: the letters of the short ones, and the long ones. */
export const GREP_VALUE = ['efmABCDd', /^--(?:regexp|file|max-count|context|after-context|before-context|label|binary-files|devices|directories|include|exclude|exclude-dir|exclude-from)$/];
export const RG_VALUE = ['efgtTmABCMjrEd', /^--(?:regexp|file|glob|iglob|type|type-not|type-add|type-clear|max-count|max-depth|maxdepth|max-filesize|max-columns|context|after-context|before-context|threads|replace|encoding|engine|sort|sortr|ignore-file|color|colors|pre|pre-glob|path-separator|context-separator|field-context-separator|field-match-separator|dfa-size-limit|regex-size-limit|hostname-bin|hyperlink-format|generate|stop-on-nonmatch)$/];

/** What one word of options gives, `[[name, value]]`, and the option in it that takes the next word, if one does. */
export function optionsIn(word, [letters, long]) {
  if (word.startsWith('--')) {
    const eq = word.indexOf('=');
    if (eq > 0) return { given: [[word.slice(0, eq), word.slice(eq + 1)]], waits: null };
    return long.test(word) ? { given: [], waits: word } : { given: [[word, null]], waits: null };
  }
  const at = [...word].findIndex((c, k) => k > 0 && letters.includes(c)); // short ones run together, up to one that takes the rest
  const given = [...(at < 0 ? word.slice(1) : word.slice(1, at))].map((c) => [`-${c}`, null]);
  const value = at > 0 ? word.slice(at + 1).replace(/^=/, '') : '';
  if (value) given.push([`-${word[at]}`, value]);
  return { given, waits: at > 0 && !value ? `-${word[at]}` : null };
}

/**
 * The words that a `grep` or an `rg` among `tokens` reads no file by: the globs `drop(option, glob)` takes away, and its
 * pattern. The program is looked for where a command has it, so a file named `rg` starts nothing, and its options are read
 * as `optionsIn` reads them, so the value of another option is no option.
 */
function aside(tokens, drop, ps, tick) {
  const out = new Set();
  const read = (words) => {
    let k = 0;
    for (; k < words.length; k++) {
      tick();
      if (words[k].word === 'function') { k += 1; continue; }                                                 // and its name
      if (ASSIGN.test(words[k].word)) continue;
      if (!PREFIX.has(basename(words[k].word)) && words[k].word !== 'xargs') break;
      k = wrapperEnd(words, k, tick);
    }
    const m = SEARCH_NAME.exec(words[k]?.word ?? '');
    if (!m || words[k].subst) return;
    const table = m[1] ? RG_VALUE : GREP_VALUE;
    const isGlob = (option) => (m[1] ? /^(?:-g|--i?glob)$/ : /^--(?:include|exclude|exclude-dir)$/).test(option);
    const isPattern = (option) => /^(?:-e|--regexp)$/.test(option);
    const args = words.slice(k + 1);
    // no operand is the pattern when an option gives one, wherever it stands
    let pattern = !args.some((w) => { tick(); if (!w.word.startsWith('-') || w.subst) return false; const { given, waits } = optionsIn(w.word, table); return [...given.map(([o]) => o), waits].some((o) => /^(?:-[ef]|--(?:regexp|file|files|type-list))$/.test(o ?? '')); });
    let waits = null;                                  // the option that takes the next word
    let over = false;                                  // no option after `--`
    const one = (word, quoted) => {
      if (waits) { const option = waits; waits = null; return isPattern(option) || (isGlob(option) && drop(option, word)); }
      if (!over && word === '--') { over = true; return false; }
      if (over || !/^-./.test(word)) { const first = pattern; pattern = false; return first && (quoted || !word.includes('$')); }
      const { given, waits: next } = optionsIn(word, table);
      waits = next;
      return given.some(([option, value]) => value !== null && (isPattern(option) || (isGlob(option) && drop(option, value))));
    };
    for (const w of args) {
      if (w.subst) { if (waits) waits = null; else pattern = false; continue; }
      const list = ps || w.literal || !w.word.includes('{') ? [w.word] : braces(w.word, tick); // `{a,b}` is two words to the program
      if (list.map((word) => one(word, w.quoted)).every(Boolean)) out.add(w);
    }
  };
  let words = [];
  let target = false;                                  // the next word belongs to a redirection
  for (const w of tokens) {
    tick();
    if (w.mark === REDIRECT || w.mark === INPUT) target = true;
    else if (w.mark) { read(words); words = []; target = false; } else if (target) target = false;
    else words.push(w);
  }
  read(words);
  return out;
}

/** What leaves the hidden criteria out of a search, as the refusal of one spells it (hooks/hidden.mjs): no path, whoever is given it. */
const WAY_OUT = /(?<=--exclude-dir=)hidden-criteria(?![\w./-])|!\*\*\/hidden-criteria\/\*\*/g;

/** `$(pwd)`, which says what `$PWD` does. */
export const PWD_CALL = /\$\(\s*pwd(?: -[LP])?\s*\)|`pwd(?: -[LP])?`/g;

/** `$(mktemp -d …)` that makes a new directory in a temp directory. With a template of another place it may fail, or land in the project. */
export const NEW_CALL = /(?:\$\(\s*|`)mktemp(?: -q)?(?: -q?dq?| --directory)(?: -q)?(?: -t [\w.-]+| ["']?(?:\/tmp|\/private\/tmp|\/var\/tmp|\$TMPDIR|\$\{TMPDIR(?::-\/tmp)?\})\/{0,2}[\w.-]+["']?)?(?: 2> ?\/dev\/null)?\s*(?:\)|`)/g;
/** The same from a template of its own, `$(mktemp -d "$S/mut.XXXXXX")`: where it lies is known, its name is not. */
export const NEW_FROM = /(?:\$\(\s*|`)mktemp(?: -q)?(?: -q?dq?| --directory)(?: -q)? ["']?([\w./${}-]*?)X{3,}["']?(?: 2> ?\/dev\/null)?\s*(?:\)|`)/g;
export const NEW_DIR = '/\u0004new';

/** Every literal word of the command, `$(…)` and backtick bodies included, variables set in it substituted. With `drop`, without what `aside` names, and each value of a `for` or of an array in turn. A map: whether the word has wildcards that all stand in quotes, everywhere it stands. */
function commandWords(cmd, cwd, tick, lex, drop) {
  const out = new Map();
  const env = new Map();
  const loops = new Map();
  const read = (text) => { const tokens = lex(text, tick, drop ? ALL : false); return { tokens, gone: drop ? aside(tokens, drop, lex === lexPowerShell, tick) : new Set(), i: 0, bodies: null }; };
  const open = [read(cmd)];                            // the command, and each `$(…)` being read inside it: no call per level, which thousands of them would overflow
  const texts = (word) => {
    let list = [word];
    for (const [name, all] of loops) if (word.includes(name)) list = list.flatMap((x) => all.map((v) => { tick(x.length); return x.replace(new RegExp(`\\$(?:${name}(?!\\w)|\\{${name}(?:\\[[@*]\\]|[%#/^,:][^{}]*)?\\})`, 'g'), () => v); })).slice(0, MAX_BRACE_WORDS);
    return [...new Set(list)].map((x) => (x.length > MAX_WORD ? UNRESOLVED : substitute(x, env, cwd, !!drop))).map((x) => (x.length > MAX_WORD ? UNRESOLVED : x));
  };
  const add = (word, still) => out.set(word, (out.get(word) ?? true) && !!still);
  while (open.length) {
    tick();
    const at = open.at(-1);
    const body = at.bodies?.next();
    if (body && !body.done) { if (!drop || body.value[0] !== '(' || closeOf(body.value, 0, tick) !== body.value.length - 1) open.push(read(body.value)); continue; } // `$((…))` is a sum
    at.bodies = null;
    const { tokens, gone } = at;
    const i = at.i++;
    const w = tokens[i];
    if (!w) { open.pop(); continue; }
    if (w.word === undefined || gone.has(w)) continue;
    if (w.subst) { at.bodies = bodiesIn(w.word, tick, !!drop); continue; }
    const array = drop && tokens[i + 1]?.mark === OPEN && /^([A-Za-z_]\w*)\+?=$/.exec(w.word)?.[1];
    if (array || (drop && w.word === 'for' && tokens[i + 2]?.word === 'in' && /^[A-Za-z_]\w*$/.test(tokens[i + 1].word ?? ''))) {
      const from = array ? i + 1 : i + 2;
      let end = from + 1;
      while (tokens[end] && (array ? tokens[end].mark !== CLOSE : !tokens[end].mark)) { tick(); end += 1; }
      const all = tokens.slice(from + 1, end).filter((x) => x.word !== undefined && !x.subst).flatMap((x) => texts(x.word).filter((v) => v !== UNRESOLVED).flatMap((v) => braces(v, tick)).flatMap((v) => (x.word.includes('$') ? v.split(/\s+/) : [v])));
      const name = array || tokens[i + 1].word;
      loops.set(name, [...(w.word.endsWith('+=') ? loops.get(name) ?? [] : []), ...all].slice(0, MAX_BRACE_WORDS));
      if (array) continue;
    }
    const a = ASSIGN.exec(w.word);
    const list = texts(a ? a[2] : w.word);
    if (a && list.length > 1) loops.set(a[1], list.filter((t) => t !== UNRESOLVED)); else if (a) { loops.delete(a[1]); env.set(a[1], list[0]); }
    for (const t of list) {
      if (t === UNRESOLVED) continue;
      for (const b of braces(t, tick)) {
        tick(b.length + 16);
        add(b, w.still);
        if (!a && b.includes('=')) add(b.slice(b.indexOf('=') + 1), w.still);
      }
    }
  }
  out.delete('');
  return out;
}

const WILD = /[*?[]/;

/** Whether a path pattern's parts take a path's parts where `**` stands for any number of them, none that starts with a dot, as zsh and `globstar` read it. */
function deepMatches(parts, names, tick) {
  let at = new Set([0]);
  for (const part of parts) {
    const next = new Set();
    for (const k of at) {
      tick();
      if (part === '**') { for (let j = k; ; j++) { next.add(j); if (j >= names.length || names[j].startsWith('.')) break; } } else if (k < names.length && partMatches(part, names[k], tick)) next.add(k + 1);
    }
    at = next;
  }
  return at.has(names.length);
}

/** Greedy: on a miss only the last star gives way, so the cost is at most units × name. */
function starMatch(units, one, name, tick) {
  let u = 0;
  let star = -1;
  let from = 0;
  for (let n = 0; n < name.length;) {
    tick();
    if (units[u] === '*') { star = u; u += 1; from = n; }
    else if (u < units.length && one(units[u], name[n])) { u += 1; n += 1; }
    else if (star >= 0) { u = star + 1; from += 1; n = from; }
    else return false;
  }
  while (units[u] === '*') { tick(); u += 1; }
  return u === units.length;
}

/** Whether one name matches one part of a path pattern. No regex: this one never backtracks further than its last star. */
export function partMatches(part, name, tick = () => {}) {
  if (name.startsWith('.') && WILD.test(part[0])) return false;            // a leading wildcard never matches a dot
  const units = [];
  for (let i = 0, close = 0; i < part.length; i += units.at(-1).length) {
    tick();
    if (close >= 0 && close <= i) close = part.indexOf(']', i + 1);
    units.push(part[i] === '[' && close > i + 1 ? part.slice(i, close + 1) : part[i]);
  }
  const one = (unit, c) => {
    if (unit === '?' || unit === c) return true;
    if (unit.length === 1) return false;
    const not = /^\[[!^]./.test(unit) && unit.length > 3;
    const set = unit.slice(not ? 2 : 1, -1);
    let hit = false;
    for (let k = 0; k < set.length; k++) {
      tick();
      if (set[k + 1] === '-' && k + 2 < set.length) { hit ||= set[k] <= c && c <= set[k + 2]; k += 2; } else hit ||= set[k] === c;
    }
    return hit !== not;
  };
  return starMatch(units, one, name, tick);
}

/** `abs` with links resolved as far as it exists. */
/** A Windows network name. Looking one up contacts its host, and the command that names it has not been approved yet. */
export const isRemote = (p, win = process.platform === 'win32') => win && /^[\\/]{2}/.test(p);

/** The word itself, or for a network name a local one that ends the same and exists nowhere. */
export const localWord = (p) => (isRemote(p) ? `\u0003/${p.slice(2)}` : p);

export function realAsFar(abs, tick = () => {}) {
  const rest = [];
  let at = abs;
  while (!existsSync(at) && dirname(at) !== at) { tick(); rest.unshift(basename(at)); at = dirname(at); }
  return join(realOrNull(at) ?? at, ...rest);
}

/**
 * Whether a Bash command reaches `.loop/scope` by a literal path form. Order-free on purpose: every
 * directory the command names is a place it may have changed to, so `cd`, `pushd`, `{ cd …; }` and a
 * copy destination need no rule of their own. A word is tried whole and, for a copy, by its last part.
 * What it does not see (paths built at runtime, code handed to another interpreter, a link made by the
 * same command) is accepted: `item-7/pairs.json` of verdict-integrity is the list it is held to.
 * It reads no file and lists no directory but `.loop/scope`.
 */
export function bashNamesScope(cmd, cwd, ms = MAX_MS, hard = ms) {
  return reachesDir(cmd, cwd, { ms, hard }) !== null;
}

/** The same question for a PowerShell command, read by `lexPowerShell`. */
export function powerShellNamesScope(cmd, cwd, ms = MAX_MS, hard = ms) {
  return reachesDir(cmd, cwd, { ps: true, ms, hard }) !== null;
}

/** The first of `dirs` (each a `.loop/<name>`) the command reaches that way, or null. One reading for all of them. `names`: files deeper under them, for a wildcard to match. `drop(option, glob)`: which globs of a search are not looked at, for they name no operand. `roots`: where to look for a project from, each asked in turn within the one `ms`; without it, `cwd`. */
export function reachesDir(cmd, cwd, { dirs = [`.loop/${SCOPE_DIR}`], names = [], drop = null, roots = null, ps = false, ms = MAX_MS, hard = ms } = {}) {
  const end = performance.now() + ms;
  let kept = 0;
  const tick = (chars = 0) => { kept += chars; if (kept > MAX_KEPT || performance.now() > end) throw OVER; };
  try { return within(hard, () => reaches(cmd, cwd, tick, ps, dirs, names, drop, roots ?? [cwd])); } catch (e) { if (e === OVER) return null; throw e; }
}

/** The nearest directory at or above `from` that holds a `.loop/`, with links resolved, or null. */
function storeAbove(from) {
  let root = resolve(from);
  while (!existsSync(join(root, '.loop'))) { if (dirname(root) === root) return null; root = dirname(root); }
  return realOrNull(root) ?? root;
}

function reaches(cmd, cwd, tick, ps, dirs, deeper, drop, from) {
  const places = [...new Set(from.map(storeAbove))].filter(Boolean).map(placeOf);
  if (!places.length) return null;
  const inDir = (rel) => dirs.find((d) => rel === d || rel.startsWith(`${d}/`)) ?? null;
  let here = realAsFar(resolve(cwd));
  const near = isRemote(cwd) ? (w) => w : localWord;   // a project on a share is named by its share
  const text = (ps ? cmd : plainQuotes(cmd, tick)).replace(drop ? PWD_CALL : /^(?!)/, '${PWD}').replace(drop ? WAY_OUT : /^(?!)/g, '_');
  if (text.length > MAX_TEXT) return null;
  // A leading `cd <literal existing directory>` joined by `&&`, `;` or a newline is where the rest runs.
  const lead = !ps && /^\s*cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([^\s;&|"'$`\\()<>*?[{~-][^\s;&|"'$`\\()<>*?[{]*))[ \t]*(?:&&|;|\n)/.exec(text);
  if (lead && !/\bcd\s+-(?=[\s;&|)]|$)|OLDPWD|\bpopd\b/.test(text)) {
    const to = resolve(here, near(lead[1] ?? lead[2] ?? lead[3]));
    if (existsSync(to)) here = realAsFar(to);
  }
  let hit = null;
  for (const { relOf } of places) { hit = inDir(relOf(here)); if (hit) return hit; }
  // The command is read once: `drop` counts what it takes away.
  const still = new Set();
  const words = [...commandWords(text, here, tick, ps ? lexPowerShell : lexBash, drop)].map(([w, quiet]) => { tick(); const at = near(w).replace(/^~(?=\/|$)/, homedir()); if (quiet) still.add(at); return at; });
  // With `drop` a directory other than the first of `dirs` is reached only as a shell would: from a directory the command
  // changes to, not from each it names, and by a wildcard that stands outside quotes.
  // The first of `dirs` is reached, too, by a word that a program puts in, or looks up from, a directory given to it: a copy's
  // source, a search's glob, a script's argument. Commands that do no such thing are the short list here; any other counts.
  const lands = !text.replace(/\$\(\([^()]*\)\)/g, '0').split(/[\n;|&(){}]+/).every((c) => /^\s*(?:$|(?:ls|cat|head|tail|wc|echo|printf|test|\[|true|git\s+(?:add|commit|status|log|diff|show|branch|tag|push|pull|fetch))(?:\s|$))/.test(c));
  const moves = /(?:^|[^\w.-])(?:cd|pushd|chdir|sl|set-location|push-location)(?![\w.-])|\s(?:-C|--directory|--cwd|-execdir)(?![\w-])/i.test(text);
  for (const w of words) { tick(); const t = fold(w).replace(/\/+/g, '/'); hit = dirs.find((d) => t.endsWith(d) || t.includes(`${d}/`)); if (hit) return hit; }
  for (const place of places) { hit = reachesIn(place, { inDir, words, still, moves, lands, here, dirs, deeper, drop, tick }); if (hit) return hit; }
  return null;
}

/** A project to look in, and how a path reads from its root. */
function placeOf(root) {
  const store = realOrNull(join(root, '.loop')) ?? join(root, '.loop'); // `.loop` may be a link: what lies in its target is in `.loop`
  const relOf = (abs) => fold((abs === store || abs.startsWith(store + sep) ? join('.loop', relative(store, abs)) : relative(root, abs)).split(sep).join('/'));
  return { root, relOf };
}

function reachesIn({ root, relOf }, { inDir, words, still, moves, lands, here, dirs, deeper, drop, tick }) {
  const depth = Math.max(3, ...deeper.map((n) => n.split('/').length));
  let names = null;                                   // each directory and its entries, listed once, for wildcards only
  const known = () => (names ??= dirs.flatMap((d) => (existsSync(join(root, d)) ? [d, ...readdirSync(join(root, d)).map((n) => fold(`${d}/${n}`))] : [])).concat(deeper.map(fold)));
  const counts = (path, i, whole, wild) => { const d = inDir(path); return d && ((i === 0 || moves || (lands && d === dirs[0])) && (!drop || d === dirs[0] || whole || !wild)) ? d : null; };
  let hit = null;
  const bases = [here];
  const seen = new Set(bases);
  const add = (d) => { if (!seen.has(d) && bases.length < MAX_BASES) { seen.add(d); bases.push(d); } };
  for (let i = 0; i < bases.length; i++) {
    for (const w of words) {
      tick();
      for (const p of w.includes('/') ? [w, basename(w)] : [w]) {
        if (p === '..' && w !== '..') continue;
        if (i > 0 && isAbsolute(p)) continue;                    // the same from every base
        const abs = resolve(bases[i], p);
        if (WILD.test(p)) {
          const parts = relOf(abs).split('/');
          const matches = (path) => { const names = path.split('/'); return names.length === parts.length && names.every((n, k) => partMatches(parts[k], n, tick)); };
          if (parts.length >= 2 && parts.length <= depth) { hit = known().find((path) => { tick(); return counts(path, i, p === w && !still.has(w), true) && matches(path); }); if (hit) return inDir(hit); }
          if (parts.includes('**')) { hit = deeper.find((path) => { tick(); return counts(fold(path), i, p === w && !still.has(w), true) && deepMatches(parts, fold(path).split('/'), tick); }); if (hit) return inDir(fold(hit)); }
          if (p === w && matches('.loop')) add(join(root, '.loop'));
          continue;
        }
        if (!isAbsolute(p)) {
          // A base is already real, and so is what `./` and `../` reach from it: when the next part does not
          // exist there, the word crosses no link and names no directory, and its text decides.
          const [up] = /^(?:\.{1,2}(?:\/+|$))*/.exec(p);
          const first = p.slice(up.length).split('/', 1)[0];
          if (first && !existsSync(join(bases[i], up, first))) { hit = counts(relOf(abs), i, p === w); if (hit) return hit; continue; }
        }
        const real = realAsFar(abs);
        hit = counts(relOf(real), i, p === w);
        if (hit) return hit;
        if (p !== w) continue;
        let dir = false;
        try { dir = statSync(real).isDirectory(); } catch { dir = false; }
        const rel = relOf(real);
        if (dir && !rel.startsWith('..') && !isAbsolute(rel)) add(real);
      }
    }
  }
  return null;
}
