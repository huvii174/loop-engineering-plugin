#!/usr/bin/env node
/**
 * Unit tests for scripts/loop-scope.mjs. Run: node scripts/test-loop-scope.mjs
 * The hook-level behaviour (the file agent-track writes) is in test-hooks.mjs;
 * these pin the rules underneath it, one function at a time, on a staged tree.
 * Exits 0 when every check passes. No dependencies.
 */

import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  Scope, buildScope, citedByCriterion, citingText, criterionBlocks, expandGlob, filesReadBlock,
  fingerprint, lexBash, bashPaths, payloadRoot, readFromTranscript, verdictWord, isVerifier, scopeFile,
} from './loop-scope.mjs';
import { doneCheck, formatProblems } from './loop-scope.mjs';
import { currentPrint } from './loop-scope.mjs';

let failed = 0;
let count = 0;
function check(name, fn) {
  count += 1;
  try { fn(); console.log(`ok    ${name}`); } catch (e) { failed += 1; console.log(`FAIL  ${name}  ${String(e.message).slice(0, 400)}`); }
}
const eq = (a, b) => assert.deepStrictEqual(a, b);
const sha = (b) => createHash('sha256').update(b).digest('hex');

const root = realpathSync(mkdtempSync(join(tmpdir(), 'loop-scope-test-')));
const outside = realpathSync(mkdtempSync(join(tmpdir(), 'loop-scope-out-')));
const put = (base, f, c = f) => { mkdirSync(dirname(join(base, f)), { recursive: true }); writeFileSync(join(base, f), c); };
for (const f of ['src/a.mjs', 'src/b.mjs', 'src/abmjs', 'src/routes/r1.mjs', 'test/a.test.mjs', 'lib/g.mjs', '.hidden.mjs',
  'w.+^$x{}()|[]\\z', 'wX+^$x{}()|[]\\z', '.loop/state.json', '.git/config', 'node_modules/x.js', 'docs/extra.md']) put(root, f);
put(outside, 'out.txt');
const rel = (abs) => abs.slice(root.length + 1);

// ---------------------------------------------------------------- small helpers
check('isVerifier: bare and plugin-prefixed names only', () => {
  eq([isVerifier('loop-verifier'), isVerifier('loop-engineering:loop-verifier'), isVerifier('plan-critic'), isVerifier('my-loop-verifier-x'), isVerifier(undefined)], [true, true, false, false, false]);
});
check('scopeFile: <loop>/scope/<id>.json', () => eq(scopeFile('/p/.loop', 'a1'), '/p/.loop/scope/a1.json'));
check('verdictWord: the word after ## Verdict:', () => {
  eq([verdictWord('x\n## Verdict: REJECT\n'), verdictWord('### Verdict: INCONCLUSIVE'), verdictWord('no verdict')], ['REJECT', 'INCONCLUSIVE', null]);
});
check('payloadRoot: the first user message\'s ## Project root, backticks stripped; null without one', () => {
  const u = (t) => ({ type: 'user', message: { content: t } });
  eq(payloadRoot([u('## Project root\n`/a/b`\n\n## Task\nx')]), '/a/b');
  eq(payloadRoot([u([{ type: 'text', text: '## Project root\n/c/d\n' }])]), '/c/d');
  eq(payloadRoot([u('## Task\nno root'), u('## Project root\n/late')]), null);
});

// ---------------------------------------------------------------- goal blocks
const GOAL = [
  '# Goal', '## Out', '- [ ] Z9 not a criterion (outside the section)',
  '## Success criteria (verifiable)',
  '- [X] C1: upper-case box',
  '  - [ ] a nested step src/routes/r1.mjs',
  '      Done when: `src/a.mjs` holds',
  '        and continues onto lib/g.mjs',
  '      Evidence: the tests under test/',
  '      Must not: src/b.mjs changes',
  '      Sites: `grep -n x src` → src/a.mjs:3, docs/extra.md:12',
  '- [x] AC-12. dotted id',
  '      Done when: docs/extra.md',
  '- [ ] plain sentence criterion',
  '      Done when: nothing',
  '## Tier', '- [ ] T1 after the section',
].join('\n');
check('criterionBlocks: column-0 boxes under ## Success criteria only; [X] counts; nested boxes stay in their block; keys', () => {
  const b = criterionBlocks(GOAL);
  eq(b.map((x) => [x.n, x.key]), [[1, 'C1'], [2, 'AC-12'], [3, '#3']]);
  assert.ok(b[0].text.includes('a nested step'));
});
check('citingText: Done when / Evidence / Sites with continuation lines; Must not and the header left out', () => {
  const t = citingText(criterionBlocks(GOAL)[0]);
  assert.ok(t.includes('continues onto lib/g.mjs') && t.includes('test/') && t.includes('docs/extra.md:12'));
  assert.ok(!t.includes('src/b.mjs') && !t.includes('upper-case') && !t.includes('nested step'));
});
check('citedByCriterion: backtick spans and words, :<digits> dropped, punctuation trimmed, per block', () => {
  const s = new Scope(root);
  const c = citedByCriterion(GOAL, s);
  eq(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, [...new Set(v)].sort()])), {
    C1: ['docs/extra.md', 'lib/g.mjs', 'src', 'src/a.mjs', 'test'], 'AC-12': ['docs/extra.md'], '#3': [],
  });
});

// ---------------------------------------------------------------- fingerprints
check('fingerprint: a file is the sha256 of its bytes; a directory hashes sorted <rel>\\0<sha>\\n lines', () => {
  eq(fingerprint(join(root, 'src/a.mjs')).sha, sha('src/a.mjs'));
  const rows = ['a.mjs', 'abmjs', 'b.mjs', 'routes/r1.mjs'].map((f) => `${f}\0${sha(`src/${f}`)}\n`).join('');
  eq(fingerprint(join(root, 'src')).sha, sha(rows));
});
check('fingerprint: past the file cap or the byte cap a directory is too large', () => {
  eq(fingerprint(join(root, 'src'), { files: 3, bytes: 1e9 }), { skip: 'too large' });
  eq(fingerprint(join(root, 'src'), { files: 100, bytes: 20 }), { skip: 'too large' });
  assert.ok(fingerprint(join(root, 'src'), { files: 4, bytes: 1e9 }).sha);
});
check('Scope.record: past the time budget every new token is skipped as budget', () => {
  let t = 0;
  const s = new Scope(root, { now: () => t, budgetMs: 10 });
  eq(s.token('src/a.mjs', root), ['src/a.mjs']);
  t = 11;
  eq(s.token('src/b.mjs', root), []);
  eq(s.token('src/a.mjs', root), ['src/a.mjs']); // already hashed: no new work
  eq(s.skippedList(), [{ token: 'src/b.mjs', reason: 'budget' }]);
});

check('Scope.token: a glob whose walk outlasts the time budget is skipped as budget, and records nothing', () => {
  let t = 0;
  const s = new Scope(root, { now: () => (t += 1), budgetMs: 3 });
  eq([s.token('**/*.mjs', root), s.skippedList()], [[], [{ token: '**/*.mjs', reason: 'budget' }]]);
  assert.ok(new Scope(root, { now: () => 0, budgetMs: 3 }).token('**/*.mjs', root).length > 1);
});

// ---------------------------------------------------------------- classify / token
check('Scope.token: reasons — root, outside root (.. and absolute), excluded (existing and not), unresolved only when path-looking', () => {
  const s = new Scope(root);
  for (const [t, base] of [['.', root], ['../' + outside.split('/').pop() + '/out.txt', root], [join(outside, 'out.txt'), root],
    ['.loop/state.json', root], ['.git/config', root], ['node_modules/x.js', root], ['.loop/nope', root], ['src/zz.mjs', root], ['zz', root], ['a.mjs', join(root, 'src')]]) s.token(t, base);
  eq(s.skippedList(), [
    { token: '.', reason: 'root' },
    { token: '.git/config', reason: 'excluded' },
    { token: '.loop/nope', reason: 'excluded' },
    { token: '.loop/state.json', reason: 'excluded' },
    { token: '../' + outside.split('/').pop() + '/out.txt', reason: 'outside root' },
    { token: join(outside, 'out.txt'), reason: 'outside root' },
    { token: 'node_modules/x.js', reason: 'excluded' },
    { token: 'src/zz.mjs', reason: 'unresolved' },
  ].sort((a, b) => (a.token < b.token ? -1 : 1)));
  eq(Object.keys(s.pick(['src/a.mjs'])), ['src/a.mjs']);
});
check('Scope.token: a trailing :<digits> is dropped; an absolute path inside the root is recorded root-relative', () => {
  const s = new Scope(root);
  eq(s.token('src/a.mjs:12', root), ['src/a.mjs']);
  eq(s.token(join(root, 'lib/g.mjs'), '/'), ['lib/g.mjs']);
});
check('expandGlob: * and ? stay within a segment, ** descends, dotfiles need a dot pattern, regex characters are literal', () => {
  const g = (p, base = root) => expandGlob(p, base).map(rel).sort();
  eq(g('src/*.mjs'), ['src/a.mjs', 'src/b.mjs']);
  eq(g('src/?.mjs'), ['src/a.mjs', 'src/b.mjs']);
  eq(g('**/*.mjs'), ['lib/g.mjs', 'src/a.mjs', 'src/b.mjs', 'src/routes/r1.mjs', 'test/a.test.mjs']);
  eq(g('*.mjs'), []);
  eq(g('.*.mjs'), ['.hidden.mjs']);
  eq(g('w.+^$?{}()|[]\\z'), ['w.+^$x{}()|[]\\z']);
  eq(g('*.test.mjs', join(root, 'test')), ['test/a.test.mjs']);
});
check('Scope.token: a glob with no match is unresolved when path-looking, ignored otherwise', () => {
  const s = new Scope(root);
  eq(s.token('src/*.zz', root), []);
  eq(s.token('*q', root), []);
  eq(s.skippedList(), [{ token: 'src/*.zz', reason: 'unresolved' }]);
});

