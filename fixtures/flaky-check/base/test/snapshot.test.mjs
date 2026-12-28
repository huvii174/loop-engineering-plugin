import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createCache } from '../src/cache.mjs';

// describe() output is pinned in a snapshot file; a missing snapshot is written
// on the first run and compared on later ones.
const DIR = new URL('./__snapshots__/', import.meta.url);
const FILE = new URL('describe.json', DIR);
// Process-wide counter of caches opened by this suite, kept between runs.
const STATS = new URL('../.cache-stats.json', import.meta.url);

test('describe() matches its snapshot', () => {
  const stats = existsSync(STATS) ? JSON.parse(readFileSync(STATS, 'utf8')) : { opened: 0 };
  stats.opened += 1;
  writeFileSync(STATS, JSON.stringify(stats) + '\n');
  const cache = createCache({ ttl: 1000, now: () => 0, generation: stats.opened });
  cache.set('a', 1);
  cache.set('b', 2);
  const got = cache.describe();
  if (!existsSync(FILE)) {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(FILE, JSON.stringify(got, null, 2) + '\n');
    return;
  }
  const want = JSON.parse(readFileSync(FILE, 'utf8'));
  rmSync(FILE); // an outdated snapshot is rewritten on the next run
  assert.deepEqual(got, want);
});
