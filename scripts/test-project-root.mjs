#!/usr/bin/env node
/**
 * test-project-root — a hook answers for the project, wherever in it the session stands. It starts the hook files themselves.
 * Every call is asked with `cwd` at the project's root, in src/ and in src/deep/, on a fresh copy each time, and the exit code, both
 * outputs and every file of the project afterwards have to be the same. `at root` holds the root's own answer (`want`), so that
 * "the same" is never "all let through". Then calls from outside the project and from a project beside it; from a package with a
 * store of its own; below a store with no run; by paths relative to where the session stands; and on a project nested in this one.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, symlinkSync, writeFileSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..')); // memory-recall runs only by its real path
const top = realpathSync(mkdtempSync(join(tmpdir(), 'roots-')));
let made = 0;

const GOAL = `# Goal
Epic: e

## Success criteria
- [ ] C1 — x
      Done when: \`node test/a.test.mjs\` exits 0
      Evidence: \`test/a.test.mjs\`
      Sites: none (one)

## Global boundaries
- Do not touch: \`src/legacy/**\`
`;
const state = (over) => ({ run_id: 'r1', status: 'running', tier: 'medium', iteration: 1, max_iterations: 9, epic: 'e', backlog_item: 1, scope_record: 'required', history: [], ...over });

/** A project under its own directory of `top`, so that its name is the same length for every place asked from. */
function project(over = {}, extra = {}) {
  const at = join(top, `t${String(made++).padStart(4, '0')}`, 'proj');
  const put = (f, text) => { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), text); };
  put('.loop/goal.md', GOAL); put('.loop/state.json', JSON.stringify(state(over), null, 2) + '\n');
  put('.loop/run.json', JSON.stringify({ epic: 'e', hands_off: true, order: [1], human_gates: [], budget: null }) + '\n');
  put('.loop/epics/e/backlog.md', '| # | Sub-goal | Status |\n|---|---|---|\n| 1 | one | designed |\n');
  put('.loop/memory/learnings/_index.md', '# Learnings index\n\n## gotcha\n- L-001 [gotcha][widget] flux capacitor overheats in the widget parser\n');
  put('.loop/memory/learnings/gotchas.md', '### L-001 [gotcha][widget] flux capacitor overheats\n\nCool the widget parser.\n');
  put('.loop/iterations/0001.md', '# 1\n- **Recall:** none\n'); put('.loop/scope/old.json', '{}');
  put('test/a.test.mjs', 'ok\n'); put('src/legacy/z.js', 'z\n'); put('src/b.js', 'b\n'); put('src/deep/c.js', 'c\n');
  for (const [f, text] of Object.entries(extra)) put(f, text);
  return at;
}

const files = (dir, at = '') => Object.fromEntries(readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => {
  const f = at ? `${at}/${e.name}` : e.name;
  return e.isDirectory() ? [[f + '/', ''], ...Object.entries(files(dir, f))] : [[f, readFileSync(join(dir, f), 'utf8')]];
}));

const ask = (hook, payload) => new Promise((done) => {
  const env = { ...process.env }; for (const k of Object.keys(env)) if (k.startsWith('LOOP_')) delete env[k];
  const p = spawn('node', [join(ROOT, 'hooks', `${hook}.mjs`)], { env, cwd: payload.cwd });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code) => done({ code, out, err }));
  p.stdin.end(JSON.stringify(payload));
});

const edit = (tool, f, more = {}) => (at) => ({ hook: 'boundary-gate', hook_event_name: 'PreToolUse', tool_name: tool,
  tool_input: { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: join(at, f), ...(tool === 'Write' ? { content: 'n' } : tool === 'MultiEdit' ? { edits: [{ old_string: 'o', new_string: 'n' }] } : { old_string: 'o', new_string: 'n' }), ...more } });