// ---------------------------------------------------------------- bash
const W = (cmd) => lexBash(cmd).map((w) => (w.mark ? `<${w.mark}>` : `${w.word}${w.subst ? '$' : ''}`));
check('lexBash: separators, redirects and subshells outside quotes; none inside them', () => {
  eq(W('a;b|c&d&&e||f\ng'), ['a', '<sep>', 'b', '<sep>', 'c', '<sep>', 'd', '<sep>', 'e', '<sep>', 'f', '<sep>', 'g']);
  eq(W('cat<in.txt>out.txt'), ['cat', 'in.txt', 'out.txt']);
  eq(W('(cd x) y'), ['<open>', 'cd', 'x', '<close>', 'y']);
  eq(W('grep "a;b|c&d<e>f(g)" \'h;i\''), ['grep', 'a;b|c&d<e>f(g)', 'h;i']);
});
check('lexBash: escapes, substitutions and comments', () => {
  eq(W('a\\ b "c\\"d" e\\\nf'), ['a b', 'c"d', 'ef']);
  eq(W('X=$(dirname $(pwd)) "$(a (b))" `c d` "x`e f`"'), ['X=$(dirname $(pwd))$', '$(a (b))$', '`c d`$', 'x`e f`$']);
  eq(W('ls src # cat src/a.mjs'), ['ls', 'src']);
  eq(W('a#b'), ['a#b']);
});
const bp = (cmds) => { const s = new Scope(root); const env = new Map(); const r = []; for (const c of cmds) r.push(...bashPaths(c, s, env)); return { read: [...new Set(r)].sort(), skipped: s.skippedList() }; };
check('bashPaths: cd scopes the following tokens; a subshell cd ends with the subshell; $PWD is the cd directory', () => {
  eq(bp(['cd src && cat a.mjs $PWD/b.mjs', 'cat lib/g.mjs']).read, ['lib/g.mjs', 'src/a.mjs', 'src/b.mjs']);
  eq(bp(['(cd src; cat a.mjs); cat lib/g.mjs']).read, ['lib/g.mjs', 'src/a.mjs']);
  eq(bp([`cd ${root}; cat src/a.mjs`]).read, ['src/a.mjs']);
});
check('bashPaths: after a cd outside the root or to an unresolved target, only path-looking tokens are listed', () => {
  const r = bp([`cd ${outside}; cat out.txt plain src/a.mjs; cat ${join(root, 'lib/g.mjs')}`, 'D=$(mktemp -d); cd $D; cat x.mjs word']);
  eq(r.read, ['lib/g.mjs']);
  eq(r.skipped, [
    { token: 'out.txt', reason: 'outside root' },
    { token: 'src/a.mjs', reason: 'outside root' },
    { token: 'x.mjs', reason: 'unresolved' },
  ]);
});
check('bashPaths: assignments — bare, prefix, export; single pass; $(…) and self-reference stay unresolved; single quotes are literal', () => {
  const r = bp([`P=${root}`, 'export Q=src', 'R=lib cat $R/g.mjs', 'cat $P/src/a.mjs ${Q}/b.mjs', 'T=$T; cat $T/x.mjs', "cat '$P/src/a.mjs'", 'cat $NOPE/a.mjs -n']);
  eq(r.read, ['lib/g.mjs', 'src/a.mjs', 'src/b.mjs']);
  eq(r.skipped, [
    { token: '$NOPE/a.mjs', reason: 'unresolved' },
    { token: '$P/src/a.mjs', reason: 'unresolved' },
    { token: '$T/x.mjs', reason: 'unresolved' },
  ]);
});

// ---------------------------------------------------------------- transcript, report, buildScope
const tu = (name, input, id) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
check('readFromTranscript: Read, Grep path, Glob path + pattern (bare pattern searched from the path down), Bash; duplicate tool_use ids counted once', () => {
  const s = new Scope(root);
  const r = readFromTranscript([
    tu('Read', { file_path: join(root, 'src/a.mjs') }, 't1'),
    tu('Grep', { pattern: 'x', path: 'docs' }, 't2'),
    tu('Grep', { pattern: 'x' }, 't3'),
    tu('Glob', { pattern: '*.mjs', path: 'src' }, 't4'),
    tu('Glob', { pattern: 'test/*.mjs' }, 't5'),
    tu('Bash', { command: 'cat lib/g.mjs' }, 't6'),
    tu('Bash', { command: 'cat lib/g.mjs' }, 't6'),
    { type: 'user', message: { content: [{ type: 'tool_use', id: 't7', name: 'Read', input: { file_path: join(root, 'src/b.mjs') } }] } },
  ], s);
  eq([...new Set(r)].sort(), ['docs', 'lib/g.mjs', 'src', 'src/a.mjs', 'src/b.mjs', 'src/routes/r1.mjs', 'test/a.test.mjs']);
});
check('filesReadBlock: - lines under ## Files read, backticks stripped, ending at the next heading or fence', () => {
  eq(filesReadBlock('## Verdict: X\n## Files read\n- `src/a.mjs`\n* lib\n  - test/\nnot a line\n### If REJECT\n- no'), ['src/a.mjs', 'lib', 'test/']);
  eq(filesReadBlock('## Files read\n- a\n```loop-close\n- C1: met\n```'), ['a']);
  eq(filesReadBlock('## Files read\n- a\n#### x\n- b'), ['a']);
  eq(filesReadBlock('no block'), []);
});
check('buildScope: the whole object — sources split, report paths that record nothing left out, transcript_unavailable only without entries', () => {
  const goal = ['## Success criteria', '- [ ] C1 x', '      Done when: `src/a.mjs`'].join('\n');
  const rep = '## Verdict: APPROVE\n## Files read\n- docs/extra.md\n- src/zz.mjs\n';
  const s = buildScope({ root, entries: [tu('Read', { file_path: join(root, 'src/a.mjs') }, 'a')], report: rep, agentId: 'ag', runId: 'r1', goalText: goal });
  eq(s, {
    agent_id: 'ag', run_id: 'r1', verdict: 'APPROVE',
    cited: { C1: { 'src/a.mjs': sha('src/a.mjs') } },
    read: { 'docs/extra.md': sha('docs/extra.md'), 'src/a.mjs': sha('src/a.mjs') },
    sources: { transcript: ['src/a.mjs'], report: ['docs/extra.md'] },
    skipped: [{ token: 'src/zz.mjs', reason: 'unresolved' }],
  });
  const u = buildScope({ root, entries: null, report: rep, agentId: 'ag', runId: null, goalText: '' });
  eq([u.transcript_unavailable, u.run_id, u.sources.transcript, Object.keys(u.read)], [true, null, [], ['docs/extra.md']]);
});

