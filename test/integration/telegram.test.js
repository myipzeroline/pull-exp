import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../../src/db/migrate.js';
import { createRepos } from '../../src/db/index.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

const CH = 'zz-test-channel';
const lottery = (slug) => ({ slug, sourceId: null, code: null, nameTh: `ทดสอบ ${slug}`, type: 'zztest', flag: null, drawTime: '16:00', sourceUrl: null, isActive: true, sortOrder: 900 });
const draw = (slug, drawDate, top, bottom, sourceUpdatedAt = null) => ({
  slug, drawDate, drawTime: '16:00', topNumber: top, bottomNumber: bottom, sourceId: null, sourceUpdatedAt, nameTh: `ทดสอบ ${slug}`, type: 'zztest', flag: null,
});

describe('telegram storage', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('posts are recorded once per message, newest first, with a per-status summary', async () => {
    await withRollback(pool, async (conn) => {
      const { telegramPosts } = createRepos(conn);
      const at = (min) => new Date(Date.UTC(2026, 11, 31, 3, min));
      assert.equal(await telegramPosts.lastMessageId(CH), null);
      await telegramPosts.record({ channel: CH, messageId: 10, postedAt: at(0), status: 'inserted', title: 'หุ้น A', lotterySlug: null, drawDate: '2026-12-31', topNumber: '484', bottomNumber: '80' });
      await telegramPosts.record({ channel: CH, messageId: 11, postedAt: at(1), status: 'skipped', reason: 'ชื่อหวยไม่ชัด' });
      await telegramPosts.record({ channel: CH, messageId: 11, postedAt: at(1), status: 'mismatch', reason: 'ไม่ตรง', storedTop: '111', storedBottom: '22' });
      assert.equal(await telegramPosts.has(CH, 11), true);
      assert.equal(await telegramPosts.has(CH, 12), false);
      assert.equal(await telegramPosts.lastMessageId(CH), 11);
      const recent = await telegramPosts.recent({ channel: CH, limit: 5 });
      assert.deepEqual(recent.map((r) => [r.messageId, r.status]), [[11, 'mismatch'], [10, 'inserted']]);
      await telegramPosts.record({ channel: CH, messageId: 12, postedAt: at(1), status: 'pending', reason: 'ยังไม่ออกผล' });
      const sum = await telegramPosts.summary({ channel: CH, since: at(0) });
      assert.deepEqual([sum.inserted, sum.mismatch, sum.skipped, sum.pending, sum.total], [1, 1, 0, 1, 3]);
      assert.equal(sum.lastPostAt.toISOString(), at(1).toISOString());
    });
  });

  test('weekdayCounts and storedSince: how often each weekday had a result, and which draws exist', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery('zz-test-wk')]);
      // Thursdays 3, 10, 17 Dec and a Friday 18 Dec
      for (const d of ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-18']) {
        await draws.fillIn({ slug: 'zz-test-wk', drawDate: d, drawTime: '16:00', topNumber: '484', bottomNumber: '80' });
      }
      const counts = (await draws.weekdayCounts({ from: '2026-12-03', to: '2026-12-31' })).filter((r) => r.slug === 'zz-test-wk');
      assert.deepEqual(counts.map((r) => [r.dow, r.n]).sort(), [[4, 3], [5, 1]], '0 = Sunday');
      assert.deepEqual((await draws.weekdayCounts({ from: '2026-12-04', to: '2026-12-17' })).filter((r) => r.slug === 'zz-test-wk').map((r) => r.n), [1], 'from inclusive, to exclusive');
      const keys = (await draws.storedSince('2026-12-17')).filter((r) => r.slug === 'zz-test-wk').map((r) => r.drawDate).sort();
      assert.deepEqual(keys, ['2026-12-17', '2026-12-18']);
    });
  });

  test('complete: a 3-digit Telegram result gets its full number (revision, history); anything else is left alone', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery('zz-test-cp')]);
      await draws.fillIn({ slug: 'zz-test-cp', drawDate: '2026-12-31', drawTime: '16:00', topNumber: '294', bottomNumber: '80' });
      const full = (top, bottom, drawDate = '2026-12-31') => draws.complete({ slug: 'zz-test-cp', drawDate, topNumber: top, bottomNumber: bottom });
      assert.equal(await full('65295', '80'), 'unchanged', 'not ending in the stored digits');
      assert.equal(await full('65294', '81'), 'unchanged', 'another 2 ตัวล่าง');
      assert.equal(await full('65294', '80'), 'completed');
      const d = await draws.get('zz-test-cp', '2026-12-31');
      assert.deepEqual([d.topNumber, d.revision, d.origin], ['65294', 2, 'telegram']);
      assert.ok(d.correctedAt);
      const rev = (await draws.revisions({ slug: 'zz-test-cp', page: 1, limit: 5 })).items[0];
      assert.deepEqual([rev.oldTop, rev.newTop, rev.origin], ['294', '65294', 'telegram']);
      assert.equal(await full('7765294', '80'), 'unchanged', 'only a 3-digit result is completed');
      await draws.override('zz-test-cp', '2026-12-30', { top: '294', bottom: '80', reason: 'ทีมแก้', actor: { id: null, email: 'zz@example.com' } });
      assert.equal(await full('65294', '80', '2026-12-30'), 'unchanged', 'a result the team set is never touched');
    });
  });

  test('correctFromTelegram: replaces an unlocked Telegram result still holding the expected numbers; recentFull lists full numbers', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([lottery('zz-test-cf')]);
      await draws.fillIn({ slug: 'zz-test-cf', drawDate: '2026-12-31', drawTime: '16:00', topNumber: '657', bottomNumber: '08' });
      const fix = (expected) => draws.correctFromTelegram({ slug: 'zz-test-cf', drawDate: '2026-12-31', topNumber: '98657', bottomNumber: '98', expected });
      assert.equal(await fix({ top: '657', bottom: '09' }), 'unchanged', 'it changed meanwhile: left alone');
      assert.equal(await fix({ top: '657', bottom: '08' }), 'corrected');
      const d = await draws.get('zz-test-cf', '2026-12-31');
      assert.deepEqual([d.topNumber, d.bottomNumber, d.revision, d.origin], ['98657', '98', 2, 'telegram']);
      const rev = (await draws.revisions({ slug: 'zz-test-cf', page: 1, limit: 5 })).items[0];
      assert.deepEqual([rev.oldTop, rev.oldBottom, rev.newTop, rev.newBottom, rev.origin], ['657', '08', '98657', '98', 'telegram']);
      assert.ok((await draws.recentFull()).some((r) => r.slug === 'zz-test-cf' && r.top === '98657' && r.bottom === '98'));
      await draws.override('zz-test-cf', '2026-12-30', { top: '657', bottom: '08', reason: 'ทีมแก้', actor: { id: null, email: 'zz@example.com' } });
      assert.equal(await draws.correctFromTelegram({ slug: 'zz-test-cf', drawDate: '2026-12-30', topNumber: '98657', bottomNumber: '98', expected: { top: '657', bottom: '08' } }),
        'unchanged', 'a result the team set is never touched');
    });
  });

  test('syncActive: a lottery with a result since the date is open, one without is closed; the changes are named', async () => {
    await withRollback(pool, async (conn) => {
      const { lotteries, draws } = createRepos(conn);
      await lotteries.upsertMany([{ ...lottery('zz-test-on'), isActive: false }, { ...lottery('zz-test-gone'), isActive: true }]);
      await draws.fillIn({ slug: 'zz-test-on', drawDate: '2026-12-30', drawTime: '16:00', topNumber: '484', bottomNumber: '80' });
      await draws.fillIn({ slug: 'zz-test-gone', drawDate: '2026-10-01', drawTime: '16:00', topNumber: '111', bottomNumber: '22' });
      const r = await lotteries.syncActive({ since: '2026-11-26' });
      assert.ok(r.opened.includes('ทดสอบ zz-test-on') && r.closed.includes('ทดสอบ zz-test-gone'), JSON.stringify(r));
      assert.deepEqual([(await lotteries.get('zz-test-on')).isActive, (await lotteries.get('zz-test-gone')).isActive], [true, false]);
      const again = await lotteries.syncActive({ since: '2026-11-26' });
      assert.ok(!again.opened.includes('ทดสอบ zz-test-on') && !again.closed.includes('ทดสอบ zz-test-gone'), 'nothing to change the second time');
    });
  });

  test('storedBy: the post whose reading a result came from', async () => {
    await withRollback(pool, async (conn) => {
      const { telegramPosts } = createRepos(conn);
      const t = (min) => new Date(Date.UTC(2026, 11, 31, 3, min));
      await telegramPosts.record({ channel: CH, messageId: 31, postedAt: t(1), status: 'inserted', lotterySlug: 'zz-x', drawDate: '2026-12-31', topNumber: '011', bottomNumber: '81' });
      await telegramPosts.record({ channel: CH, messageId: 32, postedAt: t(2), status: 'mismatch', lotterySlug: 'zz-x', drawDate: '2026-12-31', topNumber: '911', bottomNumber: '81' });
      assert.deepEqual(await telegramPosts.storedBy({ slug: 'zz-x', drawDate: '2026-12-31' }), { channel: CH, messageId: 31 });
      assert.equal(await telegramPosts.storedBy({ slug: 'zz-x', drawDate: '2026-12-30' }), null);
    });
  });

  test('shortReadings: posts read as 3 digits (stored or confirmed) since a time, with their lottery', async () => {
    await withRollback(pool, async (conn) => {
      const { telegramPosts } = createRepos(conn);
      const t = (min) => new Date(Date.UTC(2026, 11, 31, 3, min));
      await telegramPosts.record({ channel: CH, messageId: 21, postedAt: t(10), status: 'confirmed', lotterySlug: 'zz-a', topNumber: '558', bottomNumber: '23' });
      await telegramPosts.record({ channel: CH, messageId: 22, postedAt: t(11), status: 'inserted', lotterySlug: 'zz-b', topNumber: '65294', bottomNumber: '80' });
      await telegramPosts.record({ channel: CH, messageId: 23, postedAt: t(1), status: 'confirmed', lotterySlug: 'zz-c', topNumber: '111', bottomNumber: '22' });
      await telegramPosts.record({ channel: CH, messageId: 24, postedAt: t(12), status: 'mismatch', lotterySlug: 'zz-d', topNumber: '222', bottomNumber: '33' });
      assert.deepEqual(await telegramPosts.shortReadings({ channel: CH, since: t(5) }), [{ id: 21, slug: 'zz-a' }]);
    });
  });

  test('unstored: posts since a time that were only read or skipped, oldest first', async () => {
    await withRollback(pool, async (conn) => {
      const { telegramPosts } = createRepos(conn);
      const t = (min) => new Date(Date.UTC(2026, 11, 31, 3, min));
      await telegramPosts.record({ channel: CH, messageId: 12, postedAt: t(12), status: 'skipped', reason: 'x' });
      await telegramPosts.record({ channel: CH, messageId: 11, postedAt: t(11), status: 'read' });
      await telegramPosts.record({ channel: CH, messageId: 13, postedAt: t(13), status: 'inserted' });
      await telegramPosts.record({ channel: CH, messageId: 9, postedAt: t(1), status: 'skipped' });
      await telegramPosts.record({ channel: 'zz_other', messageId: 14, postedAt: t(14), status: 'read' });
      assert.deepEqual(await telegramPosts.unstored({ channel: CH, since: t(5), statuses: ['read', 'skipped'] }), [11, 12]);
      assert.deepEqual(await telegramPosts.unstored({ channel: CH, since: t(5), statuses: ['skipped'] }), [12]);
    });
  });

  test('fillIn inserts only a missing draw, without a source timestamp, and never overwrites', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-tg')]);
      assert.equal(await repos.draws.fillIn(draw('zz-test-tg', '2026-12-31', '484', '80')), 'inserted');
      assert.equal(await repos.draws.fillIn(draw('zz-test-tg', '2026-12-31', '999', '99')), 'exists');
      const row = await repos.draws.get('zz-test-tg', '2026-12-31');
      assert.deepEqual([row.topNumber, row.bottomNumber, row.revision], ['484', '80', 1]);
      const [[raw]] = await conn.query("SELECT source_updated_at AS su FROM draws WHERE lottery_slug = 'zz-test-tg'");
      assert.equal(raw.su, null, 'the main source can still correct it');
    });
  });

  test('number shapes and publish times come from the stored history', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-shape'), lottery('zz-test-late')]);
      await repos.draws.upsertMany([
        draw('zz-test-shape', '2026-12-29', '07214', '07', new Date('2026-12-29T10:31:00Z')),
        draw('zz-test-shape', '2026-12-30', '43270', '43', new Date('2026-12-30T10:31:00Z')),
        // published after midnight Bangkok, labelled with the previous day (like US-market draws)
        draw('zz-test-late', '2026-12-28', '123', '45', new Date('2026-12-28T18:35:00Z')),
        draw('zz-test-late', '2026-12-29', '678', '90', new Date('2026-12-29T18:35:00Z')),
      ]);
      const shapes = await repos.draws.shapes();
      assert.deepEqual(shapes.get('zz-test-shape'), { topLen: 5, bottomLen: 2 });
      assert.deepEqual(shapes.get('zz-test-late'), { topLen: 3, bottomLen: 2 });
      const times = (await repos.draws.publishTimes()).filter((r) => r.slug === 'zz-test-late');
      assert.deepEqual(times.map((r) => [r.drawDate, r.publishedAt.toISOString()]),
        [['2026-12-29', '2026-12-29T18:35:00.000Z'], ['2026-12-28', '2026-12-28T18:35:00.000Z']]);
    });
  });

  test('origin: telegram fill-ins are marked; the main source confirming or correcting makes them "source"', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-o1'), lottery('zz-test-o2'), lottery('zz-test-o3')]);
      await repos.draws.fillIn(draw('zz-test-o1', '2026-12-31', '484', '80'));
      await repos.draws.fillIn(draw('zz-test-o2', '2026-12-31', '484', '80'));
      assert.equal((await repos.draws.get('zz-test-o1', '2026-12-31')).origin, 'telegram');
      const at = new Date('2026-12-31T03:36:00Z');
      await repos.draws.upsertMany([draw('zz-test-o1', '2026-12-31', '484', '80', at), draw('zz-test-o2', '2026-12-31', '485', '80', at)]);
      const confirmed = await repos.draws.get('zz-test-o1', '2026-12-31');
      assert.deepEqual([confirmed.origin, confirmed.revision], ['source', 1], 'the same numbers confirm it');
      const corrected = await repos.draws.get('zz-test-o2', '2026-12-31');
      assert.deepEqual([corrected.origin, corrected.revision, corrected.topNumber], ['source', 2, '485'], 'different numbers are a correction');
      await repos.draws.override('zz-test-o3', '2026-12-31', { top: '111', bottom: '22', reason: 'ทดสอบ', actor: { id: 1, email: 'zz@example.com' } });
      assert.equal((await repos.draws.get('zz-test-o3', '2026-12-31')).origin, 'manual');
    });
  });

  test('latestResultAt: when the newest recent result arrived, from any source', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-fresh')]);
      await repos.draws.fillIn(draw('zz-test-fresh', '2099-01-01', '484', '80'));
      await conn.query("UPDATE draws SET created_at = '2099-01-01 03:00:00.000' WHERE lottery_slug = 'zz-test-fresh'");
      assert.equal((await repos.draws.latestResultAt({ since: '2098-12-31' })).toISOString(), '2099-01-01T03:00:00.000Z');
    });
  });

  test('openMismatches: readings that still differ from what we store, newest first, with names', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([lottery('zz-test-mm1'), lottery('zz-test-mm2')]);
      await repos.draws.upsertMany([draw('zz-test-mm1', '2026-12-31', '999', '11'), draw('zz-test-mm2', '2026-12-31', '182', '19')]);
      const at = new Date();
      await repos.telegramPosts.record({ channel: CH, messageId: 30, postedAt: at, status: 'mismatch', lotterySlug: 'zz-test-mm1', drawDate: '2026-12-31', topNumber: '182', bottomNumber: '19', storedTop: '999', storedBottom: '11' });
      // already fixed: what we store now equals the reading
      await repos.telegramPosts.record({ channel: CH, messageId: 31, postedAt: at, status: 'mismatch', lotterySlug: 'zz-test-mm2', drawDate: '2026-12-31', topNumber: '182', bottomNumber: '19', storedTop: '132', storedBottom: '19' });
      const open = await repos.telegramPosts.openMismatches({ channel: CH, since: new Date(at.getTime() - 60000) });
      assert.deepEqual(open.map((m) => [m.lotterySlug, m.name, m.topNumber, m.storedTop]), [['zz-test-mm1', 'ทดสอบ zz-test-mm1', '182', '999']]);
    });
  });
});