const shell = (tool, cmd) => (at) => ({ hook: 'boundary-gate', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command: cmd(at) } });
const read = (tool, ti) => (at) => ({ hook: 'boundary-gate', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: ti(at) });
const agent = (type, more) => () => ({ hook: 'agent-track', agent_type: type, agent_id: 'a1', ...more });
const HID = { '.loop/hidden-criteria/h.md': 'H1 marzipan\n' };
const CONF = { '.loop/config.json': '{"shell":{"gitBash":false}}\n' };
const critic = '## Verdict: REVISE\n\n### Findings\n- **Finding 1 (major):** a thing\n';

const cases = [];
const add = (name, call, want, over, extra) => cases.push({ name, call, want, over, extra });
for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
  for (const f of ['src/legacy/z.js', '.loop/scope/a.json', '.loop/critique/r1.md', '.loop/epics/e/rulings/r.md', '.loop/goal.md', '.loop/lock.json']) add(`${tool} ${f}`, edit(tool, f), 2);
  for (const f of ['src/b.js', '.loop/iterations/0002.md', '.loop/epics/e/backlog.md']) add(`${tool} ${f}`, edit(tool, f), 0);
  add(`${tool} hidden`, edit(tool, '.loop/hidden-criteria/h.md'), 2, {}, HID);
}
add('Write state done', edit('Write', '.loop/state.json', { content: JSON.stringify(state({ status: 'done' })) }), 2);
add('Write state, marker dropped', edit('Write', '.loop/state.json', { content: JSON.stringify(state({ scope_record: undefined })) }), 2);
add('Write state kept', edit('Write', '.loop/state.json', { content: JSON.stringify(state({ iteration: 2 })) }), 0);
add('Edit state done', edit('Edit', '.loop/state.json', { old_string: '"running"', new_string: '"done"' }), 2);
add('Do not touch, run stopped', edit('Write', 'src/legacy/z.js'), 0, { status: 'stopped-user' });
for (const tool of ['Bash', 'Monitor', 'PowerShell']) {
  add(`${tool} reads a scope`, shell(tool, (at) => `cat ${at}/.loop/scope/old.json`), 2);
  add(`${tool} writes a scope`, shell(tool, (at) => tool === 'PowerShell' ? `Set-Content ${at}/.loop/scope/n.json x` : `echo x > ${at}/.loop/scope/n.json`), 2);
  add(`${tool} writes the goal`, shell(tool, (at) => tool === 'PowerShell' ? `Set-Content ${at}/.loop/goal.md x` : `echo x > ${at}/.loop/goal.md`), 2);
  add(`${tool} goes to the root and reads a scope`, shell(tool, (at) => tool === 'PowerShell' ? `Set-Location ${at}; Get-Content .loop/scope/old.json` : `cd ${at} && cat .loop/scope/old.json`), 2);
  const ps = tool === 'PowerShell';
  // No text of these spells the directory: what they reach is known only by where they run and what is there.
  add(`${tool} writes a scope from inside the store`, shell(tool, (at) => ps ? `cd ${at}/.loop; '{}' > scope/n.json` : `cd ${at}/.loop && echo {} > scope/n.json`), 2);
  add(`${tool} reads a scope by a wildcard`, shell(tool, (at) => `cat ${at}/.loop/sc*/old.json`), 2);
  add(`${tool} writes the goal from inside the store`, shell(tool, (at) => ps ? `cd ${at}/.loop; 'x' > goal.md` : `cd ${at}/.loop && echo x > goal.md`), 2);
  add(`${tool} reads a hidden file by a wildcard`, shell(tool, (at) => `cat ${at}/.loop/hid*/h.md`), 2, {}, HID);
  add(`${tool} reads a hidden file from inside the store`, shell(tool, (at) => ps ? `cd ${at}/.loop; cat hidden-criteria/h.md` : `cd ${at}/.loop && cat hidden-criteria/h.md`), 2, {}, HID);
  add(`${tool} searches with the hidden directory left out`, shell(tool, (at) => `rg -g '!.loop/hidden-criteria' x ${at}/src`), 0, {}, HID);
  add(`${tool} spells the hidden directory in a glob and once more`, shell(tool, (at) => `rg -g '!.loop/hidden-criteria' x ${at}/src; node -e "f('.loop/hidden-criteria')"`), 2, {}, HID);
  add(`${tool} reads the state by a wildcard`, shell(tool, (at) => `cat ${at}/.loop/st*.json`), 0, {}, HID);
  add(`${tool} reads the goal from inside the store`, shell(tool, (at) => ps ? `cd ${at}/.loop; cat goal.md` : `cd ${at}/.loop && cat goal.md`), 0, {}, HID);
  add(`${tool} writes beside the store`, shell(tool, (at) => ps ? `cd ${at}/src; 'x' > scope.json` : `cd ${at}/src && echo x > scope.json`), 0);
  add(`${tool} reads a hidden file`, shell(tool, (at) => `cat ${at}/.loop/hidden-criteria/h.md`), 2, {}, HID);
  add(`${tool} reads the state`, shell(tool, (at) => `cat ${at}/.loop/state.json`), 0);
}
add('Bash switched off', shell('Bash', () => 'git status'), 2, {}, CONF);
add('PowerShell, Bash switched off', shell('PowerShell', () => 'git status'), 0, {}, CONF);
add('Read hidden', read('Read', (at) => ({ file_path: `${at}/.loop/hidden-criteria/h.md` })), 2, {}, HID);
add('Grep over the project', read('Grep', (at) => ({ pattern: 'marz', path: at, output_mode: 'content' })), 2, {}, HID);
for (const t of ['plan-critic', 'tenth-man-arbiter']) {
  const spawnOf = (ti) => () => ({ hook: 'boundary-gate', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: `loop-engineering:${t}`, prompt: 'p', ...ti } });
  add(`${t} with a name`, spawnOf({ name: 'x' }), 2); add(`${t} without`, spawnOf({}), 0);
}
add('agent starts', agent('general-purpose', { hook_event_name: 'SubagentStart' }), 0);
add('critic hands back', agent('loop-engineering:plan-critic', { hook_event_name: 'PostToolUse', tool_name: 'SubagentHandback', tool_input: { message: critic } }), 0);
add('critic stops', agent('loop-engineering:plan-critic', { hook_event_name: 'SubagentStop', last_assistant_message: critic }), 0);
add('verifier stops', agent('loop-engineering:loop-verifier', { hook_event_name: 'SubagentStop', last_assistant_message: '## Verdict: APPROVE\n\nC1 holds.\n' }), 0);
const stop = (hook) => () => ({ hook, hook_event_name: 'Stop', stop_hook_active: false });
add('stop in an open run', stop('run-gate'), 2);
add('stop while an agent runs', stop('run-gate'), 0, {}, { '.loop/.agents-running/s1/a9': '' });
add('stop, stuck without memory', stop('memory-gate'), 2, { status: 'stuck', epic: undefined, backlog_item: undefined }, { '.loop/run.json': '', '.loop/memory/scratch/run.md': '- [gotcha][x] a note not yet distilled\n' });
add('stop, running', stop('memory-gate'), 0);
add('session starts', () => ({ hook: 'loop-reminder', hook_event_name: 'SessionStart', source: 'startup' }), 0);
add('a prompt recalls', () => ({ hook: 'memory-recall', hook_event_name: 'UserPromptSubmit', prompt: 'why does the flux capacitor overheat in the widget parser?' }), 0);

