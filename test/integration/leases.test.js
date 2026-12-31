import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../../src/db/migrate.js';
import { createRepos } from '../../src/db/index.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

const NAME = 'zz-test-lease';
const T0 = new Date('2026-12-30T09:00:00.000Z');
const later = (ms) => new Date(T0.getTime() + ms);

describe('worker lease', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('one holder at a time; renewals keep it; it frees up on expiry or release', async () => {
    await withRollback(pool, async (conn) => {
      const { leases } = createRepos(conn);
      assert.equal(await leases.acquire(NAME, 'laptop', { ttlMs: 180000, now: T0, state: { poll: { mode: 'due' } } }), true);
      assert.equal(await leases.acquire(NAME, 'server', { ttlMs: 180000, now: later(1000) }), false, 'held by the laptop');
      assert.equal(await leases.acquire(NAME, 'laptop', { ttlMs: 180000, now: later(60000) }), true, 'the holder renews');
      assert.equal(await leases.acquire(NAME, 'server', { ttlMs: 180000, now: later(200000) }), false, 'renewed, so not expired yet');
      assert.equal(await leases.acquire(NAME, 'server', { ttlMs: 180000, now: later(250000), state: { poll: { mode: 'idle' } } }), true, 'expired: taken over');
      assert.equal(await leases.acquire(NAME, 'laptop', { ttlMs: 180000, now: later(260000) }), false, 'the old holder stands by');
      const row = await leases.get(NAME);
      assert.equal(row.holder, 'server');
      assert.deepEqual(row.state, { poll: { mode: 'idle' } });
      assert.equal(row.expiresAt.toISOString(), later(430000).toISOString());
      await leases.release(NAME, 'laptop', { now: later(265000) });
      assert.equal((await leases.get(NAME)).expiresAt.toISOString(), later(430000).toISOString(), 'only the holder can release');
      await leases.release(NAME, 'server', { now: later(266000) });
      const released = await leases.get(NAME);
      assert.equal(released.expiresAt.toISOString(), later(266000).toISOString(), 'released = expired now');
      assert.deepEqual(released.state, { poll: { mode: 'idle' } }, 'what it published stays visible after it stopped');
      assert.equal(await leases.acquire(NAME, 'laptop', { ttlMs: 180000, now: later(270000) }), true, 'free again after release');
    });
  });

  test('latestArrivals: when each lottery\'s newest draw was first stored', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([{ slug: 'zz-test-arr', sourceId: null, code: null, nameTh: 'ทดสอบ', type: 'zztest', flag: null, drawTime: '16:00', sourceUrl: null, isActive: true, sortOrder: 900 }]);
      const d = (drawDate) => ({ slug: 'zz-test-arr', drawDate, drawTime: '16:00', topNumber: '123456', bottomNumber: '12', sourceId: null, sourceUpdatedAt: null, nameTh: 'ทดสอบ', type: 'zztest', flag: null });
      await repos.draws.upsertMany([d('2026-12-28'), d('2026-12-29')]);
      await conn.query("UPDATE draws SET created_at = '2026-12-29 09:03:00.000' WHERE lottery_slug = 'zz-test-arr' AND draw_date = '2026-12-29'");
      const arrivals = await repos.draws.latestArrivals();
      assert.equal(arrivals.get('zz-test-arr').toISOString(), '2026-12-29T09:03:00.000Z');
    });
  });
});
