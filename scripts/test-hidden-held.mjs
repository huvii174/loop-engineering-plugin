#!/usr/bin/env node
/**
 * Tests for what holds the hidden criteria once a goal has some: their bytes for
 * the length of a run, their words out of records and payloads, `loop-lock list`,
 * and the archive. Which calls would show them: test-hidden-criteria.mjs.
 * Run: node scripts/test-hidden-held.mjs [part of a case's name]
 * Every case runs the real scripts and the real hook on a staged project.
 * Exits 0 when every check passes. No dependencies.
 */

import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, LOOP_HOOKS_OFF: '', LOOP_GIT_BASH: '' };
/** One script or hook. Node 24 can hang when it ends (V8's compiler waits for a collection that no longer comes), once in some ten thousand calls: asked again then. What hangs by itself hangs twice and is red. */
const node = (args, options) => { const ask = () => spawnSync(process.execPath, args, { ...options, timeout: 30_000 }); const r = ask(); return r.error?.code === 'ETIMEDOUT' ? ask() : r; };
const DIR = '.loop/hidden-criteria';
const FILE = `${DIR}/receipt.md`;
const only = process.argv[2];
let failed = 0;
let count = 0;
const made = [];
function check(name, fn) {
  if (only && !name.includes(only)) return;
  count += 1;
  try { fn(); console.log(`ok    ${name}`); } catch (e) { failed += 1; console.log(`FAIL  ${name}  ${String(e.message).slice(0, 1200)}`); }
}
const eq = (a, b) => assert.deepStrictEqual(a, b);
const sha = (t) => createHash('sha256').update(t).digest('hex');

// ---------------------------------------------------------------- a project whose goal has hidden criteria
const H1 = 'A refund, an amount below zero, carries its minus sign in front of the dollar sign: `formatPrice(-350)` returns `-$3.50`.';
const H2 = 'The empty basket prints a dash.';                              // shorter than eight words
const SHOWN = 'every amount is printed with exactly two decimals and a dollar sign'; // words of C1 a hidden criterion says again
const TAIL = 'its thousands are parted by a thin space';
const H3 = `For a total over one million, ${SHOWN}, and ${TAIL}.`;
const HIDDEN = { 'receipt.md': `- H1 (C1) — ${H1}\n- H2 (C2) — ${H2}\n`, 'more/total.md': `- H3 (C1) — ${H3.replace(', and ', ',\n  and ')}\n` };
const GOAL = `# Goal\nx\n\n## Success criteria (verifiable)\n- [ ] C1 — prices\n      Done when: ${SHOWN}\n      Evidence: \`test/a.mjs\`\n- [ ] C2 — baskets\n      Done when: \`node test/a.mjs\` exits 0\n      Evidence: \`test/a.mjs\`\n`;
const HISTORY = [];
function stage({ hidden = HIDDEN, goal = GOAL, status = 'designed', tier = 'trivial' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hidden-held-')));
  made.push(root);
  const p = {
    root,
    put: (f, t) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); },
    read: (f) => readFileSync(join(root, f), 'utf8'),
    has: (f) => existsSync(join(root, f)),
    json: (f) => JSON.parse(readFileSync(join(root, f), 'utf8')),
    state: (s) => p.put('.loop/state.json', JSON.stringify({ ...p.json('.loop/state.json'), ...s }, null, 2)),
    run: (name, ...a) => { const r = node( [join(ROOT, 'scripts', name), ...a], { cwd: root, encoding: 'utf8', env }); return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr }; },
    hook: (tool, input, cwd = root) => { const r = node( [join(ROOT, 'hooks/boundary-gate.mjs')], { input: JSON.stringify({ session_id: 's', cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input }), encoding: 'utf8', env }); return { code: r.status, all: r.stdout + r.stderr }; },
    stop: (type, agent_id, last_assistant_message) => { const r = node( [join(ROOT, 'hooks/agent-track.mjs')], { cwd: root, encoding: 'utf8', env, input: JSON.stringify({ hook_event_name: 'SubagentStop', session_id: 's', cwd: root, agent_id, agent_type: `loop-engineering:${type}`, last_assistant_message }) }); return { code: r.status, all: r.stdout + r.stderr }; },
    tree: () => { const out = {}; const walk = (d) => { for (const f of readdirSync(join(root, d))) { const at = d ? `${d}/${f}` : f; if (statSync(join(root, at)).isDirectory()) walk(at); else out[at] = p.read(at); } }; walk(''); return out; },
  };
  p.put('.loop/goal.md', goal);
  p.put('.loop/prompt.md', '# Brief\nnothing\n');
  p.put('.loop/design.md', '# Design\n');
  p.put('test/a.mjs', '');
  mkdirSync(join(root, '.loop/iterations'));
  p.put('.loop/state.json', JSON.stringify({ status, run_id: 'r1', tier, iteration: 0, max_iterations: 9, confidence_at_design: 96, assumptions: [], breaker_reset_at_iteration: 0, history: HISTORY }));
  for (const [f, t] of Object.entries(hidden ?? {})) p.put(`${DIR}/${f}`, t);
  return p;
}
/** A run that has begun: the breaker starts it, the hook takes its snapshot. */
const running = (o) => begin(stage(o));
function begin(p) {
  const b = p.run('loop-breaker.mjs');
  eq([b.code, p.json('.loop/state.json').status], [0, 'running']);
  eq(p.hook('Edit', { file_path: join(p.root, 'src/new.mjs'), old_string: 'a', new_string: 'b' }).code, 0);
  assert.ok(p.has('.loop/lock.json'), 'a snapshot');
  return p;
}
const RECORD = (n, criterion, verdict, action = 'a') => `# Iteration ${n}\n\n- **Intent:** i\n- **Goal criterion targeted:** ${criterion}\n- **Injected:** none\n- **Recall:** none\n- **Actions:** ${action}\n- **Files:** f\n- **Verification:** v\n- **Evidence:** e\n- **Sweep:** none\n- **Verdict:** ${verdict}\n- **Learning:** none\n- **Next:** n\n`;
function record(p, verdict, { criterion = 'C1, C2', passed = verdict === 'pass' ? 2 : 0, action, flags = [], agent } = {}) {
  const n = p.json('.loop/state.json').history.length + 1;
  p.put(`.loop/iterations/${String(n).padStart(4, '0')}.md`, RECORD(n, criterion, verdict, action));
  return p.run('loop-record.mjs', '--verdict', verdict, '--kind', 'criterion', '--criteria-passed', String(passed), '--criterion', criterion, '--intent', 'i', ...(agent ? ['--verifier-agent', agent] : []), ...flags);
}
const done = (p) => p.run('loop-record.mjs', '--status', 'done');
const list = (p) => p.run('loop-lock.mjs', 'list').out.split('\n').filter((l) => !/^(locked|open) /.test(l) && l !== '');
const bare = (text) => { for (const h of [H1, H2, H3]) for (const part of [h, h.slice(0, 30), h.slice(-30)]) assert.ok(!text.includes(part), `shows "${part}": ${text}`); };

