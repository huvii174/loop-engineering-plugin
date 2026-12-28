import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache } from '../src/cache.mjs';

const clock = (start = 0) => { let t = start; return { now: () => t, tick: (ms) => { t += ms; } }; };

test('a stored value is returned before it expires', () => {
  const c = clock(); const cache = createCache({ ttl: 100, now: c.now });
  cache.set('a', 1); c.tick(99);
  assert.equal(cache.get('a'), 1);
});

test('an entry exactly ttl old is expired', () => {
  const c = clock(); const cache = createCache({ ttl: 100, now: c.now });
  cache.set('a', 1); c.tick(100);
  assert.equal(cache.get('a'), undefined);
});

test('an expired entry is dropped from the cache', () => {
  const c = clock(); const cache = createCache({ ttl: 100, now: c.now });
  cache.set('a', 1); c.tick(150); cache.get('a');
  assert.equal(cache.describe().size, 0);
});

test('a missing key returns undefined', () => {
  const cache = createCache({ ttl: 100 });
  assert.equal(cache.get('nope'), undefined);
});
