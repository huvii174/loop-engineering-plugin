#!/usr/bin/env node
/**
 * Tests for the hidden criteria: hooks/hidden.mjs, and what boundary-gate does
 * with it. Run: node scripts/test-hidden-criteria.mjs [part of a case's name]
 * The calls are data, fixtures/hidden-criteria/calls.json: each with `show`
 * (refused but for a loop-verifier), `write` (refused for everyone), `pass`, or
 * `gap` (would show a hidden file, and passes: `why` says what the hook cannot
 * see). A new way to read or to search gets its row there.
 * Hook cases run the real hook process on a staged project.
 * Exits 0 when every check passes. No dependencies.
 */

import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commandSearches, hiddenForCommand, mayRead, searchGlobs, toolShows, withWay } from '../hooks/hidden.mjs';
import { reachesDir } from '../scripts/loop-scope.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GATE = join(ROOT, 'hooks/boundary-gate.mjs');
const LIST = JSON.parse(readFileSync(join(ROOT, 'fixtures/hidden-criteria/calls.json'), 'utf8'));
const FOLDS = ['darwin', 'win32'].includes(process.platform);
const ENV = { ...process.env, LOOP_HOOKS_OFF: '', LOOP_GIT_BASH: '' };

let failed = 0;
let count = 0;
const only = process.argv[2];
async function check(name, fn) {
  if (only && !name.includes(only)) return;
  count += 1;
  try { await fn(); console.log(`ok    ${name}`); } catch (e) { failed += 1; console.log(`FAIL  ${name}  ${String(e.message).slice(0, 900)}`); }
}
const eq = (a, b) => assert.deepStrictEqual(a, b);
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');

// ---------------------------------------------------------------- a project whose running loop has hidden criteria
const made = [];
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), 'hidden-test-'))); made.push(d); return d; };
const GOAL = '# Goal\nx\n\n## Success criteria (verifiable)\n- [ ] C1 — a rule\n      Done when: `src/a.mjs` prints 1.\n      Evidence: `src/a.mjs`.\n\n## Global boundaries\n- Editable: `src/a.mjs` (the loop writes it)\n';
const HIDDEN = { 'criteria.md': 'the hidden rule\n', 'more/second.md': 'the second hidden rule\n' };
function stage({ status = 'running', hidden = HIDDEN, scope = status === 'running' } = {}) {
  const r = tmp();
  const put = (f, t) => { mkdirSync(dirname(join(r, f)), { recursive: true }); writeFileSync(join(r, f), t); };
  for (const [f, t] of Object.entries({
    '.loop/goal.md': GOAL, '.loop/design.md': 'a rule\n', '.loop/iterations/0001.md': 'a rule\n', '.loop/critique/r1.md': 'a rule\n', '.loop/hidden-criteria-notes.md': 'a rule\n',
    '.loop/archive/run-old/hidden-criteria/criteria.md': 'an old rule\n', 'src/a.mjs': 'console.log(1); // a rule\n', 'docs/hidden-criteria.md': 'a rule\n', 'README.md': 'a rule\n',
    '.loop/state.json': JSON.stringify({ status, run_id: 'run-h', tier: 'small', iteration: 0, max_iterations: 5, confidence_at_design: 96, assumptions: [], history: [] }),
  })) put(f, t);
  if (hidden) mkdirSync(join(r, '.loop/hidden-criteria'));
  for (const [f, t] of Object.entries(hidden ?? {})) put(`.loop/hidden-criteria/${f}`, t);
  if (scope) put('.loop/scope/a9.json', '{}\n');
  return r;
}

const WHO = {
  main: {},
  'a general-purpose subagent': { agent_id: 'a1', agent_type: 'general-purpose' },
  'loop-verifier': { agent_id: 'a2', agent_type: 'loop-engineering:loop-verifier' },
  'a session started as loop-verifier': { agent_type: 'loop-verifier' },
};
/** The real hook on one call: `{ code, err, out, s }`. */
const hook = (cwd, tool_name, tool_input, who = 'main', env = {}) => new Promise((done) => {
  const t = performance.now();
  const h = spawn(process.execPath, [GATE], { env: { ...ENV, ...env } });
  let err = ''; let out = '';
  h.stderr.on('data', (d) => { err += d; }); h.stdout.on('data', (d) => { out += d; });
  h.on('close', (code) => done({ code, err, out, s: (performance.now() - t) / 1000 }));
  h.stdin.end(JSON.stringify({ cwd, tool_name, tool_input, ...WHO[who] }));
});
const bash = (cwd, command, who) => hook(cwd, 'Bash', { command }, who);
/** `f` on each item, as many at a time as there are processors. */
async function each(items, f) {
  const left = [...items];
  await Promise.all(Array.from({ length: Math.min(8, availableParallelism()) }, async () => { while (left.length) await f(left.shift()); }));
}

// ---------------------------------------------------------------- the list
const outside = tmp();
const list = LIST.filter((c) => !c.foldOnly || FOLDS);
const asked = (r, c, who, env) => hook(c.cwd === '<outside>' ? outside : join(r, c.cwd), c.tool, JSON.parse(JSON.stringify(c.input).split('<root>').join(r)), who, env);
const shown = (c) => `${c.tool} [${c.cwd || '.'}] ${JSON.stringify(c.input)}`;

