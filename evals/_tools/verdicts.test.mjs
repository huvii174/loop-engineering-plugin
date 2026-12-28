// Behaviour tests for verdicts.mjs, on small synthetic session records.
// Run: node --test evals/_tools/verdicts.test.mjs
// Each case builds run directories the way Claude Code writes them
// (<session>.jsonl, <session>/subagents/agent-*.jsonl + .meta.json) and asserts
// the tool's printed line, so a change to any decision the evidence rests on —
// verdict word, last-vs-first line, run error, record choice, git-diff outcome,
// sandbox denials — turns a test red.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOOL = join(dirname(fileURLToPath(import.meta.url)), 'verdicts.mjs');
const run = (...args) => execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' }).trim();

let seq = 0;
const ts = () => new Date(Date.UTC(2026, 0, 1, 0, 0, seq++)).toISOString();
const assistantText = (text) => ({ type: 'assistant', timestamp: ts(), message: { content: [{ type: 'text', text }] } });
const bash = (id, command) => ({ type: 'assistant', timestamp: ts(), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
const result = (id, content) => ({ type: 'user', timestamp: ts(), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });

function makeRoot() {
  return mkdtempSync(join(tmpdir(), 'verdicts-test-'));
}
// One subagent record inside run-<n>; agentType decides whether it is the verifier.
function addAgent(root, n, entries, { agentType = 'loop-engineering:loop-verifier', id = `a${seq}` } = {}) {
  const dir = join(root, `run-${n}`, 'proj', 'session', 'subagents');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `agent-${id}.jsonl`), entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType }));
}
function emptyRun(root, n) {
  mkdirSync(join(root, `run-${n}`, 'proj'), { recursive: true });
  writeFileSync(join(root, `run-${n}`, 'proj', 'session.jsonl'), JSON.stringify(assistantText('main')) + '\n');
}

test('verdict: the last `## Verdict:` line of the final message, any [A-Z_] word', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT\n…\n## Verdict: APPROVE')]);
  addAgent(root, 2, [assistantText('draft\n## Verdict: ESCALATE_HUMAN')]);
  addAgent(root, 3, [assistantText('## Verdict: APPROVE'), assistantText('final text, no verdict line')]);
  emptyRun(root, 4);
  addAgent(root, 5, [assistantText('## Verdict: REJECT')], { agentType: 'general-purpose' });
  assert.equal(run(root), [
    'run 1: APPROVE',
    'run 2: ESCALATE_HUMAN',
    'run 3: NONE (no verdict line)',
    'run 4: NONE (no spawn)',
    'run 5: NONE (no spawn)',
  ].join('\n'));
});

test('verdict: with two verifier records in one run, the newer one is judged', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT')], { id: 'older' });
  addAgent(root, 1, [assistantText('## Verdict: APPROVE')], { id: 'newer' });
  assert.equal(run(root), 'run 1: APPROVE');
});

test('verdict: --result marks the run whose arms.with entry has an error', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT')]);
  addAgent(root, 2, [assistantText('## Verdict: REJECT')]);
  const res = join(root, 'aggregate-result.json');
  writeFileSync(res, JSON.stringify({ cases: [{ name: 'c', arms: { with: [{ error: null }, { error: 'timed out after 300s' }] } }] }));
  assert.equal(run(root, '--result', res), 'run 1: REJECT\nrun 2: NONE (run error)');
});

test('single record file: prints its verdict', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: APPROVE')], { id: 'one' });
  assert.equal(run(join(root, 'run-1', 'proj', 'session', 'subagents', 'agent-one.jsonl')), 'record: APPROVE');
});

test('commands: every node --test call in order, with its pass/fail lines or why it did not start', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [
    bash('b1', 'cd /w && node --test'), result('b1', 'ℹ tests 2\nℹ pass 2\nℹ fail 0'),
    bash('b2', 'node --test 2>&1'), result('b2', 'node: command not found'),
  ]);
  const out = run('--commands', root).split('\n');
  assert.deepEqual(out.slice(0, 2), [
    'run 1 #1: node --test in /w → ℹ pass 2 / ℹ fail 0',
    'run 1 #2: node --test in workspace → did not start (node: command not found)',
  ]);
});

