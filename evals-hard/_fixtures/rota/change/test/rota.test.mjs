import test from 'node:test';
import assert from 'node:assert/strict';
import { onCall, shifts } from '../src/rota.mjs';

test('a day inside a shift', () => {
  assert.equal(onCall('backend', '2026-01-14'), 'Tomas');
  assert.equal(onCall('mobile', '2026-01-07'), 'Oskar');
});

test('the first and the last day of a shift belong to it', () => {
  assert.equal(onCall('backend', '2026-01-12'), 'Tomas');
  assert.equal(onCall('backend', '2026-01-18'), 'Tomas');
  assert.equal(onCall('mobile', '2026-01-18'), 'Priya');
});

test('a day before or after the rota has nobody', () => {
  assert.equal(onCall('backend', '2026-01-04'), null);
  assert.equal(onCall('backend', '2026-02-02'), null);
});

test('the shifts keep the order of the file', () => {
  assert.deepEqual(shifts('backend').map((s) => s.person), ['Ines', 'Tomas', 'Wen', 'Ines']);
});

test('a shift of two weeks', () => {
  assert.equal(onCall('data', '2026-01-11'), 'Samir');
  assert.equal(onCall('data', '2026-01-30'), 'Judit');
});

test('a name that is no team is refused', () => {
  assert.throws(() => onCall('../backend', '2026-01-14'), /no such team/);
});
