import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toBangkokDate, todayBangkok, isValidDateString } from '../../src/lib/time.js';

test('converts the source "17:00Z of the previous day" form to the Bangkok date', () => {
  assert.equal(toBangkokDate('2026-12-16T17:00:00.000Z'), '2026-12-17');
});

test('converts the older "00:00Z of the same day" form to the same Bangkok date', () => {
  assert.equal(toBangkokDate('2025-09-16T00:00:00.000Z'), '2025-09-16');
});

test('accepts Date objects', () => {
  assert.equal(toBangkokDate(new Date('2026-12-29T17:00:00.000Z')), '2026-12-30');
});

test('throws RangeError for unparseable input', () => {
  assert.throws(() => toBangkokDate('not a date'), RangeError);
  assert.throws(() => toBangkokDate(''), RangeError);
});

test('todayBangkok rolls over at Bangkok midnight, not UTC midnight', () => {
  assert.equal(todayBangkok(new Date('2026-12-30T16:59:59Z')), '2026-12-30');
  assert.equal(todayBangkok(new Date('2026-12-30T17:30:00Z')), '2026-12-31');
});

test('isValidDateString accepts only real YYYY-MM-DD calendar dates', () => {
  assert.equal(isValidDateString('2026-12-30'), true);
  assert.equal(isValidDateString('2028-02-29'), true);
  assert.equal(isValidDateString('2026-02-29'), false);
  assert.equal(isValidDateString('2026-02-30'), false);
  assert.equal(isValidDateString('2026-1-3'), false);
  assert.equal(isValidDateString('2026-12-30T00:00'), false);
  assert.equal(isValidDateString(undefined), false);
});