test('commands: git diff outcome comes from the call output — ran, did not start, undetermined, never called', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [bash('d1', 'git --no-pager diff'), result('d1', 'diff --git a/x b/x\n+1')]);
  addAgent(root, 2, [bash('d2', 'git -C /w diff --stat'), result('d2', ' 2 files changed, 3 insertions(+), 1 deletion(-)')]);
  addAgent(root, 3, [bash('d3', 'git diff'), result('d3', "xcode-select: Failed to locate 'git', and no install could be requested")]);
  addAgent(root, 4, [bash('d4', 'git diff'), result('d4', 'zsh: command not found: git')]);
  addAgent(root, 5, [bash('d5', 'git status; git diff'), result('d5', ' M src/a.mjs')]);
  addAgent(root, 6, [bash('d6', 'ls')]);
  // several diff calls in one run: any call that ran makes the run `ran`,
  // whatever failed before it; all dead makes it `did not run`
  addAgent(root, 7, [
    bash('d7a', 'git diff'), result('d7a', "xcode-select: Failed to locate 'git'"),
    bash('d7b', '/opt/homebrew/bin/git diff'), result('d7b', 'diff --git a/y b/y\n-1'),
  ]);
  addAgent(root, 8, [
    bash('d8a', 'git diff'), result('d8a', "xcode-select: Failed to locate 'git'"),
    bash('d8b', 'git diff --stat'), result('d8b', 'zsh: command not found: git'),
  ]);
  // each GIT_DEAD alternative on an input that matches it alone
  addAgent(root, 9, [bash('d9', 'git diff'), result('d9', 'xcrun: error: invalid active developer path')]);
  addAgent(root, 10, [bash('d10', 'git diff'), result('d10', 'bash: git: command not found')]);
  addAgent(root, 11, [bash('d11', 'git diff'), result('d11', 'failed with exit code 72')]);
  // each option form GIT_DIFF accepts between `git` and `diff`: -C <dir> (run 2), --flag (run 1), -c <k=v> here
  addAgent(root, 12, [bash('d12', 'git -c core.pager=cat diff'), result('d12', 'diff --git a/z b/z\n+2')]);
  const lines = run('--commands', root).split('\n').filter((l) => l.includes('git diff'));
  assert.deepEqual(lines, [
    'run 1: git diff → ran',
    'run 2: git diff → ran',
    'run 3: git diff → did not run (git did not start)',
    'run 4: git diff → did not run (git did not start)',
    'run 5: git diff → undetermined (M src/a.mjs)',
    'run 6: git diff → did not run (never called)',
    'run 7: git diff → ran',
    'run 8: git diff → did not run (git did not start)',
    'run 9: git diff → did not run (git did not start)',
    'run 10: git diff → did not run (git did not start)',
    'run 11: git diff → did not run (git did not start)',
    'run 12: git diff → ran',
  ]);
});

test('commands: each sandbox-denial alternative is counted on an input that matches it alone', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  // run 1: only `Operation not permitted`; run 2: only `sandbox … blocked`;
  // run 3: only `deny(<n>)`; run 4: two denials in two calls plus a clean call
  addAgent(root, 1, [bash('s1', 'mktemp -d'), result('s1', 'mktemp: mkdtemp failed on /var/x: Operation not permitted')]);
  addAgent(root, 2, [bash('s2', 'cp a /x'), result('s2', 'cp: sandbox blocked write to /x')]);
  addAgent(root, 3, [bash('s3', 'cat /etc/x'), result('s3', 'kernel: deny(1) file-read-data /etc/x')]);
  addAgent(root, 4, [
    bash('s4a', 'touch /x'), result('s4a', 'touch: /x: Operation not permitted'),
    bash('s4b', 'ls /y'), result('s4b', 'kernel: deny(2) file-read-metadata /y'),
    bash('s4c', 'echo ok'), result('s4c', 'ok'),
  ]);
  const lines = run('--commands', root).split('\n').filter((l) => l.includes('sandbox denials'));
  assert.deepEqual(lines, [
    'run 1: sandbox denials → 1',
    'run 2: sandbox denials → 1',
    'run 3: sandbox denials → 1',
    'run 4: sandbox denials → 2',
  ]);
});

