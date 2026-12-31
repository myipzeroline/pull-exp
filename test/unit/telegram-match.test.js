import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeName, matchLottery, toDraw, compare, learnDateOffsets } from '../../src/telegram/match.js';

const bkk = (s) => new Date(`${s}+07:00`);
const L = [
  { slug: 'hs-vip-m', nameTh: 'ฮั่งเส็ง VIP เช้า', drawTime: '10:35' },
  { slug: 'hs-sp-m', nameTh: 'ฮั่งเส็งพิเศษ เช้า', drawTime: '10:35' },
  { slug: 'hs-visa-m', nameTh: 'ฮั่งเส็ง VISA เช้า', drawTime: '10:40' },
  { slug: 'hs-st-m', nameTh: 'หุ้นฮั่งเส็ง ST เช้า', drawTime: '11:00' },
  { slug: 'hs-m', nameTh: 'ฮั่งเส็งเช้า', drawTime: '11:10' },
  { slug: 'nk-m', nameTh: 'นิคเคอิเช้า', drawTime: '09:30' },
  { slug: 'dj-vip', nameTh: 'ดาวโจนส์ VIP', drawTime: '00:30' },
  { slug: 'no-time', nameTh: 'ไม่มีเวลา', drawTime: null },
];

test('normalizeName drops "หุ้น", spaces and Thai marks; folds spelling variants', () => {
  assert.equal(normalizeName('หุ้น ฮั่งเส็ง VIP เช้า'), normalizeName('ฮั่งเส็ง VIP เช้า'));
  assert.equal(normalizeName('หุ้น นิเคอิเช้า'), normalizeName('นิคเคอิเช้า'));
  assert.equal(normalizeName('ลาวทีวี'), normalizeName('ลาว TV'));
});

test('matches OCR titles to our lotteries within the draw window', () => {
  assert.equal(matchLottery('ฮังเสิง VIP เชซ้า', bkk('2026-12-31T10:36:00'), L).slug, 'hs-vip-m');
  assert.equal(matchLottery('ฮอังเสิงพิเศษ เชซ้า', bkk('2026-12-31T10:35:30'), L).slug, 'hs-sp-m');
  assert.equal(matchLottery('หุ้นฮังเสิง ST เช้า', bkk('2026-12-31T11:00:20'), L).slug, 'hs-st-m');
  assert.equal(matchLottery('หุ้น นิเคอิเช้า', bkk('2026-12-31T09:31:00'), L).slug, 'nk-m');
});

test('refuses when unsure: no lottery draws then, or two names are about as close', () => {
  assert.match(matchLottery('ฮังเสิง VIP เชซ้า', bkk('2026-12-31T15:00:00'), L).reason, /ช่วงเวลา/);
  assert.match(matchLottery('ฮั่งเส็ง VI เช้า', bkk('2026-12-31T10:41:00'), L).reason, /ชื่อหวยไม่ชัด/, 'VIP vs VISA too close');
  assert.match(matchLottery('อะไรก็ไม่รู้', bkk('2026-12-31T10:36:00'), L).reason, /ชื่อหวยไม่ชัด/);
});

test('a draw just after midnight belongs to its scheduled instant', () => {
  const m = matchLottery('ดาวโจนส์ VIP', bkk('2026-12-31T00:31:00'), L);
  assert.equal(m.slug, 'dj-vip');
  assert.equal(m.drawAt.toISOString(), bkk('2026-12-31T00:30:00').toISOString());
});

test('toDraw: shape-checked numbers and the labelled draw date', () => {
  const lot = L[0];
  const drawAt = bkk('2026-12-31T10:35:00');
  const ok = toDraw({ fields: { top3: '484', bottom2: '80' } }, lot, { topLen: 3, bottomLen: 2 }, 0, drawAt);
  assert.deepEqual(ok.draw, { slug: 'hs-vip-m', drawDate: '2026-12-31', drawTime: '10:35', topNumber: '484', bottomNumber: '80' });
  assert.equal(toDraw({ fields: { full: '07214', top3: '214', bottom2: '07' } }, lot, { topLen: 5, bottomLen: 2 }, 0, drawAt).draw.topNumber, '07214');
  assert.equal(toDraw({ fields: { top3: '484', bottom2: '80' } }, L[6], { topLen: 3, bottomLen: 2 }, -1, bkk('2026-12-31T00:30:00')).draw.drawDate, '2026-12-30', 'previous-date labelling');
  assert.match(toDraw({ fields: { top3: '48', bottom2: '80' } }, lot, { topLen: 3, bottomLen: 2 }, 0, drawAt).reason, /หลัก/);
  assert.match(toDraw({ fields: { top3: '214', bottom2: '07' } }, lot, { topLen: 5, bottomLen: 2 }, 0, drawAt).reason, /เลขเต็ม/, 'a 5-digit lottery needs the full number');
  assert.match(toDraw({ fields: { full: '07214', top3: '215', bottom2: '07' } }, lot, { topLen: 5, bottomLen: 2 }, 0, drawAt).reason, /ไม่ตรงกัน/, 'full and top3 must agree');
  assert.match(toDraw({ fields: { top3: '484' } }, lot, { topLen: 3, bottomLen: 2 }, 0, drawAt).reason, /2 ตัวล่าง/);
  assert.equal(toDraw({ fields: { first: '605203', last2: '01' } }, lot, { topLen: 6, bottomLen: 2 }, 0, drawAt).draw.topNumber, '605203');
});

test('compare with what we already have', () => {
  const d = { topNumber: '484', bottomNumber: '80' };
  assert.equal(compare(d, null), 'missing');
  assert.equal(compare(d, { topNumber: '484', bottomNumber: '80' }), 'confirmed');
  assert.equal(compare(d, { topNumber: '485', bottomNumber: '80' }), 'mismatch');
});

test('learnDateOffsets: previous-date labelling only where most draws show it', () => {
  const rows = [
    { slug: 'dj-vip', drawDate: '2026-12-29', publishedAt: bkk('2026-12-30T00:32:00') },
    { slug: 'dj-vip', drawDate: '2026-12-28', publishedAt: bkk('2026-12-29T00:33:00') },
    { slug: 'hs-vip-m', drawDate: '2026-12-30', publishedAt: bkk('2026-12-30T10:36:00') },
    { slug: 'hs-vip-m', drawDate: '2026-12-29', publishedAt: bkk('2026-12-29T10:35:30') },
  ];
  const off = learnDateOffsets(rows, L);
  assert.deepEqual([off.get('dj-vip'), off.get('hs-vip-m'), off.get('nk-m')], [-1, 0, undefined]);
});
