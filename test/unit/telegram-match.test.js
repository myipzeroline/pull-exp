import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, learnBottomRules, learnDateOffsets, matchLottery, normalizeName, toDraw } from '../../src/telegram/match.js';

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

test('two readings of the title: the clearer one wins; common VIP/ST misreads are understood', () => {
  const lots = [
    { slug: 'kr-vip', nameTh: 'เกาหลี VIP', drawTime: '12:35' },
    { slug: 'kr-sp', nameTh: 'เกาหลีพิเศษ', drawTime: '12:35' },
    { slug: 'nk-st-pm', nameTh: 'หุ้นนิเคอิ ST บ่าย', drawTime: '13:00' },
    { slug: 'nk-vip-pm', nameTh: 'นิคเคอิ VIP บ่าย', drawTime: '13:25' },
    { slug: 'tw-vip', nameTh: 'ไต้หวัน VIP', drawTime: '11:35' },
    { slug: 'tw-sp', nameTh: 'ไต้หวันพิเศษ', drawTime: '11:45' },
    { slug: 'tw', nameTh: 'ไต้หวัน', drawTime: '12:40' },
    { slug: 'jp-vip', nameTh: 'เจแปน ล็อตโต้ VIP', drawTime: '13:30' },
    { slug: 'jp', nameTh: 'เจแปน ล็อตโต้', drawTime: '13:30' },
  ];
  // real OCR readings of the full card and of the title band
  assert.equal(matchLottery(['หุ้น เกาหล VIP', 'HU LANKA VIP'], bkk('2026-12-31T12:37:00'), lots).slug, 'kr-vip');
  assert.equal(matchLottery(['หุ้นนิเคอิ ร1 บ่าย', 'หุ้นนิเคอิ ST บ่าย'], bkk('2026-12-31T13:00:30'), lots).slug, 'nk-st-pm');
  assert.equal(matchLottery(['ไต้หวัน งแอ', 'Hu ไต้หวัน แอ'], bkk('2026-12-31T11:36:00'), lots).slug, 'tw-vip');
  assert.equal(matchLottery(['เจแปน ล็อต3ตโต้ งเอ', 'เจแปน ล็อตโต้ VIP'], bkk('2026-12-31T13:31:00'), lots).slug, 'jp-vip');
  assert.equal(matchLottery(['เจแปน ล็อตโต้', null], bkk('2026-12-31T13:31:00'), lots).slug, 'jp', 'the plain one stays plain');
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
  const three = toDraw({ fields: { top3: '214', bottom2: '07' } }, lot, { topLen: 5, bottomLen: 2 }, 0, drawAt);
  assert.deepEqual([three.draw.topNumber, three.draw.bottomNumber], ['214', '07'], 'a card with only 3 ตัวบน fills a 5-digit lottery with those 3');
  const waiting = toDraw({ fields: { bottom2: '15' }, pending: true }, lot, { topLen: 3, bottomLen: 2 }, 0, drawAt);
  assert.deepEqual([waiting.pending, /รอผล/.test(waiting.reason)], [true, true]);
  assert.match(toDraw({ fields: { full: '07214', top3: '215', bottom2: '07' } }, lot, { topLen: 5, bottomLen: 2 }, 0, drawAt).reason, /ไม่ตรงกัน/, 'full and top3 must agree');
  assert.match(toDraw({ fields: { top3: '484' } }, lot, { topLen: 3, bottomLen: 2 }, 0, drawAt).reason, /2 ตัวล่าง/);
  assert.equal(toDraw({ fields: { first: '605203', last2: '01' } }, lot, { topLen: 6, bottomLen: 2 }, 0, drawAt).draw.topNumber, '605203');
});

test('compare with what we already have', () => {
  const d = { topNumber: '484', bottomNumber: '80' };
  assert.equal(compare(d, null), 'missing');
  assert.equal(compare(d, { topNumber: '484', bottomNumber: '80' }), 'confirmed');
  assert.equal(compare(d, { topNumber: '485', bottomNumber: '80' }), 'mismatch');
  assert.equal(compare(d, { topNumber: '07484', bottomNumber: '80' }), 'confirmed', 'a stored full number ending in the 3 read digits agrees');
  assert.equal(compare(d, { topNumber: '07485', bottomNumber: '80' }), 'mismatch');
  assert.equal(compare({ topNumber: '07484', bottomNumber: '80' }, { topNumber: '484', bottomNumber: '80' }), 'longer', 'the full number for a stored 3-digit one');
  assert.equal(compare({ topNumber: '07484', bottomNumber: '81' }, { topNumber: '484', bottomNumber: '80' }), 'mismatch');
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

test('learnBottomRules: when 2 ตัวล่าง is always the same two digits of the full number (30 of the last 30)', () => {
  const rows = [];
  for (let i = 0; i < 30; i++) {
    const top = String(10000 + i * 337).padStart(5, '0');
    rows.push({ slug: 'lao', top, bottom: top.slice(0, 2) }); // digits 1–2
    rows.push({ slug: 'hanoi', top, bottom: String((i * 7) % 100).padStart(2, '0') }); // unrelated
  }
  const rules = learnBottomRules(rows);
  assert.deepEqual(rules.get('lao'), { at: 0, len: 5 });
  assert.equal(rules.has('hanoi'), false);
  assert.equal(learnBottomRules(rows.filter((r) => r.slug === 'lao').slice(0, 5)).has('lao'), false, 'too few draws to tell');
});

test('toDraw with the lottery rule for 2 ตัวล่าง: a reading against it is rejected, one that follows it is verified', () => {
  const lot = L[0];
  const drawAt = bkk('2026-12-31T10:35:00');
  const shape = { topLen: 5, bottomLen: 2 };
  const rule = { at: 0, len: 5 };
  const ok = toDraw({ fields: { full: '98657', top3: '657', bottom2: '98' } }, lot, shape, 0, drawAt, rule);
  assert.deepEqual([ok.draw.topNumber, ok.draw.bottomNumber, ok.verified], ['98657', '98', true]);
  assert.match(toDraw({ fields: { full: '98657', top3: '657', bottom2: '08' } }, lot, shape, 0, drawAt, rule).reason, /2 ตัวล่าง/);
  const derived = toDraw({ fields: { full: '98657', top3: '657' } }, lot, shape, 0, drawAt, rule);
  assert.deepEqual([derived.draw.bottomNumber, derived.verified], ['98', true], 'unreadable 2 ตัวล่าง: the rule gives it (the prize agrees with its 3 ตัวบน box)');
  assert.match(toDraw({ fields: { full: '98657' } }, lot, shape, 0, drawAt, rule).reason, /2 ตัวล่าง/, 'nothing to check the prize against: not derived');
  assert.equal(toDraw({ fields: { full: '28613', top3: '613', bottom2: '91' } }, lot, shape, 0, drawAt).verified, false, 'no rule: not verified');
});