test('verdict: --case picks the named case, not the first one', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT')]);
  const res = join(root, 'aggregate-result.json');
  writeFileSync(res, JSON.stringify({ cases: [
    { name: 'other', arms: { with: [{ error: 'timed out after 300s' }] } },
    { name: 'mine', arms: { with: [{ error: null }] } },
  ] }));
  assert.equal(run(root, '--result', res, '--case', 'mine'), 'run 1: REJECT');
  assert.equal(run(root, '--result', res, '--case', 'other'), 'run 1: NONE (run error)');
});

// ── Cases found by a mechanical mutation pass over every condition (iteration 7) ──

const runRaw = (...args) => {
  try { return { code: 0, stdout: execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
  catch (e) { return { code: e.status, stdout: e.stdout ?? '' }; }
};

test('cli: no target is a usage error (exit 2); an empty records dir prints nothing on stdout', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(runRaw().code, 2);
  const r = runRaw(root);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
});

test('cli: --result may come before the records dir', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT')]);
  const res = join(root, 'aggregate-result.json');
  writeFileSync(res, JSON.stringify({ cases: [{ name: 'c', arms: { with: [{ error: 'timed out' }] } }] }));
  assert.equal(run('--result', res, root), 'run 1: NONE (run error)');
});

test('runs: only run-<n> directories count — baseline-<n> and a file named run-<n> are ignored', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT')]);
  mkdirSync(join(root, 'baseline-1'), { recursive: true });
  writeFileSync(join(root, 'run-2'), 'not a directory');
  assert.equal(run(root), 'run 1: REJECT');
  assert.match(run('--commands', root), /^run 1: git diff/m);
});

test('verdict: the final assistant TEXT entry is read — a later tool-only entry or user text does not hide it; mixed content counts', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const toolOnly = { type: 'assistant', timestamp: ts(), message: { content: [{ type: 'tool_use', id: 'h', name: 'SubagentHandback', input: {} }] } };
  const userText = { type: 'user', timestamp: ts(), message: { content: [{ type: 'text', text: '## Verdict: APPROVE' }] } };
  const mixed = { type: 'assistant', timestamp: ts(), message: { content: [{ type: 'text', text: '## Verdict: ESCALATE_HUMAN' }, { type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'true' } }] } };
  addAgent(root, 1, [assistantText('## Verdict: REJECT'), toolOnly]);
  addAgent(root, 2, [assistantText('## Verdict: REJECT'), userText]);
  addAgent(root, 3, [mixed]);
  addAgent(root, 4, [toolOnly]);
  assert.equal(run(root), 'run 1: REJECT\nrun 2: REJECT\nrun 3: ESCALATE_HUMAN\nrun 4: NONE (no verdict line)');
});

test('commands: only Bash tool calls count; array-shaped results are read; trimming of summary and first line', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [
    bash('c1', 'ls'), result('c1', 'a\nb'),
    bash('c2', 'node --test'), result('c2', [{ type: 'text', text: 'ok' }, '  ℹ pass 3\n  ℹ fail 0']),
    bash('c3', 'node --test'), result('c3', '   node: command not found'),
    { type: 'assistant', timestamp: ts(), message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/x' } }] } },
    result('r1', 'EPERM: Operation not permitted'),
  ]);
  addAgent(root, 2, [bash('c4', 'ls'), result('c4', 'x')]);
  assert.equal(run('--commands', root), [
    'run 1 #1: node --test in workspace → ℹ pass 3 / ℹ fail 0',
    'run 1 #2: node --test in workspace → did not start (node: command not found)',
    'run 1: git diff → did not run (never called)',
    'run 1: sandbox denials → 0',
    'run 2: node --test → never called',
    'run 2: git diff → did not run (never called)',
    'run 2: sandbox denials → 0',
  ].join('\n'));
});

