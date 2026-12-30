import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../../src/db/migrate.js';
import { createRepos } from '../../src/db/index.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

const lottery = { slug: 'zz-test-c', sourceId: null, code: null, nameTh: 'ทดสอบแก้ผล', type: 'zztest', flag: 'thailand', drawTime: '16:00', sourceUrl: null, isActive: true, sortOrder: 900 };
const draw = (topNumber, bottomNumber, overrides = {}) => ({
  slug: 'zz-test-c', drawDate: '2026-12-30', drawTime: '16:00', topNumber, bottomNumber, sourceId: null,
  sourceUpdatedAt: null, nameTh: 'ทดสอบแก้ผล', type: 'zztest', flag: 'thailand', ...overrides,
});
const counts = ({ inserted, updated, unchanged, conflicts }) => ({ inserted, updated, unchanged, conflicts });
const ADMIN = { id: 1, email: 'zz-admin@example.com' };

describe('result corrections', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('a corrected number bumps the revision and keeps the old value in the history', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      await draws.upsertMany([draw('123456', '78')]);
      const r = await draws.upsertMany([draw('123457', '78')]);
      assert.deepEqual(counts(r), { inserted: 0, updated: 1, unchanged: 0, conflicts: 0 });
      assert.deepEqual(r.corrections, [{ slug: 'zz-test-c', drawDate: '2026-12-30', from: { top: '123456', bottom: '78' }, to: { top: '123457', bottom: '78' } }]);
      const row = await draws.get('zz-test-c', '2026-12-30');
      assert.equal(row.topNumber, '123457');
      assert.equal(row.revision, 2);
      assert.ok(row.correctedAt instanceof Date);
      const { items } = await draws.revisions({ slug: 'zz-test-c', date: '2026-12-30' });
      assert.equal(items.length, 1);
      assert.deepEqual([items[0].oldTop, items[0].newTop, items[0].origin], ['123456', '123457', 'source']);
    });
  });

  test('a stale cached copy (older source timestamp) never undoes a correction: no flapping', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      const t1 = new Date('2026-12-30T09:00:00.000Z');
      const t2 = new Date('2026-12-30T09:30:00.000Z');
      await draws.upsertMany([draw('123456', '78', { sourceUpdatedAt: t1 })]);
      await draws.upsertMany([draw('123457', '78', { sourceUpdatedAt: t2 })]); // the fresh /result page: corrected
      const stale = await draws.upsertMany([draw('123456', '78', { sourceUpdatedAt: t1 })]); // a cached history page
      assert.deepEqual(counts(stale), { inserted: 0, updated: 0, unchanged: 1, conflicts: 0 });
      assert.deepEqual(stale.corrections, []);
      const row = await draws.get('zz-test-c', '2026-12-30');
      assert.deepEqual([row.topNumber, row.revision], ['123457', 2]);
      assert.equal((await draws.revisions({ slug: 'zz-test-c' })).total, 1, 'one real correction, nothing bogus');
      const again = await draws.upsertMany([draw('123457', '78', { sourceUpdatedAt: t2 })]);
      assert.deepEqual(counts(again), { inserted: 0, updated: 0, unchanged: 1, conflicts: 0 });
    });
  });

  test('a locked draw ignores stale copies too: no bogus conflict after the source agreed', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      const t1 = new Date('2026-12-30T09:00:00.000Z');
      const t2 = new Date('2026-12-30T09:30:00.000Z');
      await draws.upsertMany([draw('999999', '11', { sourceUpdatedAt: t1 })]); // the source publishes a wrong number
      await draws.override('zz-test-c', '2026-12-30', { top: '123457', bottom: '78', reason: 'ตรวจแล้ว', actor: ADMIN });
      assert.equal((await draws.get('zz-test-c', '2026-12-30')).sourceTop, '999999', 'conflict while the source is wrong');
      const agreed = await draws.upsertMany([draw('123457', '78', { sourceUpdatedAt: t2 })]); // the source fixes it
      assert.deepEqual(agreed.newConflicts, []);
      assert.equal((await draws.get('zz-test-c', '2026-12-30')).sourceTop, null, 'agreement clears the conflict');
      const stale = await draws.upsertMany([draw('999999', '11', { sourceUpdatedAt: t1 })]); // an old cached page
      assert.deepEqual(stale.newConflicts, [], 'an old copy raises no new conflict');
      assert.equal((await draws.get('zz-test-c', '2026-12-30')).sourceTop, null);
    });
  });

  test('a draw-time-only change is an update, not a correction', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      await draws.upsertMany([draw('111', '22')]);
      const r = await draws.upsertMany([draw('111', '22', { drawTime: '16:30' })]);
      assert.deepEqual(counts(r), { inserted: 0, updated: 1, unchanged: 0, conflicts: 0 });
      assert.deepEqual(r.corrections, []);
      assert.equal((await draws.get('zz-test-c', '2026-12-30')).revision, 1);
    });
  });

  test('an admin override locks the result; the source can no longer change it', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      await draws.upsertMany([draw('999999', '11')]);
      const changed = await draws.override('zz-test-c', '2026-12-30', { top: '605203', bottom: '01', reason: 'ตรวจกับประกาศ สลากฯ แล้ว', actor: ADMIN });
      assert.deepEqual(changed.from, { top: '999999', bottom: '11' });
      let row = await draws.get('zz-test-c', '2026-12-30');
      assert.deepEqual([row.topNumber, row.bottomNumber, row.locked, row.revision], ['605203', '01', true, 2]);
      assert.equal(row.lockedBy, 'zz-admin@example.com');
      assert.deepEqual([row.sourceTop, row.sourceBottom], ['999999', '11'], 'the source value is remembered as a conflict');

      const again = await draws.upsertMany([draw('999999', '11')]);
      assert.deepEqual(counts(again), { inserted: 0, updated: 0, unchanged: 0, conflicts: 1 });
      assert.deepEqual(again.newConflicts, [], 'the same disagreement is not reported twice');
      row = await draws.get('zz-test-c', '2026-12-30');
      assert.equal(row.topNumber, '605203', 'locked numbers stay');

      const moved = await draws.upsertMany([draw('888888', '11')]);
      assert.equal(moved.conflicts, 1);
      assert.deepEqual(moved.newConflicts, [{ slug: 'zz-test-c', drawDate: '2026-12-30', locked: { top: '605203', bottom: '01' }, source: { top: '888888', bottom: '11' } }]);

      const agrees = await draws.upsertMany([draw('605203', '01')]);
      assert.deepEqual(counts(agrees), { inserted: 0, updated: 0, unchanged: 1, conflicts: 0 });
      row = await draws.get('zz-test-c', '2026-12-30');
      assert.deepEqual([row.sourceTop, row.sourceBottom], [null, null], 'agreement clears the conflict');
      assert.equal(row.locked, true);
    });
  });

  test('unlock applies the source value again when it still disagrees', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      await draws.upsertMany([draw('100000', '10')]);
      await draws.override('zz-test-c', '2026-12-30', { top: '200000', bottom: '20', reason: 'ทดสอบล็อก', actor: ADMIN });
      const res = await draws.unlock('zz-test-c', '2026-12-30', { reason: 'ต้นทางถูกแล้ว', actor: ADMIN });
      assert.deepEqual(res.to, { top: '100000', bottom: '10' });
      const row = await draws.get('zz-test-c', '2026-12-30');
      assert.deepEqual([row.topNumber, row.locked, row.revision, row.sourceTop], ['100000', false, 3, null]);
      const { items } = await draws.revisions({ slug: 'zz-test-c', date: '2026-12-30' });
      assert.deepEqual(items.map((i) => i.origin), ['unlock', 'manual'], 'newest first');
      assert.equal(items[1].reason, 'ทดสอบล็อก');
      assert.equal(items[1].actorLabel, 'zz-admin@example.com');
    });
  });

  test('an override of a missing draw creates it, locked', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      const res = await draws.override('zz-test-c', '2026-12-29', { top: '445566', bottom: '77', reason: 'ต้นทางไม่ลงผล', actor: ADMIN });
      assert.equal(res.from, null);
      const row = await draws.get('zz-test-c', '2026-12-29');
      assert.deepEqual([row.topNumber, row.locked, row.revision], ['445566', true, 1]);
    });
  });

  test('history rows and lists carry revision, correction time and lock state', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery]);
      await draws.upsertMany([draw('123', '45')]);
      await draws.override('zz-test-c', '2026-12-30', { top: '124', bottom: '45', reason: 'ทดสอบ', actor: ADMIN });
      const { items } = await draws.history('zz-test-c', { page: 1, limit: 10 });
      assert.deepEqual([items[0].revision, items[0].locked], [2, true]);
      assert.ok(items[0].correctedAt instanceof Date);
      const latest = (await draws.latestPerLottery({ type: 'zztest' }))[0];
      assert.equal(latest.revision, 2);
      const conflicts = (await draws.conflictsList()).filter((c) => c.slug === 'zz-test-c');
      assert.deepEqual(conflicts.map((c) => [c.topNumber, c.sourceTop]), [['124', '123']]);
      const recent = (await draws.revisions({ page: 1, limit: 50 })).items.filter((i) => i.slug === 'zz-test-c');
      assert.equal(recent[0].nameTh, 'ทดสอบแก้ผล');
    });
  });
});
