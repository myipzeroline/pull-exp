import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTelegramCollector } from '../../src/telegram/collector.js';

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
const bkk = (s) => new Date(`${s}+07:00`);
const LOTTERIES = [
  { slug: 'hs-vip-m', nameTh: 'ฮั่งเส็ง VIP เช้า', drawTime: '10:35', isActive: true },
  { slug: 'hs-st-m', nameTh: 'หุ้นฮั่งเส็ง ST เช้า', drawTime: '11:00', isActive: true },
];
const CARD = (title, top, bottom) => `${title}\n3ตัวบน ${top}\n2ตัวล่าง ${bottom}\nผลรางวัลโดย example.com`;
const post = (id, text, at = '2026-12-31T10:36:00', hasPhoto = true) => ({ id, date: bkk(at), hasPhoto, text });

function fakes({ fillIn = true, stored = {}, now = undefined } = {}) {
  const calls = { forwarded: [], replies: [], fillIn: [], history: [], latest: [], since: [], audit: [], intervals: 0 };
  const posts = new Map();
  const draws = new Map(Object.entries(stored));
  const adapter = {
    async resolve() {},
    onPost(h) { this.handler = h; },
    async history({ minId, limit }) { calls.history.push({ minId, limit }); return this.backlog ?? []; },
    async latest(limit) { calls.latest.push(limit); return this.recent ?? []; },
    async *since(from) { calls.since.push(from); for (const p of this.older ?? []) yield p; },
    async download(p) { if (p.text === 'BOOM') throw new Error('download failed'); return Buffer.from(p.text); },
    async forward(p) { calls.forwarded.push(p.id); return 1000 + p.id; },
    async reply(id, text) { calls.replies.push({ id, text }); },
    async close() { this.closed = true; },
  };
  const reader = { read: async (buf) => { const text = buf.toString(); return { text, title: text.split('\n')[0].endsWith('BAND') ? null : null, confidence: 90 }; } };
  const repos = {
    audit: { record: async (e) => { calls.audit.push(e); } },
    lotteries: { list: async () => LOTTERIES },
    draws: {
      shapes: async () => new Map([['hs-vip-m', { topLen: 3, bottomLen: 2 }], ['hs-st-m', { topLen: 3, bottomLen: 2 }]]),
      publishTimes: async () => [],
      get: async (slug, date) => draws.get(`${slug}|${date}`) ?? null,
      fillIn: async (d) => {
        calls.fillIn.push(d);
        const k = `${d.slug}|${d.drawDate}`;
        if (draws.has(k)) return 'exists';
        draws.set(k, d);
        return 'inserted';
      },
    },
    telegramPosts: {
      record: async (p) => { posts.set(p.messageId, p); },
      has: async (_c, id) => posts.has(id),
      lastMessageId: async () => (posts.size ? Math.max(...posts.keys()) : null),
      unstored: async ({ since, statuses }) => [...posts.values()]
        .filter((p) => statuses.includes(p.status) && p.postedAt >= since).map((p) => p.messageId).sort((a, b) => a - b),
    },
  };
  const timers = { setInterval: () => { calls.intervals += 1; return 1; }, clearInterval: () => {} };
  const collector = createTelegramCollector({ adapter, reader, repos, log: silentLog, config: { channel: 'chan', fillIn, pollIntervalSec: 120 }, timers, now });
  return { collector, adapter, calls, posts, draws };
}