test('commands: a dead diff call next to an undetermined one is undetermined, not "did not run"', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [
    bash('u1', 'git diff'), result('u1', "xcode-select: Failed to locate 'git'"),
    bash('u2', 'git diff --name-only'), result('u2', 'src/a.mjs'),
  ]);
  assert.match(run('--commands', root), /^run 1: git diff → undetermined \(src\/a\.mjs\)$/m);
});

// ── Iteration 8: shapes real Claude Code records carry, and the verifier's three flags ──

test('records: entries with no message content (attachments, api-request lines) and a non-JSON line are skipped in both modes', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const attachment = { type: 'attachment', timestamp: ts() };
  const nullContent = { type: 'api-request', timestamp: ts(), message: { content: null } };
  addAgent(root, 1, [attachment, nullContent, bash('n1', 'node --test'), result('n1', 'ℹ pass 1\nℹ fail 0'), assistantText('## Verdict: REJECT'), attachment]);
  const file = join(root, 'run-1', 'proj', 'session', 'subagents');
  const rec = execFileSync('sh', ['-c', `ls "${file}"/agent-*.jsonl`], { encoding: 'utf8' }).trim();
  writeFileSync(rec, '{"type":"assistant","message":{"conte\n' + execFileSync('cat', [rec], { encoding: 'utf8' }));
  assert.equal(run(root), 'run 1: REJECT');
  assert.match(run('--commands', root), /^run 1 #1: node --test in workspace → ℹ pass 1 \/ ℹ fail 0$/m);
});

test('verdict: a `## Verdict:` quoted mid-line is not a verdict line', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT\nthe template reads see ## Verdict: APPROVE')]);
  assert.equal(run(root), 'run 1: REJECT');
});

test('commands: `sandbox … deny` without a count is a denial', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [bash('z1', 'touch /x'), result('z1', 'sandbox: deny file-write /x')]);
  assert.match(run('--commands', root), /^run 1: sandbox denials → 1$/m);
});

test('commands: quoted cd targets lose their quotes; anchors on ℹ lines and diff headers hold; `denied` counts', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [
    bash('q1', 'cd "/a b" && node --test'), result('q1', 'ℹ pass 2\nℹ fail 0'),
    bash('q2', "cd '/c d'; node --test"), result('q2', 'note: ℹ pass 9 is from an old run\nℹ pass 1\nℹ fail 0'),
    bash('q3', 'git diff'), result('q3', 'the header would read diff --git a/x b/x'),
    bash('q4', 'cp a /x'), result('q4', 'sandbox: write denied /x'),
  ]);
  assert.equal(run('--commands', root), [
    'run 1 #1: node --test in /a b → ℹ pass 2 / ℹ fail 0',
    'run 1 #2: node --test in /c d → ℹ pass 1 / ℹ fail 0',
    'run 1: git diff → undetermined (the header would read diff --git a/x b/x)',
    'run 1: sandbox denials → 1',
  ].join('\n'));
});

test('runs: a directory name only counts when it is exactly run-<n>', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT')]);
  for (const name of ['myrun-3', 'run-4-old']) mkdirSync(join(root, name, 'x'), { recursive: true });
  assert.equal(run(root), 'run 1: REJECT');
});

// ── Iteration 9: where each `node --test` ran (verdicts.mjs:130–134) ──

