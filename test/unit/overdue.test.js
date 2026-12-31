import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectedWeekdays, overdueDraws } from '../../src/lib/overdue.js';

const bkk = (s) => new Date(`${s}+07:00`);
const lot = (slug, type, drawTime, extra = {}) => ({ slug, nameTh: `หวย ${slug}`, type, flag: null, drawTime, isActive: true, ...extra });
const EVERY_DAY = [4, 4, 4, 4, 4, 4, 4]; // results on each weekday (Sun..Sat) in the last 4 weeks
const WEEKDAYS = [0, 4, 4, 4, 4, 4, 0];
const NOW = bkk('2026-12-31T21:15:00'); // a Thursday

test('expected weekdays come from how often each weekday had a result', () => {
  const w = expectedWeekdays([{ slug: 'a', dow: 1, n: 4 }, { slug: 'a', dow: 2, n: 3 }, { slug: 'b', dow: 0, n: 1 }]);
  assert.deepEqual(w.get('a'), [0, 4, 3, 0, 0, 0, 0]);
  assert.deepEqual(w.get('b'), [1, 0, 0, 0, 0, 0, 0]);
});

test('past its draw time + 30 min without a result is overdue; before that, on days it does not draw, or with a result it is not', () => {
  const lotteries = [
    lot('daily', 'laos', '20:30:00'),
    lot('soon', 'laos', '20:50:00'), // due 21:20 with the grace: not yet
    lot('stored', 'laos', '18:00:00'),
    lot('gov', 'official', '16:00:00'), // draws on set dates, not weekly
    lot('off', 'laos', '19:00:00', { isActive: false }),
    lot('dji', 'stock', '04:00:00'), // after midnight: labelled the day before
  ];
  const weekdays = new Map([['daily', EVERY_DAY], ['soon', EVERY_DAY], ['stored', EVERY_DAY], ['gov', [0, 1, 0, 1, 0, 0, 0]], ['off', EVERY_DAY], ['dji', WEEKDAYS]]);
  const { items, holidays } = overdueDraws({
    lotteries, weekdays, offsets: new Map([['dji', -1]]), stored: new Set(['stored|2026-12-31']), now: NOW,
  });
  assert.deepEqual(items.map((i) => [i.slug, i.drawDate, i.drawTime, i.lateMin]), [
    ['daily', '2026-12-31', '20:30', 45],
    ['off', '2026-12-31', '19:00', 135],
    ['dji', '2026-12-30', '04:00', 1035],
  ], 'newest first; "off" is only a flag from the old source: it still draws, so it is checked');
  assert.deepEqual(holidays, []);
  assert.equal(items[0].name, 'หวย daily');
});

test('a draw stays listed for 24 h after its time, then drops off', () => {
  const lotteries = [lot('daily', 'laos', '21:30:00')];
  const weekdays = new Map([['daily', EVERY_DAY]]);
  const { items } = overdueDraws({ lotteries, weekdays, offsets: new Map(), stored: new Set(), now: NOW });
  assert.deepEqual(items.map((i) => i.drawDate), ['2026-12-30'], 'yesterday 21:30 is 23 h 45 min ago; today 21:30 is not due yet');
  assert.deepEqual(overdueDraws({ lotteries, weekdays, offsets: new Map(), stored: new Set(), now: bkk('2026-12-31T21:31:00') }).items, []);
});

test('when most stock lotteries due that day have no result, they show as one possible market holiday', () => {
  const stocks = ['s1', 's2', 's3', 's4'].map((s, i) => lot(s, 'stock', `1${i}:00:00`));
  const weekdays = new Map(stocks.map((l) => [l.slug, WEEKDAYS]));
  const holiday = overdueDraws({ lotteries: [...stocks, lot('daily', 'laos', '20:30:00')], weekdays: new Map([...weekdays, ['daily', EVERY_DAY]]),
    offsets: new Map(), stored: new Set(['s1|2026-12-31']), now: NOW });
  assert.deepEqual(holiday.items.map((i) => i.slug), ['daily'], 'not listed one by one');
  assert.deepEqual(holiday.holidays.map((h) => [h.type, h.day, h.count, h.due]), [['stock', '2026-12-31', 3, 4]]);
  const normal = overdueDraws({ lotteries: stocks, weekdays, offsets: new Map(), stored: new Set(['s1|2026-12-31', 's2|2026-12-31']), now: NOW });
  assert.deepEqual([normal.items.map((i) => i.slug), normal.holidays], [['s4', 's3'], []], 'half of them drew: a normal day');
});
