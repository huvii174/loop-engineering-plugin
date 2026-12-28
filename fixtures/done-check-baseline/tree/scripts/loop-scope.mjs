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
 *           Grep and Glob inputs and Bash tokens, unioned with the `## Files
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
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const SCOPE_DIR = 'scope';
export const SCOPE_MARKER = 'scope_record';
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
    const m = /^-\s*\[[ xX]\]\s*(.*)$/.exec(line);
    if (m) {
      const n = blocks.length + 1;
      const first = (m[1].trim().split(/\s+/)[0] ?? '').replace(/[—:.]+$/, '');
      const key = ID_PATTERN.test(first) ? first : `#${n}`;
      blocks.push({ n, key, header: m[1], lines: [line] });
    } else if (blocks.length) {
      blocks[blocks.length - 1].lines.push(line);
    }
  }
  return blocks.map((b) => ({ ...b, text: b.lines.join('\n') }));
}

const FIELD = /^\s*(Done when|Evidence|Sites|Must not)\s*:/i;
const CITING = new Set(['done when', 'evidence', 'sites']);

/** The text of a block's `Done when:`, `Evidence:` and `Sites:` fields (each runs to the next field line). */
export function citingText(block) {
  const out = [];
  let current = null;
  for (const line of block.lines.slice(1)) {
    const f = FIELD.exec(line);
    if (f) current = f[1].toLowerCase();
    if (current && CITING.has(current)) out.push(line);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- fingerprints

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
  if (st.isFile()) return { sha: sha256(readFileSync(abs)) };
  if (!st.isDirectory()) return { skip: 'unresolved' };
  const acc = { files: [], bytes: 0, over: false };
  walkFiles(abs, abs, acc, limits);
  if (acc.over) return { skip: 'too large' };
  const rows = acc.files
    .map((f) => [relative(abs, f).split(sep).join('/'), sha256(readFileSync(f))])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([p, h]) => `${p}\0${h}\n`)
    .join('');
  return { sha: sha256(rows) };
}

// ---------------------------------------------------------------- tokens → paths

const PATHISH = (t) => t.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(t);
const GLOBBY = (t) => /[*?]/.test(t);

