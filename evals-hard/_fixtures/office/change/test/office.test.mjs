import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readText } from '../src/lib/files.mjs';
import { onCopy } from './scratch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const office = (args, root = ROOT) => {
  const r = spawnSync(process.execPath, [`${ROOT}bin/office.mjs`, ...args], { encoding: 'utf8', env: { ...process.env, OFFICE_ROOT: root } });
  return { status: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};

test('no command and an unknown one print the usage', () => {
  assert.equal(office([]).status, 2);
  assert.match(office(['constructor']).err, /^usage: office statement\|/);
});

test('on-call: every team, or the one that is named', () => {
  assert.equal(office(['on-call', '2026-01-13']).out, 'backend: Tomas\ndata: Samir\nmobile: Priya');
  assert.equal(office(['on-call', '2026-01-13', 'data']).out, 'Samir');
  assert.equal(office(['on-call', '2025-12-31']).out, 'backend: nobody\ndata: nobody\nmobile: nobody');
});

test('board and finish', () => onCopy(['boards'], (root) => {
  assert.equal(office(['finish', 'web', '4'], root).out, 'web: task 4 is done');
  assert.equal(office(['board', 'web'], root).out, '2. Drop the old icon font (in progress)\n3. Cache headers for the image proxy (open)');
}));

test('may-release: the exit code is the decision', () => {
  assert.deepEqual(office(['may-release', '2026-01-12']), { status: 0, out: '2026-01-12: the required suites are in order', err: '' });
  assert.deepEqual(office(['may-release', '2026-01-13']), { status: 1, out: 'checkout: 2 of 96 failed', err: '' });
});

test('a policy from the request to the site', () => onCopy(['policies', 'reviews'], (root) => {
  office(['ask', 'privacy', 'jonas'], root);
  assert.match(office(['waiting'], root).out, /^privacy: jonas, since \d{4}-\d{2}-\d{2}\nreturns: jonas, since 2026-01-08$/);
  assert.equal(office(['publish', 'privacy'], root).err, 'privacy: not approved');
  office(['approve', 'privacy', 'jonas'], root);
  assert.equal(office(['publish', 'privacy'], root).out, 'privacy: on the site');
  assert.equal(readText(root, 'site/privacy.md'), readText(root, 'policies/privacy.md'));
}));

test('plan-add puts a task next', () => onCopy(['plans'], (root) => {
  assert.equal(office(['next', 'kitchen'], root).out, 'Plaster');
  office(['plan-add', 'kitchen', 'k5', 'Mend', 'the', 'pipe'], root);
  assert.equal(office(['next', 'kitchen'], root).out, 'Mend the pipe');
}));

test('a statement for one party, and a name that is a path', () => {
  assert.equal(office(['statement', '2026-02', 'Quay', 'Hotel']).out.split('\n').length, 4);
  assert.deepEqual(office(['board', '../rota/data']), { status: 1, out: '', err: 'not a name: ../rota/data' });
});
