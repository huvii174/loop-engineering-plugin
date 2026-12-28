/**
 * hidden — which calls would show the hidden criteria of a running loop.
 *
 * A goal may carry criteria the implementer does not see: every file under
 * `.loop/hidden-criteria/`. While the loop is `running`, `boundary-gate` refuses
 * a call that would show one, for the main session and for every subagent but a
 * `loop-verifier`. This module answers for one call; the hook refuses.
 *
 * Read, Grep and Glob are judged on their input. A shell command is judged on
 * its text: one that spells the directory, one that reaches it by a literal path
 * (`reachesDir` in scripts/loop-scope.mjs), and a recursive `grep` or an `rg` over a
 * directory above it (`shellSearches` in scripts/loop-lock.mjs). What passes all
 * the same is listed in fixtures/hidden-criteria/calls.json as `gap`.
 */

import { lstatSync, opendirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { braces, fold, globMatches, GREP_VALUE, isVerifier, optionsIn, OVER, partMatches, readText, realAsFar, RG_VALUE, SCOPE_DIR, within } from '../scripts/loop-scope.mjs';
import { HIDDEN_DIR, leadingCd, loopRoot, MAX_GOAL, namedPlaces, shellSearches } from '../scripts/loop-lock.mjs';

const NAME = basename(HIDDEN_DIR);
const MAX_TERMS = 200;                                 // globs of one search that are read, the last ones: they decide
const SEARCH_MS = 10_000;                              // for the searches of one command; the hook ends at 17 s, and every older refusal comes before them
const MAX_PAYLOAD = 2 * 1024 * 1024;
/** A text called a payload or a brief: `payload.md`, `verify-brief-2.txt`. `src/payload.js` and `debrief.md` are not. */
const CALLED_SO = /(?:^|[^a-z])(?:payload|brief)(?![a-z]).*\.(?:md|txt)$/i;
const MAX_TRIED = 5_000_000;                            // names held against one prompt: about a second
const MAX_NAME = 4096;                                  // characters of one path
const MAX_GLOB = 1000;                                 // characters of one glob
const MAX_LISTED = 500;                                // files looked at under it; past them every search over it counts as showing one
const slashed = (s) => String(s).split('\\').join('/');
/** The directory spelled in a text; `.loop/hidden-criteria.md` and an archived run's copy are other paths. */
const SPELLED = /\.loop\/+hidden-criteria(?![\w.-])/g;

/** A `loop-verifier` subagent. A session started as that agent has no `agent_id`: it is a main session. */
export const mayRead = (input) => typeof input.agent_id === 'string' && input.agent_id !== '' && isVerifier(input.agent_type);

/** A text or a name as both are compared: a disk may hold either form of a letter, and either case. Each character stays one. */
const plain = (text) => { const t = text.normalize('NFC'); const low = t.toLowerCase(); return low.length === t.length ? low : Array.from(t, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join(''); };
const inWord = (c) => c !== undefined && /[a-z0-9]/i.test(c);

/**
 * The files a text names: `[path, the name as the text has it]`. The disk is read against the text, not the text for what looks like a path: where a
 * name of a directory stands in the text and a slash follows, the names in it are looked for behind that. So nothing has to be known of what may
 * stand around a name, or of blanks in it, but that a letter or digit there makes it another word. Relative names count from each of `dirs`.
 */
function filesNamed(prompt, dirs) {
  const said = prompt.normalize('NFC');
  const text = plain(prompt);
  const out = new Map();
  let left = MAX_TRIED;
  let past = 0;                                        // where the last name that is a file ends: what stands in it is no name of its own
  const known = new Map();                             // directory → its names by their first two characters; null: it is there and not to be listed
  const namesIn = (dir) => {
    if (!known.has(dir)) {
      const by = new Map();
      try { for (const name of readdirSync(dir)) { const p = plain(name); const key = p.slice(0, 2); (by.get(key) ?? by.set(key, []).get(key)).push([p, name]); } known.set(dir, by); } catch (e) { known.set(dir, /^(?:ENOENT|ENOTDIR)$/.test(e.code) ? by : null); }
    }
    return known.get(dir);
  };
  const isFile = (abs) => { try { return statSync(abs).isFile(); } catch { return false; } };
  /** What may stand at `at` as a name in `dir`: from its list, or, where there is none to be had, each run of the text that ends with a word. */
  const names = (dir, at) => {
    const by = namesIn(dir);
    if (by) return [...(by.get(text.slice(at, at + 2)) ?? []), ...(by.get(text[at]) ?? [])];
    const run = /^[^\n/\\]{1,255}/.exec(said.slice(at, at + 255))?.[0] ?? '';
    return Array.from(run, (_, i) => run.slice(0, i + 1)).filter((r) => inWord(r.at(-1)) && !inWord(run[r.length])).map((r) => [plain(r), r]);
  };
  const follow = (from, at, dir) => {
    if (at - from > MAX_NAME) return;
    for (let m; left-- > 0 && (m = /^\.{0,2}[/\\]+/.exec(text.slice(at, at + 8)));) { at += m[0].length; if (m[0].startsWith('..')) dir = dirname(dir); }
    for (const [name, real] of names(dir, at)) {
      if (left-- <= 0) return;
      const end = at + name.length;
      if (!text.startsWith(name, at) || inWord(text[end])) continue;
      const abs = join(dir, real);
      if (slash(text[end])) follow(from, end, abs);
      if (out.has(abs) || isFile(abs)) { past = Math.max(past, end); if (!out.has(abs)) out.set(abs, said.slice(from, end)); }
    }
  };
  const slash = (c) => c === '/' || c === '\\';
  for (let at = 0; at < text.length && left > 0; at = Math.max(at + 1, past)) {
    if ((inWord(text[at - 1]) && inWord(text[at])) || (slash(text[at - 1]) && /^\.{0,2}[/\\]/.test(text.slice(at, at + 3)))) continue;
    const top = /^(?:~(?=[/\\])|[a-z]:(?=[/\\])|(?=[/\\]))/.exec(text.slice(at, at + 3));
    if (top) follow(at, at + top[0].length, top[0] === '~' ? homedir() : top[0] ? `${top[0]}${sep}` : resolve(sep));
    for (const dir of dirs) follow(at, at, dir);
  }
  return out;
}

/**
 * The payload of a verifier's spawn: `[{ where, text }]`, the prompt, the description, and each payload file the prompt names (a text
 * called so, or one with the template's `Target criterion` heading). Another file it names, a verdict that quotes one, is evidence.
 */
export function payloadOf(input, ...dirs) {
  const { prompt = '', description = '' } = input.tool_input ?? {};
  const out = [{ where: 'the prompt', text: String(prompt) }, { where: 'the description', text: String(description) }];
  for (const [abs, name] of filesNamed(String(prompt), [...new Set(dirs)])) {
    let text;
    try { text = readText(abs, MAX_PAYLOAD); } catch { continue; }
    if (CALLED_SO.test(basename(abs)) || /^#{1,4}\s+Target criteri/im.test(text)) out.push({ where: name, text });
  }
  return out;
}

/** `{ root, files }` for a project whose loop is `running` and that has a hidden file, else null. `files`: names under the directory, null when there are too many. */
function hiddenOf(root) {
  const dir = join(root, HIDDEN_DIR);
  try { lstatSync(dir); } catch { return null; }
  if (JSON.parse(readText(join(root, '.loop', 'state.json'), MAX_GOAL))?.status !== 'running') return null;
  const files = [];
  const walk = (at, rel) => {
    const d = opendirSync(at);
    try {
      for (let e; (e = d.readSync());) {
        if (files.length >= MAX_LISTED) return false;
        const name = rel ? `${rel}/${e.name}` : e.name;
        if (!e.isDirectory()) files.push(name); else if (rel.split('/').length > 8 || !walk(join(at, e.name), name)) return false;
      }
    } finally { d.closeSync(); }
    return true;
  };
  let whole = false;
  try { whole = walk(dir, ''); } catch { whole = false; }
  return whole && !files.length ? null : { root, files: whole ? files : null };
}

/** The projects with hidden criteria a call starts in or names. */
function hiddenFor(...from) {
  const out = [];
  const seen = new Set();
  for (const at of from) {
    const root = at && loopRoot(at);
    if (!root || seen.has(root) || seen.size > 3) continue;
    seen.add(root);
    try { const h = hiddenOf(root); if (h) out.push(h); } catch { /* no state to read: fail open */ }
  }
  return out;
}

/** Where `abs` lies: `in` the directory, `above` it, or null. */
function place(root, abs) {
  const at = fold(realAsFar(abs));
  for (const dir of [join(realAsFar(root), HIDDEN_DIR), realAsFar(join(root, HIDDEN_DIR))]) {
    const d = fold(dir);
    if (at === d || at.startsWith(d + sep)) return 'in';
    if (d.startsWith(at.endsWith(sep) ? at : at + sep)) return 'above';
  }
  return null;
}

const absOf = (cwd, p) => resolve(cwd, slashed(p ?? '.').replace(/^~(?=\/|$)/, homedir()));

/** Whether a glob's parts take a path's parts, all of them: `**` any number of them (one at least at the end), the rest one each. */
function takes(glob, path) {
  let at = new Set([0]);                               // how many parts of the path the glob so far can have taken
  glob.forEach((g, i) => {
    const next = new Set();
    if (g === '**') { for (let k = Math.min(...at) + (i === glob.length - 1 ? 1 : 0); k <= path.length; k++) next.add(k); } else for (const k of at) if (k < path.length && globMatches(g, path[k])) next.add(k + 1);
    at = next;
  });
  return at.has(path.length);
}

/**
 * Whether a search over a directory above it shows a hidden file. `terms`: `{ glob, not, dir }` in order, as
 * ripgrep reads them: the last that matches decides, a directory left out takes what is in it along, and one
 * positive term leaves out whatever none matches. A term this cannot read never leaves anything out. A glob with a
 * slash counts from the searched directory `top` or from `from`, where the program runs, by the program and its
 * version: a file one of the two shows is shown. The searched directory itself is never left out. Without `dots`
 * a name that starts with a dot is passed over, unless a positive term takes it. `strict` is ripgrep; grep holds only
 * its `dir` terms against a directory, and leaves out what no term matches only when the first one is positive.
 */
function shows({ root, files }, top, from, terms, { typed, strict = true, dots = true }) {
  // \u0003 stands for a word only the shell knows (scripts/loop-lock.mjs)
  const readable = (g) => g.length <= MAX_GLOB && !/[[\]\\{}\u0003]/.test(g);
  const whole = files !== null && terms.length <= MAX_TERMS; // else only a term that leaves files out counts
  const units = terms.slice(-MAX_TERMS).flatMap(({ glob, not, dir }) => (!strict || glob.length > MAX_GLOB ? [glob] : braces(glob, () => {})).map((g) => {
    const bare = g.replace(/\/$/, '');
    const anchored = bare.replace(/^\//, '');
    return { not, dir: dir || bare !== g, known: readable(g), glob: (bare.includes('/') ? anchored : `**/${anchored}`).split('/') };
  }));
  const last = (path, isDir) => units.findLast((u) => (isDir ? strict || u.dir : !u.dir) && (u.known ? takes(u.glob, path) : !u.not));
  const shown = (lead, path) => {
    const parts = [...lead, ...path.split('/')];
    for (let k = lead.length + 1; k < parts.length; k++) {
      const m = last(parts.slice(0, k), true);
      if (m ? m.not : !dots && /^\.(?!\.?$)/.test(parts[k - 1])) return false;
    }
    const m = last(parts, false);
    if (m?.not || !whole) return !m?.not;
    if (m) return true;
    if (strict ? units.some((u) => !u.not) : units.find((u) => !u.dir)?.not === false) return false;
    return !typed(path);
  };
  const way = (a, b) => slashed(relative(realAsFar(a), realAsFar(b)));
  const dir = join(root, HIDDEN_DIR);
  const ways = [[[], way(top, dir)], [way(from, top).split('/').filter(Boolean), way(top, dir)], [[], way(from, dir)]];
  return ways.some(([lead, under]) => (files ?? ['\u0001', '\u0001/\u0001']).some((f) => shown(lead, `${under}/${f}`)));
}

/** Whether a ripgrep file type leaves the file out: only a plain `.md` file is known here. */
const typeLeavesOut = (types) => (path) => types.length > 0 && /\.md$/.test(path) && types.every((t) => !/^(md|markdown|readme|all)$/.test(t));

/** The Grep tool's `glob`: split on white space, then on commas unless it holds a brace. */
const globTerms = (glob) => String(glob ?? '').split(/\s+/).flatMap((g) => (/\{.*\}/.test(g) ? [g] : g.split(','))).filter(Boolean)
  .map((g) => ({ glob: g.replace(/^!/, ''), not: g.startsWith('!') }));

/** Whether a path lies in the hidden criteria of a running loop. */
export const hiddenAt = (cwd, abs) => hiddenFor(cwd, dirname(abs)).some(({ root }) => place(root, abs) === 'in');

/** `read`, `grep` or `glob` when a call of that tool would show a hidden file, else null. A Grep in the directory itself is a `read`: no glob makes it another. */
export function toolShows(tool, ti, cwd) {
  if (tool === 'Read') return ti.file_path && hiddenAt(cwd, absOf(cwd, ti.file_path)) ? 'read' : null;
  const top = absOf(cwd, ti.path);
  if (tool === 'Grep') {
    const near = hiddenFor(cwd, top);
    if (near.some(({ root }) => place(root, top) === 'in')) return 'read';
    return near.some((x) => place(x.root, top) === 'above' && shows(x, top, cwd, globTerms(ti.glob), { typed: typeLeavesOut(ti.type ? [String(ti.type)] : []) })) ? 'grep' : null;
  }
  // Glob gives names, not text: refused where it names the directory, not where a wider listing passes over it.
  const fixed = [];
  for (const part of slashed(ti.pattern ?? '').split('/')) { if (/[*?[{]/.test(part)) break; fixed.push(part); }
  const abs = resolve(top, fixed.join('/') || '.');
  return hiddenFor(cwd, abs).some(({ root }) => place(root, abs) === 'in') ? 'glob' : null;
}

/** Options and operands of a `grep` or `rg`: `{ opts: [[name, value]], operands }`. */
function parsed(args, table) {
  const opts = [];
  const operands = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { operands.push(...args.slice(i + 1)); break; }
    if (a === '-' || !a.startsWith('-')) { operands.push(a); continue; }
    const { given, waits } = optionsIn(a, table);
    opts.push(...given);
    if (waits) opts.push([waits, args[++i] ?? '']);
  }
  return { opts, operands };
}

/** A path whose wildcards match the way to the directory, as the part of that way they match; any other path as it is. */
function expanded(root, abs) {
  if (!/[*?[]/.test(abs)) return abs;
  const way = join(realAsFar(root), HIDDEN_DIR).split(sep);
  const parts = join(realAsFar(abs.slice(0, abs.search(/[^/\\]*[*?[]/))), abs.slice(abs.search(/[^/\\]*[*?[]/))).split(sep);
  return parts.length <= way.length && parts.every((x, k) => partMatches(x, way[k])) ? way.slice(0, parts.length).join(sep) : abs;
}

/** Whether a glob without a slash takes a hidden file by its whole path, its `*` going over slashes, as one grep reads it. */
const wide = ({ root, files }, glob) => (files ?? ['\u0001']).some((f) => ['', './', '../', './../', `${root}/`].flatMap((lead) => [`${lead}${HIDDEN_DIR}/${f}`, `${lead}${NAME}/${f}`]).some((path) => partMatches(`_${glob}`, `_${path}`)));

/** What one `grep` or `rg` of a command does: `command` when it searches the directory itself, `search` when it shows a hidden file from above, else null. */
function searchShows(h, { name, args, places, piped = false }) {
  const rg = name === 'rg';
  const { opts, operands } = parsed(args, rg ? RG_VALUE : GREP_VALUE);
  const has = (re) => opts.some(([o]) => re.test(o));
  const patternGiven = has(/^-[ef]$|^--(?:regexp|file|files|type-list)$/);
  const paths = patternGiven ? operands : operands.slice(1);
  const deep = has(/^-[rR]$|^--(?:dereference-)?recursive$|^--include$/) || opts.some(([o, v]) => /^(?:-d|--directories)$/.test(o) && v === 'recurse')
    || (paths.length > 0 && has(/^-[1-9]$|^--depth$/)); // a depth to Claude Code's grep, which is ugrep; a number of lines to another
  if (!rg && !deep) return null;
  if (rg && piped && !paths.length && !has(/^--files$/)) return null; // it reads what it is handed
  const terms = [];
  const types = [];
  const anyCase = has(/^--glob-case-insensitive$/);
  const late = (o) => o === '--iglob';                   // ripgrep reads them after every other glob, wherever they stand
  for (const [o, v] of [...opts.filter(([o]) => !late(o)), ...opts.filter(([o]) => late(o))]) {
    if (rg) {
      if (/^(?:-g|--i?glob)$/.test(o) && v) terms.push({ glob: (o === '--iglob' || anyCase) && !v.startsWith('!') ? '**' : v.replace(/^!/, ''), not: v.startsWith('!') });
      else if (/^(?:-t|--type)$/.test(o)) types.push(v);
    } else if (o === '--include') terms.push({ glob: v.includes('/') || wide(h, v) ? '**' : v, not: false }); // one grep holds it against the path, another against the name
    else if (o === '--exclude') { if (!v.includes('/')) terms.push({ glob: v, not: true }); } else if (o === '--exclude-dir' && !v.includes('/')) terms.push({ glob: v, not: true, dir: true });
  }
  // `!.loop/hidden-criteria/**`: where a slash counts from is not the same for every search, so it leaves nothing out for sure
  const near = rg && terms.some(({ glob }) => spelledIn(glob)) && !terms.some(({ glob, not }) => not && glob.replace(/^\*\*\//, '').replace(/\/(?:\*\*)?$/, '') === NAME);
  const dots = has(/^--hidden$|^-\.$/) || opts.filter(([o]) => /^(?:-u|--unrestricted)$/.test(o)).length > 1;
  let found = null;
  for (const p of paths.length ? paths : ['.']) {
    for (const from of places) {
      const top = expanded(h.root, absOf(from, p));
      const at = place(h.root, top);
      if (at === 'in') return 'command';
      if (at !== 'above' || found) continue;
      if (near || shows(h, top, rg ? from : top, terms, { typed: typeLeavesOut(has(/^--type-add$/) ? [] : types), strict: rg, dots: !rg || dots })) found = 'search';
    }
  }
  return found;
}

/** The projects with hidden criteria a shell command starts in or names. */
export const hiddenForCommand = (cmd, cwd) => hiddenFor(cwd, leadingCd(cmd, cwd), ...namedPlaces(cmd, cwd));

/**
 * Reads the globs of a command's searches for `reachesDir`: `drop(option, glob)` takes a glob away, for it says which files
 * the search takes, which `shows` judges, and reads nothing itself. One that takes `.loop/scope` or a file of it, in the
 * projects `at`, stays for the older refusal of it. Then `spelled` counts the directory's name in those taken away.
 */
export function searchGlobs(at) {
  const scopes = at.flatMap(({ root }) => { try { return [[], ...readdirSync(join(root, '.loop', SCOPE_DIR)).slice(0, MAX_LISTED).map((f) => [f])]; } catch { return []; } }).map((f) => ['.loop', SCOPE_DIR, ...f]);
  const known = new Map();
  const takesScope = (glob) => {
    if (!known.has(glob)) known.set(glob, /scope|[[\]\\]/i.test(glob) || glob.length > MAX_GLOB || braces(glob, () => {}).some((g) => { const parts = (g.includes('/') ? g : `**/${g}`).replace(/^\//, '').split('/'); return scopes.some((s) => takes(parts, s) || takes(parts, s.slice(1))); }));
    return known.get(glob);
  };
  const seen = { spelled: 0 };
  seen.drop = (option, glob) => {
    const out = option.startsWith('--exclude') || glob.startsWith('!');
    if (!out && takesScope(glob)) return false;
    seen.spelled += spelledIn(glob);
    return true;
  };
  return seen;
}

/** How often a text spells the directory, a heredoc's and a quoted text's too. */
export const spelledIn = (text) => (fold(slashed(text)).match(SPELLED) ?? []).length;

/** `command` when a search the command runs is one of the directory itself, `search` when one over a directory above it would show a hidden file, else null. */
export function commandSearches(h, cmd, cwd, ps = false) {
  const seen = new Set();                              // one search written many times is judged once
  let found = null;
  const one = (s) => { const key = JSON.stringify(s); if (seen.has(key)) return false; seen.add(key); const kind = searchShows(h, s); found ??= kind; return kind === 'command'; };
  try { return within(SEARCH_MS, () => shellSearches(cmd, { cwd, ps }).some(one)) ? 'command' : found; } catch (e) { if (e === OVER) return found; throw e; }
}

/**
 * The command with the way its refusal names put where each search in it ends, or before its `--`, for the hook to judge before it names it.
 * Read apart from the lexers, so that a mistake in one is not made twice. What stands in quotes is no command here:
 * a search in one gets nothing added, and its refusal then names no way.
 */
export function withWay(cmd, ps = false) {
  let out = '';
  let done = 0;
  const outer = [];                                    // what each open bracket or quote interrupts
  let own = '';                                        // the simple command so far, without what stands in brackets or quotes
  let close = '';                                      // what ends the innermost open one
  let dashes = -1;                                     // where a `--` of the simple command stands
  const end = (i) => {
    const m = close === '"' ? null : /(?:^|(?<!\bgit\s*)[\s\\/])(?:(rg)|[efzug]?grep)(?=\s)/i.exec(own);
    own = '';
    const stop = dashes;
    dashes = -1;
    if (!m) return;
    const at = stop >= done ? stop : done + cmd.slice(done, i).trimEnd().length;
    out += `${cmd.slice(done, at)} ${m[1] ? `${/--iglob/.test(m.input) ? '--iglob' : '-g'} "!**/${NAME}/**"` : `--exclude-dir=${NAME}`}`;
    done = at;
  };
  const open = (by) => { outer.push([own, close, dashes]); own = ''; close = by; dashes = -1; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === close) { if (c !== '"') end(i); [own, close, dashes] = outer.pop(); own += '_'; } else if (c === (ps ? '`' : '\\')) { i += 1; own += /[a-z]/i.test(cmd[i] ?? '') ? cmd[i] : /\s/.test(cmd[i] ?? '') ? ' ' : '_'; } else if (c === '(' && (close !== '"' || cmd[i - 1] === '$')) open(')');
    else if (close === '"') continue;
    else if (c === '#' && /^$|\s$/.test(own)) { end(i); const k = cmd.indexOf('\n', i); if (k < 0) break; i = k - 1; } else if (c === "'") { const plain = ps || cmd[i - 1] !== '$'; for (i += 1; i < cmd.length && cmd[i] !== "'"; i++) if (!plain && cmd[i] === '\\') i += 1; if (i >= cmd.length) return cmd; own += '_'; } else if (c === '"' || (c === '`' && !ps)) open(c);
    else if (/[\n;|&)]/.test(c) && !(/[|&]/.test(c) && /[<>]/.test(cmd[i - 1] ?? '')) && !(c === '&' && cmd[i + 1] === '>')) end(i);
    else { if (/\s$/.test(own) && /^--\s/.test(cmd.slice(i, i + 3)) && dashes < 0) dashes = i - 1; own += c; }
  }
  if (outer.length) return cmd;
  end(cmd.length);
  return out + cmd.slice(done);
}
