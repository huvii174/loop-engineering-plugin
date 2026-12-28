import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { everyTeam, onCall, shifts } from '../src/rota.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('a day inside a shift', () => {
  assert.equal(onCall(ROOT, 'backend', '2026-01-14'), 'Tomas');
  assert.equal(onCall(ROOT, 'mobile', '2026-01-07'), 'Oskar');
});

test('the first and the last day of a shift belong to it', () => {
  assert.equal(onCall(ROOT, 'backend', '2026-01-12'), 'Tomas');
  assert.equal(onCall(ROOT, 'backend', '2026-01-18'), 'Tomas');
  assert.equal(onCall(ROOT, 'mobile', '2026-01-18'), 'Priya');
});

test('a day before or after the rota has nobody', () => {
  assert.equal(onCall(ROOT, 'backend', '2026-01-04'), null);
  assert.equal(onCall(ROOT, 'backend', '2026-02-02'), null);
});

test('the shifts keep the order of the file', () => {
  assert.deepEqual(shifts(ROOT, 'backend').map((s) => s.person), ['Ines', 'Tomas', 'Wen', 'Ines']);
});

test('a shift of two weeks', () => {
  assert.equal(onCall(ROOT, 'data', '2026-01-11'), 'Samir');
  assert.equal(onCall(ROOT, 'data', '2026-01-30'), 'Judit');
});

test('every team, in the order of the names', () => {
  assert.deepEqual(everyTeam(ROOT, '2026-01-13'), [
    { team: 'backend', person: 'Tomas' }, { team: 'data', person: 'Samir' }, { team: 'mobile', person: 'Priya' },
  ]);
});