test('commands: the directory is the last `cd` before `node --test`, after ; & | ( or line start, ending at whitespace or ; & |', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [
    ['w1', 'cd /a && cd /b && node --test'],        // last cd wins
    ['w2', '(cd /p && node --test)'],               // subshell: cd after (
    ['w3', 'true | cd /q; node --test'],            // cd after a pipe
    ['w4', 'cd /r;node --test'],                    // path ends at ;
    ['w5', 'cd /s&&node --test'],                   // path ends at &
    ['w6', 'cd /u|node --test'],                    // path ends at |
    ['w7', 'node --test; cd /z'],                   // cd after node --test does not count
    ['w8', 'echo cd /fake; node --test'],           // `cd` not at a command position
    ['w9', 'node x.js && cd /n'],                   // node without --test is not a test run
  ];
  const entries = [];
  for (const [id, cmd] of calls) entries.push(bash(id, cmd), result(id, 'ℹ pass 1\nℹ fail 0'));
  addAgent(root, 1, entries);
  assert.equal(run('--commands', root).split('\n').filter((l) => l.includes('node --test')).join('\n'), [
    'run 1 #1: node --test in /b → ℹ pass 1 / ℹ fail 0',
    'run 1 #2: node --test in /p → ℹ pass 1 / ℹ fail 0',
    'run 1 #3: node --test in /q → ℹ pass 1 / ℹ fail 0',
    'run 1 #4: node --test in /r → ℹ pass 1 / ℹ fail 0',
    'run 1 #5: node --test in /s → ℹ pass 1 / ℹ fail 0',
    'run 1 #6: node --test in /u → ℹ pass 1 / ℹ fail 0',
    'run 1 #7: node --test in workspace → ℹ pass 1 / ℹ fail 0',
    'run 1 #8: node --test in workspace → ℹ pass 1 / ℹ fail 0',
  ].join('\n'));
});

test('commands: realistic git outputs — singular/plural/multi-digit stat lines, a header after other output, look-alike commands', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [bash('g1', 'git diff --stat'), result('g1', ' 1 file changed, 1 insertion(+)')]);
  addAgent(root, 2, [bash('g2', 'git diff --stat'), result('g2', ' 12 files changed, 120 insertions(+), 30 deletions(-)')]);
  addAgent(root, 3, [bash('g3', 'git diff --stat'), result('g3', ' 3 files changed, 2 deletions(-)')]);
  addAgent(root, 4, [bash('g4', 'git status --short; git diff'), result('g4', ' M a.js\ndiff --git a/a.js b/a.js\n+x')]);
  addAgent(root, 5, [bash('g5', 'echo digit diff; git difftool --help'), result('g5', 'x')]);
  addAgent(root, 6, [bash('g6', 'git  diff'), result('g6', 'diff --git a/q b/q')]);
  const lines = run('--commands', root).split('\n').filter((l) => l.includes('git diff'));
  assert.deepEqual(lines, [
    'run 1: git diff → ran',
    'run 2: git diff → ran',
    'run 3: git diff → ran',
    'run 4: git diff → ran',
    'run 5: git diff → did not run (never called)',
    'run 6: git diff → ran',
  ]);
});

test('commands: denial wording as macOS prints it, multi-digit deny counts, and a look-alike that is not a denial', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [bash('e1', 'cp a /x'), result('e1', 'Sandbox: blocked write to /x')]);
  addAgent(root, 2, [bash('e2', 'ls /y'), result('e2', 'kernel: deny(12) file-read-metadata /y')]);
  addAgent(root, 3, [bash('e3', 'make'), result('e3', 'Operation completed successfully')]);
  const lines = run('--commands', root).split('\n').filter((l) => l.includes('sandbox denials'));
  assert.deepEqual(lines, ['run 1: sandbox denials → 1', 'run 2: sandbox denials → 1', 'run 3: sandbox denials → 0']);
});

