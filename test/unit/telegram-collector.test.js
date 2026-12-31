import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createTelegramCollector } from '../../src/telegram/collector.js';

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };
const bkk = (s) => new Date(`${s}+07:00`);
const LOTTERIES = [
  { slug: 'hs-vip-m', nameTh: 'ฮั่งเส็ง VIP เช้า', drawTime: '10:35', isActive: true },
  { slug: 'hs-st-m', nameTh: 'หุ้นฮั่งเส็ง ST เช้า', drawTime: '11:00', isActive: true },
  { slug: 'hn-special', nameTh: 'ฮานอยเฉพาะกิจ', drawTime: '16:30', isActive: false }, // marked off by the old source, still drawing
];
const CARD = (title, top, bottom) => `${title}\n3ตัวบน ${top}\n2ตัวล่าง ${bottom}\nผลรางวัลโดย example.com`;
const post = (id, text, at = '2026-12-31T10:36:00', hasPhoto = true, extra = {}) => ({ id, date: bkk(at), hasPhoto, text, channel: 'chan', caption: '', ...extra });

function fakes({ fillIn = true, stored = {}, now = undefined, channels = ['chan'], compareOnly = [], topLen = 3, fullHistory = [], catchUpHours = undefined } = {}) {
  const calls = { forwarded: [], replies: [], fillIn: [], complete: [], correct: [], history: [], latest: [], since: [], audit: [], intervals: 0 };
  // posts of the first channel are keyed by message id alone (most tests use one channel), others by "channel:id"
  const key = (channel, id) => (channel === 'chan' ? id : `${channel}:${id}`);
  const posts = new Map();
  const draws = new Map(Object.entries(stored));
  const mine = (list, channel) => (list ?? []).filter((p) => p.channel === channel);
  const adapter = {
    async resolve() {},
    onPost(h) { this.handler = h; },
    async history(channel, { minId, limit }) { calls.history.push({ channel, minId, limit }); return mine(this.backlog, channel); },
    async latest(channel, limit) { calls.latest.push(limit); return mine(this.recent, channel); },
    async *since(channel, from) { calls.since.push(from); for (const p of mine(this.older, channel)) yield p; },
    async download(p) { if (p.text === 'BOOM') throw new Error('download failed'); return Buffer.from(p.text); },
    async forward(p) { calls.forwarded.push(p.id); return 1000 + p.id; },
    async reply(id, text) { calls.replies.push({ id, text }); },
    async close() { this.closed = true; },
  };
  const reader = { read: async (buf) => { const text = buf.toString(); return { text, title: text.split('\n')[0].endsWith('BAND') ? null : null, confidence: 90 }; } };
  const repos = {
    audit: { record: async (e) => { calls.audit.push(e); } },
    lotteries: { list: async ({ activeOnly = false } = {}) => (activeOnly ? LOTTERIES.filter((l) => l.isActive) : LOTTERIES) },
    draws: {
      shapes: async () => new Map([['hs-vip-m', { topLen, bottomLen: 2 }], ['hs-st-m', { topLen, bottomLen: 2 }]]),
      recentFull: async () => fullHistory,
      correctFromTelegram: async (d) => {
        calls.correct.push(d);
        const k = `${d.slug}|${d.drawDate}`;
        const cur = draws.get(k);
        if (!cur || cur.origin !== 'telegram' || cur.topNumber !== d.expected.top || cur.bottomNumber !== d.expected.bottom) return 'unchanged';
        draws.set(k, { ...cur, topNumber: d.topNumber, bottomNumber: d.bottomNumber });
        return 'corrected';
      },
      publishTimes: async () => [],
      get: async (slug, date) => draws.get(`${slug}|${date}`) ?? null,
      fillIn: async (d) => {
        calls.fillIn.push(d);
        const k = `${d.slug}|${d.drawDate}`;
        if (draws.has(k)) return 'exists';
        draws.set(k, { ...d, origin: 'telegram' });
        return 'inserted';
      },
      complete: async (d) => {
        calls.complete.push(d);
        const k = `${d.slug}|${d.drawDate}`;
        const cur = draws.get(k);
        if (!cur || cur.origin !== 'telegram' || !d.topNumber.endsWith(cur.topNumber) || d.bottomNumber !== cur.bottomNumber) return 'unchanged';
        draws.set(k, { ...cur, topNumber: d.topNumber });
        return 'completed';
      },
    },
    telegramPosts: {
      record: async (p) => { posts.set(key(p.channel ?? 'chan', p.messageId), p); },
      has: async (c, id) => posts.has(key(c, id)),
      lastMessageId: async (c) => {
        const ids = [...posts.values()].filter((p) => (p.channel ?? 'chan') === c).map((p) => p.messageId);
        return ids.length ? Math.max(...ids) : null;
      },
      unstored: async ({ channel, since, statuses }) => [...posts.values()]
        .filter((p) => (p.channel ?? 'chan') === channel && statuses.includes(p.status) && p.postedAt >= since).map((p) => p.messageId).sort((a, b) => a - b),
      storedBy: async ({ slug, drawDate }) => {
        const p = [...posts.values()].reverse().find((x) => x.lotterySlug === slug && x.drawDate === drawDate && ['inserted', 'upgraded', 'corrected'].includes(x.status));
        return p ? { channel: p.channel ?? 'chan', messageId: p.messageId } : null;
      },
      shortReadings: async ({ channel, since }) => [...posts.values()]
        .filter((p) => (p.channel ?? 'chan') === channel && ['confirmed', 'inserted'].includes(p.status) && p.topNumber?.length === 3 && p.postedAt >= since)
        .map((p) => ({ id: p.messageId, slug: p.lotterySlug })),
    },
  };
  const timers = { setInterval: () => { calls.intervals += 1; return 1; }, clearInterval: () => {} };
  const config = { channel: channels[0], channels, compareOnly, fillIn, pollIntervalSec: 120, catchUpHours };
  const collector = createTelegramCollector({ adapter, reader, repos, log: silentLog, config, timers, now });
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
    assert.deepEqual(again.calls.history, [{ channel: 'chan', minId: 20, limit: 500 }]);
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
    f.adapter.byIds = async (_channel, ids) => {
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
    f.adapter.byIds = async (_channel, ids) => { f.calls.byIds = ids; return []; };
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

  const FULL = (title, prize, top, bottom) => `${title}\nรางวัลพิเศษ\n${prize}\n3 ตัวบน\n2 ตัวล่าง\n${top}\n${bottom}\nexample.com`;

  test('the caption under a post names the lottery and its draw date; the card then only needs its numbers', async () => {
    const f = fakes();
    await f.collector.handle(post(30, 'ผ example.0อทา\n3ตัวบน 484\n2ตัวล่าง 80', '2026-12-31T10:36:00', true,
      { caption: '🎰 ผลหวยฮั่งเส็ง VIP เช้าออกแล้ว\nงวดวันที่ 31 ธันวาคม 2569' }));
    const rec = f.posts.get(30);
    assert.deepEqual([rec.status, rec.lotterySlug, rec.drawDate], ['inserted', 'hs-vip-m', '2026-12-31']);
    await f.collector.handle(post(31, CARD('ฮังเสิง VIP เชซ้า', '484', '80'), '2026-12-31T10:36:00', true,
      { caption: 'ผลหวยฮั่งเส็ง VIP เช้าออกแล้ว\nงวดวันที่ 28 ธันวาคม 2569' }));
    assert.deepEqual([f.posts.get(31).status, /วันที่/.test(f.posts.get(31).reason)], ['skipped', true], 'a date far from the post time is not trusted');
  });

  test('a full number from another post completes a stored 3-digit result (same 3 ตัวบน and 2 ตัวล่าง)', async () => {
    const f = fakes({ topLen: 5, stored: { 'hs-vip-m|2026-12-31': { topNumber: '484', bottomNumber: '80', origin: 'telegram' } } });
    await f.collector.handle(post(32, FULL('ฮังเสิง VIP เชซ้า', '6 54 8 4', '484', '80')));
    assert.equal(f.posts.get(32).status, 'upgraded');
    assert.deepEqual(f.calls.complete.map((d) => [d.slug, d.drawDate, d.topNumber, d.bottomNumber]), [['hs-vip-m', '2026-12-31', '65484', '80']]);
    assert.ok(f.calls.audit.some((e) => e.action === 'draw.telegram_complete'));
    assert.match(f.calls.replies[0].text, /^\[เติมเลขเต็ม\]/);
    const team = fakes({ topLen: 5, stored: { 'hs-vip-m|2026-12-31': { topNumber: '484', bottomNumber: '80', origin: 'manual' } } });
    await team.collector.handle(post(33, FULL('ฮังเสิง VIP เชซ้า', '6 54 8 4', '484', '80')));
    assert.equal(team.posts.get(33).status, 'confirmed', 'a result the team set is left alone');
  });

  test('a compare-only channel never writes: a missing draw is only read, a fuller number too', async () => {
    const f = fakes({ channels: ['chan', 'chan2'], compareOnly: ['chan2'], topLen: 5,
      stored: { 'hs-st-m|2026-12-31': { topNumber: '182', bottomNumber: '19', origin: 'telegram' } } });
    await f.collector.handle(post(40, FULL('ฮังเสิง VIP เชซ้า', '6 54 8 4', '484', '80'), '2026-12-31T10:36:00', true, { channel: 'chan2' }));
    await f.collector.handle(post(41, FULL('หุ้นฮั่งเส็ง ST เช้า', '3 21 8 2', '182', '19'), '2026-12-31T11:01:00', true, { channel: 'chan2' }));
    assert.deepEqual([f.posts.get('chan2:40').status, f.posts.get('chan2:41').status], ['read', 'read']);
    assert.deepEqual([f.calls.fillIn.length, f.calls.complete.length], [0, 0]);
    assert.deepEqual(f.collector.state().sources.map((s) => [s.index, s.compareOnly, s.handled]), [[1, false, 0], [2, true, 2]]);
  });

  test('in a group only the channel itself or its admins count: a post by a member is ignored', async () => {
    const f = fakes();
    await f.collector.handle(post(50, CARD('ฮังเสิง VIP เชซ้า', '111', '22'), '2026-12-31T10:36:00', true, { fromMember: true }));
    assert.equal(f.posts.has(50), false);
    assert.deepEqual([f.calls.forwarded, f.calls.fillIn], [[], []]);
  });

  test('every channel is caught up at start, each after its own last handled post', async () => {
    const f = fakes({ channels: ['chan', 'chan2'], now: () => bkk('2026-12-31T12:00:00') });
    await f.collector.handle(post(20, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    await f.collector.handle(post(7, CARD('หุ้นฮั่งเส็ง ST เช้า', '182', '19'), '2026-12-31T11:01:00', true, { channel: 'chan2' }));
    await f.collector.start();
    assert.deepEqual(f.calls.history.map((h) => [h.channel, h.minId]), [['chan', 20], ['chan2', 7]]);
    assert.equal(f.calls.since.length, 2);
    await f.collector.stop();
  });

  test('a channel it cannot open (e.g. a group waiting for approval) is reported; the other channels still run', async () => {
    const f = fakes({ channels: ['chan', 'chan2'] });
    f.adapter.available = () => ['chan'];
    f.adapter.problems = { chan2: 'INVITE_REQUEST_SENT' };
    await f.collector.start();
    assert.deepEqual(f.calls.history.map((h) => h.channel).concat(f.calls.since.length), [1], 'only channel 1 is read (once, the last 24 h)');
    assert.deepEqual(f.collector.state().sources.map((x) => [x.index, x.problem ?? null]), [[1, null], [2, 'INVITE_REQUEST_SENT']]);
    assert.equal(f.collector.state().connected, true);
    await f.collector.stop();
  });

  test('every post keeps what OCR read (to see later why a reading came out short)', async () => {
    const f = fakes();
    await f.collector.handle(post(60, CARD('ฮังเสิง VIP เชซ้า', '484', '80')));
    assert.match(f.posts.get(60).ocrText, /3ตัวบน 484/);
  });

  test('after a restart, a 3-digit reading of a lottery that keeps 5–6 digits is read again (a better reader may get the full number)', async () => {
    const f = fakes({ topLen: 5, now: () => bkk('2026-12-31T12:00:00'), stored: { 'hs-vip-m|2026-12-31': { topNumber: '484', bottomNumber: '80', origin: 'telegram' } } });
    f.posts.set(70, { messageId: 70, channel: 'chan', postedAt: bkk('2026-12-31T10:36:00'), status: 'confirmed', lotterySlug: 'hs-vip-m', topNumber: '484' });
    f.adapter.byIds = async (_channel, ids) => { f.calls.byIds = ids; return [post(70, FULL('ฮังเสิง VIP เชซ้า', '6 54 8 4', '484', '80'))]; };
    await f.collector.start();
    assert.deepEqual(f.calls.byIds, [70]);
    assert.equal(f.posts.get(70).status, 'upgraded');
    await f.collector.stop();
  });

  // 30 past draws where 2 ตัวล่าง is always digits 1–2 of the full number
  const LAO_RULE = Array.from({ length: 30 }, (_, i) => { const top = String(30000 + i * 211); return { slug: 'hs-vip-m', top, bottom: top.slice(0, 2) }; });

  test('a verified reading corrects a stored Telegram result that nothing confirms (e.g. "o8" read as 08 by an older rule)', async () => {
    const f = fakes({ topLen: 5, fullHistory: LAO_RULE, stored: { 'hs-vip-m|2026-12-31': { topNumber: '657', bottomNumber: '08', origin: 'telegram' } } });
    await f.collector.handle(post(80, FULL('ฮังเสิง VIP เชซ้า', '9 8 6 57', '657', '98')));
    assert.equal(f.posts.get(80).status, 'corrected');
    assert.deepEqual(f.calls.correct.map((d) => [d.topNumber, d.bottomNumber, d.expected.top, d.expected.bottom]), [['98657', '98', '657', '08']]);
    assert.deepEqual([f.draws.get('hs-vip-m|2026-12-31').topNumber, f.draws.get('hs-vip-m|2026-12-31').bottomNumber], ['98657', '98']);
    assert.ok(f.calls.audit.some((e) => e.action === 'draw.telegram_correct'));
    assert.match(f.calls.replies[0].text, /^\[แก้ผลอัตโนมัติ\]/);
  });

  test('without a rule to check it, or against a result the team set, a different reading only raises the alarm', async () => {
    const hanoi = fakes({ topLen: 5, stored: { 'hs-vip-m|2026-12-31': { topNumber: '613', bottomNumber: '01', origin: 'telegram' } } });
    await hanoi.collector.handle(post(81, FULL('ฮังเสิง VIP เชซ้า', '2 8 6 1 3', '613', '91')));
    assert.deepEqual([hanoi.posts.get(81).status, hanoi.calls.correct.length], ['mismatch', 0], 'no rule for 2 ตัวล่าง: the team decides');
    const team = fakes({ topLen: 5, fullHistory: LAO_RULE, stored: { 'hs-vip-m|2026-12-31': { topNumber: '657', bottomNumber: '08', origin: 'manual' } } });
    await team.collector.handle(post(82, FULL('ฮังเสิง VIP เชซ้า', '9 8 6 57', '657', '98')));
    assert.deepEqual([team.posts.get(82).status, team.calls.correct.length], ['mismatch', 0]);
  });

  test('after a restart, a recent mismatch is read once more (a newer rule may resolve it)', async () => {
    const f = fakes({ now: () => bkk('2026-12-31T12:00:00') });
    f.posts.set(83, { messageId: 83, channel: 'chan', postedAt: bkk('2026-12-31T10:36:00'), status: 'mismatch' });
    f.adapter.byIds = async (_channel, ids) => { f.calls.byIds = ids; return []; };
    await f.collector.start();
    assert.deepEqual(f.calls.byIds, [83]);
    await f.collector.stop();
  });

  test('a stored Telegram result whose own post no longer reads that way (an "o" is now unreadable) gives way to the other channel', async () => {
    const f = fakes({ channels: ['chan', 'chan2'], stored: { 'hs-st-m|2026-12-31': { topNumber: '011', bottomNumber: '81', origin: 'telegram' } } });
    f.posts.set(90, { messageId: 90, channel: 'chan', postedAt: bkk('2026-12-31T11:00:30'), status: 'inserted', lotterySlug: 'hs-st-m', drawDate: '2026-12-31', topNumber: '011', bottomNumber: '81' });
    f.adapter.byIds = async (channel, ids) => (channel === 'chan' && ids.includes(90) ? [post(90, CARD('หุ้นฮั่งเส็ง ST เช้า', 'o11', '81'), '2026-12-31T11:00:30')] : []);
    await f.collector.handle(post(91, CARD('หุ้นฮั่งเส็ง ST เช้า', '911', '81'), '2026-12-31T11:02:00', true, { channel: 'chan2' }));
    assert.equal(f.posts.get('chan2:91').status, 'corrected');
    assert.deepEqual(f.calls.correct.map((d) => [d.topNumber, d.expected.top]), [['911', '011']]);
    assert.equal(f.draws.get('hs-st-m|2026-12-31').topNumber, '911');
  });

  test('when the post that stored the result still reads the same, two posts disagree: the team decides', async () => {
    const f = fakes({ channels: ['chan', 'chan2'], stored: { 'hs-st-m|2026-12-31': { topNumber: '011', bottomNumber: '81', origin: 'telegram' } } });
    f.posts.set(92, { messageId: 92, channel: 'chan', postedAt: bkk('2026-12-31T11:00:30'), status: 'inserted', lotterySlug: 'hs-st-m', drawDate: '2026-12-31', topNumber: '011', bottomNumber: '81' });
    f.adapter.byIds = async () => [post(92, CARD('หุ้นฮั่งเส็ง ST เช้า', '011', '81'), '2026-12-31T11:00:30')];
    await f.collector.handle(post(93, CARD('หุ้นฮั่งเส็ง ST เช้า', '911', '81'), '2026-12-31T11:02:00', true, { channel: 'chan2' }));
    assert.deepEqual([f.posts.get('chan2:93').status, f.calls.correct.length], ['mismatch', 0]);
  });

  test('a lottery marked off (by the old source) but still drawing is read like any other', async () => {
    const f = fakes();
    await f.collector.handle(post(95, CARD('ผ example.com', '627', '42'), '2026-12-31T17:10:00', true,
      { caption: 'ผลหวยฮานอยเฉพาะกิจออกแล้ว\nงวดวันที่ 31 ธันวาคม 2569' }));
    assert.deepEqual([f.posts.get(95).status, f.posts.get(95).lotterySlug], ['inserted', 'hn-special']);
  });

  test('TG_CATCH_UP_HOURS widens what a start reads (e.g. 48 h once, to fill two days)', async () => {
    const f = fakes({ catchUpHours: 48, now: () => bkk('2026-12-31T12:00:00') });
    f.posts.set(1, { messageId: 1, channel: 'chan', postedAt: bkk('2026-12-30T08:00:00'), status: 'skipped' }); // 28 h ago
    f.adapter.byIds = async (_channel, ids) => { f.calls.byIds = ids; return []; };
    await f.collector.start();
    assert.deepEqual(f.calls.since.map((d) => d.toISOString()), [bkk('2026-12-29T12:00:00').toISOString()]);
    assert.deepEqual(f.calls.byIds, [1], 'a skipped post 28 h back is read again too');
    await f.collector.stop();
  });
});

