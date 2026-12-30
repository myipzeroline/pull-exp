import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../../src/db/migrate.js';
import { createRepos } from '../../src/db/index.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

// Every case runs in a rolled-back transaction and only touches zz-test-* rows of type "zztest".
const lottery = (slug, overrides = {}) => ({
  slug,
  sourceId: null,
  code: slug,
  nameTh: `ทดสอบ ${slug}`,
  type: 'zztest',
  flag: 'thailand',
  drawTime: '16:00',
  sourceUrl: 'https://example.com/',
  isActive: true,
  sortOrder: 900,
  ...overrides,
});
const draw = (slug, drawDate, topNumber, bottomNumber, overrides = {}) => ({
  slug,
  drawDate,
  drawTime: '16:00',
  topNumber,
  bottomNumber,
  sourceId: null,
  sourceUpdatedAt: new Date('2026-12-30T09:00:00.000Z'),
  nameTh: `ทดสอบ ${slug}`,
  type: 'zztest',
  flag: 'thailand',
  ...overrides,
});

const c3 = (r) => ({ inserted: r.inserted, updated: r.updated, unchanged: r.unchanged });

describe('repositories', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('lotteries.upsertMany inserts, then updates in place', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a'), lottery('zz-test-b', { sortOrder: 901 })]);
      await repos.lotteries.upsertMany([lottery('zz-test-a', { nameTh: 'ชื่อใหม่', drawTime: '17:30' })]);
      const a = await repos.lotteries.get('zz-test-a');
      assert.equal(a.nameTh, 'ชื่อใหม่');
      assert.equal(a.drawTime, '17:30');
      assert.equal(a.isActive, true);
      assert.deepEqual((await repos.lotteries.list({ type: 'zztest' })).map((l) => l.slug), ['zz-test-a', 'zz-test-b']);
      assert.equal(await repos.lotteries.get('zz-test-nope'), null);
    });
  });

  test('lotteries.upsertMany with deactivateMissing marks unlisted lotteries inactive', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a'), lottery('zz-test-b')]);
      await repos.lotteries.upsertMany([lottery('zz-test-a')], { deactivateMissing: true });
      assert.equal((await repos.lotteries.get('zz-test-a')).isActive, true);
      assert.equal((await repos.lotteries.get('zz-test-b')).isActive, false);
      const counts = await repos.lotteries.countByType();
      assert.deepEqual(counts.find((c) => c.type === 'zztest'), { type: 'zztest', count: 1 });
    });
  });

  test('draws.upsertMany reports inserted / unchanged / updated and stores corrections', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a')]);
      const first = [draw('zz-test-a', '2026-12-16', '111111', '11'), draw('zz-test-a', '2026-12-17', '605203', '01')];
      assert.deepEqual(c3(await repos.draws.upsertMany(first)), { inserted: 2, updated: 0, unchanged: 0 });
      assert.deepEqual(c3(await repos.draws.upsertMany(first)), { inserted: 0, updated: 0, unchanged: 2 });
      const corrected = [first[0], draw('zz-test-a', '2026-12-17', '605204', '01')];
      assert.deepEqual(c3(await repos.draws.upsertMany(corrected)), { inserted: 0, updated: 1, unchanged: 1 });
      assert.equal((await repos.draws.latestFor('zz-test-a')).topNumber, '605204');
    });
  });

  test('draws.upsertMany creates a stub lottery for an unknown slug (FK stays valid)', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      const result = await repos.draws.upsertMany([draw('zz-test-new', '2026-12-30', '594', '98', { nameTh: 'หวยใหม่' })]);
      assert.equal(result.inserted, 1);
      const stub = await repos.lotteries.get('zz-test-new');
      assert.equal(stub.nameTh, 'หวยใหม่');
      assert.equal(stub.type, 'zztest');
    });
  });

  test('draws.upsertMany does not overwrite a real lottery with stub data', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a', { nameTh: 'ชื่อจริง', sourceUrl: 'https://real.example/' })]);
      await repos.draws.upsertMany([draw('zz-test-a', '2026-12-30', '1', '2', { nameTh: 'ชื่อจากผล' })]);
      const l = await repos.lotteries.get('zz-test-a');
      assert.equal(l.nameTh, 'ชื่อจริง');
      assert.equal(l.sourceUrl, 'https://real.example/');
    });
  });

  test('latestPerLottery returns one row per lottery at its latest date, with lottery fields', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a'), lottery('zz-test-b', { sortOrder: 901 })]);
      await repos.draws.upsertMany([
        draw('zz-test-a', '2026-12-16', '111111', '11'),
        draw('zz-test-a', '2026-12-17', '605203', '01'),
        draw('zz-test-b', '2026-12-29', '594', '98'),
      ]);
      const rows = await repos.draws.latestPerLottery({ type: 'zztest' });
      assert.deepEqual(
        rows.map((r) => [r.slug, r.drawDate, r.topNumber, r.bottomNumber, r.nameTh, r.type]),
        [
          ['zz-test-a', '2026-12-17', '605203', '01', 'ทดสอบ zz-test-a', 'zztest'],
          ['zz-test-b', '2026-12-29', '594', '98', 'ทดสอบ zz-test-b', 'zztest'],
        ],
      );
      assert.ok(rows[0].updatedAt instanceof Date);
    });
  });

  test('byDate returns only that date', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a'), lottery('zz-test-b', { sortOrder: 901 })]);
      await repos.draws.upsertMany([
        draw('zz-test-a', '2026-12-29', '111', '11'),
        draw('zz-test-b', '2026-12-29', '222', '22'),
        draw('zz-test-a', '2026-12-30', '333', '33'),
      ]);
      const rows = await repos.draws.byDate('2026-12-29', { type: 'zztest' });
      assert.deepEqual(rows.map((r) => [r.slug, r.topNumber]), [['zz-test-a', '111'], ['zz-test-b', '222']]);
    });
  });

  test('history paginates newest first with total, and honors from/to', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a')]);
      const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'];
      await repos.draws.upsertMany(days.map((d, i) => draw('zz-test-a', d, `10${i}`, `0${i}`)));
      const page1 = await repos.draws.history('zz-test-a', { page: 1, limit: 2 });
      assert.equal(page1.total, 5);
      assert.deepEqual(page1.items.map((r) => r.drawDate), ['2026-12-05', '2026-12-04']);
      const page3 = await repos.draws.history('zz-test-a', { page: 3, limit: 2 });
      assert.deepEqual(page3.items.map((r) => r.drawDate), ['2026-12-01']);
      const ranged = await repos.draws.history('zz-test-a', { page: 1, limit: 10, from: '2026-12-02', to: '2026-12-04' });
      assert.equal(ranged.total, 3);
      assert.deepEqual(ranged.items.map((r) => r.drawDate), ['2026-12-04', '2026-12-03', '2026-12-02']);
    });
  });

  test('history sync bookkeeping: listForHistory and markHistorySynced', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-a'), lottery('zz-test-off', { isActive: false })]);
      await repos.lotteries.markHistorySynced('zz-test-a', new Date('2026-12-30T10:00:00.000Z'));
      const rows = (await repos.lotteries.listForHistory()).filter((r) => r.slug.startsWith('zz-test-'));
      assert.deepEqual(rows.map((r) => r.slug).sort(), ['zz-test-a', 'zz-test-off'], 'inactive lotteries still get history');
      assert.equal(rows.find((r) => r.slug === 'zz-test-a').historySyncedAt.toISOString(), '2026-12-30T10:00:00.000Z');
      assert.equal(rows.find((r) => r.slug === 'zz-test-off').historySyncedAt, null);
    });
  });

  test('apiKeys: create, look up by key (hash stored, never the key), revoke by prefix', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      const created = await repos.apiKeys.create({ name: 'zz-test site', allowedOrigins: ['https://a.example/', 'https://b.example'], rateLimitPerMin: 300 });
      assert.match(created.key, /^lt_[A-Za-z0-9_-]{32}$/);
      assert.equal(created.prefix, created.key.slice(0, 10));
      const found = await repos.apiKeys.findActiveByKey(created.key);
      assert.equal(found.id, created.id);
      assert.deepEqual(found.allowedOrigins, ['https://a.example', 'https://b.example']);
      assert.equal(found.rateLimitPerMin, 300);
      const [[stored]] = await conn.query('SELECT key_hash FROM api_keys WHERE id = ?', [created.id]);
      assert.notEqual(stored.key_hash, created.key);
      assert.equal(stored.key_hash.length, 64);
      assert.equal(await repos.apiKeys.findActiveByKey(created.key + 'x'), null);
      assert.equal(await repos.apiKeys.revoke(created.prefix), 1);
      assert.equal(await repos.apiKeys.findActiveByKey(created.key), null);
    });
  });

  test('apiKeys.create rejects an invalid origin', async () => {
    await withRollback(pool, async (conn) => {
      await assert.rejects(createRepos(conn).apiKeys.create({ name: 'zz', allowedOrigins: ['not a url'] }), /origin/i);
    });
  });

  test('apiKeys.addUsage accumulates counts and keeps the latest use time', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      const { id } = await repos.apiKeys.create({ name: 'zz-test usage' });
      await repos.apiKeys.addUsage([{ id, count: 3, lastUsedAt: new Date('2026-12-30T10:00:00.000Z') }]);
      await repos.apiKeys.addUsage([{ id, count: 2, lastUsedAt: new Date('2026-12-30T09:00:00.000Z') }]);
      const row = (await repos.apiKeys.list()).find((k) => k.id === id);
      assert.equal(row.requestCount, 5);
      assert.equal(row.lastUsedAt.toISOString(), '2026-12-30T10:00:00.000Z');
    });
  });

  test('jobStatus.record keeps the last success when a later run fails', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      const t = (s) => new Date(`2026-12-30T10:00:${s}.000Z`);
      await repos.jobStatus.record('zz-test-job', { startedAt: t('00'), finishedAt: t('01'), ok: true, stats: { inserted: 2 } });
      await repos.jobStatus.record('zz-test-job', { startedAt: t('10'), finishedAt: t('11'), ok: false, error: 'boom' });
      const row = (await repos.jobStatus.all()).find((j) => j.job === 'zz-test-job');
      assert.equal(row.lastSuccessAt.toISOString(), t('01').toISOString());
      assert.equal(row.lastErrorAt.toISOString(), t('11').toISOString());
      assert.equal(row.lastError, 'boom');
      assert.deepEqual(row.lastStats, { inserted: 2 });
    });
  });
});