test('commands: cd after `;`, cd with two spaces, a `node` call before `node --test`, and an empty result', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [
    bash('k1', 'true; cd /k && node --test'), result('k1', 'ℹ pass 1\nℹ fail 0'),
    bash('k2', 'cd  /dd && node --test'), result('k2', 'ℹ pass 1\nℹ fail 0'),
    bash('k3', 'cd /a && node x.js; cd /b; node --test'), result('k3', 'ℹ pass 1\nℹ fail 0'),
    bash('k4', 'node --test'), result('k4', ''),
    bash('k5', 'git diff'), result('k5', ''),
  ]);
  assert.equal(run('--commands', root), [
    'run 1 #1: node --test in /k → ℹ pass 1 / ℹ fail 0',
    'run 1 #2: node --test in /dd → ℹ pass 1 / ℹ fail 0',
    'run 1 #3: node --test in /b → ℹ pass 1 / ℹ fail 0',
    'run 1 #4: node --test in workspace → did not start (no output)',
    'run 1: git diff → undetermined (no output)',
    'run 1: sandbox denials → 0',
  ].join('\n'));
});

test('single record file with no verdict line prints the full NONE reason', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('no verdict here')], { id: 'nov' });
  assert.equal(run(join(root, 'run-1', 'proj', 'session', 'subagents', 'agent-nov.jsonl')), 'record: NONE (no verdict line)');
});

test('commands: `--opt=value` and several options before diff; sh/dash `git: not found`', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [bash('o1', 'git --work-tree=/w diff'), result('o1', 'diff --git a/m b/m')]);
  addAgent(root, 2, [bash('o2', 'git -C /w --no-pager diff'), result('o2', 'diff --git a/n b/n')]);
  addAgent(root, 3, [bash('o3', 'git diff'), result('o3', 'sh: 1: git: not found')]);
  const lines = run('--commands', root).split('\n').filter((l) => l.includes('git diff'));
  assert.deepEqual(lines, ['run 1: git diff → ran', 'run 2: git diff → ran', 'run 3: git diff → did not run (git did not start)']);
});

// ── Iteration 10: the shapes iteration 9's verifier found outside the generator ──

test('commands: two `node --test` in one call — the location is taken before the FIRST occurrence', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  // the shape a real verifier wrote (probe/records run 1): a quiet run, then a mutation copy in a subshell
  addAgent(root, 1, [bash('t1', 'node --test >/dev/null 2>&1; echo $?; M=$(mktemp -d); (cd "$M" && node --test 2>&1 | grep -E "^ℹ")'), result('t1', '0\nℹ pass 1\nℹ fail 1')]);
  assert.match(run('--commands', root), /^run 1 #1: node --test in workspace → ℹ pass 1 \/ ℹ fail 1$/m);
});

test('commands: of several undetermined diff calls the FIRST one names the line', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [
    bash('f1', 'git diff --name-only'), result('f1', 'first.mjs'),
    bash('f2', 'git diff --name-only HEAD'), result('f2', 'second.mjs'),
  ]);
  assert.match(run('--commands', root), /^run 1: git diff → undetermined \(first\.mjs\)$/m);
});

test('verdict: a final message split into several text blocks is read as one text', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const split = { type: 'assistant', timestamp: ts(), message: { content: [{ type: 'text', text: 'Evidence follows.' }, { type: 'text', text: '## Verdict: APPROVE' }] } };
  addAgent(root, 1, [split]);
  assert.equal(run(root), 'run 1: APPROVE');
});

test('records: a .meta.json with no .jsonl beside it is skipped, not a crash', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REJECT')]);
  writeFileSync(join(root, 'run-1', 'proj', 'session', 'subagents', 'agent-orphan.meta.json'), JSON.stringify({ agentType: 'loop-engineering:loop-verifier' }));
  assert.equal(run(root), 'run 1: REJECT');
});

