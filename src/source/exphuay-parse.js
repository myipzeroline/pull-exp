import { extractKitData } from './kit-data.js';
import { SourceDownError, SourceShapeError } from './errors.js';
import { toBangkokDate } from '../lib/time.js';

/** Draws per `/backward/{slug}?page=N` page on the source site. */
export const BACKWARD_PAGE_SIZE = 30;

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
// Sized to the DB columns (top_number VARCHAR(16), bottom_number VARCHAR(8)).
const TOP_RE = /^\d{1,16}$/;
const BOTTOM_RE = /^\d{1,8}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

/**
 * @typedef {{ slug: string, sourceId: number|null, code: string|null, nameTh: string, type: string,
 *   flag: string|null, drawTime: string|null, sourceUrl: string|null, isActive: boolean, sortOrder: number|null }} Lottery
 * @typedef {{ slug: string, drawDate: string, drawTime: string|null, topNumber: string, bottomNumber: string,
 *   sourceId: number|null, sourceUpdatedAt: Date|null, nameTh: string, type: string, flag: string|null }} Draw
 */

/** Map a source lottery entry (`list[]` item or `post`) to a Lottery. `index` is its position in the list. */
export function toLottery(raw, index) {
  return {
    slug: raw.en,
    sourceId: Number.isInteger(raw.id) ? raw.id : null,
    code: typeof raw.fn === 'string' ? raw.fn : null,
    nameTh: raw.th,
    type: raw.type,
    flag: typeof raw.flag === 'string' ? raw.flag : null,
    drawTime: TIME_RE.test(raw.time ?? '') ? raw.time : null,
    sourceUrl: typeof raw.link === 'string' && /^https?:\/\//.test(raw.link) ? raw.link : null,
    isActive: raw.status !== false,
    sortOrder: index,
  };
}

/** Normalize one source draw. Returns `{ draw }` or `{ skip: { slug, reason } }` — never stores garbage. */
export function toDraw(raw) {
  const slug = typeof raw?.lottosName === 'string' ? raw.lottosName.trim() : '';
  if (!slug) return { skip: { slug: null, reason: 'missing slug' } };
  const topNumber = digits(raw.lottosNumber, TOP_RE);
  if (topNumber === null) return { skip: { slug, reason: 'invalid topNumber' } };
  const bottomNumber = digits(raw.lottosUnder, BOTTOM_RE);
  if (bottomNumber === null) return { skip: { slug, reason: 'invalid bottomNumber' } };
  let drawDate;
  try {
    drawDate = toBangkokDate(raw.lottosDate);
  } catch {
    return { skip: { slug, reason: 'invalid date' } };
  }
  const updated = new Date(raw.updatedAt ?? raw.logTime ?? NaN);
  return {
    draw: {
      slug,
      drawDate,
      drawTime: TIME_RE.test(raw.lottosTime ?? '') ? raw.lottosTime : null,
      topNumber,
      bottomNumber,
      sourceId: Number.isInteger(raw.id) ? raw.id : null,
      sourceUpdatedAt: Number.isNaN(updated.getTime()) ? null : updated,
      nameTh: typeof raw.lottosTH === 'string' && raw.lottosTH ? raw.lottosTH : slug,
      type: typeof raw.lottosType === 'string' && raw.lottosType ? raw.lottosType : 'other',
      flag: typeof raw.lottosFlag === 'string' ? raw.lottosFlag : null,
    },
  };
}

/** `/result` page: every lottery (layout list) plus today's finished draws. */
export function parseResultIndexPage(html) {
  const nodes = extractKitData(html);
  const page = nodes.at(-1);
  if (page?.isSystemDown === true) throw new SourceDownError('Source reports isSystemDown on /result');
  const layout = nodes.find((n) => Array.isArray(n?.list));
  if (!layout) throw new SourceShapeError('layout.list is missing or not an array');
  if (!Array.isArray(page?.result)) throw new SourceShapeError('/result page.result is missing or not an array');

  const lists = parseLotteryList(layout.list);
  const draws = collectDraws(page.result);
  return { lotteries: lists.lotteries, draws: draws.draws, skipped: [...lists.skipped, ...draws.skipped] };
}

/** `/backward/{slug}?page=N`: up to 30 historical draws plus paging info. */
export function parseBackwardPage(html) {
  const nodes = extractKitData(html);
  const page = nodes.at(-1);
  if (page?.isSystemDown === true) throw new SourceDownError('Source reports isSystemDown on /backward');
  if (!Array.isArray(page?.result)) throw new SourceShapeError('/backward page.result is missing or not an array');
  if (!Number.isInteger(page.all) || page.all < 0) throw new SourceShapeError('/backward page.all (total) is missing');

  const { draws, skipped } = collectDraws(page.result);
  const post = page.post;
  const lottery = post && typeof post.en === 'string' && SLUG_RE.test(post.en) ? toLottery(post, null) : null;
  return { draws, skipped, total: page.all, page: Number.isInteger(page.page) ? page.page : 1, lottery };
}

function parseLotteryList(list) {
  const lotteries = [];
  const skipped = [];
  list.forEach((raw, index) => {
    const valid =
      raw && typeof raw.en === 'string' && SLUG_RE.test(raw.en) &&
      typeof raw.th === 'string' && raw.th && typeof raw.type === 'string' && raw.type;
    if (valid) lotteries.push(toLottery(raw, index));
    else skipped.push({ slug: typeof raw?.en === 'string' ? raw.en : null, reason: 'invalid lottery' });
  });
  return { lotteries, skipped };
}

/** Normalize draws; when one lottery+date appears twice, keep the most recently updated. */
function collectDraws(rawDraws) {
  const byKey = new Map();
  const skipped = [];
  for (const raw of rawDraws) {
    const result = toDraw(raw);
    if (result.skip) {
      skipped.push(result.skip);
      continue;
    }
    const { draw } = result;
    const key = `${draw.slug}|${draw.drawDate}`;
    const existing = byKey.get(key);
    if (!existing || (draw.sourceUpdatedAt ?? 0) > (existing.sourceUpdatedAt ?? 0)) byKey.set(key, draw);
  }
  return { draws: [...byKey.values()], skipped };
}

function digits(value, re) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return re.test(trimmed) ? trimmed : null;
}
