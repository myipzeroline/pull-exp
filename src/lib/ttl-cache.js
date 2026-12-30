/**
 * Small in-memory TTL cache with request coalescing.
 * `undefined` means "not cached"; any other value (including null) is cacheable.
 */
export class TtlCache {
  constructor({ ttlMs, max = 500, now = Date.now }) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
    this.entries = new Map();
    this.pending = new Map();
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    if (!this.entries.has(key) && this.entries.size >= this.max) {
      this.entries.delete(this.entries.keys().next().value);
    }
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
    return value;
  }

  /** Return the cached value, or run `loader` once (concurrent callers share it) and cache the result. */
  wrap(key, ttlMs, loader) {
    const hit = this.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;
    const load = (async () => {
      try {
        return this.set(key, await loader(), ttlMs);
      } finally {
        this.pending.delete(key);
      }
    })();
    this.pending.set(key, load);
    return load;
  }

  clear() {
    this.entries.clear();
  }
}
