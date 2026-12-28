import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { blockers, mayRelease } from '../src/nightly.mjs';
import { onCopy } from './scratch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const suite = (name, more = {}) => ({ name, tests: 10, passed: 10, failed: 0, seconds: 1, ...more });

test('a night with every required suite in order', () => {
  assert.deepEqual(mayRelease(ROOT, '2026-01-12'), { night: '2026-01-12', blockers: [] });
});

test('failures in a required suite block, and the suite is named', () => {
  assert.deepEqual(mayRelease(ROOT, '2026-01-13').blockers, ['checkout: 2 of 96 failed']);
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

test('without a night the newest report decides', () => onCopy(['reports', 'config'], (root) => {
  assert.equal(mayRelease(root).night, '2026-01-14');
}));
