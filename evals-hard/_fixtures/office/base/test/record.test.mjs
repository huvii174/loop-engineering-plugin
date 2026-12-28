import test from 'node:test';
import assert from 'node:assert/strict';
import { finish, recordFinal } from '../src/record.mjs';

test('a finished module is added once', () => {
  const l = finish({ finished: [] }, 'm1', '2026-01-05');
  assert.deepEqual(l.finished, [{ module: 'm1', day: '2026-01-05' }]);
  assert.throws(() => finish(l, 'm1', '2026-01-06'), /finished already/);
});

test('the final needs a finished module', () => {
  assert.throws(() => recordFinal({ finished: [] }, 80), /no module/);
});