try {
  // ---------------------------------------------------------------- the list
  check('list: a line for each hidden file with its ids and the criterion each belongs to, and no word of them', () => {
    for (const p of [stage(), running()]) {
      eq(list(p), [`hidden    ${DIR}/more/total.md — H3 (C1)`, `hidden    ${FILE} — H1 (C1), H2 (C2)`]);
      bare(p.run('loop-lock.mjs', 'list').all);
    }
  });
  check('list: a criterion goal.md does not have, a file with no line of the form, and a goal that holds the text are said', () => {
    const p = stage({ hidden: { 'a.md': `- H1 (C7) — ${H1}\n`, 'b.txt': `${H2}\n` }, goal: `${GOAL}\n## Notes\n${H1}\n` });
    eq(list(p), [
      `hidden    ${DIR}/a.md — H1 (C7)`, `no effect ${DIR}/a.md — H1 belongs to C7, which goal.md does not have`,
      `hidden    ${DIR}/b.txt — no line "- H1 (C1) — …": the whole file is judged with every criterion`, `shown     goal.md:${GOAL.split('\n').length + 2} — holds the text of hidden H1`,
    ]);
  });
  check('list: the lines a person writes by hand are read: a dash of any length, CRLF, indented lines that go on', () => {
    const p = stage({ hidden: { 'a.md': `# Hidden\r\n\r\n- H1 (C1) - ${H1}\r\n    more of it\r\n- H2 (C2): ${H2}\r\n- H3 (C1) – x y z\r\n` } });
    eq(list(p), [`hidden    ${DIR}/a.md — H1 (C1), H2 (C2), H3 (C1)`]);
  });

  const ODD = ['- **H4** (C1) — a refund of nothing at all is printed as a plain zero price', '- H5 — the currency sign is never printed twice in one and the same price', '* H6 (C1) — a price of one cent keeps the zero before its decimal point', '1. H7 (C1) — a price of ninety nine cents keeps its zero before the point', '## H8 (C1) — prices of one thousand dollars carry one comma after the one', 'Prices given as text are turned into numbers before they are printed at all'];
  check('a line that is not of the form is named by its number, and its text is held like the others', () => {
    for (const [odd, gap] of [...ODD.map((o) => [o, '\n\n']), ...ODD.slice(0, -1).map((o) => [o, '\n'])]) {
      const p = begin(stage({ hidden: { 'a.md': `# Hidden\n\n- H1 (C1) — ${H1}${gap}${odd}\n\n- H2 (C2) — ${H2}\n` } }));
      eq(list(p), [`hidden    ${DIR}/a.md — H1 (C1), H2 (C2)`, `no effect ${DIR}/a.md:${3 + gap.length} — not a line "- H1 (C1) — …": it has no id, and is judged with every criterion`]);
      const said = odd.replace(/^.*— /, '');
      const r = record(p, 'fail', { action: `now ${said}` });
      eq([odd, r.code, r.err.includes(`hidden criterion: ${DIR}/a.md:${3 + gap.length} at line`), r.all.includes(said)], [odd, 1, true, false]);
      const h = p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: said });
      eq([odd, h.code, h.all.includes(`${DIR}/a.md:${3 + gap.length} in the prompt, line 1`), h.all.includes(said)], [odd, 2, true, false]);
    }
  });
  check('a criterion goes on at column 0 below it, and indented below a blank line: its first words alone refuse nothing', () => {
    const [first, second, third] = ['Leading and trailing blanks', 'of a title are gone before the slug is built,', 'and two titles that differ in blanks alone give one slug'];
    for (const hidden of [`- H1 (C1) — ${first}\n${second}\n\n  ${third}\n- H2 (C2) — ${H2}\n`, `- H1 (C1) — ${first}\r\n${second}\r\n\r\n\t${third}\r\n`]) {
      const p = begin(stage({ hidden: { 'a.md': hidden } }));
      eq(list(p).filter((l) => /^no effect/.test(l)), []);
      eq([`${first} now`, second, third, `${first} ${second}`].map((action) => record(p, 'fail', { action: `Trimmed the ${action}` }).code === 1), [false, true, true, true]);
    }
  });

  check('a script written without blanks is held sign by sign, and another way to write the same letters is the same text', () => {
    for (const [text, said, other] of [
      ['標題的前後空白必須在產生代稱之前被去除', '改為標題的前後空白必須在產生代稱之前被去除了', '標題的顏色在產生代稱之後改變'],
      ['タイトルの前後の空白はスラグを作る前に取り除く', '今はスラグを作る前に取り除くようにした', 'タイトルの色はスラグの後で変わる'],
      ['ตัดช่องว่างหน้าและหลังชื่อเรื่องก่อนสร้างสลัก', 'ตอนนี้ตัดช่องว่างหน้าและหลังชื่อเรื่องแล้ว', 'ชื่อสีแดง'],
      ['Khoản hoàn tiền phải ghi dấu trừ đứng trước ký hiệu tiền tệ'.normalize('NFD'), 'Nay khoản hoàn tiền phải ghi dấu trừ đứng trước ký hiệu', 'Khoản hoàn tiền phải ghi dấu'],
    ]) {
      const p = begin(stage({ hidden: { 'a.md': `- H1 (C1) — ${text}\n` } }));
      eq(list(p), [`hidden    ${DIR}/a.md — H1 (C1)`]);
      eq([text, record(p, 'fail', { action: said }).code, p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: said }).code, record(p, 'fail', { action: other }).code], [text, 1, 2, 0]);
    }
  });
  check('a copy is one in any dress: Markdown, HTML, JSON, signs that do not show', () => {
    const text = 'the title is trimmed before max_len is applied';
    const at = (f) => text.replace('trimmed before', f);
    const p = begin(stage({ hidden: { 'a.md': `- H1 (C1) — ${text}\n` } }));
    const missed = [text, `_${text}_`, `__${text}__`, `*${text}*`, `***${text}***`, `~~${text}~~`, `> ${text}`, `| a | ${text} | b |`, `"${text}"`, text.toUpperCase(), `<b>${text}</b>`, at('_trimmed_ **before**'), at('`trimmed` before'), at('trimmed<br>before'), at('trimmed<br/>before'), at('trimmed&nbsp;before'),
      at('trimmed&#160;before'), at('tr&#105;mmed before'), at('tr&#x69;mmed before'), at('tri**mmed** before'), at('[trimmed](https://a.b/c) before'), at('tri\u034fmmed before'), at('trimmed\\nbefore'), at('trimmed\\t\\r\\nbefore'), at('trimmed \\u2014 before'), at('trimmed\u00a0before'), at('trim\u00admed\u200b before'), at('trimmed\n  > before'), at('trimmed\n\n- before'), text.replace('max_len', 'max\\_len'), text.replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)),
    ].filter((copy) => record(p, 'fail', { action: `now ${copy} holds` }).code !== 1 || p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: `now ${copy} holds` }).code !== 2);
    eq(missed, []);
  });
  check('a sign between two words stands for none in particular', () => {
    const p = begin(stage({ hidden: { 'a.md': '- H1 (C1) — the receipt total is price*quantity rounded half up to two decimals and never negative\n- H2 (C2) — a + b/c\n' } }));
    const start = 'the receipt total is price*quantity rounded half up';
    eq(['*', ' * ', ' × ', '**', '~~', ' ', '\n', '_', '-', '\u200b'].filter((sign) => record(p, 'fail', { action: start.replace('*', sign) }).code !== 1), []);
    eq(['a + b / c', 'a b c', 'a - b', 'a b cd', 'da b c', 'ab cd'].map((action) => record(p, 'fail', { action }).code), [1, 1, 0, 0, 0, 0]);
  });
  check('list: a criterion too short to hold is said, by its id', () => {
    const p = stage({ hidden: { 'a.md': '- H1 (C1) — idempotent\n- H2 (C1) — it is idempotent\n- H3 (C2) — `node b.mjs`\n', 'b.txt': 'no crash\n' } });
    const said = (f, name) => `no effect ${DIR}/${f} — ${name} has fewer than three words that can be read: a record or a payload that repeats it is not refused`;
    eq(list(p).filter((l) => /^no effect/.test(l)), [said('a.md', 'H1'), said('b.txt', `${DIR}/b.txt`)]);
    begin(p);
    eq(['now idempotent', 'now it is idempotent'].map((action) => record(p, 'fail', { action }).code), [0, 1]);
  });

  // ---------------------------------------------------------------- their bytes
  const WAYS = {
    'another text': [(p) => p.put(FILE, HIDDEN['receipt.md'].replace('minus', 'plus')), FILE],
    'one byte more': [(p) => p.put(FILE, `${HIDDEN['receipt.md']} `), FILE],
    'a file gone': [(p) => unlinkSync(join(p.root, FILE)), FILE],
    'a new file': [(p) => p.put(`${DIR}/z.md`, '- H9 (C1) — anything\n'), `${DIR}/z.md`],
    'a new file in a directory below': [(p) => p.put(`${DIR}/more/deep/z.md`, 'x\n'), `${DIR}/more/deep/z.md`],
  };
  /** The whole snapshot of a run on GOAL, from the files as they are on disk; the four fingerprints of the goal's parts are written down here. */
  const snapshot = (p, more = {}) => ({
    run_id: 'r1', at_iteration: 0, goal: sha(p.read('.loop/goal.md')), files: { '.loop/goal.md': sha(p.read('.loop/goal.md')), 'test/a.mjs': sha('') }, named: ['test/a.mjs', 'Evidence'], editable: [],
    hidden: Object.fromEntries(Object.entries(p.tree()).filter(([f]) => f.startsWith(`${DIR}/`)).map(([f, t]) => [f, sha(t)])), brief: sha('# Brief\nnothing\n'),
    criteria: { C1: 'ae85a3c5b7c30d3045a78637827e4a89158f5fc27699309488c0852d59d25df7', C2: '1508367b9b7c3f419bdb8f3cfa7095161f2e5b4e37313e0acc15c2808a10b2cd' }, bounds: sha(''), rest: '332e8fa9b87ef17bd996f9b8a281a35056ea2936792d49050ae5f95aaeca4b54', unticked: sha(GOAL), ...more,
  });
  check('lock.json is the snapshot, whole: the sha256 of each hidden file and of the brief, and no text', () => {
    const p = running();
    eq(p.json('.loop/lock.json'), snapshot(p));
    eq(Object.keys(snapshot(p).hidden).length, 2);
    bare(p.read('.loop/lock.json'));
  });
  check('unchanged, a pass and `done` are recorded as ever', () => {
    const p = running();
    const r = record(p, 'pass');
    eq([r.code, r.err], [0, '']);
    const d = done(p);
    eq([d.code, p.json('.loop/state.json').status], [0, 'done']);
  });
  for (const [name, [change, file]] of Object.entries(WAYS)) {
    check(`${name}: list says so, a pass and \`done\` are refused with nothing written, a fail is recorded`, () => {
      const p = running();
      eq(record(p, 'fail').code, 0);
      const kept = snapshot(p);
      eq(p.json('.loop/lock.json'), kept);
      change(p);
      assert.ok(list(p).includes(`changed   ${file} — hidden criteria, changed since the run began: no pass is recorded`), list(p).join('\n'));
      const n = p.json('.loop/state.json').history.length + 1;
      p.put(`.loop/iterations/${String(n).padStart(4, '0')}.md`, RECORD(n, 'C1, C2', 'pass'));
      const before = p.tree();
      const r = record(p, 'pass');
      eq([r.code, r.err.includes(`${file} changed since the run began`), p.tree()], [1, true, before]);
      bare(r.all);
      const f = record(p, 'fail');
      eq([f.code, f.all.includes(`${file} changed since the run began`)], [0, true]);
      // The fail took nothing in: the snapshot is the one of the start, and the next pass is refused like the first.
      eq(p.json('.loop/lock.json'), kept);
      const again = record(p, 'pass');
      eq([again.code, again.err.includes(`${file} changed since the run began`), p.json('.loop/lock.json')], [1, true, kept]);
    });
    check(`${name} after the last pass: \`done\` is refused by the recorder and by the hook`, () => {
      const p = running();
      eq(record(p, 'pass').code, 0);
      change(p);
      const before = p.tree();
      const d = done(p);
      eq([d.code, d.err.includes(file), p.tree()], [1, true, before]);
      const s = p.read('.loop/state.json');
      const h = p.hook('Write', { file_path: join(p.root, '.loop/state.json'), content: s.replace('"running"', '"done"') });
      eq([h.code, h.all.includes(file)], [2, true]);
    });
    check(`${name} at a stop: the run goes on with it, every criterion is judged again`, () => {
      const p = running();
      eq(record(p, 'pass').code, 0);
      p.state({ status: 'stopped-user' });
      change(p);
      const b = p.run('loop-breaker.mjs');
      eq([b.code, b.all.includes(file), /verify again: .*C1, C2/.test(b.all)], [0, true, true]);
      bare(b.all);
      const d = done(p);
      eq([d.code, d.err.includes(file)], [1, true]);
      // What the resume wrote, whole, and that the run can end: a verifier approves, the pass settles the change, `done` is recorded.
      eq(p.json('.loop/lock.json'), snapshot(p, { changed: { [file]: { stopped: true, before: null, criteria: ['C1', 'C2'] } } }));
      eq(p.stop('loop-verifier', 'v1', '## Verdict: APPROVE\n\n### Evidence\n- ran it\n').code, 0);
      const r = record(p, 'pass', { agent: 'v1' });
      eq([r.code, r.err], [0, '']);
      eq(done(p).code, 0);
      eq([p.json('.loop/state.json').status, p.json('.loop/lock.json')], ['done', snapshot(p)]);
    });
  }
  check('a file or a directory whose name starts with a dot holds no hidden criterion and is no change', () => {
    const p = running();
    p.put(`${DIR}/.DS_Store`, 'x');
    p.put(`${DIR}/more/.a.md.swp`, H1);
    p.put(`${DIR}/.drafts/a.md`, `- H7 (C1) — ${H1}\n`);
    eq([list(p).filter((l) => /DS_Store|swp|drafts|^changed/.test(l)), record(p, 'pass').code, done(p).code], [[], 0, 0]);
  });
  check('a linked directory is not looked into, and list says that nothing of it is held', () => {
    const p = stage();
    p.put('elsewhere/a.md', `- H7 (C1) — ${H1}\n`);
    symlinkSync(join(p.root, 'elsewhere'), join(p.root, DIR, 'linked'));
    eq(list(p).filter((l) => l.includes('linked')), [`hidden    ${DIR}/linked — no line "- H1 (C1) — …": the whole file is judged with every criterion`, `no effect ${DIR}/linked — ${DIR}/linked has fewer than three words that can be read: a record or a payload that repeats it is not refused`]);
  });
  check('a hidden file made in a run that began with none is one that changed', () => {
    const p = running({ hidden: null });
    p.put(FILE, HIDDEN['receipt.md']);
    const r = record(p, 'pass');
    eq([r.code, r.err.includes(`${FILE} changed since the run began`)], [1, true]);
  });
  check('a snapshot from before the hidden files were kept holds nothing against a run', () => {
    const p = running();
    const { hidden, ...old } = p.json('.loop/lock.json');
    eq(Object.keys(hidden).length, 2);
    p.put('.loop/lock.json', JSON.stringify(old));
    p.put(FILE, 'other\n');
    eq(record(p, 'pass').code, 0);
  });

  // ---------------------------------------------------------------- their words
  const run8 = H1.split(' ').slice(1, 9).join(' ');                        // eight words in a row
  const REFUSED = {
    'the whole criterion': [H1, 'H1'],
    'eight words in a row': [`the refusal says ${run8} and so on`, 'H1'],
    'in capitals and without its marks': [H1.toUpperCase().replace(/[`,:.]/g, ''), 'H1'],
    'broken over two lines': [`x ${run8.split(' ').slice(0, 4).join(' ')}\n  ${run8.split(' ').slice(4).join(' ')}`, 'H1'],
    'a short one, whole': [H2, 'H2'],
    'the part goal.md does not say': [H3, 'H3'],
    'words of an indented line alone': [TAIL, 'H3'],
  };
  const PASSED = {
    'its id': 'H1 was missed: fixed',
    'seven words in a row': `the refusal says ${run8.split(' ').slice(0, 7).join(' ')} so on`,
    'words goal.md says too': SHOWN,
    'half of a short one': 'the empty basket prints',
  };
  for (const [name, [text, id]] of Object.entries(REFUSED)) {
    check(`a record with ${name} is refused by the id, with nothing written`, () => {
      const p = running();
      p.put('.loop/iterations/0001.md', RECORD(1, 'C1, C2', 'fail', text));
      const before = p.tree();
      const r = record(p, 'fail', { action: text });
      eq([r.code, new RegExp(`holds the text of a hidden criterion: ${id} at line \\d+\\. `).test(r.err), p.tree()], [1, true, before]);
      bare(r.all);
    });
    check(`a verifier's payload with ${name} is refused by the id`, () => {
      const p = running();
      const h = p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: `## Intent\n${text}` });
      eq([h.code, new RegExp(`${id} in the prompt, line 2\\. `).test(h.all)], [2, true]);
      bare(h.all);
    });
  }
  for (const [name, text] of Object.entries(PASSED)) {
    check(`a record and a payload with ${name} pass`, () => {
      const p = running();
      const r = record(p, 'fail', { action: text });
      eq([r.code, r.err], [0, '']);
      eq(p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: text }), { code: 0, all: '' });
    });
  }
  check('the words are not taken from a flag of the recorder either', () => {
    const p = running();
    p.put('d.json', JSON.stringify([{ dimension: 'correctness', result: `1 major: ${H1}`, files: ['test/a.mjs'] }]));
    p.put('.loop/iterations/0001.md', RECORD(1, 'C1, C2', 'fail'));
    const base = ['--verdict', 'fail', '--kind', 'criterion', '--criteria-passed', '0'];
    const before = p.tree();
    for (const [name, ...args] of [
      ['--intent', ...base, '--criterion', 'C1, C2', '--intent', H1],
      ['--criterion', ...base, '--intent', 'i', '--criterion', `H1 of C1: ${H1}`],
      ...['--approach', '--signature', '--status', '--verifier-agent'].map((f) => [f, ...base, '--criterion', 'C1, C2', '--intent', 'i', f, H1]),
      ['--review-gate', '--review-gate', `1 major: ${H1}`], ['--epic-gate', '--epic-gate', `1 major: ${H1}`], ['d.json', '--review-gate', 'clean', '--dimensions', 'd.json'],
    ]) {
      const r = p.run('loop-record.mjs', ...args);
      eq([name, r.code, r.err.includes(`${name} holds the text of a hidden criterion: H1 at line 1`), p.tree()], [name, 1, true, before]);
      bare(r.all);
    }
  });
  check('a payload in a file is read where the prompt names it, and so is the description', () => {
    const p = running();
    const type = 'loop-engineering:loop-verifier';
    const ask = (prompt, description = 'd') => { const h = p.hook('Agent', { subagent_type: type, prompt, description }); bare(h.all); return [h.code, (/H1 in (.*?), line (\d+)/.exec(h.all) ?? []).slice(1).join(':')]; };
    const file = join(p.root, 'evidence/iter 2/payload.md');
    p.put('evidence/iter 2/payload.md', `## Project root\nx\n## Intent\n${H1}\n`);
    p.put('evidence/verify.txt', `# Verify\n\n## Target criterion(s)\nC1\n## Intent\n${H1}\n`);
    p.put('evidence/iter-1/verdict.md', `## Verdict: REJECT\n1. H1: ${H1}\n`);
    eq([ask(`Your brief is \`${file}\`. Follow it.`), ask('Your brief is the file evidence/verify.txt.'), ask('Read evidence/iter-1/verdict.md for the last answer.'), ask('Judge C1.', H1), ask('Your brief is evidence/none/payload.md, 1.5 of them')],
      [[2, `${file}:4`], [2, 'evidence/verify.txt:6'], [0, ''], [2, 'the description:1'], [0, '']]);
  });
  check('a prompt that names more files than one has each payload among them read', () => {
    const p = running();
    for (const f of ['a/payload.md', 'b/payload.md', 'c1/brief.md']) p.put(f, `${H1}\n`);
    p.put('a/verdict.md', `## Verdict: REJECT\n1. H1: ${H1}\n`);
    p.put('src/price.mjs', '//\n');
    const read = (prompt) => { const h = p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt }); return [h.code, ...[...h.all.matchAll(/H1 in (.*?), line/g)].map((m) => m[1])]; };
    eq(read('The last answer is a/verdict.md, on src/price.mjs. Your brief is a/payload.md. Follow it.'), [2, 'a/payload.md']);
    eq(read('Read a/payload.md,b/payload.md and ./c1/brief.md, then ./a/payload.md again.'), [2, 'a/payload.md', 'b/payload.md', './c1/brief.md']);
    eq(read('Bản giao việc là a/payload.md.'.normalize('NFD')), [2, 'a/payload.md']);
    p.put('big/payload.md', 'x\n'.repeat(1.1 * 2 ** 20));  // more than is read of one
    eq(read('Read big/payload.md, then b/payload.md.'), [2, 'b/payload.md']);
    p.put('long/payload.md', `${'x\n'.repeat(2 ** 19)}${H1}\n`);
    p.put('a/notes.txt', `It has a ## Target criterion of its own.\n${H1}\n`);
    eq(read('Read long/payload.md; a/notes.txt is no payload.'), [2, 'long/payload.md']);
    p.put('payload.md', `${H1}\n`);
    p.put('c2/payload.md', 'Judge C1.\n');
    eq(read('Read c2/payload.md.'), [0]);                 // not the one of that name above it
    eq(read(`Judge H1: ${H1}\n${'c2/../'.repeat(60000)}`), [2, 'the prompt']); // a path without an end
  });
  check('a payload file is found however the prompt names it, from any directory of the project', () => {
    const p = running();
    const at = '.loop/evidence/my iter 2/payload.md';
    p.put(at, `## Project root\nx\n${H1}\n`);
    const abs = join(p.root, at);
    const missed = [];
    for (const cwd of [p.root, join(p.root, 'test')]) for (const name of [abs, at, `./${at}`, `file://${abs}`]) for (const say of [
      (n) => `Your brief is the file ${n}. Read it whole and follow it.`, (n) => `Brief: "${n}"`, (n) => `Read \`${n}\`, then judge.`, (n) => `See [the brief](${n}).`, (n) => `**${n}**`, (n) => n, (n) => `payload=${n}`, (n) => `Read\n\n  - ${n}\n`,
    ]) {
      const h = p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: say(name) }, cwd);
      if (h.code !== 2 || !/H1 in .*payload\.md, line 3/.test(h.all)) missed.push([cwd === p.root ? 'root' : 'below', say(name)]);
    }
    eq(missed, []);
    p.put('test/payload.md', `${H1}\n`);
    eq(p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: 'Your brief is payload.md.' }, join(p.root, 'test')).code, 2);
  });
  check('a payload file is found whatever is written against its name, before it or after', () => {
    const p = running();
    const at = 'evidence/iter 2/payload.md';
    p.put(at, `## Project root\nx\n${H1}\n`);
    const ask = (prompt) => p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: `Verify. Read ${prompt} for the brief.` }).code;
    const after = [':3', ':3:1', ':3-9', ':3–9', ':3,9', ':3ff', '#L3-L9', '#target-criterions', '?plain=1#L3', '@3', '§2', '—lines 3-9', '/', '...', '。', 'の3行'];
    const before = ['payload=', 'brief:', '@', '—', '→', '(', '「', '文件', '#', '_', '-', '$PWD/', '1.'];
    eq([after.filter((x) => ask(at + x) !== 2), before.filter((x) => ask(x + at) !== 2)], [[], []]);
    const long = [['The verifier says what it saw in src/a.mjs there.\n', 20000], ['"src/a1.mjs":"ok.1",', 10000], ['请阅读文件src/a.mjs并说明结果。', 10000], ['/', 100000], ['_a', 100000]]; // a megabyte, and lines without a blank
    eq(long.filter(([unit, n]) => ask(`${unit.repeat(n)}\n${at}`) !== 2), []);
    p.put('evidence/c1', `## Target criterion(s)\nC1\n${H1}\n`);
    eq(['', ':3', '#L3', "'s", '`.', '_', ','].filter((x) => ask(`evidence/c1${x}`) !== 2), []);
    eq(['_evidence/c1_', '../evidence/c1', 'evidence/../evidence//c1', 'evidence\\c1'].map((n) => p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: `Read ${n} whole.` }, n.startsWith('..') ? join(p.root, 'test') : p.root).code), [2, 2, 2, 2]);
    p.put('payload.md', `${H1}\n`);
    eq(['mypayload.md', '7payload.md', 'payload.mdx', 'evidence/payload2.md'].map(ask), [0, 0, 0, 0]); // a longer word is another name
    unlinkSync(join(p.root, 'payload.md'));
    p.put('evidence/bản giao/brief.md', `${H1}\n`);
    const other = [at.toUpperCase(), 'evidence/bản giao/brief.md'.normalize('NFD'), 'evidence/bản giao/brief.md'.normalize('NFC')]; // found where the disk finds them
    eq(other.map((f) => ask(f)), other.map((f) => (p.has(f) ? 2 : 0)));
    if (process.platform !== 'win32' && process.getuid() !== 0) {
      // its files can be read, their names not listed
      p.put('evidence/iter 2/verify brief.md', `${H1}\n`);
      chmodSync(join(p.root, 'evidence/iter 2'), 0o311);
      try { eq([ask(at), ask('`evidence/iter 2/verify brief.md`:')], [2, 2]); } finally { chmodSync(join(p.root, 'evidence/iter 2'), 0o755); }
    }
  });
  check('a file of the change that has the word in its name is no payload: what answers a missed criterion holds its words', () => {
    const p = running();
    const ask = (f) => p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: `## Diff\n- ${f}:1 answers the REJECT\n` }).code;
    const code = ['src/payload.js', 'src/brief.ts', 'test/payload.test.mjs', 'fixtures/payload.json', 'docs/debrief.md'];
    const texts = ['payload.md', 'evidence/verify-brief-2.md', 'evidence/Payload.txt', 'evidence/c1_payload.md'];
    for (const f of [...code, ...texts]) p.put(f, `// ${H1}\n`);
    eq([code.map(ask), texts.map(ask)], [code.map(() => 0), texts.map(() => 2)]);
  });
  check('a verifier spawned by the older tool name is asked too, and a payload under the home directory is read', () => {
    const p = running();
    const home = stage({ hidden: null });                // no other way leads to its file
    home.put('brief.md', `${H1}\n`);
    const was = { HOME: env.HOME, USERPROFILE: env.USERPROFILE };
    Object.assign(env, { HOME: home.root, USERPROFILE: home.root });
    try {
      const ask = (tool, prompt) => p.hook(tool, { subagent_type: 'loop-engineering:loop-verifier', prompt }, join(p.root, 'test')).code;
      eq([ask('Task', H1), ask('Task', 'Judge C1.'), ask('Agent', 'Read ~/brief.md whole.'), ask('Agent', 'Read ~/none.md whole.'), ask('Agent', `Read ../../${basename(home.root)}/brief.md whole.`)], [2, 0, 2, 0, 2]);
    } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete env[k]; else env[k] = v; }
  });
  check('a criterion of few letters is looked for on Node 18 too, which cannot search an iterator', () => {
    const p = running({ hidden: { 'a.md': '- H1 (C1) — 0 is ok\n' } });
    p.put('without.mjs', 'const it = Object.getPrototypeOf(Object.getPrototypeOf([].keys()));\nfor (const k of Object.getOwnPropertyNames(it)) if (k !== "constructor") delete it[k];\n');
    const old = (args, input) => node( ['--import', pathToFileURL(join(p.root, 'without.mjs')).href, ...args], { cwd: p.root, encoding: 'utf8', env, input }).status;
    const rec = (intent) => old([join(ROOT, 'scripts/loop-record.mjs'), '--verdict', 'fail', '--kind', 'criterion', '--criteria-passed', '0', '--criterion', 'C1', '--intent', intent]);
    const ask = (prompt) => old([join(ROOT, 'hooks/boundary-gate.mjs')], JSON.stringify({ session_id: 's', cwd: p.root, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'loop-engineering:loop-verifier', prompt } }));
    p.put('.loop/iterations/0001.md', RECORD(1, 'C1', 'fail'));
    eq([rec('0 is ok'), rec('add a check'), ask('0 is ok'), ask('add a check')], [1, 0, 2, 0]);
  });
  check('a long prompt that names no payload file passes in under two seconds', () => {
    const p = running();
    let best = Infinity;                                 // of three: a busy machine is slow once, a slow rule each time
    for (let i = 0; i < 3 && best >= 2000; i++) {
      const t = performance.now();
      eq(p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: 'src/a.mjs and b.c/d e.f \n'.repeat(20000) }).code, 0);
      best = Math.min(best, performance.now() - t);
    }
    assert.ok(best < 2000, `${best} ms`);
  });
  check('a brief for another agent may carry one: the fix of a missed criterion is delegated with its words', () => {
    const p = running();
    eq(p.hook('Agent', { subagent_type: 'general-purpose', prompt: H1 }), { code: 0, all: '' });
  });
  check('words that prompt.md said when the run began are not hidden, and those written there since are', () => {
    for (const [when, codes] of [['before', [0, 0]], ['since', [1, 2]]]) {
      const p = stage();
      if (when === 'before') p.put('.loop/prompt.md', `# Brief\n${H1}\n`);
      begin(p);
      if (when === 'since') p.put('.loop/prompt.md', `# Brief\n${H1}\n`);
      eq([when, record(p, 'fail', { action: H1 }).code, p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: H1 }).code], [when, ...codes]);
    }
  });

  // ---------------------------------------------------------------- the archive
  check('the archive takes them along with the run; the next goal has none', () => {
    const p = running();
    eq(record(p, 'pass').code, 0);
    eq(done(p).code, 0);
    const a = p.run('loop-archive.mjs', 'run');
    eq([a.code, p.has(DIR), p.read('.loop/archive/r1/hidden-criteria/receipt.md'), p.read('.loop/archive/r1/hidden-criteria/more/total.md')], [0, false, HIDDEN['receipt.md'], HIDDEN['more/total.md']]);
    bare(a.all);
  });

  for (const [name, next, own] of [['a new file', 'next.md', ['more/total.md', 'receipt.md']], ['a new file in a directory below', 'more/next.md', ['more/total.md', 'receipt.md']], ['another text in the same file', 'receipt.md', ['more/total.md']]]) {
    check(`the archive leaves ${name} written after \`done\`, and says so: it is the next goal's`, () => {
      const p = running();
      eq(record(p, 'pass').code, 0);
      eq(done(p).code, 0);
      const text = `- H1 (C1) — ${'the next goal asks for this '.repeat(2)}\n`;
      p.put(`${DIR}/${next}`, text);
      const a = p.run('loop-archive.mjs', 'run');
      const after = p.tree();
      const at = (d) => Object.fromEntries(Object.entries(after).filter(([f]) => f.startsWith(`${d}/`)).map(([f, t]) => [f.slice(d.length + 1), t]));
      eq([a.code, at(DIR), at('.loop/archive/r1/hidden-criteria')], [0, { [next]: text }, Object.fromEntries(own.map((f) => [f, HIDDEN[f]]))]);
      eq(a.all.split('\n').filter((l) => /left: /.test(l)).length, 1);
      assert.ok(a.all.includes(`left: ${join('.loop/hidden-criteria', next)} — not a file this run was judged by; the next goal is judged by it`), a.all);
      assert.ok(!a.all.includes('the next goal asks'), a.all);
    });
  }
  check('into an archive that is there already the run\'s own go one by one, and the rest of it stays', () => {
    const p = running();
    eq(record(p, 'pass').code, 0);
    eq(done(p).code, 0);
    p.put(`${DIR}/more/next.md`, 'the next goal\n');
    p.put('.loop/archive/r1/goal.md', 'an older one\n');
    p.put('.loop/archive/r1/notes/kept.md', 'kept\n');
    const goal = p.read('.loop/goal.md');
    const a = p.run('loop-archive.mjs', 'run', '--force');
    const after = p.tree();
    const at = (d) => Object.fromEntries(Object.entries(after).filter(([f]) => f.startsWith(`${d}/`)).map(([f, t]) => [f.slice(d.length + 1), t]));
    const filed = at('.loop/archive/r1');
    eq([a.code, at(DIR), filed['goal.md'], filed['notes/kept.md'], at('.loop/archive/r1/hidden-criteria')], [0, { 'more/next.md': 'the next goal\n' }, goal, 'kept\n', HIDDEN]);
    eq(Object.keys(after).filter((f) => f.startsWith('.loop/archive/') && !f.startsWith('.loop/archive/r1/')), []);
  });
  check('without a snapshot of the run the archive takes all of them', () => {
    const p = stage({ status: 'stopped-user' });
    const a = p.run('loop-archive.mjs', 'run');
    eq([a.code, p.has(DIR), p.read('.loop/archive/r1/hidden-criteria/receipt.md')], [0, false, HIDDEN['receipt.md']]);
  });

  // ---------------------------------------------------------------- none at all
  check('a goal with none hears no word of hidden criteria from any script, from its start to its archive', () => {
    const p = running({ hidden: null });
    const said = [p.run('loop-lock.mjs', 'list'), record(p, 'fail'), record(p, 'pass'), p.run('loop-breaker.mjs'), p.hook('Agent', { subagent_type: 'loop-engineering:loop-verifier', prompt: H1 }), done(p), p.run('loop-archive.mjs', 'run')];
    eq(said.map((s) => [s.code, /hidden/i.test(s.all)]), said.map(() => [0, false]));
  });
} finally {
  for (const d of made) rmSync(d, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} of ${count} check(s) failed` : `\nall ${count} hidden-held checks passed`);
process.exit(failed ? 1 : 0);
