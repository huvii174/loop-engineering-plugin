/**
 * What boundary-gate asks about the held limits besides the files of `.loop/`: whether a command runs the user's part of
 * scripts/loop-limits.mjs, and whether an edit or a command switches the hooks off. No dependencies.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { ALL, lexBash, readText, REDIRECT, SEP } from '../scripts/loop-scope.mjs';
import { PLUGIN_ROOT } from './lib.mjs';

const SCRIPT = 'loop-limits.mjs';

// ---------------------------------------------------------------- the user's command

const CHANGES = /(?<![\w-])(?:set(?!\s+[-+][A-Za-z])|open-goal|accept|restore)(?![\w-])/; // `set -e` is the shell's
const NAMED = new RegExp(`(?<![\\w-])${SCRIPT.replace('.', '\\.')}`);
const RUNNER = 'node|nodejs|bun|deno|tsx|npx';
const RUNS = new RegExp(`(?<![\\w.-])(?:${RUNNER})(?:\\.exe)?(?![\\w-])`, 'i');
const READS_CODE = new RegExp(`(?:^|[\\s;&|(\`])(?:\\S*/)?(?:(?:ba|z|da|k)?sh|${RUNNER}|eval|xargs|pwsh|powershell)\\b`);
const RUNS_FILE = new RegExp(`(?:(?:^|[\\s;&|(/])(?:bash|sh|zsh|dash|ksh|${RUNNER}|source|chmod)\\s+[^;&|]*|(?:^|[\\s;&|(])\\.\\s+[^;&|]*|(?:^|[;&|(])\\s*[^\\s;&|]*)$`);
/** A text with no quotes and backslashes: `ac""cept` and `'loop-limits'.mjs` are one word to the shell. */
const joined = (text) => text.replace(/["'\\]/g, '');
const bare = (text) => text.replace(/\\[\s\S]/g, '');  // `\`` and `\$` run nothing
const live = (text) => /\$\(|`/.test(bare(text));

/** The command a heredoc at `at` of a line belongs to, with what it is piped into: up to the nearest `;`, `&&` or `||` outside quotes; and what follows it on the line. */
function ownerOf(line, at) {
  const inner = line.lastIndexOf('$(', at);
  const from = inner >= 0 && !line.slice(inner, at).includes(')') ? inner + 2 : 0;
  const even = (t) => !(((t.match(/"/g) ?? []).length % 2) || ((t.match(/'/g) ?? []).length % 2));
  const cuts = (t) => [...t.matchAll(/;|&&|\|\||(?<!>)&(?![&>])/g)];
  const before = line.slice(from, at);
  const last = cuts(before).filter((m) => even(before.slice(m.index))).at(-1);
  const after = line.slice(at);
  const first = cuts(after).find((m) => even(after.slice(0, m.index)));
  return [before.slice(last ? last.index + last[0].length : 0) + after.slice(0, first?.index), first ? after.slice(first.index) : ''];
}

/** A command without the bodies of its heredocs, but for one that is run: by the command it is given to, as a file made there and run further on, or by the shell that fills it in. One pass over the lines. */
function withoutTexts(cmd, word) {
  const lines = cmd.split('\n');
  const closes = new Map();                            // each line's text, and where it stands: the next of them after a line is its heredoc's end
  lines.forEach((l, i) => { const t = l.trim(); if (closes.has(t)) closes.get(t).push(i); else closes.set(t, [i]); });
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    out.push(lines[i]);
    const line = lines[i];
    for (const m of line.matchAll(/<<-?[ \t]*(\\?)(["']?)([\w.-]+)\2/g)) {
      const at = closes.get(m[3]) ?? [];
      while (at.length && at[0] <= i) at.shift();
      if (!at.length || !withoutSpeech(`${line.slice(0, m.index)}<`, word).endsWith('<')) continue; // no end, or in a comment
      const body = lines.slice(i + 1, at[0]);
      i = at[0];
      if (!joined(body.join('\n')).includes(word)) continue;
      const [owner, rest] = ownerOf(line, m.index);
      const made = /(?:>|\btee(?:\s+-a)?)\s*["']?(?:[^\s"';&|>]*\/)?([^\s"';&|>/]+)/.exec(owner)?.[1];
      const run = READS_CODE.test(owner) || (!m[1] && !m[2] && live(body.join('\n'))) || (made && [rest, ...lines.slice(i + 1)].some((l) => l.includes(made) && RUNS_FILE.test(l.slice(0, l.indexOf(made)))));
      if (run) out.push(...(m[1] || m[2] ? body : body.map((l) => l.replace(/'/g, '')))); // one the shell fills in runs its `$(…)` between single quotes too
    }
  }
  return out.join('\n');
}

const READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'cat', 'head', 'tail', 'wc', 'ls', 'stat', 'file', 'diff', 'cmp', 'sed', 'shasum', 'sha256sum', 'md5', 'sort', 'uniq', 'cut', 'nl', 'jq', 'tr', 'column', 'echo', 'printf', 'test', '[', 'basename', 'dirname', 'realpath']);
const GIT = new Set(['add', 'commit', 'diff', 'log', 'show', 'status', 'restore', 'blame', 'grep', 'ls-files']);
const nameOf = (word) => word.split(/[\\/]/).pop().replace(/\.exe$/i, '');
const built = (w) => w.subst || /[$*?[{]/.test(w.word);

/**
 * Whether each command of a Bash line that names the script is one of a few that cannot change a limit: a reader or `git` that keeps
 * no copy, whose output goes to readers; another script, handed a text; and this one with `show` or no word, all of it written out.
 */
function onlySpeaks(text) {
  const chain = [[]];                                  // pipelines of commands
  let words = [];
  const end = () => { if (words.length) chain.at(-1).push(words); words = []; };
  for (const t of lexBash(text, () => {}, ALL)) {
    if (t.mark === SEP) { end(); if (!t.pipe) chain.push([]); } else if (t.mark === REDIRECT) words.push({ to: true }); else if (t.mark) { if (NAMED.test(text) && t.mark !== 'input') return false; } else words.push(t);
  }
  end();
  const reads = (cmd) => {
    if (cmd.some((w, i) => w.to && !/^(?:\/dev\/null|&?\d)$/.test(cmd[i + 1]?.word ?? ''))) return false;
    const name = nameOf(cmd[0]?.word ?? '');
    if (READERS.has(name)) return true;
    const verb = name === 'git' && cmd.slice(1).filter((w, i, all) => w.word !== '-C' && all[i - 1]?.word !== '-C')[0]?.word;
    return !!verb && GIT.has(verb);
  };
  const shows = (args) => {
    for (let i = 0; i < args.length; i += 1) {
      if (args[i].to) { i += 1; continue; }
      if (built(args[i])) return false;
      if (args[i].word === '--dir') i += 1; else if (args[i].word !== 'show' && !args[i].word.startsWith('--dir=')) return false;
    }
    return true;
  };
  return chain.every((pipeline) => pipeline.every((cmd, at) => {
    const named = cmd.filter((w) => w.word && NAMED.test(joined(w.word)));
    if (!named.length) return true;
    if (named.some((w) => w.subst)) return false;
    if (!pipeline.slice(at + 1).every(reads)) return false;
    if (reads(cmd)) return true;
    if (!RUNS.test(nameOf(cmd[0].word ?? ''))) return false;
    let i = 1;
    while (cmd[i]?.word === '--no-warnings') i += 1;
    if (cmd[i]?.word === '--check') return cmd.length === i + 2;
    if (!cmd[i]?.word || cmd[i].word.startsWith('-') || built(cmd[i])) return false;
    if (nameOf(cmd[i].word) === SCRIPT) return shows(cmd.slice(i + 1));
    const recorder = nameOf(cmd[i].word) === 'loop-record.mjs'; // it runs none of its arguments: a text may end with the name
    return named.every((w) => /\s/.test(w.word) && (recorder || !w.word.endsWith(SCRIPT)) && !cmd.slice(1, i + 1).includes(w));
  }));
}

const CODE = /(?:^|[\s;&|({`])(?:-[A-Za-z]*[cep]|--eval|--print|-Command|eval)[=\s]+$/i; // what stands before a quoted text that is run

/**
 * A command without what only speaks: its comments, and a quoted text with a space in it, but for code, one with a `$(…)` in it and a
 * path that ends with `word`. Read one character after the other with what is open around it: an apostrophe in a comment opens no
 * text, a `#` in a text or a word is no comment, and a `"` in the `$(…)` of a text opens its own. PowerShell escapes with a backtick
 * and has `<# … #>`.
 */
function withoutSpeech(text, word, ps = false) {
  const open = [];                                     // what closes the innermost: `"`, a backtick, `}` of `${` (`{` in a text, where `'` is a letter), `)` of `(`, `$` for the `)` of `$(`
  const texts = [];                                    // of each open `"`: where it began, in `text` and in `out`, and whether something in it is run
  const out = [];
  let start = true;                                    // of a word
  const speaks = (from, inner) => /\s/.test(inner) && !inner.replace(/\.exe$/i, '').endsWith(word) && !CODE.test(text.slice(Math.max(0, from - 40), from).replace(/\\\r?\n/g, ' '));
  const enter = (what) => { if (texts.length && /["{]/.test(open.at(-1)) && /[$`]/.test(what)) texts.at(-1).runs = true; open.push(what); start = true; };
  for (let i = 0, to; i < text.length; i = to) {
    const c = text[i]; const top = open.at(-1);
    to = i + 1;
    if (c === (ps ? '`' : '\\')) {
      const end = /^\r?\n/.exec(text.slice(i + 1, i + 3))?.[0];
      to = i + 1 + (end ?? ' ').length;
      if (end) continue;                               // the line goes on, and so does the word
      start = false;
    } else if (c === '$' && /[({]/.test(text[i + 1] ?? '')) { to = i + 2; enter(text[i + 1] === '(' ? '$' : /["{]/.test(top) ? '{' : '}'); } else if (c === '`') {
      if (top === c) { open.pop(); start = false; } else enter(c);
    } else if (c === '"') {
      if (top === c) {
        open.pop(); const { from, at, runs } = texts.pop();
        if (!runs && speaks(from, text.slice(from + 1, i))) { out.length = at; out.push(' '); continue; }
      } else { open.push(c); texts.push({ from: i, at: out.length, runs: false }); }
      start = false;
    } else if (top !== '"') {
      if (c === "'" && top !== '{') {
        const ansi = !ps && text[i - 1] === '$';
        while (to < text.length && text[to] !== c) to += ansi && text[to] === '\\' ? 2 : 1;
        start = false;
        if (to >= text.length) to = i + 1; else { to += 1; if (speaks(i - ansi, text.slice(i + 1, to - 1))) { out.push(' '); continue; } }
      } else if (c === '#' && start && !/[{}]/.test(top)) {
        const block = ps && text[i - 1] === '<' ? text.indexOf('#>', i) : -1;
        while (to < text.length && text[to] !== '\n' && !(text[to] === '`' && !ps && open.includes('`'))) to += 1;
        if (block >= 0) to = block + 2;
        continue;
      } else if (c === '(') enter(')'); else if ((c === ')' && (top === ')' || top === '$')) || (c === '}' && /[{}]/.test(top))) { open.pop(); start = top === ')'; } else start = /[\s;&|()<>]/.test(c);
    }
    out.push(text.slice(i, to));
  }
  return out.join('');
}

/** Windows paths with `/`: Git Bash keeps their backslashes in quotes, and the breaker prints the user's line with them. One before a quote stays: it escapes it. */
const slashed = (cmd) => cmd.replace(/(?<!\w)[A-Za-z]:\\[^"'\n]*|(?<!\\)\\+loop-limits\.mjs/g, (path) => path.replace(/(?<!\\)\\+(?=[^"'\\\n])/g, '/'));

/**
 * Whether a command runs the user's part of this script. No, when `onlySpeaks` can tell; else a test of its text, which in doubt says
 * yes: it names the script, an interpreter or the script as the command itself, and one of the four words. Taken out first: a heredoc
 * nobody runs, and a quoted text that only speaks.
 */
export function runsLimits(line, ps = false) {
  const cmd = slashed(line);
  if (!joined(cmd).includes(SCRIPT)) return false;
  let text = withoutTexts(cmd, SCRIPT);
  if (!NAMED.test(joined(text))) return false;
  if (!ps) try { if (onlySpeaks(text)) return false; } catch { /* read as text */ }
  text = joined(withoutSpeech(text, SCRIPT, ps));
  if (!NAMED.test(text) || !CHANGES.test(text)) return false;
  return RUNS.test(text) || /(?:^|[;&|(\n])\s*(?:&\s*)?["']?[^\s"';&|]*loop-limits\.mjs["']?\s/.test(text);
}

// ---------------------------------------------------------------- the switches of the hooks

const PLUGIN = (() => { try { return JSON.parse(readText(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'))).name; } catch { return 'loop-engineering'; } })();

/** The three settings files that can switch the hooks of the project at `root` off, each as the directory it is looked for from and the path below it. */
export const settingsFiles = (root) => [[root, '.claude/settings.json'], [root, '.claude/settings.local.json'],
  process.env.CLAUDE_CONFIG_DIR ? [process.env.CLAUDE_CONFIG_DIR, 'settings.json'] : [homedir(), '.claude/settings.json']];

/** What a settings text switches off: `{ off: [<switch>], on }`, `on` when it has this plugin switched on; null when it does not parse. */
function switchesOff(text) {
  let s;
  try { s = JSON.parse(text); } catch { return null; }
  const mine = Object.entries(s?.enabledPlugins ?? {}).filter(([k]) => k.split('@')[0] === PLUGIN).map(([, v]) => v);
  return { off: [s?.disableAllHooks === true && 'disableAllHooks', String(s?.env?.LOOP_HOOKS_OFF ?? '') === '1' && 'env.LOOP_HOOKS_OFF', mine.includes(false) && 'enabledPlugins'].filter(Boolean), on: mine.some((v) => v !== false) };
}

/** The switch an edit from `before` to `after` turns, null when none: one that was as it is does not count. */
export function turnsOff(before, after) {
  if (after === null || after === before) return null;
  const [was, now] = [switchesOff(before ?? '{}'), switchesOff(after)];
  if (!now) return was ? 'a text that does not parse' : null;
  return now.off.find((k) => !was?.off.includes(k)) ?? (was?.on && !now.on ? 'enabledPlugins' : null);
}

const DISABLES = new RegExp(`(?<![\\w.-])claude(?:\\.exe)?["']?\\s+(?:-\\S+\\s+)*plugins?\\s+(?:disable|uninstall|remove|rm)\\b(?:[^;&|\\n]|>&|&>)*?["'\\s](?:${PLUGIN}(?![\\w.-])|(?:--all|-a)(?![\\w-]))`);
/** Whether a command takes this plugin away from Claude Code by its own command. */
export const disablesPlugin = (cmd, ps = false) => cmd.includes('claude') && DISABLES.test(withoutSpeech(withoutTexts(cmd, 'claude'), 'claude', ps));

/** A command with the home directory written out, for a reader that takes a variable for unknown. */
export const withHome = (cmd) => cmd.replace(/\$HOME\b|\$\{HOME\}|\$env:USERPROFILE\b/g, () => homedir());