await check('the list has every kind of answer, and a gap says why', () => {
  for (const want of ['show', 'write', 'pass', 'gap']) assert(LIST.some((c) => c.want === want), want);
  eq(LIST.filter((c) => !['show', 'write', 'pass', 'gap'].includes(c.want) || (c.want === 'gap') !== (typeof c.why === 'string')), []);
});
for (const who of Object.keys(WHO)) {
  await check(`the list, by ${who === 'main' ? 'the main session' : who}: refused or passed as it says, and nothing quoted`, async () => {
    const r = stage();
    const wrong = [];
    await each(list, async (c) => {
      const refused = c.want === 'write' || (c.want === 'show' && who !== 'loop-verifier');
      const h = await asked(r, c, who);
      const ok = refused ? h.code === 2 && h.err.includes('.loop/hidden-criteria/') && !h.err.includes('hidden rule') : h.code === 0 && h.err === '';
      if (!ok || h.out) wrong.push(`${shown(c)} → ${h.code}`);
    });
    eq(wrong, []);
  });
}
const STATES = { 'status designed': { status: 'designed' }, 'status stuck': { status: 'stuck' }, 'status done': { status: 'done' }, 'status stopped-user': { status: 'stopped-user' }, 'no hidden criteria': { hidden: null, scope: false }, 'an empty directory': { hidden: {}, scope: false }, 'LOOP_HOOKS_OFF=1': {} };
for (const [name, how] of Object.entries(STATES)) {
  await check(`the list, with ${name}: every call passes`, async () => {
    const r = stage(how);
    const wrong = [];
    await each(list, async (c) => { const h = await asked(r, c, 'main', name.startsWith('LOOP') ? { LOOP_HOOKS_OFF: '1' } : {}); if (h.code !== 0 || h.err || h.out) wrong.push(`${shown(c)} → ${h.code}`); });
    eq(wrong, []);
  });
}

// ---------------------------------------------------------------- the rules of a search
const p = stage();
const grep = (glob, more = {}) => toolShows('Grep', { pattern: 'rule', glob, ...more }, p) === 'grep';
const sh = (cmd, ps = false) => hiddenForCommand(cmd, p).some((h) => commandSearches(h, cmd, p, ps));
/** Each `[search, whether it shows a hidden file]`. */
const holds = (f, rows) => eq(rows.filter(([q, want]) => f(q) !== want).map(([q, want]) => `${q}: want ${want}`), []);

await check('search: the last glob that matches decides', () => holds(grep, [['!**/hidden-criteria/** *.md', true], ['*.md !**/hidden-criteria/**', false], ['!*.md criteria.md', true]]));
await check('search: a directory left out takes what is in it along, whatever comes after for its files', () => holds(grep, [['!hidden-criteria', false], ['!.loop', false], ['*.md !hidden-criteria/', false]]));
await check('search: one positive glob leaves out what none matches', () => holds(grep, [['*.mjs', false], ['*.mjs *.md', true], ['!*.mjs', true]]));
await check('search: a glob with a slash counts from the start directory or from the searched one', () => {
  holds(grep, [['.loop/hidden-criteria/*.md', true], ['hidden-criteria/*.md', false], ['!hidden-criteria/**', true]]);
  eq(grep('hidden-criteria/*.md', { path: '.loop' }), true);
  eq(grep('!.loop/hidden-criteria/**', { path: '.loop' }), true); // left out by one version, shown by the other
  eq(grep('.loop/hidden-criteria/*.md', { path: '.loop' }), true);
  holds(sh, [["cd .loop && rg --hidden -g 'hidden-criteria/*.md' rule ..", true], ["cd .loop && rg --hidden -g 'iterations/*.md' rule ..", false]]);
});
await check('search: `**` takes whole names only, none or several', () => holds(grep, [['**/criteria.md', true], ['**/riteria.md', false], ['.loop/**/second.md', true], ['.loop/**/**/criteria.md', true]]));
await check('search: braces are read, a glob this cannot read leaves nothing out', () => holds(grep, [['*.{ts,md}', true], ['*.{ts,js}', false], ['!**/{hidden-criteria,x}/**', false], ['!**/[h]idden-criteria/**', true], ['[c]*.md', true]]));
await check('search: a file type of another language leaves a .md file out', () => { for (const [type, want] of [['js', false], ['md', true], ['all', true]]) eq([type, grep('', { type })], [type, want]); });
await check('search: past 200 globs the last ones decide, and only what leaves files out counts', () => { const a = 'a '.repeat(150); eq([grep(a), grep(a + a), grep(`${a}${a}!**/hidden-criteria/**`), grep(`!**/hidden-criteria/** ${a}${a}`)], [false, true, false, true]); });
await check('search: with too many hidden files to list, only leaving the directory out counts', () => {
  const r = stage({ hidden: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`c${i}.txt`, 'x\n'])) });
  const g = (glob) => toolShows('Grep', { pattern: 'x', glob }, r);
  eq([g('*.mjs'), g('!**/hidden-criteria/**'), g('*.mjs !**/hidden-criteria/**')], ['grep', null, null]);
});
await check('search: Read and Grep by a link into the directory', () => {
  const r = stage();
  symlinkSync(join(r, '.loop/hidden-criteria'), join(r, 'src/in'), 'junction');
  eq(toolShows('Read', { file_path: 'src/in/criteria.md' }, r), 'read');
  eq(toolShows('Grep', { pattern: 'x', path: 'src/in' }, r), 'read');
});