describe('telegram collector', () => {
  test('a new post is forwarded, read, filled in, recorded and answered in the group', async () => {
    const f = fakes();
    await f.collector.handle(post(1, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    assert.deepEqual(f.calls.forwarded, [1]);
    assert.deepEqual(f.calls.fillIn, [{ slug: 'hs-vip-m', drawDate: '2026-12-31', drawTime: '10:35', topNumber: '484', bottomNumber: '80' }]);
    const rec = f.posts.get(1);
    assert.deepEqual([rec.status, rec.lotterySlug, rec.drawDate, rec.topNumber, rec.bottomNumber], ['inserted', 'hs-vip-m', '2026-12-31', '484', '80']);
    assert.equal(f.calls.replies[0].id, 1001, 'the answer goes under the forwarded post');
    assert.match(f.calls.replies[0].text, /บันทึกแล้ว.*ฮั่งเส็ง VIP เช้า.*31\/12\/69.*484.*80/s);
  });

  test('with fill-in off it only reads: nothing is written to the results', async () => {
    const f = fakes({ fillIn: false });
    await f.collector.handle(post(2, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    assert.deepEqual(f.calls.fillIn, []);
    assert.equal(f.posts.get(2).status, 'read');
    assert.match(f.calls.replies[0].text, /ยังไม่บันทึก/);
  });

  test('agreeing with what we have is confirmed; disagreeing is a mismatch and never overwrites', async () => {
    const f = fakes({ stored: { 'hs-vip-m|2026-12-31': { topNumber: '484', bottomNumber: '80' }, 'hs-st-m|2026-12-31': { topNumber: '999', bottomNumber: '11' } } });
    await f.collector.handle(post(3, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    await f.collector.handle(post(4, CARD('หุ้นฮังเสิง ST เช้า', '182', '19'), '2026-12-31T11:00:20'));
    assert.deepEqual(f.calls.fillIn, []);
    assert.equal(f.posts.get(3).status, 'confirmed');
    const mm = f.posts.get(4);
    assert.deepEqual([mm.status, mm.storedTop, mm.storedBottom, mm.topNumber], ['mismatch', '999', '11', '182']);
    assert.match(f.calls.replies[1].text, /ไม่ตรง.*182.*999/s);
  });

  test('uncertain posts are skipped with the reason; a post without a photo is not even forwarded', async () => {
    const f = fakes();
    await f.collector.handle(post(5, 'ไม่ใช่รูป', '2026-12-31T10:36:00', false));
    await f.collector.handle(post(6, CARD('อะไรก็ไม่รู้', '484', '80')));
    await f.collector.handle(post(7, CARD('ฮังเสิง VIP เชซ้า', '48', '80')));
    assert.deepEqual([f.posts.get(5).status, f.posts.get(6).status, f.posts.get(7).status], ['skipped', 'skipped', 'skipped']);
    assert.match(f.posts.get(5).reason, /รูป/);
    assert.match(f.posts.get(6).reason, /ชื่อหวยไม่ชัด/);
    assert.match(f.posts.get(7).reason, /หลัก/);
    assert.match(f.posts.get(6).ocrText, /อะไรก็ไม่รู้/, 'the OCR text of a skipped post is kept for diagnosis');
    assert.equal(f.posts.get(5).ocrText ?? null, null);
    assert.deepEqual(f.calls.forwarded, [6, 7]);
    assert.deepEqual(f.calls.fillIn, []);
  });

  test('fill-ins and mismatches go into the change log', async () => {
    const f = fakes({ stored: { 'hs-st-m|2026-12-31': { topNumber: '999', bottomNumber: '11' } } });
    await f.collector.handle(post(40, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    await f.collector.handle(post(41, CARD('หุ้นฮังเสิง ST เช้า', '182', '19'), '2026-12-31T11:00:20'));
    assert.deepEqual(f.calls.audit.map((e) => [e.action, e.target]), [['draw.telegram', 'hs-vip-m 2026-12-31'], ['draw.telegram_mismatch', 'hs-st-m 2026-12-31']]);
    assert.deepEqual(f.calls.audit[0].details, { to: { top: '484', bottom: '80' } });
    assert.deepEqual(f.calls.audit[1].details, { read: { top: '182', bottom: '19' }, stored: { top: '999', bottom: '11' } });
  });

  test('each message is handled once, even when live updates and re-reads overlap', async () => {
    const f = fakes();
    const p = post(8, CARD('ฮังเสิง VIP เชซ้า', '484', '80'));
    await Promise.all([f.collector.handle(p), f.collector.handle(p)]);
    await f.collector.handle(p);
    assert.deepEqual(f.calls.forwarded, [8]);
  });

  test('a failure on one post is recorded and the next one still runs', async () => {
    const f = fakes();
    await f.collector.handle(post(9, 'BOOM'));
    await f.collector.handle(post(10, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    assert.equal(f.posts.get(9).status, 'skipped');
    assert.match(f.posts.get(9).reason, /download failed/);
    assert.equal(f.posts.get(10).status, 'inserted');
  });

  test('start: the posts of the last 24 h (never the whole channel); after a restart also everything after the last handled one', async () => {
    const first = fakes({ now: () => bkk('2026-12-31T12:00:00') });
    first.adapter.older = [post(12, CARD('ฮังเสิง VIP เชซ้า', '484', '80')), post(11, CARD('ฮังเสิง VIP เชซ้า', '484', '80'))];
    await first.collector.start();
    assert.deepEqual(first.calls.since.map((d) => d.toISOString()), [bkk('2026-12-30T12:00:00').toISOString()]);
    assert.deepEqual([...first.posts.keys()].sort(), [11, 12], 'oldest first, each once');
    assert.deepEqual(first.calls.forwarded, [], 'older than 30 min: read quietly, not forwarded into the group');
    assert.ok(first.collector.state().connected);
    assert.equal(first.collector.state().lastPostAt.toISOString(), bkk('2026-12-31T10:36:00').toISOString());
    await first.collector.stop();
    assert.equal(first.collector.state().connected, false);
    assert.ok(first.adapter.closed);

    const again = fakes();
    await again.collector.handle(post(20, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    again.adapter.backlog = [post(21, CARD('หุ้นฮังเสิง ST เช้า', '182', '19'), '2026-12-31T11:00:20')];
    await again.collector.start();
    assert.deepEqual(again.calls.history, [{ minId: 20, limit: 500 }]);
    assert.equal(again.posts.get(21).status, 'inserted');
    await again.collector.stop();
  });

  test('after a restart, posts of the last 24 h that were not stored are read once more and stored when they can be now', async () => {
    const f = fakes({ now: () => bkk('2026-12-31T12:00:00') });
    // handled by an earlier run: only read (fill-in was off), skipped (older rules), stored, and one from two days ago
    f.posts.set(4, { messageId: 4, postedAt: bkk('2026-12-29T10:36:00'), status: 'skipped' });
    f.posts.set(5, { messageId: 5, postedAt: bkk('2026-12-31T10:36:00'), status: 'read' });
    f.posts.set(6, { messageId: 6, postedAt: bkk('2026-12-31T11:01:00'), status: 'skipped' });
    f.posts.set(7, { messageId: 7, postedAt: bkk('2026-12-31T11:02:00'), status: 'inserted' });
    f.adapter.byIds = async (ids) => {
      f.calls.byIds = ids;
      return [post(5, CARD('ฮังเสิง VIP เชซ้า', '484', '80')), post(6, CARD('หุ้นฮั่งเส็ง ST เช้า', '182', '19'), '2026-12-31T11:01:00')];
    };
    await f.collector.start();
    assert.deepEqual(f.calls.byIds, [5, 6]);
    assert.deepEqual(f.calls.forwarded, [], 'they are in the group already');
    assert.deepEqual([f.posts.get(5).status, f.posts.get(6).status], ['inserted', 'inserted']);
    assert.deepEqual(f.calls.fillIn.map((d) => [d.slug, d.topNumber]), [['hs-vip-m', '484'], ['hs-st-m', '182']]);
  });

  test('with fill-in off a post that was only read is not read again (nothing would change)', async () => {
    const f = fakes({ fillIn: false, now: () => bkk('2026-12-31T12:00:00') });
    f.posts.set(5, { messageId: 5, postedAt: bkk('2026-12-31T10:36:00'), status: 'read' });
    f.adapter.byIds = async (ids) => { f.calls.byIds = ids; return []; };
    await f.collector.start();
    assert.equal(f.calls.byIds, undefined);
  });

  test('a failing second read never stops the reader from following new posts', async () => {
    const f = fakes({ now: () => bkk('2026-12-31T12:00:00') });
    f.posts.set(6, { messageId: 6, postedAt: bkk('2026-12-31T11:01:00'), status: 'skipped' });
    f.adapter.byIds = async () => { throw new Error('FLOOD_WAIT_30'); };
    await f.collector.start();
    assert.equal(f.collector.state().connected, true);
    await f.adapter.handler(post(8, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    assert.equal(f.posts.get(8).status, 'inserted');
  });

  test('stopping while the backlog is read ends it after the current post; nothing is scheduled afterwards', async () => {
    const f = fakes();
    f.adapter.older = [post(1, CARD('ฮังเสิง VIP เชซ้า', '484', '80')), post(2, CARD('หุ้นฮั่งเส็ง ST เช้า', '182', '19'), '2026-12-31T11:01:00'), post(3, 'x')];
    const download = f.adapter.download.bind(f.adapter);
    let stopped;
    f.adapter.download = async (p) => { if (p.id === 1) stopped = f.collector.stop(); return download(p); };
    await f.collector.start();
    await stopped;
    assert.deepEqual([...f.posts.keys()], [1], 'the rest waits for the next start');
    assert.equal(f.calls.intervals, 0, 'no re-read after stop');
    assert.equal(f.adapter.closed, true);
  });

  test('a card still waiting for its result ("รอผล") is recorded as pending, not skipped', async () => {
    const f = fakes();
    await f.collector.handle(post(9, 'ฮังเสิง VIP เชซ้า\n3ตัวบน\nรอผล\n2ตัวล่าง 80\nผลรางวัลโดย example.com'));
    assert.equal(f.posts.get(9).status, 'pending');
    assert.match(f.calls.replies[0].text, /^\[รอผล\]/);
  });

  test('a restart reads the posts of the last 24 h an earlier run never saw (a fresh one is still forwarded)', async () => {
    const f = fakes({ now: () => bkk('2026-12-31T12:00:00') });
    await f.collector.handle(post(20, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    f.calls.forwarded.length = 0;
    f.adapter.older = [post(22, CARD('หุ้นฮั่งเส็ง ST เช้า', '182', '19'), '2026-12-31T11:50:00'), post(20, 'already handled'), post(15, CARD('หุ้นฮั่งเส็ง ST เช้า', '182', '19'), '2026-12-31T11:01:00')];
    await f.collector.start();
    assert.equal(f.posts.get(15).status, 'inserted', 'missed by the first start: read now');
    assert.deepEqual(f.calls.forwarded, [22], 'only the fresh one goes into the group');
  });
});