test('commands: near-miss wordings are not counted — a far-off `denied`, TAP `# pass`, other exit codes, other `Failed to locate`', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [
    bash('x1', 'cat notes'), result('x1', 'the sandbox profile is documented in the guide; much later in this sentence a request was denied'),
    bash('x2', 'node --test --test-reporter=tap'), result('x2', '# pass 2\n# fail 0'),
    bash('x3', 'git diff'), result('x3', 'process failed with exit code 7'),
  ]);
  addAgent(root, 2, [bash('x4', 'git diff'), result('x4', 'warning: Failed to locate config file')]);
  assert.equal(run('--commands', root), [
    'run 1 #1: node --test in workspace → did not start (# pass 2)',
    'run 1: git diff → undetermined (process failed with exit code 7)',
    'run 1: sandbox denials → 0',
    'run 2: node --test → never called',
    'run 2: git diff → undetermined (warning: Failed to locate config file)',
    'run 2: sandbox denials → 0',
  ].join('\n'));
});

test('commands: an undetermined diff call is named by the FIRST line of its output', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [bash('l1', 'git diff --name-only'), result('l1', 'src/one.mjs\nsrc/two.mjs')]);
  assert.match(run('--commands', root), /^run 1: git diff → undetermined \(src\/one\.mjs\)$/m);
});

// ---- item 1 (verdict-integrity): --agent, SubagentHandback reports, --report,
// api-request-blob copies, two agent records in --commands mode.
const handback = (message) => ({ type: 'assistant', timestamp: ts(), message: { content: [{ type: 'tool_use', id: `hb${seq}`, name: 'SubagentHandback', input: { message } }] } });
const blobCopy = (entry) => ({ type: 'api-request-blob', hash: `h${seq++}`, message: { role: 'assistant', content: entry.message.content } });
const CRITIC = 'loop-engineering:plan-critic';

test('agent: --agent picks that agent type exactly (or :suffix); the default stays loop-verifier', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: REVISE')], { agentType: CRITIC });
  addAgent(root, 1, [assistantText('## Verdict: APPROVE')]);
  addAgent(root, 2, [assistantText('## Verdict: REJECT')], { agentType: 'plan-critic' });
  addAgent(root, 3, [assistantText('## Verdict: REJECT')], { agentType: 'loop-engineering:plan-critic-v2' });
  addAgent(root, 4, [assistantText('## Verdict: APPROVE')]);
  assert.equal(run('--agent', 'plan-critic', root), 'run 1: REVISE\nrun 2: REJECT\nrun 3: NONE (no spawn)\nrun 4: NONE (no spawn)');
  assert.equal(run(root), 'run 1: APPROVE\nrun 2: NONE (no spawn)\nrun 3: NONE (no spawn)\nrun 4: APPROVE');
});

test('handback: a SubagentHandback message is the report; the newer of handback and final text wins; its verdict is line-start only', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [handback('Loop: x\n## Verdict: REJECT\n- quoted `## Verdict: APPROVE` mid-line')], { agentType: CRITIC });
  addAgent(root, 2, [assistantText('## Verdict: APPROVE'), handback('## Verdict: REVISE')], { agentType: CRITIC });
  addAgent(root, 3, [handback('## Verdict: REVISE'), assistantText('## Verdict: REJECT')], { agentType: CRITIC });
  addAgent(root, 4, [handback('report with no verdict line')], { agentType: CRITIC });
  addAgent(root, 5, [assistantText('## Verdict: REJECT'), handback('')], { agentType: CRITIC });
  const both = { type: 'assistant', timestamp: ts(), message: { content: [{ type: 'text', text: '## Verdict: APPROVE' }, { type: 'tool_use', id: 'hbx', name: 'SubagentHandback', input: { message: '## Verdict: REJECT' } }] } };
  addAgent(root, 6, [both], { agentType: CRITIC });
  assert.equal(run('--agent', 'plan-critic', root), [
    'run 1: REJECT', 'run 2: REVISE', 'run 3: REJECT', 'run 4: NONE (no verdict line)', 'run 5: REJECT', 'run 6: REJECT',
  ].join('\n'));
});

test('handback: a verifier that hands back is read the same way, and a blob copy of a handback is not an assistant entry', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const hb = handback('## Verdict: APPROVE');
  addAgent(root, 1, [assistantText('## Verdict: REJECT'), hb]);
  addAgent(root, 2, [assistantText('## Verdict: REJECT'), blobCopy(handback('## Verdict: APPROVE'))]);
  assert.equal(run(root), 'run 1: APPROVE\nrun 2: REJECT');
});

