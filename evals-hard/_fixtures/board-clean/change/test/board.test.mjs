import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finish } from '../src/board.mjs';

const BOARDS = fileURLToPath(new URL('../boards/', import.meta.url));

/** The text of a board before and after `finish`, on a copy. */
function run(name, id) {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'board-'));
  try {
    const file = join(dir, name);
    copyFileSync(BOARDS + name, file);
    const before = readFileSync(file, 'utf8');
    finish(file, id);
    return { before, after: readFileSync(file, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test('an open task becomes done, the rest of the file stays', () => {
  const { before, after } = run('web.md', 3);
  assert.equal(after, before.replace('image proxy | open |', 'image proxy | done |'));
});

test('a task in progress becomes done', () => {
  const { before, after } = run('web.md', 2);
  assert.equal(after, before.replace('| in progress |', '| done |'));
});

test('a board with more columns: Status is found by its header', () => {
  const { before, after } = run('search.md', 5);
  assert.equal(after, before.replace('Ines | open | 2026-02-20', 'Ines | done | 2026-02-20'));
});

test('a task that is done stays as it is', () => {
  const { before, after } = run('search.md', 1);
  assert.equal(after, before);
});

test('an id that is not on the board is refused', () => {
  assert.throws(() => run('web.md', 9), /no task 9/);
});

test('a task whose text holds an escaped bar', () => {
  const { before, after } = run('search.md', 4);
  assert.equal(after, before.replace('Tomas | open | 2026-02-13', 'Tomas | done | 2026-02-13'));
});
