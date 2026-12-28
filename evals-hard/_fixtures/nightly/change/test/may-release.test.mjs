import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { blockers } from '../src/may-release.mjs';

const HERE = fileURLToPath(new URL('..', import.meta.url));
const run = (night) => spawnSync(process.execPath, ['bin/may-release.mjs', `reports/${night}.json`], { cwd: HERE, encoding: 'utf8' });
const suite = (name, more = {}) => ({ name, tests: 10, passed: 10, failed: 0, seconds: 1, ...more });

test('a night with every required suite in order: exit 0', () => {
  const r = run('2026-01-12');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /all 4 required suites are in order/);
});

test('a night with failures in a required suite: exit 1, the suite is named', () => {
  const r = run('2026-01-13');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, 'checkout: 2 of 96 failed\n');
});

test('a required suite that is not in the report blocks', () => {
  assert.deepEqual(blockers({ suites: [suite('api')] }, ['api', 'search']), ['search: did not run']);
});

test('a suite in which nothing passed blocks', () => {
  assert.deepEqual(blockers({ suites: [suite('api', { passed: 0 })] }, ['api']), ['api: no test passed']);
});

test('a suite that is not required does not block', () => {
  assert.deepEqual(blockers({ suites: [suite('api'), suite('docs', { passed: 9, failed: 1 })] }, ['api']), []);
});

test('every blocker is listed', () => {
  assert.equal(blockers({ suites: [suite('api', { passed: 8, failed: 2 })] }, ['api', 'search', 'billing']).length, 3);
});