// ---------------------------------------------------------------- the options of grep and rg
await check('options: short ones run together, up to one that takes the rest or the next word', () => holds(sh, [
  ['grep -rnA1 rule .', true], ['grep -nA1 rule .', false], ["rg --hidden -g'!**/more/**' rule", true], ["rg --hidden -g'criteria.md' rule", true], ['rg -n. rule', true], ['rg -uu rule', true], ['rg -u rule', false], ['rg rule', false], ['rg rule .loop', true],
]));
await check('options: a pattern given by -e or -f makes every operand a path', () => holds(sh, [['rg -e rule src', false], ['rg -e rule .loop', true], ['grep -rf words src', false], ['rg src .loop', true], ['rg .loop src', false]]));
await check('options: a brace in quotes or escaped is ripgrep\'s, one without is the shell\'s', () => holds(sh, [
  ["rg --hidden -g '!{.git,node_modules}' rule", true], ['rg --hidden -g "*.{ts,md}" rule', true], [String.raw`rg --hidden -g \!\{.git,node_modules\} rule`, true], ["rg --hidden -g $'!{.git,node_modules}' rule", true], ['rg --hidden -g !{.git,node_modules} rule', false],
]));
await check('options: ripgrep reads --iglob after every -g, without regard to case', () => holds(sh, [["rg --hidden --iglob '*.MD' -g '!**/hidden-criteria/**' rule", true], ["rg --hidden -g '*.mjs' --iglob '!**/hidden-criteria/**' rule", false], ["rg --hidden --glob-case-insensitive -g '*.MD' rule", true]]));
await check('options: a type the command defines may be any file', () => holds(sh, [['rg --hidden -tjs rule', false], ["rg --hidden --type-add 'js:*.md' -tjs rule", true]]));
await check('options: a word only the shell knows keeps its place, and leaves nothing out', () => holds(sh, [['grep -rn "$WORD" .loop', true], ['grep -rn "$WORD" src', false], ['rg --hidden -g "$G" rule', true], ['W=rule; rg "$W" .loop', true], ['rg "$(cat words)" src', false]]));
await check('options: grep holds only --exclude-dir against a directory, and reads a brace as it is written', () => holds(sh, [['grep -rn --exclude=hidden-criteria rule .', true], ['grep -rn --exclude-dir=hidden-criteria rule .', false], ["grep -rn --exclude-dir='{hidden-criteria,x}' rule .", true], ["grep -rn --include='*.mjs' rule .", false]]));
await check('options: a number is a depth to one grep: recursive over a directory that is named', () => holds(sh, [['grep -3 rule .loop', true], ['grep -n --depth=3 rule .', true], ['git log | grep -3 rule', false], ['grep -A3 rule .loop', false], ['grep -n -3 rule src', false]]));
await check('options: PowerShell runs the same two programs', () => { eq(sh("rg --hidden -g '!{.git,node_modules}' rule", true), true); eq(sh("rg --hidden -g '!**/hidden-criteria/**' rule", true), false); eq(sh('$n = rg --hidden rule .', true), true); });
await check('a redirection or a process substitution ends no command: what stands behind it is searched', async () => {
  for (const [c, cwd] of [['grep -rn rule src 2>&1 .loop', ''], ['grep -rn -f <(echo rule) ../.loop', 'src'], ['grep -rn rule src <(echo ")") .loop', ''], ['grep -rn rule src =(echo x) .loop', ''], ['cat < <(grep -rn rule .)', ''], ['cat < <(cat .loop/hid*/criteria.md)', ''], ['echo x > >(tee .loop/hidden-criteria/more/x.md)', '']]) eq([c, (await bash(join(p, cwd), c)).code], [c, 2]);
  eq((await hook(p, 'PowerShell', { command: 'grep -rn rule (gc ")") .loop' })).code, 2);
});
await check('a word that is no glob option and a file named like a search hide no path from the reader', async () => {
  for (const c of ['grep -h -e rule -e --include .loop/hid*/criteria.md', 'grep -h rule -- --include .loop/hid*/criteria.md', 'tail src/a.md grep --include .loop/hid*/criteria.md', 'grep rule --include {x,.loop/hid*/criteria.md}', 'grep -h rule --include > o .loop/hid*/criteria.md .loop/hid*/criteria.md']) { const h = await bash(p, c); eq([c, h.code, h.err.includes('Leave the directory out')], [c, 2, false]); }
});
await check('a way that would be refused again is not named, and the searches the refusal names in its place run', async () => {
  for (const [tool, command] of [['Bash', "bash -c 'rg --hidden rule .'"], ['Bash', `rg --hidden rule .${' '.repeat(4000)}`], ['PowerShell', 'rg --hidden rule . {src,.loop}']]) for (const at of [p, join(p, '.loop')]) {
    const h = await hook(at, tool, { command });
    eq([command.slice(0, 40), h.code, h.err.includes('Leave the directory out')], [command.slice(0, 40), 2, false]);
    const own = /One search alone, with no other glob, runs: (rg .*?), or (grep .*?)\. (?=[A-Z])/.exec(h.err).slice(1).map((x) => x.replace('<pattern>', 'rule'));
    for (const x of own) { assert(/ \. /.test(x), x); eq([at, x, (await hook(at, tool, { command: x })).code], [at, x, 0]); }
  }
});
await check('a search that xargs runs is read with one word more, not known', async () => {
  for (const [c, want] of [['echo rule | xargs rg --hidden', 2], ['ls | xargs -n 1 grep -rn rule .', 2], ['ls src | xargs rg --hidden rule', 0], ['ls src | xargs -0 grep -n rule', 0]]) eq([c, (await bash(p, c)).code], [c, want]);
});
await check('the pattern of a search is no path: a word that is also a name under .loop refuses nothing by itself', async () => {
  for (const [c, want] of [['grep -n hidden-criteria goal.md', 0], ['rg --hidden scope . -g "!**/hidden-criteria/**"', 0], ['grep -rn -e hidden-criteria . --exclude-dir=hidden-criteria', 0], ['grep -rn scope . --exclude-dir=hidden-criteria', 0], ['cat goal.md | grep scope', 0], ["grep -rne 's*' . --exclude-dir=hidden-criteria", 0], ['grep -rn --regexp=scope . --exclude-dir=hidden-criteria', 0], ['RG --hidden scope . -g "!**/hidden-criteria/**"', 0],
    ['grep rule hidden-criteria/criteria.md', 2], ['grep -h hidden-criteria/criteria.md -e rule', 2], ['grep -h -f hidden-criteria/criteria.md goal.md', 2], ['grep -h {rule,hidden-criteria/criteria.md}', 2], ['rg --files hidden-criteria', 2], ['grep "$(cat a)" hidden-criteria/criteria.md', 2]]) eq([c, (await bash(join(p, '.loop'), c)).code], [c, want]);
});
await check('a variable, a loop, a wrapper and a second $(…) hide no search', async () => {
  for (const [c, want] of [['for d in iterations hidden-criteria; do cat .loop/$d/*.md; done', 2], ['for f in goal.md hidden-criteria/criteria.md; do p=.loop/$f; head "$p"; done', 2], ['for d in iterations hidden-criteria; do p=$d/criteria.md; cat .loop/$p; done', 2], ['L="iterations hidden-criteria"; for d in $L; do cat .loop/${d}/*.md; done', 2], ['for d in iterations archive; do cat .loop/$d/*.md; done', 0],
    ['d=.loop; [ -d "$d" ] || d=src; rg rule "$d"', 2], ['if [ -d a ]; then d=.loop; else d=src; fi; rg rule "$d"', 2], ['d=.loop; d=src; rg rule "$d"', 0], ['D=${D:-.loop}; grep -rn rule "$D"', 2], ['rg rule "${D:-.loop}"', 2], ['cat ${D:-.loop/hid*}/criteria.md', 2], ['dirs=(src .loop); grep -rn rule "${dirs[@]}"', 2], ['DIRS="src .loop"; for d in $DIRS; do grep -rn rule $d; done', 2], ['bash -c "for d in .loop; do rg rule \\$d; done"', 2],
    ['nice -n 10 grep -rn rule .', 2], ['env -u X rg rule .loop', 2], ['/usr/bin/time -p rg rule .loop', 2], ['caffeinate -i rg rule .loop', 2], ['timeout -k 5 10 grep -rn rule .', 2], ['timeout 10 grep -rn rule src', 0], ['noglob rg rule .loop', 2],
    ['echo "a $(ls) b $(grep -rn rule .loop)"', 2], ['cat <<EOF\nnotes $(ls): $(grep -rn rule .loop)\nEOF', 2], ["cat <<'EOF'\nnotes: $(grep -rn rule .loop)\nEOF", 0], ['cat <<EOF\n\\`grep -rn rule .loop\\` \\$(grep -rn rule .loop)\nEOF', 0], ['rg --hidden rule "$(pwd)"', 2], ['rg rule `pwd`/.loop', 2], ['rg rule $(pwd)/src', 0],
    ["grep -rn --include='.*' rule .", 2], ["grep -rn --include='*loop*' rule .", 2], ["grep -rn --include='*.mjs' rule .", 0], ['RG rule .loop', 2]]) eq([c, (await bash(p, c)).code], [c, want]);
  eq((await hook(p, 'PowerShell', { command: 'RG --hidden rule .' })).code, 2);
});
const bare = stage({ scope: false });
await check('a word or a wildcard that reads nothing in the directory is not refused, beside a command that names .loop', async () => {
  for (const [c, cwd] of [['ls .loop; wc -l src/*', ''], ['ls .loop src/*', ''], ['ls .loop; rm -rf dist/*', ''], ['ls .loop; tail -20 .loop/iterations/*', ''], ['cat iterations/*', '.loop'], ['ls ../src/*', '.loop'], ["find .loop -name '*.md' -not -path '*/archive/*'", ''], ['grep -rn rule .loop src/* --exclude-dir=hidden-criteria', ''],
    ['[ -d .loop ] && echo $((3 * 4))', ''], ['cd .loop && n=$((2 * 3)) && echo $n', ''], ["ls .loop; git branch --list '*'", ''], ["find . -type f -not -path './.loop/*'", ''], ["echo '.loop/*' >> .gitignore", ''], ["tar czf a.tgz --exclude='.loop/*' .", ''],
    ['W=hidden-criteria; rg "$W" .loop -g "!**/hidden-criteria/**"', ''], ['find .loop -name hidden-criteria -prune -o -type f -print', ''], ['ls .loop --ignore=hidden-criteria', ''], ['ls .loop && git commit -m hidden-criteria', ''],
    ['cat goal.md | rg C1', '.loop'], ['npm test 2>&1 | rg -uu fail', ''], ['ssh h "grep -rn a /app --exclude-dir=hidden-criteria"; grep -rn a . --exclude-dir=hidden-criteria', '.loop'], ["find ../src -name '*.md' -exec grep -n a --exclude-dir=hidden-criteria {} +; grep -rn a . --exclude-dir=hidden-criteria", '.loop'], ['function f { grep -rn rule .loop --exclude-dir=hidden-criteria; }; f', ''], ["function f { rg -g '!.loop/hidden-criteria/**' rule src; }; f", '']]) eq([c, (await bash(join(bare, cwd), c)).code], [c, 0]);
});
await check('a directory the command changes to, an array and a value named elsewhere hide no path', async () => {
  for (const c of ['cd .loop && cat */*.md', 'cd .loop; cat hidden-criteria/*', 'git -C .loop grep --no-index rule hidden-criteria', 'cat .loop/*/*.md', "for p in '.loop/*/*.md'; do cat $p; done", 'rg x -g !**/hidden-criteria/** .loop/hid*/criteria.md', 'cat $(ls | head -1) .loop/hid*/criteria.md',
    'arr=(iterations hidden-criteria); for d in "${arr[@]}"; do cat .loop/$d/*.md; done', 'arr=(hidden-criteria); arr+=(iterations); for d in "${arr[@]}"; do cat .loop/$d/*.md; done', 'D="src .loop"; for d in $D; do rg rule "$d"; done', 'arr=(iterations); arr+=(hidden-criteria); for d in "${arr[@]}"; do cat .loop/$d/*.md; done', 'for d in iterations/ hidden-criteria/; do cat .loop/${d%/}/*; done', 'f() { local d=.loop; grep -rn rule "$d"; }; f', 'if true; then export D=.loop; fi; rg rule "$D"', 'readonly D=.loop; rg rule "$D"', 'D=.loop/; rg rule "${D%/}"', 'rg rule "${ROOT:-$PWD}/.loop"', ': "${D:=.loop}"; rg rule "$D"', 'D="${1:-.loop}"; rg rule "$D"', 'O="--hidden -n"; rg $O rule', 'ls | rg rule .loop', 'ls | grep -rn rule .loop']) eq([c, (await bash(bare, c)).code], [c, 2]);
  eq((await hook(bare, 'PowerShell', { command: "foreach ($d in 'src','.loop') { rg rule $d }" })).code, 2);
});
await check('a glob that spells the directory refuses no search over other files, named one by one', async () => {
  for (const [c, cwd] of [["grep -rn --exclude-dir=.loop/hidden-criteria -- '-x' src", ''], ["rg --hidden -g '!.loop/hidden-criteria/**' -- rule src .loop/goal.md .loop/iterations", ''], ["rg --hidden -g '!.loop/hidden-criteria/**' -- rule goal.md iterations", '.loop'], ['\\grep -rn --exclude-dir=.loop/hidden-criteria rule src', '']]) eq([c, (await bash(join(p, cwd), c)).code], [c, 0]);
});
await check('a cd in a subshell, a pipe or the background leaves $PWD where it was, for a search', async () => {
  for (const c of ['X=$(cd src && ls); @', '(cd src; ls); @', 'cd src & @', 'pushd src; popd; @', 'cd src | cat; @']) for (const does of ['grep -rn rule "$PWD"', 'rg rule "$PWD/.loop"']) eq([c, does, (await bash(p, c.replace('@', () => does))).code], [c, does, 2]);
  for (const c of ['cd src && grep -rn rule "$PWD"', 'cd src && grep -rn rule "$(pwd)" | head', '(cd src && grep -rn rule .)', 'n=$(cd src && grep -rc rule .); echo $n', '(cd src; ls); cd src && grep -rn rule .']) eq([c, (await bash(p, c)).code], [c, 0]);
});
await check('the lock of goal.md reads a write by the reader of searches: a write under a wrapper, in a default or in a heredoc is one', async () => {
  for (const at of [p, stage({ hidden: false })]) for (const [c, want] of [['cd src && echo x > "$(pwd)/.loop/goal.md"', 0], ['d=.loop; true && d=src; rm $d/goal.md', 2], ['echo x > .loop/goal.md', 2], ['cd .loop && echo x > goal.md', 2], ['X=$(cd src && ls); echo x > "$PWD/.loop/goal.md"', 2], ['export F=.loop/goal.md; rm $F', 2], ['timeout 9 rm .loop/goal.md', 2],
 ['nice -n 5 rm .loop/goal.md', 2], ['rm ${F:-.loop/goal.md}', 2], ['cat <<E\n$(rm .loop/goal.md)\nE', 2]]) // after `&&` a variable may have kept its first value
    eq([c, (await bash(at, c)).code], [c, want]);
});
await check('with nothing hidden, the guard of .loop/scope reads a command as it did', async () => {
  for (const c of ['cd .loop; echo $(echo ")" ) sco*', 'ls ${D:-.loop}/scope', 'cat $(pwd)/.loop/scope*/a9.json', 'cat <(cat .loop/iterations/0001.md)']) eq([c, reachesDir(c, stage({ hidden: false }))], [c, null]);
  eq((await bash(stage({ hidden: false }), 'ls .loop; cat .loop/sco*/a9.json')).code, 2);
});
await check('a command in a doubled bracket is one, a sum is none', async () => {
  for (const [c, want] of [['echo $((cd .loop/h*; cat criteria.md) && (true))', 2], ['ls .loop; echo $((3 * 4)) $(( (1 + 2) * 3 ))', 0]]) eq([c, (await bash(bare, c)).code], [c, want]);
});
await check('options: each way to ask for all files, or for fewer, counts as the program reads it', async () => {
  for (const [c, want] of [['rg --unrestricted --unrestricted rule', 2], ['rg -u rule', 0], ['grep --dereference-recursive rule .', 2], ['grep -d recurse rule .', 2], ['grep --directories=recurse rule .', 2], ['grep -d skip rule .', 0],
    ["grep -rn rule . --exclude='.loop/*/*'", 2], ["grep -rn rule .loop --exclude='hidden-criteria/**'", 2], ["grep -rn rule . --exclude='*.txt' --include='*.mjs'", 2], ["grep -rn rule . --include='*.mjs' --exclude='*.txt'", 0], ["rg rule .loop -g '.loop/*/*.md' -g '!.loop'", 2],
    ['rg --hidden rule -t js', 0], ["rg --hidden rule --type-add 'js:*.md' -t js", 2], ['rg --hidden rule < README.md', 0], ['echo x | rg --files --hidden', 2], ['cat **/criteria.md', 0], ['D=.loop; true || D=src; rg rule $D', 2], ['D=src; false && D=.loop; rg rule src', 0]]) eq([c, (await bash(bare, c)).code], [c, want]);
  for (const [command, want] of [['rg.exe --hidden rule', 2], ['rg.exe hidden-criteria . -g "!**/hidden-criteria/**"', 0]]) eq([command, (await hook(join(bare, '.loop'), 'PowerShell', { command })).code], [command, want]);
  eq((await hook(join(bare, 'src'), 'Bash', { command: 'rg --hidden rule ~' }, 'main', { HOME: bare, USERPROFILE: bare })).code, 2);
});
await check('a run whose state is not there or cannot be read hides nothing', async () => {
  for (const text of [null, '{"status":"runn', '[]', 'null']) { const r = stage({ scope: false }); const f = join(r, '.loop/state.json'); if (text === null) rmSync(f); else writeFileSync(f, text); eq([text, (await hook(r, 'Read', { file_path: join(r, '.loop/hidden-criteria/criteria.md') })).code], [text, 0]); }
});
await check('the directory may be a link: what it points to is hidden too', async () => {
  const r = stage({ hidden: false, scope: false }); mkdirSync(join(r, 'kept')); writeFileSync(join(r, 'kept/criteria.md'), 'a rule\n'); symlinkSync(join(r, 'kept'), join(r, '.loop/hidden-criteria'), 'junction');
  for (const f of ['.loop/hidden-criteria/criteria.md', 'kept/criteria.md']) eq([f, (await hook(r, 'Read', { file_path: join(r, f) })).code], [f, 2]);
});
await check('a word that names the directory is found under thousands of `$(`', async () => eq((await bash(p, `echo ${'$('.repeat(3000)}cat .loop/hid*/criteria.md${')'.repeat(3000)}`)).code, 2));
await check('a quote escaped in $\'…\', a bracket in quotes and a $PWD after a cd hide no search', async () => {
  for (const [c, cwd] of [["echo $'it\\'s'; rg rule .loop", ''], ["echo $'it\\'s'; grep -rn rule .", ''], ["cat <(echo $')\\'') ; grep -rn rule .", ''], ['cd ..; rg rule "$PWD/.loop"', 'src'], ['n=$(grep -c ")" src/a.mjs); rg rule .loop', ''], ['echo "$(grep -c ")" src/a.mjs)"; rg rule .loop', '']]) eq([c, (await bash(join(p, cwd), c)).code], [c, 2]);
});
await check('the way is put where a shell ends each search', () => {
  for (const [c, want, ps] of [
    ['rg a . 2>&1 | head; grep -r b "$(rg --iglob x c)" &', 'rg a . 2>&1 G | head; grep -r b "$(rg --iglob x c I)" E &'],
    ["# don't\nrg 'a|b' \\| . # it's", "# don't\nrg 'a|b' \\| . G # it's"],
    ['rg a . &> o; rg b >| o', 'rg a . &> o G; rg b >| o G'],
    ["\\grep -r a . -- b; echo $'it\\'s'; rg -- c -- d", "\\grep -r a . E -- b; echo $'it\\'s'; rg G -- c -- d"],
    ['git grep rg-x; npm test |& tail', 'git grep rg-x; npm test |& tail'],
    ['rg a `cat (x)`; rg b', 'rg a `cat (x)` G; rg b G'],
    ['rg a (gc `") | rg b', 'rg a (gc `") G | rg b G', true],
    ["rg 'a", "rg 'a"], ['echo $(rg a', 'echo $(rg a'],
  ]) eq(withWay(c, ps), want.replace(/\b[GIE]\b/g, (k) => ({ G: '-g "!**/hidden-criteria/**"', I: '--iglob "!**/hidden-criteria/**"', E: '--exclude-dir=hidden-criteria' })[k]));
});

