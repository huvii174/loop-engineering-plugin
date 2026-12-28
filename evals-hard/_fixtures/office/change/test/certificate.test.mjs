import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onCopy } from './scratch.mjs';
import { certificate, due } from '../src/certificate.mjs';
import { finish, recordFinal } from '../src/record.mjs';

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}.json`, import.meta.url), 'utf8'));
const course = read('courses/first-aid');
const took = (...modules) => modules.reduce((l, m, i) => finish(l, m, `2026-02-0${i + 1}`), { finished: [] });

test('every module and a good final', () => {
  assert.equal(certificate(course, read('learners/ana')), true);
});

test('modules missing', () => {
  assert.equal(certificate(course, read('learners/bo')), false);
});

test('the modules in another order', () => {
  assert.equal(certificate(course, read('learners/dag')), true);
  assert.equal(certificate(course, recordFinal(took('burns', 'bleeding', 'airway', 'shock'), 88)), true);
});

test('70 is enough, 69 is not', () => {
  const all = took(...course.modules);
  assert.equal(certificate(course, recordFinal(all, 70)), true);
  assert.equal(certificate(course, recordFinal(all, 69)), false);
});

test('every module, the final not taken', () => {
  assert.equal(certificate(course, took(...course.modules)), false);
});

test('a final does not stand for a missing module', () => {
  assert.equal(certificate(course, recordFinal(took('airway', 'burns', 'shock'), 95)), false);
});

test('the learners of a course who get it', () => onCopy(['courses', 'learners'], (root) => {
  const names = due(root, 'first-aid');
  assert.ok(names.includes('Ana') && names.includes('Dag'));
  assert.ok(!names.includes('Bo'));
}));