// ---------------------------------------------------------------- edges the mutation pass found untested
check('Scope.pick: keys come out sorted whatever order they were read in; a dot-file inside the root is recorded', () => {
  const s = new Scope(root);
  s.token('src/b.mjs', root); s.token('.hidden.mjs', root); s.token('src/a.mjs', root);
  eq(Object.keys(s.pick(['src/b.mjs', '.hidden.mjs', 'src/a.mjs'])), ['.hidden.mjs', 'src/a.mjs', 'src/b.mjs']);
  eq(s.skippedList(), []);
});
check('buildScope: sources.report is sorted, not in Files-read order', () => {
  const s = buildScope({ root, entries: [], report: '## Files read\n- src/b.mjs\n- docs/extra.md\n- src/a.mjs\n', agentId: 'a', runId: 'r', goalText: '' });
  eq(s.sources.report, ['docs/extra.md', 'src/a.mjs', 'src/b.mjs']);
  eq(Object.keys(s.read), ['docs/extra.md', 'src/a.mjs', 'src/b.mjs']);
});
check('bashPaths: a cd to a directory that does not exist makes the following path-looking tokens unresolved', () => {
  eq(bp(['cd nosuchdir; cat x.mjs src/a.mjs; cat lib/g.mjs']), { read: [], skipped: [{ token: 'lib/g.mjs', reason: 'unresolved' }, { token: 'src/a.mjs', reason: 'unresolved' }, { token: 'x.mjs', reason: 'unresolved' }] });
});
check('lexBash: a backslash escape inside double quotes consumes exactly the escaped character', () => {
  eq(W('"\\a\\b" "\\$(x)"'), ['ab', '$(x)']);
});
check('lexBash: a $(…) inside double quotes ends at its own closing paren', () => {
  eq(W('"$(a) b" c'), ['$(a) b$', 'c']);
});
check('bashPaths: a word holding $(…) is never read as a path, even when it contains one', () => {
  eq(bp(['cat $(echo src/a.mjs) "`cat lib/g.mjs`"']), { read: [], skipped: [] });
});
check('bashPaths: ${NAME} with digits in the name is substituted', () => {
  eq(bp(['export V2=src; cat ${V2}/a.mjs $V2/b.mjs']).read, ['src/a.mjs', 'src/b.mjs']);
});
check('bashPaths: ${name} with lower-case letters is substituted; ${ARR[0]} is not a variable reference and is ignored', () => {
  eq(bp(['export my_dir2=src; cat ${my_dir2}/a.mjs']).read, ['src/a.mjs']);
  eq(bp(['node --test; echo "exit ${PIPESTATUS[0]}" ${PIPESTATUS[1]}']), { read: [], skipped: [] });
});

