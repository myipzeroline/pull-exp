import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseResultIndexPage, parseBackwardPage, toDraw } from '../../src/source/exphuay-parse.js';
import { SourceDownError, SourceShapeError } from '../../src/source/errors.js';
import { makeKitHtml, rawDraw, rawLottery } from '../helpers/kit-html.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

test('result index: maps the layout list to Lottery objects in source order', () => {
  const { lotteries } = parseResultIndexPage(fixture('result-index.html'));
  assert.equal(lotteries.length, 3);
  assert.deepEqual(lotteries[0], {
    slug: 'goverment',
    sourceId: 1,
    code: 'goverment',
    nameTh: 'รัฐบาลไทย',
    type: 'official',
    flag: 'thailand',
    drawTime: '16:00',
    sourceUrl: 'https://news.sanook.com/lotto/',
    isActive: true,
    sortOrder: 0,
  });
  assert.equal(lotteries[2].slug, 'laosvip');
  assert.equal(lotteries[2].isActive, false, 'status:false means inactive');
  assert.equal(lotteries[2].sortOrder, 2);
});

test('result index: normalizes draws and skips garbage values with a reason', () => {
  const { draws, skipped } = parseResultIndexPage(fixture('result-index.html'));
  assert.equal(draws.length, 2);
  assert.deepEqual(draws[0], {
    slug: 'dji',
    drawDate: '2026-12-29',
    drawTime: '03:30',
    topNumber: '594',
    bottomNumber: '98',
    sourceId: 149855,
    sourceUpdatedAt: new Date('2026-12-29T21:40:30.032Z'),
    nameTh: 'ดาวโจนส์',
    type: 'stock',
    flag: 'united-states',
  });
  assert.deepEqual(skipped, [{ slug: 'xbad', reason: 'invalid topNumber' }]);
});

test('result index: a page flagged isSystemDown throws SourceDownError', () => {
  assert.throws(() => parseResultIndexPage(fixture('system-down.html')), SourceDownError);
});

test('result index: missing result array throws SourceShapeError', () => {
  const html = makeKitHtml({ list: [rawLottery()] }, { somethingElse: [] });
  assert.throws(() => parseResultIndexPage(html), SourceShapeError);
});

test('result index: lotteries with unusable slugs are skipped, the rest kept', () => {
  const html = makeKitHtml(
    { list: [rawLottery({ en: 'Bad Slug!' }), rawLottery({ en: undefined }), rawLottery()] },
    { result: [], lottoLinks: [], isSystemDown: false },
  );
  const { lotteries, skipped } = parseResultIndexPage(html);
  assert.deepEqual(lotteries.map((l) => l.slug), ['dji']);
  assert.deepEqual(skipped, [
    { slug: 'Bad Slug!', reason: 'invalid lottery' },
    { slug: null, reason: 'invalid lottery' },
  ]);
});

test('result index: duplicate draws for one lottery+date keep the most recently updated', () => {
  const html = makeKitHtml(
    { list: [rawLottery()] },
    {
      result: [
        rawDraw({ lottosNumber: '111', updatedAt: '2026-12-29T21:00:00.000Z' }),
        rawDraw({ lottosNumber: '594', updatedAt: '2026-12-29T21:40:30.032Z' }),
        rawDraw({ lottosNumber: '222', updatedAt: '2026-12-29T21:10:00.000Z' }),
      ],
      lottoLinks: [],
      isSystemDown: false,
    },
  );
  const { draws } = parseResultIndexPage(html);
  assert.equal(draws.length, 1);
  assert.equal(draws[0].topNumber, '594');
});

test('backward page: reads total/page, both date encodings, leading zeros and the lottery', () => {
  const result = parseBackwardPage(fixture('backward-page.html'));
  assert.equal(result.total, 150);
  assert.equal(result.page, 2);
  assert.equal(result.draws.length, 2);
  assert.equal(result.draws[0].drawDate, '2026-12-17');
  assert.equal(result.draws[1].drawDate, '2025-09-16');
  assert.equal(result.draws[1].topNumber, '074646');
  assert.equal(result.draws[1].bottomNumber, '57');
  assert.equal(result.lottery.slug, 'goverment');
  assert.equal(result.lottery.nameTh, 'รัฐบาลไทย');
});

test('backward page: missing total throws SourceShapeError', () => {
  const html = makeKitHtml({ list: [] }, { result: [], page: 1, isSystemDown: false });
  assert.throws(() => parseBackwardPage(html), SourceShapeError);
});

for (const [label, overrides, reason] of [
  ['empty number', { lottosNumber: '' }, 'invalid topNumber'],
  ['null number', { lottosNumber: null }, 'invalid topNumber'],
  ['placeholder number', { lottosNumber: 'xxx' }, 'invalid topNumber'],
  ['numeric (not string) number loses leading zeros', { lottosNumber: 594 }, 'invalid topNumber'],
  ['non-digit bottom', { lottosUnder: 'x1' }, 'invalid bottomNumber'],
  ['too-long bottom', { lottosUnder: '123456789' }, 'invalid bottomNumber'],
  ['garbage date', { lottosDate: 'soon' }, 'invalid date'],
]) {
  test(`toDraw skips ${label}`, () => {
    assert.deepEqual(toDraw(rawDraw(overrides)), { skip: { slug: 'dji', reason } });
  });
}

test('toDraw reports a missing slug', () => {
  assert.deepEqual(toDraw(rawDraw({ lottosName: '' })), { skip: { slug: null, reason: 'missing slug' } });
});

test('toDraw trims surrounding whitespace in numbers', () => {
  const { draw } = toDraw(rawDraw({ lottosNumber: ' 594 ', lottosUnder: ' 98' }));
  assert.equal(draw.topNumber, '594');
  assert.equal(draw.bottomNumber, '98');
});
