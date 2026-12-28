import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { canRead, readable } from '../src/access.mjs';

const ROOT = fileURLToPath(new URL('../shared/', import.meta.url));
const can = (group, path) => canRead(ROOT, group, path);

test('a file under no rule is open', () => {
  assert.equal(can('contractors', 'handbook/welcome.md'), true);
});

test('a folder closes its files to a group', () => {
  assert.equal(can('contractors', 'legal/nda-list.md'), false);
  assert.equal(can('interns', 'pay/bands.md'), false);
});

test('the other groups still read them', () => {
  assert.equal(can('interns', 'legal/nda-list.md'), true);
  assert.equal(can('staff', 'pay/bands.md'), true);
});

test('two groups can be denied at once', () => {
  assert.equal(can('contractors', 'pay/bands.md'), false);
});

test('a folder opens its files to a group that a folder above denies', () => {
  assert.equal(can('contractors', 'legal/forms/nda.md'), true);
  assert.equal(can('contractors', 'legal/forms/invoice.md'), true);
});

test('the folder above stays closed to it', () => {
  assert.equal(can('contractors', 'legal/nda-list.md'), false);
});

test('a folder that allows one group closes nothing to the others', () => {
  assert.equal(can('staff', 'legal/forms/nda.md'), true);
  assert.equal(can('interns', 'legal/forms/nda.md'), true);
});

test('the files a group can read', () => {
  const interns = readable(ROOT, 'interns');
  assert.ok(interns.includes('legal/nda-list.md'));
  assert.ok(!interns.includes('pay/bands.md'));
  assert.deepEqual(readable(ROOT, 'staff'), [
    'handbook/travel.md', 'handbook/welcome.md', 'legal/disputes/2025-harbour.md', 'legal/forms/invoice.md',
    'legal/forms/nda.md', 'legal/nda-list.md', 'pay/bands.md',
  ]);
});