// ---------------------------------------------------------------- doneCheck (verdict-integrity item 5)
{
  const DG = ['# Goal', '## Success criteria (verifiable)',
    '- [ ] C1 the writers store null', '      Done when: `src/a.mjs` holds',
    '- [ ] C2 the README names the flag', '      Done when: README.md says so', ''].join('\n');
  const DGX = ['# Goal', '## Success criteria (verifiable)', '- [ ] first thing', '      Done when: one', '- [ ] second thing', '      Done when: two', ''].join('\n');
  const made = [];
  const mk = () => {
    const r = realpathSync(mkdtempSync(join(tmpdir(), 'loop-done-')));
    made.push(r);
    for (const f of ['src/a.mjs', 'src/b.mjs', 'README.md', 'test/t.mjs']) put(r, f);
    return r;
  };
  const fp = (r, p) => fingerprint(join(r, p)).sha;
  const scopeAt = (r, cited, read) => ({ cited: Object.fromEntries(cited.map((p) => [p, fp(r, p)])), read: Object.fromEntries(read.map((p) => [p, fp(r, p)])) });
  const pass = (n, criterion, scope, kind = 'criterion') => ({ n, intent: 'x', verdict: 'pass', kind, criteria_passed: 1, criterion, ...(scope ? { verifier_agent: `a${n}`, scope } : {}) });
  const ent = (n, verdict, kind, criterion) => ({ n, intent: 'x', verdict, kind, criteria_passed: 0, ...(criterion ? { criterion } : {}) });
  const marked = (history) => ({ status: 'running', run_id: 'r', scope_record: 'required', record_contract_since: 1, history });
  const both = (r) => ({ C1: scopeAt(r, ['src/a.mjs'], ['src', 'test/t.mjs']), C2: scopeAt(r, ['README.md'], ['test/t.mjs']) });
  const run = (r, state, goalText = DG, files = 'all') => doneCheck({ state, goalText, root: r, files });
  const OK = { ok: true, problems: [] };

  check('doneCheck: an unchanged scope is ok', () => {
    const r = mk();
    eq(run(r, marked([pass(1, 'C1,C2', both(r))])), OK);
  });
  check('doneCheck: a changed cited file names the criterion and the path (and the directory holding it)', () => {
    const r = mk(); const s = both(r); put(r, 'src/a.mjs', 'changed');
    eq(run(r, marked([pass(1, 'C1,C2', s)])), { ok: false, problems: [
      { criterion: 'C1', path: 'src', reason: 'changed since the pass at iteration 1' },
      { criterion: 'C1', path: 'src/a.mjs', reason: 'changed since the pass at iteration 1' }] });
  });
  check('doneCheck: a changed read file refuses every criterion that read it', () => {
    const r = mk(); const s = both(r); put(r, 'test/t.mjs', 'changed');
    eq(run(r, marked([pass(1, 'C1,C2', s)])), { ok: false, problems: [
      { criterion: 'C1', path: 'test/t.mjs', reason: 'changed since the pass at iteration 1' },
      { criterion: 'C2', path: 'test/t.mjs', reason: 'changed since the pass at iteration 1' }] });
  });
  check('doneCheck: a file changed inside a recorded directory, and a new file in it, refuse', () => {
    const r = mk(); const s = both(r); put(r, 'src/b.mjs', 'changed');
    eq(run(r, marked([pass(1, 'C1,C2', s)])), { ok: false, problems: [{ criterion: 'C1', path: 'src', reason: 'changed since the pass at iteration 1' }] });
    const r2 = mk(); const s2 = both(r2); put(r2, 'src/new.mjs', 'n');
    eq(run(r2, marked([pass(1, 'C1,C2', s2)])), { ok: false, problems: [{ criterion: 'C1', path: 'src', reason: 'changed since the pass at iteration 1' }] });
  });
  check('doneCheck: a deleted path is missing', () => {
    const r = mk(); const s = both(r); rmSync(join(r, 'README.md'));
    eq(run(r, marked([pass(1, 'C1,C2', s)])), { ok: false, problems: [{ criterion: 'C2', path: 'README.md', reason: 'missing' }] });
  });
  check('doneCheck: a new root file outside every recorded path is ok', () => {
    const r = mk(); const s = both(r); put(r, 'notes.txt', 'n');
    eq(run(r, marked([pass(1, 'C1,C2', s)])), OK);
  });
  check('doneCheck: a later review-fix pass with new scope refreshes the key; the stale older scope no longer counts', () => {
    const r = mk(); const s = both(r); put(r, 'src/a.mjs', 'changed');
    eq(run(r, marked([pass(1, 'C1,C2', s), pass(2, 'C1', both(r), 'review-fix')])), OK);
  });
  check('doneCheck: a later criterion-kind inconclusive unsatisfies, on a marked and on an unmarked run', () => {
    const r = mk(); const s = both(r);
    const h = [pass(1, 'C1,C2', s), ent(2, 'inconclusive', 'criterion', 'C2')];
    const want = { ok: false, problems: [{ criterion: 'C2', reason: 'latest verdict inconclusive (iteration 2)' }] };
    eq(run(r, marked(h)), want);
    eq(run(r, { status: 'running', record_contract_since: 1, history: [pass(1, 'C1'), ent(2, 'inconclusive', 'criterion', 'C2')] }), want);
  });
  check('doneCheck: a later criterion-kind fail refuses on a marked run, not on an unmarked one', () => {
    const r = mk(); const s = both(r);
    eq(run(r, marked([pass(1, 'C1,C2', s), ent(2, 'fail', 'criterion', 'C1')])), { ok: false, problems: [{ criterion: 'C1', reason: 'latest verdict fail (iteration 2)' }] });
    eq(run(r, { status: 'running', history: [pass(1, 'C1'), ent(2, 'fail', 'criterion', 'C1')] }), OK);
  });
  check('doneCheck: a review-fix fail or inconclusive, a bookkeeping fail and an escalate after a pass revoke nothing', () => {
    const r = mk(); const s = both(r);
    eq(run(r, marked([pass(1, 'C1,C2', s), ent(2, 'fail', 'review-fix', 'C1'), ent(3, 'inconclusive', 'review-fix', 'C2'), ent(4, 'fail', 'bookkeeping', 'C1'), ent(5, 'escalate', 'criterion', 'C2')])), OK);
  });
  check('doneCheck: a bare criterion-kind inconclusive blocks until a later pass of anything', () => {
    const r = mk(); const s = both(r);
    eq(run(r, marked([pass(1, 'C1,C2', s), ent(2, 'inconclusive', 'criterion')])), { ok: false, problems: [{ criterion: '*', reason: 'latest verdict inconclusive with no criterion (iteration 2)' }] });
    eq(run(r, marked([pass(1, 'C1,C2', s), ent(2, 'inconclusive', 'criterion'), ent(3, 'pass', 'bookkeeping')])), OK);
  });
  check('doneCheck: on a marked run a block no pass names refuses', () => {
    const r = mk();
    eq(run(r, marked([pass(1, 'C1', { C1: both(r).C1 })])), { ok: false, problems: [{ criterion: 'C2', reason: 'no pass names it' }] });
  });
  check('doneCheck: a later bookkeeping pass naming a key with no scope refuses on a marked run', () => {
    const r = mk(); const s = both(r);
    eq(run(r, marked([pass(1, 'C1,C2', s), pass(2, 'C1', null, 'bookkeeping')])), { ok: false, problems: [{ criterion: 'C1', reason: 'pass at iteration 2 recorded no scope' }] });
  });
  check('doneCheck: a marked run with no criterion block refuses', () => {
    const r = mk();
    eq(run(r, marked([pass(1, 'C1', { C1: both(r).C1 })]), '# Goal\n'), { ok: false, problems: [{ criterion: '*', reason: 'no criterion blocks in goal.md' }] });
  });
  check('doneCheck: an unmarked run reads no file and needs no pass per block', () => {
    const r = mk(); rmSync(join(r, 'src'), { recursive: true });
    eq(run(r, { status: 'done', history: [pass(1, 'C1'), ent(2, 'fail', 'review-fix', 'C2')] }), OK);
  });
  check("doneCheck: files 'none' skips the file check on a stale marked run, keeps the verdict rules", () => {
    const r = mk(); const s = both(r); put(r, 'src/a.mjs', 'changed');
    eq(run(r, marked([pass(1, 'C1,C2', s)]), DG, 'none'), OK);
    eq(run(r, marked([pass(1, 'C1', { C1: s.C1 })]), DG, 'none'), { ok: false, problems: [{ criterion: 'C2', reason: 'no pass names it' }] });
  });
  check('doneCheck: a sentence criterion resolves to its one block; one matching none names only itself', () => {
    const r = mk();
    eq(run(r, { status: 'running', record_contract_since: 1, history: [ent(1, 'inconclusive', 'criterion', 'the README names the flag')] }), { ok: false, problems: [{ criterion: 'C2', reason: 'latest verdict inconclusive (iteration 1)' }] });
    eq(run(r, { status: 'running', record_contract_since: 1, history: [ent(1, 'inconclusive', 'criterion', 'nothing like it')] }), { ok: false, problems: [{ criterion: 'nothing like it', reason: 'latest verdict inconclusive (iteration 1)' }] });
  });
  check('doneCheck: an id-less goal keys #1 and #2', () => {
    const r = mk(); const sc = { cited: {}, read: { 'README.md': fp(r, 'README.md') } };
    eq(run(r, marked([pass(1, '#1,#2', { '#1': sc, '#2': sc })]), DGX), OK);
    put(r, 'README.md', 'changed');
    eq(run(r, marked([pass(1, '#1,#2', { '#1': sc, '#2': sc })]), DGX), { ok: false, problems: [
      { criterion: '#1', path: 'README.md', reason: 'changed since the pass at iteration 1' },
      { criterion: '#2', path: 'README.md', reason: 'changed since the pass at iteration 1' }] });
  });
  check('doneCheck: a directory now over the cap cannot be fingerprinted', () => {
    const r = mk(); const s = both(r);
    for (let i = 0; i <= 5000; i++) writeFileSync(join(r, 'src', `f${i}.txt`), '');
    eq(run(r, marked([pass(1, 'C1,C2', s)])), { ok: false, problems: [{ criterion: 'C1', path: 'src', reason: 'cannot be fingerprinted: too large' }] });
  });
  check('doneCheck: R1 — with no marker, a history entry carrying scope marks the run (file check and every block needed)', () => {
    const r = mk(); const s = { C1: both(r).C1 }; put(r, 'src/a.mjs', 'changed');
    eq(run(r, { status: 'running', history: [pass(1, 'C1', s)] }), { ok: false, problems: [
      { criterion: 'C1', path: 'src', reason: 'changed since the pass at iteration 1' },
      { criterion: 'C1', path: 'src/a.mjs', reason: 'changed since the pass at iteration 1' },
      { criterion: 'C2', reason: 'no pass names it' }] });
  });
  check('doneCheck: a review-fix or bookkeeping inconclusive naming no criterion sets no run-level problem', () => {
    const r = mk(); const s = both(r);
    eq(run(r, marked([pass(1, 'C1,C2', s), ent(2, 'inconclusive', 'review-fix'), ent(3, 'inconclusive', 'bookkeeping')])), OK);
    eq(run(r, { status: 'running', history: [pass(1, 'C1'), ent(2, 'inconclusive', 'review-fix')] }), OK);
  });
  check('doneCheck: a later review-fix pass refreshes the key while the older scope is still intact', () => {
    const r = mk(); const s = both(r);
    eq(run(r, marked([pass(1, 'C1,C2', s), pass(2, 'C1', { C1: both(r).C1 }, 'review-fix')])), OK);
  });
  check('doneCheck: a path recorded in both cited and read is reported once per criterion', () => {
    const r = mk(); const s = { C1: scopeAt(r, ['src', 'src/a.mjs'], ['src', 'src/a.mjs']), C2: both(r).C2 };
    put(r, 'src/a.mjs', 'changed');
    eq(run(r, marked([pass(1, 'C1,C2', s)])), { ok: false, problems: [
      { criterion: 'C1', path: 'src', reason: 'changed since the pass at iteration 1' },
      { criterion: 'C1', path: 'src/a.mjs', reason: 'changed since the pass at iteration 1' }] });
  });
  check('formatProblems: one line per problem, path omitted when absent', () => {
    eq(formatProblems([{ criterion: 'C1', path: 'src/a.mjs', reason: 'missing' }, { criterion: '*', reason: 'no criterion blocks in goal.md' }]),
      ['C1: src/a.mjs — missing', '*: no criterion blocks in goal.md']);
  });
  // verdict-integrity row 7: an inconclusive from before the record contract changes nothing, as the breaker reads it.
  const pre = (history, extra = {}) => ({ status: 'running', run_id: 'r', ...extra, history });
  const INC2 = { ok: false, problems: [{ criterion: 'C2', reason: 'latest verdict inconclusive (iteration 2)' }] };
  check('doneCheck: with no record_contract_since an inconclusive naming C2 changes nothing', () => {
    const r = mk();
    eq(run(r, pre([ent(1, 'inconclusive', 'criterion', 'C2'), pass(2, 'C1')])), OK);
    eq(run(r, pre([pass(1, 'C1,C2'), ent(2, 'inconclusive', 'criterion', 'C2')])), OK);
    eq(run(r, pre([pass(1, 'C1,C2'), ent(2, 'inconclusive', 'criterion', 'C2')], { record_contract_since: 'soon' })), OK);
  });
  check('doneCheck: record_contract_since 2 — an inconclusive at n=1 changes nothing, one at n=2 unsatisfies', () => {
    const r = mk();
    eq(run(r, pre([ent(1, 'inconclusive', 'criterion', 'C2'), pass(2, 'C1')], { record_contract_since: 2 })), OK);
    eq(run(r, pre([pass(1, 'C1,C2'), ent(2, 'inconclusive', 'criterion', 'C2')], { record_contract_since: 2 })), INC2);
    eq(run(r, pre([pass(1, 'C1,C2'), ent(2, 'inconclusive', 'criterion', 'C2')], { record_contract_since: '2' })), INC2);
  });
  check('doneCheck: a pre-contract bare inconclusive sets no run-level problem; one under the contract does', () => {
    const r = mk();
    eq(run(r, pre([pass(1, 'C1'), ent(2, 'inconclusive', 'criterion')])), OK);
    eq(run(r, pre([pass(1, 'C1'), ent(2, 'inconclusive', 'criterion')], { record_contract_since: 3 })), OK);
    eq(run(r, pre([pass(1, 'C1'), ent(2, 'inconclusive', 'criterion')], { record_contract_since: 2 })), { ok: false, problems: [{ criterion: '*', reason: 'latest verdict inconclusive with no criterion (iteration 2)' }] });
  });
  check('doneCheck: an inconclusive entry with no n is pre-contract, as the breaker reads it', () => {
    const r = mk(); const { n, ...noN } = ent(1, 'inconclusive', 'criterion', 'C2');
    eq(run(r, pre([noN], { record_contract_since: 1 })), OK);
    eq(run(r, pre([{ ...noN, n: 1 }], { record_contract_since: 1 })), { ok: false, problems: [{ criterion: 'C2', reason: 'latest verdict inconclusive (iteration 1)' }] });
  });
  check('doneCheck: on a marked run a pre-contract inconclusive after a scoped pass leaves that pass in force, file check included', () => {
    const r = mk(); const s = both(r);
    const h = [pass(1, 'C1,C2', s), ent(2, 'inconclusive', 'criterion', 'C2')];
    eq(run(r, { ...marked(h), record_contract_since: 3 }), OK);
    eq(run(r, { ...marked(h), record_contract_since: 2 }), INC2);
    put(r, 'README.md', 'changed');
    eq(run(r, { ...marked(h), record_contract_since: 3 }), { ok: false, problems: [{ criterion: 'C2', path: 'README.md', reason: 'changed since the pass at iteration 1' }] });
  });
  check('doneCheck: a pre-contract fail on a marked run still unsatisfies (only inconclusive is read as before the contract)', () => {
    const r = mk(); const s = both(r);
    eq(run(r, { ...marked([pass(1, 'C1,C2', s), ent(2, 'fail', 'criterion', 'C1')]), record_contract_since: 3 }), { ok: false, problems: [{ criterion: 'C1', reason: 'latest verdict fail (iteration 2)' }] });
  });
  for (const r of made) rmSync(r, { recursive: true, force: true });
}

