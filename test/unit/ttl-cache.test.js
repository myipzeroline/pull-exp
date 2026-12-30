import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TtlCache } from '../../src/lib/ttl-cache.js';

test('wrap serves the cached value until the TTL expires, then reloads', async () => {
  let t = 0;
  let loads = 0;
  const cache = new TtlCache({ ttlMs: 1000, now: () => t });
  const loader = async () => ++loads;
  assert.equal(await cache.wrap('k', 1000, loader), 1);
  t = 999;
  assert.equal(await cache.wrap('k', 1000, loader), 1);
  t = 1000;
  assert.equal(await cache.wrap('k', 1000, loader), 2);
});

test('concurrent wrap calls for one key share a single load', async () => {
  let loads = 0;
  const cache = new TtlCache({ ttlMs: 1000 });
  const loader = async () => {
    loads += 1;
    await new Promise((r) => setImmediate(r));
    return 'v';
  };
  const values = await Promise.all([cache.wrap('k', 1000, loader), cache.wrap('k', 1000, loader), cache.wrap('k', 1000, loader)]);
  assert.deepEqual(values, ['v', 'v', 'v']);
  assert.equal(loads, 1);
});

test('a failed load is not cached', async () => {
  const cache = new TtlCache({ ttlMs: 1000 });
  await assert.rejects(cache.wrap('k', 1000, async () => { throw new Error('db down'); }));
  assert.equal(await cache.wrap('k', 1000, async () => 'ok'), 'ok');
});

test('null is a cacheable value (e.g. "not found")', async () => {
  let loads = 0;
  const cache = new TtlCache({ ttlMs: 1000 });
  await cache.wrap('k', 1000, async () => { loads += 1; return null; });
  assert.equal(await cache.wrap('k', 1000, async () => { loads += 1; return 'x'; }), null);
  assert.equal(loads, 1);
});

test('evicts the oldest entry beyond max size', () => {
  const cache = new TtlCache({ ttlMs: 1000, max: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), 2);
  assert.equal(cache.get('c'), 3);
});