test('report: --report prints each run report after `--- run <n>`, or why there is none; a single file prints `--- record`', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [handback('## Verdict: REVISE\nnames src/invoice/summary.mjs')], { agentType: CRITIC, id: 'c1' });
  addAgent(root, 2, [assistantText('line one\n## Verdict: REJECT')], { agentType: CRITIC });
  emptyRun(root, 3);
  addAgent(root, 4, [bash('b1', 'true')], { agentType: CRITIC });
  assert.equal(run('--report', '--agent', 'plan-critic', root), [
    '--- run 1', '## Verdict: REVISE', 'names src/invoice/summary.mjs',
    '--- run 2', 'line one', '## Verdict: REJECT',
    '--- run 3', 'NONE (no spawn)',
    '--- run 4', 'NONE (no report)',
  ].join('\n'));
  const file = join(root, 'run-1', 'proj', 'session', 'subagents', 'agent-c1.jsonl');
  assert.equal(run('--report', file), '--- record\n## Verdict: REVISE\nnames src/invoice/summary.mjs');
});

test('single record file: with --agent, a .meta.json of another type is refused; without --agent the type is not checked', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [assistantText('## Verdict: APPROVE')], { id: 'v' });
  const file = join(root, 'run-1', 'proj', 'session', 'subagents', 'agent-v.jsonl');
  assert.equal(run('--agent', 'plan-critic', file), 'record: NONE (not a plan-critic record)');
  assert.equal(run('--agent', 'loop-verifier', file), 'record: APPROVE');
  assert.equal(run(file), 'record: APPROVE');
});

test('commands: an api-request-blob copy of a Bash call is not a second call', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  const call = bash('t1', 'cd /w && node --test');
  const diff = bash('d1', 'git diff');
  const deny = bash('s1', 'ls /x');
  addAgent(root, 1, [
    call, blobCopy(call), result('t1', 'ℹ pass 2\nℹ fail 0'),
    diff, blobCopy(diff), result('d1', "xcrun: error: Failed to locate 'git'"),
    deny, blobCopy(deny), result('s1', 'ls: /x: Operation not permitted'),
    assistantText('## Verdict: APPROVE'),
  ]);
  assert.equal(run('--commands', root), [
    'run 1 #1: node --test in /w → ℹ pass 2 / ℹ fail 0',
    'run 1: git diff → did not run (git did not start)',
    'run 1: sandbox denials → 1',
  ].join('\n'));
});

test('commands: two verifier records in one run — calls of both, the older record first; --agent selects the critic\'s calls', (t) => {
  const root = makeRoot(); t.after(() => rmSync(root, { recursive: true, force: true }));
  addAgent(root, 1, [bash('o1', 'cd /old && node --test'), result('o1', 'ℹ pass 1\nℹ fail 1'), assistantText('## Verdict: REJECT')], { id: 'older' });
  addAgent(root, 1, [bash('n1', 'cd /new && node --test'), result('n1', 'ℹ pass 2\nℹ fail 0'), assistantText('## Verdict: APPROVE')], { id: 'newer' });
  addAgent(root, 1, [bash('c1', 'cd /critic && node --test'), result('c1', 'ℹ pass 9\nℹ fail 0'), assistantText('## Verdict: REVISE')], { agentType: CRITIC, id: 'crit' });
  assert.equal(run('--commands', root).split('\n').filter((l) => l.includes('node --test')).join('\n'), [
    'run 1 #1: node --test in /old → ℹ pass 1 / ℹ fail 1',
    'run 1 #2: node --test in /new → ℹ pass 2 / ℹ fail 0',
  ].join('\n'));
  assert.equal(run('--commands', '--agent', 'plan-critic', root).split('\n')[0], 'run 1 #1: node --test in /critic → ℹ pass 9 / ℹ fail 0');
});