// ---- bashNamesScope (verdict-integrity row 7): [refused?, command, cwd under the root]. The list is closed: it is
// `item-7/pairs.json`, written out. `<root>` stands for the staged project's absolute path.
{
  const { bashNamesScope } = await import('./loop-scope.mjs');
  const FOLDS = process.platform === 'darwin' || process.platform === 'win32';
  const made = [];
  const stage = () => {
    const r = realpathSync(mkdtempSync(join(tmpdir(), 'loop-names-')));
    made.push(r);
    for (const d of ['.loop/scope', '.loop/iterations', 'scripts', 't/scope', 'docs']) mkdirSync(join(r, d), { recursive: true });
    for (const f of ['.loop/scope/a.json', '.loop/goal.md', 't/scope/f.json', '.loop/iterations/0001.md', 'scripts/loop-scope.mjs']) writeFileSync(join(r, f), '{}');
    return r;
  };
  const PAIRS = [
    // r1-list
    [true, "cd .loop && echo {} > scope/a.json", ""],
    [true, "echo {} > .loop/sc\"\"ope/a.json", ""],
    [true, "echo {} > .loop/sc\\ope/a.json", ""],
    [true, "echo {} > '.loop'/scope/a.json", ""],
    [true, "echo {} > ./.loop/scope/a.json", ""],
    [true, "echo x > .loop/iterations/../scope/a.json", ""],
    [true, "cd .loop/scope; touch a.json", ""],
    [true, "(cd .loop && cat scope/a.json)", ""],
    [true, "D=.loop; echo {} > $D/scope/a.json", ""],
    [true, "ls .loop/sc*", ""],
    [true, "pushd .loop >/dev/null && echo {} > scope/forged.json", ""],
    [true, "{ cd .loop; echo {} > scope/forged.json; }", ""],
    [true, "if cd .loop; then echo {} > scope/forged.json; fi", ""],
    [true, "cd -- .loop && echo {} > scope/forged.json", ""],
    [true, "cp .loop/goal.md .loop/sc{o,o}pe/", ""],
    [true, "echo {} > $'.loop/sc\\x6fpe/forged.json'", ""],
    [true, "echo {} > .loop//scope/a.json", ""],
    [true, "echo {} > scope/a.json", ".loop"],
    [true, "cat ../.loop/scope/a.json", "scripts"],
    [true, "cat .LOOP/scope/a.json", "", 'fold'],
    // r2-forms
    [true, "echo {} > .loop/[s]cope/a.json", ""],
    [true, "cp t/scope/f.json .loop/[s]cope/", ""],
    [true, "cd .l*p && echo {} > scope/new.json", ""],
    [true, "cd .loop/sc* && touch new.json", ""],
    [true, "cd .loop; cd sc*; touch new.json", ""],
    [true, "D=.loop; pushd $D >/dev/null && echo {} > scope/new.json", ""],
    [true, "cp -r t/scope .loop/", ""],
    [true, "cd t && cp -r scope ../.loop/", ""],
    // branches
    [true, "echo {} > .loop/sc$\"o\"pe/new.json", ""],
    [true, "x=$(cd .loop && cat scope/a.json)", ""],
    [true, "x=`cat .loop/sc\"\"ope/a.json`", ""],
    [true, "dd of=.loop//scope/a.json", ""],
    [true, "cd .loop && dd of=scope/a.json", ""],
    [true, "rsync -a t/scope .loop", ""],
    [true, "cp -r ../t/scope .", ".loop"],
    [true, "ls", ".loop/scope"],
    [true, "cat .loop/{sc{o,x}pe,y}/a.json", ""],
    [true, "cat <root>/.loop/sc\"\"ope/a.json", ""],
    [true, "cd <root>/.loop && cat scope/a.json", ""],
    [true, "D=.loop; E=$D/sc; cat ${E}ope/a.json", ""],
    [true, "ls .loop/*", ""],
    [true, "cd ../scripts; cd -; echo {} > scope/a.json", ".loop"],
    [true, "cd ../scripts || echo {} > scope/a.json", ".loop"],
    [true, "cd scripts && cat ../.loop/sc\"\"ope/a.json", ""],
    [true, "grep '[z-a]' x; cd .loop && cat scope/a.json", ""],
    // benign
    [false, "node scripts/loop-record.mjs --intent \"fix the scope record\"", ""],
    [false, "cd .loop && ls iterations", ""],
    [false, "echo scope", ""],
    [false, "grep -n scope scripts/loop-scope.mjs", ""],
    [false, "cat .loop/goal.md", ""],
    [false, "ls scope", ""],
    [false, "ls ../.loop/iterations", "scripts"],
    [false, "cat .loop/goal.md | grep scope", ""],
    [false, "ls .loop/*.md", ""],
    [false, "cat > .loop/goal.md <<'EOF'\nthe .loop dir and its scope file\nEOF", ""],
    [false, "cd ../.. && ls", ".loop/scope"],
    [false, "cd .. && grep -n scope scripts/loop-scope.mjs", ".loop"],
    [false, "cd <root>; grep -n \"scope\" docs/x", ".loop"],
    [false, "git add docs && git commit -m \"scope: guard\"", ""],
    [false, "cat .loop/archive/r/scope/a.json", ""],
    [false, "ls t/scope", ""],
    [false, "cp -r t/scope docs/", ""],
    [false, "ls .loop/iterations && cat scripts/*.mjs", ""],
    [false, "find . -name \"*.mjs\" | xargs grep -l bashPaths", ""],
  ];
  const at = stage();
  for (const [want, cmd, cwd, fold] of PAIRS) {
    if (fold && !FOLDS) { console.log(`skip  bashNamesScope: ${cmd} (case-sensitive file system)`); continue; }
    check(`bashNamesScope: ${want ? 'reaches' : 'leaves alone'} — [${cwd || '.'}] ${JSON.stringify(cmd)}`, () => eq(bashNamesScope(cmd.split('<root>').join(at), join(at, cwd)), want));
  }
  check('bashNamesScope: the list holds 64 pairs', () => eq(PAIRS.length, 64));
  check('bashNamesScope: a project with no .loop above cwd is never refused', () => {
    const r = realpathSync(mkdtempSync(join(tmpdir(), 'loop-none-'))); made.push(r); mkdirSync(join(r, 'scope'));
    eq(bashNamesScope('cat .loop/scope/a.json', r), false);
  });
  check('bashNamesScope: a wildcard matches only what is there — no .loop/scope yet, nothing to reach', () => {
    const r = stage(); rmSync(join(r, '.loop', 'scope'), { recursive: true });
    eq(['ls .loop/sc*', 'ls .loop/*', 'cat .loop/scope/a.json', 'cd .loop && cat scope/a.json'].map((c) => bashNamesScope(c, r)), [false, false, true, true]);
  });
  check('bashNamesScope: a word that is no valid pattern neither throws nor hides another word', () => {
    eq(["grep '[z-a]' .loop/goal.md", "grep '[z-a]' x; cd .loop && cat scope/a.json", "cat '.loop/[z-a]' .loop/[s]cope/a.json"].map((c) => bashNamesScope(c, at)), [false, true, true]);
  });
  check('bashNamesScope: a wildcard class is read as the shell reads it — negation, ranges, a literal bracket', () => {
    eq(['ls .loop/[!s]cope', 'ls .loop/[^x]cope', 'ls .loop/[r-t]cope', 'ls .loop/s?ope', 'ls .loop/s?cope', 'ls */scope', 'ls .loop/scope[', 'ls .loop/sco.e*'].map((c) => bashNamesScope(c, at)), [false, true, true, true, false, false, false, false]);
  });
  check('bashNamesScope: a heredoc body is text, the commands around it are not, and `<<` without its closing line is no heredoc', () => {
    const cd = 'cd .loop && cat scope/a.json';
    eq([`cat <<EOF\n${cd}\nEOF`, `cat <<'E O F'\n${cd}\nE O F`, `cat <<\\EOF\n${cd}\nEOF`, `cat <<-EOF\n\t${cd}\n\tEOF`, `cat <<EOF\nx\nEOF\n${cd}`, `echo $((1<<2))\n${cd}`, `cat <<< x\n${cd}`].map((c) => bashNamesScope(c, at)), [false, false, false, false, true, true, true]);
  });
  check('bashNamesScope: ANSI-C escapes — hex, octal, unicode, plain', () => {
    eq(["cat $'.loop/sc\\x6fpe/a'", "cat $'.loop/sc\\157pe/a'", "cat $'.loop/sc\\u006fpe/a'", "cat $'.loop/scope\\ta'", "cat $'.loop/iterations'"].map((c) => bashNamesScope(c, at)), [true, true, true, false, false]);
  });
  check('bashNamesScope: a link already on disk is followed, for a word and for a directory changed to', () => {
    const r = stage(); symlinkSync(join(r, '.loop'), join(r, 'L')); symlinkSync(join(r, '.loop', 'scope'), join(r, 'S'));
    eq(['cat L/scope/a.json', 'cd L && cat scope/new.json', 'cat S/a.json', 'touch S/new.json', 'cat L/goal.md'].map((c) => bashNamesScope(c, r)), [true, true, true, true, false]);
  });
  check('bashNamesScope: a leading cd moves the start only when the shell surely runs the rest there', () => {
    const [L, T] = ['.loop', ''];
    eq([['cd .. && grep -n scope docs/x', L], ['cd ..; grep -n scope docs/x', L], ['cd ..\ngrep -n scope docs/x', L], ['cd "<root>" && ls scope', L], ["cd '<root>' && ls scope", L],
      ['cd .. | ls scope', L], ['cd .. & ls scope', L], ['cd ../nowhere; ls scope', L], ['cd .. && cd "$OLDPWD" && ls scope', L], ['cd ..; popd; ls scope', L], ['grep -n scope goal.md', L], ['ls', '.loop/scope'], ['cd docs && ls scope', T]]
      .map(([c, d]) => bashNamesScope(c.replace('<root>', at), join(at, d))), [false, false, false, false, false, true, true, true, true, true, true, true, false]);
  });
  check('bashNamesScope: the value of an option written with `=` is a path too', () => {
    eq(['cd .loop && cp ../x --target-directory=scope', 'cd .loop && cp ../x --target-directory=iterations'].map((c) => bashNamesScope(c, at)), [true, false]);
  });
  check('bashNamesScope: a project entered through a link is the same project', () => {
    const r = stage(); const via = `${r}-link`; symlinkSync(r, via); made.push(via);
    eq(['cd .loop && cat scope/a.json', 'cat .loop/goal.md', `cat ${r}/.loop/sc*/a.json`].map((c) => bashNamesScope(c, via)), [true, false, true]);
  });
  check('bashNamesScope: ~ is the home directory, $PWD the start directory; an unknown variable is not guessed', () => {
    eq([['cat $PWD/scope/a.json', '.loop'], ['cat ${PWD}/.loop//scope', ''], ['cat $NOPE/scope/a.json', ''], ['cat ~/.loop//scope', '']].map(([c, d]) => bashNamesScope(c, join(at, d))), [true, true, false, true]);
  });
  check('bashNamesScope: the costliest shapes stay inside half the hook timeout', () => {
    const r = stage(); for (let i = 0; i < 40; i++) mkdirSync(join(r, `d${i}`));
    const cds = Array.from({ length: 40 }, (_, i) => `cd d${i}; cd ..;`).join(' ');
    const long = (f) => `${cds} ls ${Array.from({ length: 3000 }, (_, i) => f(i)).join(' ')}`;
    const wide = `{${Array.from({ length: 64 }, (_, i) => `x${i}`).join(',')}}`;
    for (const f of [(i) => `d1/a${i}/b/c`, (i) => `../d1/a${i}/b/c`, (i) => `a${i}/${wide}/b/c`, (i) => `a${i}/b/c/*${i}.txt`]) {
      const t = performance.now(); eq(bashNamesScope(long(f), r), false); const ms = performance.now() - t;
      assert.ok(ms < 10_000, `${Math.round(ms)} ms`);
    }
    eq(bashNamesScope(`${long((i) => `../d1/a${i}/b/c`)}; cat .loop/sc""ope/a.json`, r), true);
  });
  check('bashNamesScope: no command outlasts the hook, whatever makes it costly', () => {
    const r = stage(); for (let i = 0; i < 40; i++) { mkdirSync(join(r, `d${i}`)); writeFileSync(join(r, '.loop', 'scope', `a${(i * 7919 + 1e15).toString(16)}ab12.json`), '{}'); writeFileSync(join(r, '.loop', 'scope', `${'n'.repeat(230)}${i}`), '{}'); }
    mkdirSync(join(r, `${'a/'.repeat(350)}e`), { recursive: true });
    const b32 = `{${Array.from({ length: 32 }, (_, i) => i).join(',')}}`;
    const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(' ');
    const cds = many(40, (i) => `cd d${i}; cd ..;`);
    const shapes = {
      'a value doubled 24 times': `a=xxxxxxxxxxxxxxxx; ${'a=$a$a; '.repeat(24)}echo ${many(8, (i) => `\${a}${i}`)}`,
      'a long value used 2000 times a word': `a=${'x'.repeat(4000)}; echo ${many(24, (i) => i + '$a'.repeat(2000))}`,
      'words of 60 parts': `${cds} ls ${many(100, (i) => `../d1/w${i}{${Array.from({ length: 64 }, (_, k) => k).join(',')}}/${'a/'.repeat(60)}b`)}`,
      'brace products': `ls ${many(25, (i) => `${i}{a,b}{a,b}{a,b}{a,b}{a,b}{${','.repeat(1000)}}${'y/'.repeat(900)}`)}`,
      'many stars': `ls ${many(400, (i) => `.loop/scop?/${'*[0-z]'.repeat(12)}${i}q`)}`,
      'braces that never close': `a={${','.repeat(4000)}; echo ${many(900, (i) => `$a{0,1,2,3,4,5,6}{0,1,2,3,4,5,6,7,8}${i}`)}`,
      'braces that do': `a={${','.repeat(4000)}}; echo ${many(2000, (i) => `{0,1,2,3,4,5,6}{0,1,2,3,4,5,6,7,8}$a${i}`)}`,
      'long patterns': `a=../.loop/scop?/${'x'.repeat(3900)}*y*z; ${cds} ls ${many(9000, (i) => `\${a}${i}`)}`,
      'long patterns of classes': `a=../.loop/scop?/${'[a-z]'.repeat(780)}*y*z; ${cds} ls ${many(9000, (i) => `\${a}${i}`)}`,
      'brackets that never close': `ls ${many(24, (i) => '['.repeat(4000) + i)}`,
      'heredocs that never close': Array.from({ length: 14000 }, (_, i) => `\t<<-b${i % 7}`).join('\n'),
      'substitutions that never close': '$('.repeat(49000),
      'words under many levels of substitution': `a=${b32}_${b32}; ${'$('.repeat(1900)}${many(130, (i) => `=${i}$a`)}${')'.repeat(1900)}`,
      'a deep directory': `cd ${'a/'.repeat(350)}; ls ${many(100, (i) => `{${Array.from({ length: 40 }, (_, k) => `${'./'.repeat(k % 8)}${'/'.repeat(k >> 3)}e`).join(',')}}${'/'.repeat(i)}`)}`,
      'long classes against long names': `ls ${many(24, (i) => `'.loop/s*/*[${'b'.repeat(4000)}]${i}'`)}`,
      'more text than is read': `cd .loop && ls ${'x '.repeat(60000)}`,
    };
    // On a short deadline: whatever a shape costs, it is over soon after it — no step runs long without reading the clock.
    for (const [name, cmd] of Object.entries(shapes)) {
      const t = performance.now(); eq(bashNamesScope(cmd, r, 300), false); const ms = performance.now() - t;
      assert.ok(ms < 8000, `${name}: ${Math.round(ms)} ms`);
    }
    eq([0, 5000].map((ms) => bashNamesScope('cd .loop && cat scope/a.json', r, ms)), [false, true]);
  });
  check('bashNamesScope: the budget covers a long ordinary command', () => {
    eq(bashNamesScope(`echo ${Array.from({ length: 12_000 }, (_, i) => `w${i}`).join(' ')}; cd .loop && cat scope/a.json`, at), true);
  });
  check('bashNamesScope: the bounds leave what is inside them alone', () => {
    const pad = (n) => 'x'.repeat(n);
    eq([`a=${pad(4000)}; cd .loop && cat scope/a.json`, `a=scope; b=${pad(5000)}; cd .loop && cat $a/a.json`, `cd .loop && echo ${pad(5000)} && cat scope/a.json`,
      'ls .loop/s*c*o*p*e/a.json', 'ls .loop/*s*c*o*p*e*', 'ls .loop/x*c*o*p*e', 'ls .loop/s*c*o*p*x'].map((c) => bashNamesScope(c, at)), [true, true, true, true, true, false, false]);
  });
  for (const r of made) rmSync(r, { recursive: true, force: true });
}