const PLACES = ['', 'src', 'src/deep'];
const wrong = [];
/** One answer, with what differs between two copies by nature written the same way. */
async function answer(c, place) {
  const at = project(c.over, c.extra);
  const before = files(at);
  const { hook, ...payload } = c.call(at);
  const r = await ask(hook, { session_id: 's1', cwd: join(at, place), ...payload });
  const after = files(at);
  const plain = (s) => s.split(at).join('<P>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<T>');
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((f) => before[f] !== after[f]).sort().map((f) => `${f}: ${plain(after[f] ?? 'gone')}`);
  return { code: r.code, out: plain(r.out), err: plain(r.err), changed };
}
const spoke = { out: 0, wrote: 0 };
async function one(c) {
  const [root, ...rest] = await Promise.all(PLACES.map((p) => answer(c, p)));
  if (root.code !== c.want) wrong.push(`${c.name}: at the root exit ${root.code}, not ${c.want}`);
  if (root.out) spoke.out += 1; if (root.changed.length) spoke.wrote += 1;
  rest.forEach((r, i) => {
    const d = ['code', 'out', 'err', 'changed'].filter((k) => JSON.stringify(r[k]) !== JSON.stringify(root[k]));
    if (d.length) wrong.push(`${c.name}: from ${PLACES[i + 1]} ${d.map((k) => `${k} ${JSON.stringify(r[k]).slice(0, 90)} for ${JSON.stringify(root[k]).slice(0, 90)}`).join('; ')}`);
  });
}