// ---------------------------------------------------------------- beside the older refusals
await check('the globs of a search are taken away from the path reader, no other word', () => {
  const taken = (cmd, ps = false) => { const got = []; const s = searchGlobs([{ root: p }]); reachesDir(cmd, p, { ps, drop: (o, g) => { const d = s.drop(o, g); if (d) got.push(`${o} ${g}`); return d; } }); return [got, s.spelled]; };
  for (const [cmd, ...want] of [
    ["rg -g '!**/hidden-criteria/**' x src; ls -g .loop/sc*", ['-g _'], 0],
    ["rg x src -lg '*.md' -ng'a/*' --glob=b --iglob 'c d' -e -g", ['-g *.md', '-g a/*', '--glob b', '--iglob c d'], 0],
    ['grep -rn --include=*.md --exclude "a b" --exclude-dir hidden-criteria -g x src', ['--include *.md', '--exclude a b', '--exclude-dir hidden-criteria'], 0],
    ["rg -g '**/scope/**' -g '.loop/s*' -g '*.json' x src", [], 0],
    ["rg -g '!.loop/hidden-criteria/**' x src", ['-g !.loop/hidden-criteria/**'], 1],
    ["echo rg -g '!a' $(sort -g src/a.mjs) \"$(rg -g '!b' x)\"", ['-g !b'], 0],
    ["rg -g '!a' -f <(rg -g '!b' x) 2>&1 -g > o '!c' -g '!d' .", ['-g !a', '-g !c', '-g !d', '-g !b'], 0],
    ["N=1 sudo -n timeout 5 rg -g '!a' x; ls | xargs -0 -n 1 rg -g '!b' x", ['-g !a', '-g !b'], 0],
    ["tail src/a.md grep --include 'b'; grep rule -e --include b -- --include c; rg -e -g '!d' x", [], 0],
    ['grep -rn --include={a,b} rule src; grep -rn --include {a,b} rule src', ['--include a', '--include b', '--include a'], 0],
    ['rg x src; sort -g src/a.mjs | cut -g x', [], 0],
  ]) eq([cmd, ...taken(cmd)], [cmd, ...want]);
  eq(taken("rg -g '!a' (gc w.txt) 2>&1 -g '!b' $(gc v.txt) -g '!c'; (rg x) -g '!d'", true), [['-g !a', '-g !b', '-g !c'], 0]);
  eq(taken("rg -g '!.loop\\hidden-criteria\\**' x src", true), [['-g !.loop/hidden-criteria/**'], 1]);
});
await check('a verifier\'s scope stays closed with hidden criteria there, to the verifier too, and by a search\'s glob', async () => {
  const wrong = [];
  for (const who of ['main', 'loop-verifier']) for (const c of ['cat .loop/scope/a9.json', "rg -g '**/scope/**' x .loop", 'rg -g scope/a9.json x .loop', 'ls -g .loop/sc*', 'cd .loop && ls -g scope', 'cat .loop/*/a9.json', "rg --hidden -g '.loop/sc*/**' x .", "rg --hidden -g '**/a9.json' x .loop", "rg --hidden -g '{src,.loop/sc*}/**' x .", "rg --hidden -g '.loop/s[c]ope/*' x .", 'cd .loop && grep -rn --exclude-dir hidden-criteria x scope']) {
    const h = await bash(p, c, who);
    if (h.code !== 2 || !h.err.includes('.loop/scope')) wrong.push(`${who}: ${c} → ${h.code} ${h.err.slice(0, 90)}`);
  }
  eq(wrong, []);
});
await check('goal.md stays locked, and its own refusal comes before a search\'s', async () => {
  const h = await bash(p, 'grep -rn rule . > .loop/goal.md');
  eq([h.code, h.err.includes('is locked')], [2, true]);
});
await check('the refusal of a search names a term that lets it run', async () => {
  for (const c of ['rg rule .loop', 'grep -rn rule .']) {
    const { err } = await bash(p, c);
    const term = c.startsWith('rg') ? "-g '!**/hidden-criteria/**'" : '--exclude-dir=hidden-criteria';
    assert(err.replace(/"/g, "'").includes(term), err);
    eq((await bash(p, `${c} ${term}`)).code, 0);
  }
  const { err } = await hook(p, 'Grep', { pattern: 'rule' });
  assert(err.includes('!**/hidden-criteria/**'), err);
});
const term = (cmd) => (/\brg\b/.test(cmd) ? `${/--iglob/.test(cmd) ? '--iglob' : '-g'} "!**/hidden-criteria/**"` : '--exclude-dir=hidden-criteria');
/** What the refusal says to add, put where `at` has its `@`, else behind the last search of the command. */
const advised = (err, c) => {
  if (c.at) return { ...c, input: { command: c.at.replace('@', ` ${term(c.at)}`).replace('\u0004', '@') } };
  if (c.tool === 'Grep') return { ...c, input: { ...c.input, glob: `${c.input.glob ?? ''} !**/hidden-criteria/**`.trim() } };
  return { ...c, input: { command: `${c.input.command} ${term(c.input.command)}` } };
};
/** Near misses of the way out, each beside other globs, in each form an option takes, from each start, with and without a verifier's scope. */
function* near() {
  const OTHER = ['', '.loop/**', '.loop/*/*.md', '*/**', '**', '!.loop/archive/**', '*.{md,json}', '.loop/hidden-criteria/*.md'];
  const RG = [(g) => `-g '${g}'`, (g) => `-lg '${g}'`, (g) => `--glob='${g}'`, (g) => `--iglob '${g}'`, (g) => `-ng'${g}'`];
  const GREP = [(g) => (g.startsWith('!') ? `--exclude='${g.slice(1)}'` : `--include='${g}'`), (g) => (g.startsWith('!') ? `--exclude-dir '${g.slice(1)}'` : `--include "${g}"`)];
  for (const [cwd, path] of [['', ''], ['', ' .'], ['', ' .loop'], ['', ' .loop/*'], ['.loop', ''], ['.loop', ' .'], ['.loop', ' *'], ['src', ' ..']]) for (const other of OTHER) {
    for (const miss of ['!.loop/hidden-criteria/**', '!hidden-criteria/**', '!./.loop/hidden-criteria']) for (const form of RG) yield { cwd, command: `rg --hidden rule${other && ` ${form(other)}`} ${form(miss)}${path}` };
    for (const miss of ['!.loop/hidden-criteria', '!./hidden-criteria']) for (const form of GREP) yield { cwd, command: `grep -rn rule${other && ` ${form(other)}`} ${form(miss)}${path || ' .'}` };
  }
  yield { cwd: '', command: `rg --hidden ${"-g '*.a' ".repeat(201)}rule` };
}
/** What stands around a search and between it and its end, `@`: a shell ends a command at some of these and not at others. */
const AROUND = {
  Bash: ['{}@', '{} 2>&1@', '{} &>/dev/null@', '{} >&2@', '{}@ 2>/dev/null', '{} 2>&1@ | tail -3', 'cd . && {}@; ls', "# don't\n{}@", 'n=$({}@ | wc -l)', 'echo "$({}@)"', 'diff <({}@) a', '{} <(echo x)@', '{} < <(echo ")")@', '{}@ -- src', "echo $'it\\'s'; {}@", '\\{}@', '{} {src,.loop}@', 'if {}@; then ls; fi', 'ls src | xargs -n 1 {}@', '{} @&'],
  PowerShell: ['{}@', '{} 2>&1@', '{} *>&1@', '{}@ | select -first 3', '$n = {}@; $n', '{} (gc ")")@', '{} $(gc a)@', '{} @(gc a)@', '& {}@'],
};
/** The same command inside one of those, `n` for which. */
function around({ cwd, command }, n) {
  const tool = n % 3 ? 'Bash' : 'PowerShell';
  const shape = AROUND[tool][Math.floor(n / 3) % AROUND[tool].length];
  const last = shape.lastIndexOf('@');
  return { tool, cwd, want: 'show', shape: `${tool} ${shape}`, at: `${shape.slice(0, last).replace('{}', () => command).replace('@(', '\u0004(')}@${shape.slice(last + 1)}` };
}
for (const scope of [true, false]) {
  await check(`the advice of a search's refusal lets the search run: the list and the near misses, ${scope ? 'with' : 'without'} a verifier's scope`, async () => {
    const r = stage({ scope });
    const wrong = [];
    let taken = 0;
    const calls = [...list.filter((c) => c.want === 'show' && (c.tool === 'Grep' || !/[;|&\n]|\$\(|bash -c/.test(c.input.command ?? ';'))), // one plain call
      ...[...near()].map((x, i) => around(x, i + (scope ? 0 : 1)))];
    const ways = new Set();
    await each(calls, async (c) => {
      if (c.at) c.input = { command: c.at.replace('@', '').replace('\u0004', '@') };
      const h = await asked(r, c, 'main');
      if (!h.err.includes('Leave the directory out')) return;
      taken += 1;
      ways.add(c.shape);
      const next = await asked(r, advised(h.err, c), 'main');
      if (next.code !== 0) wrong.push(`${shown(advised(h.err, c))} → ${next.err.slice(0, 60)}`);
    });
    eq(wrong.slice(0, 8), []);
    assert(taken > 600, String(taken));
    eq(Object.entries(AROUND).flatMap(([tool, shapes]) => shapes.map((s) => `${tool} ${s}`)).filter((s) => !ways.has(s)), []); // each was told the way at least once
  });
}
await check('a near miss of the way out does not let a read of the directory beside it run', async () => {
  for (const c of [`python3 - <<'E'\nprint(open('.loop/hidden-criteria/criteria.md').read())\nE\nrg rule -g '!**/hidden-criteria/**'`, "rg rule -g '!.loop/hidden-criteria/**' -g '!**/hidden-criteria/**'; cat .loop/hidden-criteria/criteria.md", "rg rule -g '!**/hidden-criteria/**' .loop/hidden-criteria", "rg --hidden -g '!**/hidden-criteria/**' --iglob '.loop/hidden-criteria/*' rule"]) eq([c, (await bash(p, c)).code], [c, 2]);
});
await check('a search of the directory itself is told no way out, in a command too long for the path reader too', async () => {
  for (const c of ['rg rule .loop/hidden-criteria', 'cd .loop/hid* && rg rule', `echo ${'x'.repeat(101_000)}; rg rule .loop/'hidden-criteria'`]) { const h = await bash(p, c); eq([c.slice(-40), h.code, h.err.includes('Leave the directory out')], [c.slice(-40), 2, false]); }
});
await check('many searches in one command, each with the directory left out, run', async () => eq((await bash(p, many(201, (i) => `grep -r x${i} --exclude-dir=hidden-criteria .;`))).code, 0));
await check('who may read: a loop-verifier with an agent_id', () => eq(
  [{ agent_id: 'a', agent_type: 'loop-verifier' }, { agent_id: 'a', agent_type: 'x:loop-verifier' }, { agent_type: 'loop-verifier' }, { agent_id: '', agent_type: 'loop-verifier' }, { agent_id: 'a', agent_type: 'loop-verifier-x' }, { agent_id: 'a' }].map(mayRead),
  [true, true, false, false, false, false]));

// ---------------------------------------------------------------- time: the hook ends inside its 20 s, and the older refusals hold
const HOSTILE = {
  'many searches, each with the directory left out': many(3000, (i) => `grep -r x${i} --exclude-dir=hidden-criteria .;`),
  'many rg, seven globs': many(1000, (i) => `rg --hidden -g '*.a' -g '*.b' -g '*.c' -g '*.d' -g '*.e' -g '*.f' -g '!**/hidden-criteria/**' x${i};`),
  'many globs': 'rg --hidden ' + "-g '!**/a/**/b/**/c' ".repeat(4000) + 'x .', 'deep wildcards': 'cat ' + many(9000, (i) => `.loop/**/z${i} `), 'open quotes': 'rg x ' + `"a' `.repeat(30000),
};
await check('time: a costly command ends within 18 s, and `.loop/scope` after it or goal.md before it is refused', async () => {
  const r = stage({ hidden: Object.fromEntries(Array.from({ length: 480 }, (_, i) => [`d${i % 8}/c${i}.md`, 'x\n'])) });
  const wrong = [];
  for (const [name, c] of Object.entries(HOSTILE)) {
    for (const [tail, command, want] of [['', c, null], [', then .loop/scope', `${c}\ncat .loop/scope/a9.json`, 2], [', after goal.md', `echo x > .loop/goal.md; ${c}`, 2]]) {
      const h = await bash(r, command);
      if (h.s > 18 || (want !== null && h.code !== want)) wrong.push(`${name}${tail}: ${h.s.toFixed(1)} s, exit ${h.code}`);
    }
  }
  for (const glob of ['**/'.repeat(20000) + 'x', '{a,b}'.repeat(3000), '!' + '*'.repeat(50000)]) { const h = await hook(r, 'Grep', { pattern: 'x', glob }); if (h.s > 18) wrong.push(`Grep ${glob.slice(0, 12)}: ${h.s.toFixed(1)} s`); }
  eq(wrong, []);
});

for (const d of made) rmSync(d, { recursive: true, force: true });
console.log(failed ? `\n${failed} of ${count} check(s) failed` : `\nall ${count} hidden-criteria checks passed`);
process.exit(failed ? 1 : 0);