// verdict-integrity row 6 — the one reading of "is this file still what was judged", shared by doneCheck and the review gate.
check('currentPrint: a file, a directory, a missing path, a path that is neither file nor directory', () => {
  const r = mkdtempSync(join(tmpdir(), 'current-print-'));
  try {
    const h = (s) => createHash('sha256').update(s).digest('hex');
    mkdirSync(join(r, 'd'));
    writeFileSync(join(r, 'd', 'x'), 'one');
    eq(currentPrint(r, 'd/x'), { sha: h('one') });
    eq(currentPrint(r, 'd'), { sha: h(`x\0${h('one')}\n`) });
    eq(currentPrint(r, 'gone'), { missing: true });
    if (process.platform !== 'win32') eq(currentPrint('/dev', 'null'), { skip: 'unresolved' });
  } finally { rmSync(r, { recursive: true, force: true }); }
});

// ---- verdict-integrity row 8 — PowerShell. What a verifier reads with it is in the pass's scope: [command, files].
{
  const { lexPowerShell, powerShellNamesScope } = await import('./loop-scope.mjs');
  const r = realpathSync(mkdtempSync(join(tmpdir(), 'ps-reads-')));
  for (const d of ['src', 'docs', 'test', '.loop/scope', ...Array.from({ length: 40 }, (_, i) => `d${i}`)]) mkdirSync(join(r, d), { recursive: true });
  for (const f of ['src/a.mjs', 'src/b.mjs', 'src/my file.txt', 'docs/guide.md', 'test/a.test.mjs', 'package.json']) writeFileSync(join(r, f), f);
  const READS = [
    ["Get-Content src\\a.mjs", ["src/a.mjs"]],
    ["Get-Content -Path .\\src\\a.mjs -Raw", ["src/a.mjs"]],
    ["gc src/a.mjs, src\\b.mjs | Select-String 'foo\\.bar'", ["src/a.mjs", "src/b.mjs"]],
    ["Get-Content -LiteralPath 'src\\my file.txt'", ["src/my file.txt"]],
    ["Get-Content \"src\\my file.txt\"", ["src/my file.txt"]],
    ["Get-Content src\\my` file.txt", ["src/my file.txt"]],
    ["Set-Location src; Get-Content a.mjs", ["src/a.mjs"]],
    ["cd src; gc a.mjs; cd ..; gc package.json", ["package.json", "src/a.mjs"]],
    ["Push-Location src; gc a.mjs; Pop-Location; gc package.json", ["package.json", "src/a.mjs"]],
    ["Set-Location -Path src; Get-Content b.mjs", ["src/b.mjs"]],
    ["$f = 'src\\a.mjs'; Get-Content $f", ["src/a.mjs"]],
    ["$d='src'; Get-Content \"$d\\b.mjs\"", ["src/b.mjs"]],
    ["$Dir='src'; Get-Content $dir\\a.mjs", ["src/a.mjs"]],
    ["Get-Content $PWD\\src\\a.mjs", ["src/a.mjs"]],
    ["Get-Content \"${pwd}\\src\\a.mjs\"", ["src/a.mjs"]],
    ["$env:D='src'; Get-Content $env:D\\b.mjs", ["src/b.mjs"]],
    ["node --test test\\a.test.mjs 2>&1", ["test/a.test.mjs"]],
    ["& node .\\test\\a.test.mjs", ["test/a.test.mjs"]],
    ["(Get-Content package.json | ConvertFrom-Json).version", ["package.json"]],
    ["$t = Get-Content src\\a.mjs -Raw; $t.Length", ["src/a.mjs"]],
    ["Select-String -Path src\\*.mjs -Pattern 'x'", ["src/a.mjs", "src/b.mjs"]],
    ["Get-ChildItem src -Recurse", ["src"]],
    ["Get-Content -Path:src\\a.mjs", ["src/a.mjs"]],
    ["if (Test-Path src\\a.mjs) { Get-Content src\\b.mjs }", ["src/a.mjs", "src/b.mjs"]],
    ["foreach ($f in 'src\\a.mjs','src\\b.mjs') { Get-Content $f }", ["src/a.mjs", "src/b.mjs"]],
    ["'src\\a.mjs','src\\b.mjs' | ForEach-Object { Get-Content $_ }", ["src/a.mjs", "src/b.mjs"]],
    ["Get-Content src\\a.mjs # then docs\\guide.md", ["src/a.mjs"]],
    ["<# docs\\guide.md #> Get-Content src\\a.mjs", ["src/a.mjs"]],
    ["@'\ndocs\\guide.md\n'@ | Set-Content out.txt; Get-Content src\\a.mjs", ["src/a.mjs"]],
    ["[IO.File]::ReadAllText(\"src\\a.mjs\")", ["src/a.mjs"]],
    ["Get-Content `\n  src\\a.mjs", ["src/a.mjs"]],
    ["Write-Output \"it's docs\"; Get-Content src\\a.mjs -TotalCount 5", ["src/a.mjs"]],
    ["Write-Output 'it''s'; Get-Content src\\b.mjs", ["src/b.mjs"]],
    ["Write-Output \"say \"\"hi\"\" now\"; Get-Content src\\b.mjs", ["src/b.mjs"]],
    ["Write-Output \"$(Get-Content src\\a.mjs)\"", ["src/a.mjs"]],
    ["git diff -- src\\a.mjs", ["src/a.mjs"]],
    ["Get-Content \"<root>\\src\\a.mjs\"", ["src/a.mjs"]],
    ["Get-Content 'src\\$x.mjs'", []],
    ["Get-Content $unknown\\a.mjs", []],
    ["Set-Location ..; Get-Content src\\a.mjs", []],
    ["Get-Content src\\absent.mjs", []],
    ["Write-Output 'no path here'", []],
  ];
  let id = 0;                                          // a transcript repeats a message; the reader takes each id once
  const call = (name, command) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${id++}`, name, input: { command } }] } });
  const read = (...entries) => Object.keys(buildScope({ root: r, entries, report: '## Verdict: APPROVE', agentId: 'a', runId: null, goalText: '' }).read).sort();
  for (const [cmd, want] of READS) check(`PowerShell reads: ${JSON.stringify(cmd)}`, () => eq(read(call('PowerShell', cmd.split('<root>').join(r))), want));
  check('PowerShell reads: the list holds 42 commands', () => eq(READS.length, 42));
  check('PowerShell reads: a variable carries to the next PowerShell call, never to or from a Bash call', () => {
    eq(read(call('PowerShell', "$f = 'src/a.mjs'"), call('PowerShell', 'Get-Content $f')), ['src/a.mjs']);
    eq(read(call('PowerShell', "$F = 'absent'"), call('Bash', 'F=src/a.mjs'), call('PowerShell', 'Get-Content $f')), []);
    eq(read(call('Bash', 'F=src'), call('PowerShell', 'Get-Content $f/b.mjs')), []);
    eq(read(call('PowerShell', "$F = 'src'"), call('Bash', 'cat $F/b.mjs')), []);
  });

  check('PowerShell reads: only a PowerShell call with a command text is read as one', () => {
    eq(read(call('Other', 'gc src/a.mjs')), []);
    eq(read(call('PowerShell', undefined)), []);
  });

  // The lexer by itself: [text, words and marks]. `;` is a separator (a run of them is one), `(` and `)` a place to come
  // back to, an empty word a here-string, a word followed by `$()` one that held a command, `\u0001` a `$` that is only a character.
  const MARK = { sep: ';', open: '(', close: ')' };
  const show = (text) => lexPowerShell(text, () => {}).map((t) => (t.mark ? MARK[t.mark] : t.word + (t.subst ? '$()' : ''))).filter((t, i, all) => t !== ';' || (i > 0 && all[i - 1] !== ';'));
  for (const [text, want] of [
    ["gc 'it''s.mjs' b", ['gc', "it's.mjs", 'b', ';']],
    ['gc "a ""b"" c" d', ['gc', 'a "b" c', 'd', ';']],
    ['gc "`$x" "a`"b" "c\\d" e', ['gc', '\u0001x', 'a"b', 'c/d', 'e', ';']],
    ['gc a`$b c` d', ['gc', 'a\u0001b', 'c d', ';']],
    ["gc 'a$b\\c' d", ['gc', 'a\u0001b/c', 'd', ';']],
    ['gc `\n  a', ['gc', 'a', ';']],
    ['gc a`', ['gc', 'a', ';']],
    ['gc a"b"\'c\'d', ['gc', 'abcd', ';']],
    ['gc a#b # c d\ngc e', ['gc', 'a#b', ';', 'gc', 'e', ';']],
    ['gc a # c', ['gc', 'a', ';']],
    ['gc <# x; # > y #> a <# b #> c', ['gc', 'a', 'c', ';']],
    ['gc a <# b', ['gc', 'a', ';']],
    ['gc a>b <c', ['gc', 'a', 'b', 'c', ';']],
    ['a;b|c&d(e){f}\ng,h', ['a', ';', 'b', ';', 'c', ';', 'd', ';', 'e', ';', 'f', ';', 'g', 'h', ';']],
    ['a $(b c) d', ['a', ';', 'b', 'c', ';', 'd', ';']],
    ['a "x $(gc (b) c) y" d; e', ['a', '$()', 'd', ';', 'gc', ';', 'b', ';', 'c', ';', 'e', ';']],
    ['a "$(b)$(c)" (d)', ['a', '$()', ';', 'b', ';', 'c', ';', 'd', ';']],
    ['a "$x (b)" "$5 #c"', ['a', '${X} (b)', '${5} #c', ';']],
    ['gc ${f}/a b', ['gc', '${F}/a', 'b', ';']],
    ['gc ${f} ${g}', ['gc', '${F}', '${G}', ';']],
    ['gc ${f', ['gc', '${f', ';']],
    ['gc $a$b', ['gc', '${A}${B}', ';']],
    ['gc $global:a $script:b $local:c $private:d $env:e', ['gc', '${A}', '${B}', '${C}', '${D}', '${ENV_E}', ';']],
    ['gc ${global:a} ${script:b} ${local:c} ${private:d} ${env:e}', ['gc', '${A}', '${B}', '${C}', '${D}', '${ENV_E}', ';']],
    ["$f = 'a b'; $g='c'; $env:h = d", ['F=a b', ';', 'G=c', ';', 'ENV_H=d', ';']],
    ['$f = "$(gc a)/b"; $g="$(gc c)"', ['F=$()', ';', 'gc', 'a', ';', 'G=$()', ';', 'gc', 'c', ';']],
    ['$f a b; a = b; $f =', ['${F}', 'a', 'b', ';', 'a', '=', 'b', ';', '${F}', '=', ';']],
    ["gc -Path:a '-Path:b' x-Path:c -P", ['gc', 'a', '-Path:b', 'x-Path:c', '-P', ';']],
    ['gc -path:a -Z:b; sl -passThru -Zz d', ['gc', 'a', 'b', ';', 'cd', 'd', ';']],
    ['$long = "$(gc a)"', ['LONG=$()', ';', 'gc', 'a', ';']],
    ["gc a@'b'c\n'@ d", ['gc', 'a@bc', ';', '@ d', ';']],
    ['gc $Env:e $Script:b', ['gc', '${ENV_E}', '${B}', ';']],
    ...['cd', 'chdir', 'sl', 'Set-Location'].map((v) => [`${v} -PassThru a-b`, ['cd', 'a-b', ';']]),
    ...['pushd', 'Push-Location'].map((v) => [`${v} d; a`, ['(', 'cd', 'd', ';', 'a', ';']]),
    ...['popd', 'Pop-Location'].map((v) => [`a; ${v}`, ['a', ';', ')', ';']]),
    ['cd; a', ['cd', '~$()', ';', 'a', ';']],
    ["@'\nx 'y\n\"@\n'@ | sc a; gc b", ['', ';', 'sc', 'a', ';', 'gc', 'b', ';']],
    ['$t = @" \t\nx "y\n\'@\n"@; gc b', ['T=', ';', 'gc', 'b', ';']],
    ["@'\nx\n'@; a; @'\ny\n'@; b", ['', ';', 'a', ';', '', ';', 'b', ';']],
    ["gc @'\nx", ['gc', '@\nx', ';']],
    ["gc a@'b'\nc", ['gc', 'a@b', ';', 'c', ';']],
  ]) check(`lexPowerShell: ${JSON.stringify(text)}`, () => eq(show(text), want));
  check('lexPowerShell: `$D` and `$env:D` are two variables', () => {
    eq(read(call('PowerShell', "$D = 'src'; $env:D = 'docs'; gc $D/a.mjs, $env:D/guide.md")), ['docs/guide.md', 'src/a.mjs']);
  });
  check('lexPowerShell: nesting without end is read to a bounded depth, unclosed here-strings are searched for once', () => {
    lexPowerShell('"$('.repeat(20_000), () => {});
    lexPowerShell('"$("'.repeat(20_000), () => {});
    let n = 0;
    lexPowerShell("@'\n".repeat(2000), () => { n += 1; });
    eq(n < 20_000, true);
  });
  check('powerShellNamesScope: `*>` is every stream, not a file name', () => {
    const at = join(r, '.loop');
    eq(['rg foo *>&1', 'gci ../src *>&1', 'node x.mjs *> ../out.txt', 'gc *', 'gc scope/a.json *>&1'].map((c) => powerShellNamesScope(c, at)), [false, false, false, true, true]);
  });
  check('powerShellNamesScope: a leading `cd` is not taken as the only place the rest runs in', () => {
    eq(powerShellNamesScope('cd src; Pop-Location; cd .loop; gc scope/a.json', r), true);
  });

  // The guard's clock is read in every loop over the text: each shape spends its length in one loop, which owes `floor` readings.
  const N = 5000;
  for (const [name, text, floor] of [
    ['plain text', 'a '.repeat(N), 2 * N], ['single quotes', `'${'x'.repeat(N)}'`, N], ['double quotes', `"${'x'.repeat(N)}"`, N],
    ['the end of a $( )', `"$(${'('.repeat(N)}`, 2 * N], ['lines', 'x\n'.repeat(N), 3 * N], ['the end of a here-string', `@'\n${'x\n'.repeat(N)}`, 4 * N],
  ]) check(`lexPowerShell reads the clock: ${name}`, () => {
    let n = 0;
    lexPowerShell(text, () => { n += 1; });
    eq(n >= floor, true);
    assert.throws(() => lexPowerShell(text, () => { throw new Error('late'); }), /late/);
  });
  check('lexPowerShell has no default clock', () => assert.throws(() => lexPowerShell('gc a'), TypeError));

  const rep = (s) => s.repeat(Math.floor(99_000 / s.length));
  for (const [name, cmd] of Object.entries({
    'nested "$("': rep('"$("'), 'unclosed "$(': rep('"$('), 'open parens': `"$(${rep('(')}`, 'chained here-strings': rep("@'\n'@"), 'unclosed here-strings': rep("@'\n@\"\n"),
    'growing values': `$a='xx';${rep('$a="$a$a";')}`, 'braces': rep('{a,b}'), 'words over many directories': `${Array.from({ length: 40 }, (_, i) => `cd d${i}`).join('; ')}; echo ${Array.from({ length: 12_000 }, (_, i) => `d1/a${i % 97}/`).join(' ')}`,
  })) check(`powerShellNamesScope: a 50 ms deadline holds on ${name}`, () => {
    const t = performance.now();
    eq(powerShellNamesScope(cmd, r, 50), false);
    eq(performance.now() - t < 2000, true);
  });
  check('powerShellNamesScope: a deadline already past allows, the same command inside it is refused', () => {
    eq([powerShellNamesScope('cd .loop; gc scope/a.json', r, -1), powerShellNamesScope('cd .loop; gc scope/a.json', r)], [false, true]);
  });
  rmSync(r, { recursive: true, force: true });
}

rmSync(root, { recursive: true, force: true });
rmSync(outside, { recursive: true, force: true });
console.log(failed === 0 ? `\nall ${count} checks passed` : `\n${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