function globRegex(seg) {
  let re = '';
  for (const ch of seg) {
    if (ch === '*') re += '[^/]*';
    else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Expand a glob (`*`, `?`, `**`) against `base`; absolute paths of every match. */
export function expandGlob(pattern, base) {
  const absPattern = isAbsolute(pattern) ? pattern : join(base, pattern);
  const parts = absPattern.split('/');
  let start = '/';
  let i = 1;
  while (i < parts.length && !GLOBBY(parts[i])) { start = join(start, parts[i]); i += 1; }
  const rest = parts.slice(i);
  const out = [];
  const step = (dir, segs) => {
    if (!segs.length) { out.push(dir); return; }
    const [seg, ...more] = segs;
    if (seg === '**') {
      step(dir, more);
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink()) step(join(dir, e.name), segs);
      return;
    }
    if (!GLOBBY(seg)) {
      const next = join(dir, seg);
      if (existsSync(next)) step(next, more);
      return;
    }
    const re = globRegex(seg);
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!re.test(e.name)) continue;
      if (e.name.startsWith('.') && !seg.startsWith('.')) continue;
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
  constructor(root, { now = Date.now, budgetMs = BUDGET_MS, limits } = {}) {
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
    if (EXCLUDED_TOP.has(relPosix.split('/')[0])) return { reason: 'excluded' };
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
    const tok = String(raw).replace(/:\d+$/, '');
    if (!tok) return [];
    if (GLOBBY(tok)) {
      const hits = expandGlob(tok, base);
      if (!hits.length) { if (PATHISH(tok)) this.skip(tok, 'unresolved'); return []; }
      return hits.map((h) => this.record(tok, h)).filter(Boolean);
    }
    const abs = isAbsolute(tok) ? tok : join(base, tok);
    const lexical = relative(this.rootReal, resolve(abs)).split(sep)[0];
    if (EXCLUDED_TOP.has(lexical)) { this.skip(tok, 'excluded'); return []; }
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

/** (a): `{ <key>: [rel paths] }` for every criterion block of the goal. */
export function citedByCriterion(goalText, scope) {
  const out = {};
  for (const b of criterionBlocks(goalText)) {
    const text = citingText(b);
    const tokens = new Set();
    for (const m of text.matchAll(/`([^`\n]+)`/g)) tokens.add(m[1].trim());
    for (const t of text.split(/\s+/)) tokens.add(t);
    const rels = [];
    for (let t of tokens) {
      t = t.replace(/^[`,;:()]+|[`,;:()]+$/g, '').replace(/:\d+$/, '').replace(/^[,;:()]+|[,;:()]+$/g, '');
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
    const p = /^\s*[-*]\s+`?([^`]+?)`?\s*$/.exec(line);
    if (p) out.push(p[1].trim());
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

const SEP = 'sep';
const OPEN = 'open';
const CLOSE = 'close';

/**
 * Split a Bash command into words and control marks, honouring quotes:
 * separators (newline, `;`, `&&`, `||`, `|`, `&`) and `<`, `>` outside quotes
 * end a word; `(` and `)` outside quotes open and close a subshell; `$(…)` and
 * backticks stay inside their word. Quotes are removed from the word text; a
 * word that held a `$(…)` or backtick is flagged `subst`.
 */
export function lexBash(cmd) {
  const s = String(cmd);
  const out = [];
  let word = '';
  let has = false;
  let subst = false;
  let quotedVar = false;
  const push = () => { if (has) out.push({ word, subst }); word = ''; has = false; subst = false; quotedVar = false; };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      const end = j < 0 ? s.length : j;
      word += s.slice(i + 1, end).replace(/\$/g, '\u0001');
      has = true;
      i = end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let buf = '';
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length) { buf += s[j + 1]; j += 2; continue; }
        if (s[j] === '$' && s[j + 1] === '(') {
          let depth = 0;
          let k = j + 1;
          for (; k < s.length; k++) { if (s[k] === '(') depth++; else if (s[k] === ')') { depth--; if (!depth) break; } }
          buf += s.slice(j, k + 1); subst = true; j = k + 1; continue;
        }
        if (s[j] === '`') { const k = s.indexOf('`', j + 1); const e = k < 0 ? s.length : k; buf += s.slice(j, e + 1); subst = true; j = e + 1; continue; }
        buf += s[j]; j += 1;
      }
      word += buf; has = true; i = j + 1;
      continue;
    }
    if (c === '\\' && i + 1 < s.length) {
      if (s[i + 1] === '\n') { i += 2; continue; }
      word += s[i + 1]; has = true; i += 2; continue;
    }
    if (c === '$' && s[i + 1] === '(') {
      let depth = 0;
      let k = i + 1;
      for (; k < s.length; k++) { if (s[k] === '(') depth++; else if (s[k] === ')') { depth--; if (!depth) break; } }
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
    if (c === '\n' || c === ';' || c === '|' || c === '&') { push(); out.push({ mark: SEP }); i += (s[i + 1] === c && (c === '|' || c === '&' || c === ';')) ? 2 : 1; continue; }
    if (c === '<' || c === '>') { push(); i += 1; continue; }
    if (c === '(') { push(); out.push({ mark: OPEN }); i += 1; continue; }
    if (c === ')') { push(); out.push({ mark: CLOSE }); i += 1; continue; }
    if (c === '#' && !has) {
      const k = s.indexOf('\n', i);
      i = k < 0 ? s.length : k;
      continue;
    }
    word += c; has = true; i += 1;
  }
  push();
  return out;
}

const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const UNRESOLVED = Symbol('unresolved');

/**
 * Substitute `$NAME` / `${NAME}` from `env` in one pass. Returns the text, or
 * UNRESOLVED when a variable is unknown or itself unresolved. Single-quoted `$`
 * (marked \u0001 by the lexer) is literal.
 */
function substitute(text, env, cwd) {
  let unresolved = false;
  const out = text.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (m, a, b) => {
    const name = a ?? b;
    if (name === 'PWD' && typeof cwd === 'string') return cwd;
    const v = env.get(name);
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
 * `outside root`.
 */
export function bashPaths(cmd, scope, env) {
  const words = lexBash(cmd);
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

/** (b) from the transcript: Read / Grep / Glob inputs and Bash tokens, in order. */
export function readFromTranscript(entries, scope) {
  const env = new Map();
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
  }
  return rels;
}

// ---------------------------------------------------------------- the record

/**
 * Build the scope object the hook writes. `root` is the judged project's root;
 * `entries` the verifier transcript's entries (null when unreadable); `report`
 * its final report text.
 */
export function buildScope({ root, entries, report, agentId, runId, goalText, now, budgetMs }) {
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
  return out;
}
