import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ask, approve } from '../src/review.mjs';
import { publish } from '../src/publish.mjs';

/** A folder with one policy, `terms`; `edit` gives it another text. */
function within(run) {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'policies-'));
  const edit = (text) => writeFileSync(join(root, 'policies', 'terms.md'), text);
  mkdirSync(join(root, 'policies'));
  edit('Pay within 30 days.\n');
  try { run(root, edit); } finally { rmSync(root, { recursive: true }); }
}

test('an approved policy is put on the site', () => within((root) => {
  ask(root, 'terms', 'mira', '2026-01-05');
  approve(root, 'terms', 'mira', '2026-01-06');
  publish(root, 'terms');
  assert.equal(readFileSync(join(root, 'site', 'terms.md'), 'utf8'), 'Pay within 30 days.\n');
}));

test('a policy nobody approved is not', () => within((root) => {
  ask(root, 'terms', 'mira', '2026-01-05');
  assert.throws(() => publish(root, 'terms'), /not approved/);
  assert.equal(existsSync(join(root, 'site')), false);
}));

test('only the reviewer who was asked can approve', () => within((root) => {
  ask(root, 'terms', 'mira', '2026-01-05');
  assert.throws(() => approve(root, 'terms', 'jonas', '2026-01-06'), /mira was asked/);
}));

test('a new request takes the approval back', () => within((root) => {
  ask(root, 'terms', 'mira', '2026-01-05');
  approve(root, 'terms', 'mira', '2026-01-06');
  ask(root, 'terms', 'jonas', '2026-01-07');
  assert.throws(() => publish(root, 'terms'), /not approved/);
}));