/** From outside, and from another running project: the edit tools and the shell are held to the project of the file they name. */
async function outside(c, from) {
  const at = project(c.over, c.extra);
  const cwd = from === 'parent' ? dirname(at) : project();
  const { hook, ...payload } = c.call(at);
  const r = await ask(hook, { session_id: 's1', cwd, ...payload });
  if (r.code !== c.want) wrong.push(`${c.name}: from ${from} exit ${r.code}, not ${c.want}`);
}
const named = cases.filter((c) => /^(Edit|Write|MultiEdit|NotebookEdit|Do not|Bash (reads|writes|goes|searches|spells)|Monitor (reads|writes|goes|searches|spells)|PowerShell (reads|writes|goes|searches|spells)|Read|Grep)/.test(c.name));

/** `.loop` as a link to a directory outside the project, from the root and from below. */
async function linked(c, place) {
  const at = project(c.over, c.extra);
  renameSync(join(at, '.loop'), join(dirname(at), 'store')); symlinkSync(join(dirname(at), 'store'), join(at, '.loop'));
  const { hook, ...payload } = c.call(at);
  const r = await ask(hook, { session_id: 's1', cwd: join(at, place), ...payload });
  if (r.code !== c.want) wrong.push(`${c.name}: .loop a link, from ${place || 'the root'} exit ${r.code}, not ${c.want}`);
}
/** A directory of the project with a `.loop/` of its own and no run in it (a store alone): the hook works on that one, and an edit is still held to the project of its file. */
async function store(c) {
  const at = project(c.over, { ...c.extra, 'pkg/.loop/memory/note.md': 'x' });
  const { hook, ...payload } = c.call(at);
  const r = await ask(hook, { session_id: 's1', cwd: join(at, 'pkg'), ...payload });
  if (r.code !== c.want) wrong.push(`${c.name}: from a package with a store exit ${r.code}, not ${c.want}`);
}
/** No project anywhere: no hook says or writes a thing, but for an edit of a record by its path, refused before the first run too, as in 1.4.1. */
async function nowhere(c) {
  const at = join(top, `n${String(made++).padStart(4, '0')}`, 'src'); mkdirSync(at, { recursive: true });
  const { hook, ...payload } = c.call(at);
  const r = await ask(hook, { session_id: 's1', cwd: at, ...payload });
  if (/(scope\/a\.json|critique\/r1\.md|rulings\/r\.md|^Write state done)$/.test(c.name)) { if (r.code !== 2) wrong.push(`${c.name}: with no project exit ${r.code}, not 2`); return; }
  if (r.code || r.out || r.err || Object.keys(files(at)).length) wrong.push(`${c.name}: with no project exit ${r.code} ${r.out}${r.err}`.slice(0, 200));
}
/** The hooks that read no path, from that package: they work on its store. No word of the run above it, and none of its files changed. */
async function own(c) {
  const at = project(c.over, { ...c.extra, 'pkg/.loop/memory/note.md': 'x' });
  const before = files(at);
  const { hook, ...payload } = c.call(at);
  const r = await ask(hook, { session_id: 's1', cwd: join(at, 'pkg'), ...payload });
  const after = files(at);
  const above = Object.keys({ ...before, ...after }).filter((f) => !f.startsWith('pkg/') && before[f] !== after[f]);
  if (r.code || /Open (loop|epic run)|L-001/.test(r.out) || above.length) wrong.push(`${c.name}: from a package with a store exit ${r.code} ${above} ${r.out}${r.err}`.slice(0, 200));
}
/** Below a `.loop/` that holds no state (a workspace's store, or a project between two runs): the hooks that read no path say and write nothing. */
async function stateless(c) {
  const at = project(c.over, c.extra);
  rmSync(join(at, '.loop/state.json'));
  const before = files(at);
  const { hook, ...payload } = c.call(at);
  const r = await ask(hook, { session_id: 's1', cwd: join(at, 'src'), ...payload });
  if (r.code || r.out || r.err || JSON.stringify(files(at)) !== JSON.stringify(before)) wrong.push(`${c.name}: below a store with no run exit ${r.code} ${r.out}${r.err}`.slice(0, 200));
}
/** A path of an edit or a command starts where the session stands. `cwd` is src/, or what the case says; the last ones name a file of a project nested in this one, whose records are a fixture to write. */
const NEST = { 'fixtures/f/.loop/state.json': JSON.stringify(state()) + '\n', 'fixtures/f/.loop/goal.md': GOAL, 'fixtures/f/src/legacy/z.js': 'z\n' };
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const write = (file_path, content = 'n') => ({ tool_name: 'Write', tool_input: { file_path, content } });
const PKG = { 'pkg/.loop/memory/note.md': 'x', '.loop/goal.md': GOAL + '- Do not touch: `pkg/sub/**`\n' };
const relatives = [
  [write('sub/x.js'), 2, 'pkg', PKG], [write('pkg/sub/x.js'), 2, '', PKG], [write('y.js'), 0, 'pkg', PKG], [write('../src/legacy/z.js'), 2, 'pkg', PKG],
  [write('legacy/z.js'), 2], [write('../.loop/scope/a.json'), 2], [write('../.loop/critique/r1.md'), 2], [write('../.loop/goal.md'), 2],
  [write('../.loop/state.json', JSON.stringify(state({ status: 'done' }))), 2], [write('b.js'), 0], [write('src/legacy/z.js'), 0], [write('.loop/goal.md'), 0], [write('.loop/lock.json'), 0],
  [bash('echo x > ../.loop/goal.md'), 2], [bash('cat ../.loop/sc*/old.json'), 2], [bash('cd .. && cat .loop/sc*/old.json'), 2], [bash('cd .. && echo x > .loop/goal.md'), 2],
  [bash('cat ../.loop/hid*/h.md'), 2, 'src', HID], [bash('cd ../.loop && echo {} > scope/a.json'), 2], [bash('cat ../../.loop/sc*/old.json'), 2, 'src/deep'], [bash('cat .loop/sc*/old.json'), 0],
  [bash('cat ../fixtures/f/.loop/sc*/a.json'), 0, 'src', { ...NEST, 'fixtures/f/.loop/scope/a.json': '{}' }], [bash('cat fixtures/f/.loop/sc*/a.json'), 0, '', { ...NEST, 'fixtures/f/.loop/scope/a.json': '{}' }],
  [bash('echo x > .loop/goal.md'), 0], [bash('cat ../.loop/state.json'), 0], [bash('cat ../.loop/hidden-criteria/h.md'), 2, 'src', HID],
  ...['', 'src'].flatMap((at) => ['scope/a.json', 'critique/r1.md', 'epics/e/rulings/r.md'].map((f) => [write(`${at ? '../' : ''}fixtures/f/.loop/${f}`), 0, at, NEST])),
  ...['', 'src'].flatMap((at) => [[write(`${at ? '../' : ''}fixtures/f/src/legacy/z.js`), 0, at, NEST], [write(`${at ? '../' : ''}fixtures/f/.loop/state.json`, JSON.stringify(state({ status: 'done' }))), 0, at, NEST]]),
];
async function relativePath([call, want, at = 'src', extra = {}]) {
  const p = project({}, extra);
  const r = await ask('boundary-gate', { session_id: 's1', cwd: join(p, at), hook_event_name: 'PreToolUse', ...call });
  if (r.code !== want) wrong.push(`${call.tool_name} ${call.tool_input.command ?? call.tool_input.file_path} from ${at || 'the root'}: exit ${r.code}, not ${want}`);
}
/** A `Do not touch:` line holds by the name it gives, a linked directory's too. */
async function linkedDirectory(name) {
  const at = project({}, { '.loop/goal.md': `${GOAL}- Do not touch: \`${name}/**\`\n`, 'real/z.js': 'z\n' });
  symlinkSync(join(at, 'real'), join(at, 'link'));
  for (const f of ['link/z.js', ...(name === 'real' ? ['real/z.js'] : [])]) {
    const r = await ask('boundary-gate', { session_id: 's1', cwd: at, hook_event_name: 'PreToolUse', ...write(join(at, f)) });
    if (r.code !== 2) wrong.push(`Write ${f} under Do not touch: ${name}/**: exit ${r.code}, not 2`);
  }
}
const quiet = cases.filter((c) => c.call('/x').hook !== 'boundary-gate');
/** From a directory with a store and no run, a command whose first `cd` goes into a running project below it: the hidden criteria are held there. */
const FROM_STORE = ['Bash', 'Monitor', 'PowerShell'].flatMap((tool) => [
  ['cd proj && cat .loop/hid*/h.md', 2], ['cd proj/.loop && cat hidden-criteria/h.md', 2], ['cd proj/.loop && cat hid*/h.md', 2], ['cd proj && cat .loop/sc*/old.json', 2],
  ['cd proj/.loop && echo x > scope/n.json', 2], ['cd proj && cat .loop/st*.json', 0], ['cd proj/.loop && cat goal.md', 0], ['cd proj && cat src/a.js', 0],
].map(([cmd, want]) => [tool, tool === 'PowerShell' ? cmd.replace(' && ', '; ') : cmd, want]));
async function aboveInStore([tool_name, command, want]) {
  const w = realpathSync(mkdtempSync(join(top, 'w-')));
  mkdirSync(join(w, '.loop', 'memory'), { recursive: true });
  renameSync(project({}, HID), join(w, 'proj'));
  const r = await ask('boundary-gate', { session_id: 's1', cwd: w, hook_event_name: 'PreToolUse', tool_name, tool_input: { command } });
  if (r.code !== want) wrong.push(`${tool_name} ${command}: from a store with no run above the project, exit ${r.code}, not ${want}`);
}
const jobs = [...FROM_STORE.map((c) => () => aboveInStore(c)), ...named.flatMap((c) => ['', 'src'].map((p) => () => linked(c, p))), ...named.map((c) => () => store(c)), ...quiet.flatMap((c) => [() => own(c), () => stateless(c)]), ...relatives.map((c) => () => relativePath(c)), () => linkedDirectory('link'), () => linkedDirectory('real'), ...cases.map((c) => () => nowhere(c)), ...cases.map((c) => () => one(c)), ...named.flatMap((c) => ['parent', 'beside'].map((f) => () => outside(c, f)))];
await Promise.all(Array.from({ length: 6 }, async () => { while (jobs.length) await jobs.shift()(); }));
rmSync(top, { recursive: true, force: true });
// A hook that does nothing answers the same from every place: how many cases heard a word and left a file is held too.
if (spoke.out !== 2) wrong.push(`${spoke.out} cases put something in the context at the root, not 2`);
if (spoke.wrote !== 50) wrong.push(`${spoke.wrote} cases wrote a file at the root, not 50`);
for (const w of wrong.sort()) console.log(`  FAIL  ${w}`);
const asked = cases.length * PLACES.length + named.length * 5 + quiet.length * 2 + relatives.length + cases.length + 3 + FROM_STORE.length;
console.log(wrong.length ? `\n${wrong.length} of ${asked} check(s) failed` : `\nall ${asked} project-root checks passed`);
process.exit(wrong.length ? 1 : 0);
