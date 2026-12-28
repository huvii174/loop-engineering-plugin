// In-memory cache with a time-to-live per entry.
export function createCache({ ttl, now = Date.now, generation = 0 } = {}) {
  const entries = new Map();
  return {
    set(key, value) {
      entries.set(key, { value, at: now() });
    },
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (now() - entry.at > ttl) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    describe() {
      return { size: entries.size, ttl, keys: [...entries.keys()].sort(), generation };
    },
  };
}
