// Which of our lotteries a card is, and the draw it describes. Anything uncertain returns { reason } instead.

const DAY_MS = 86_400_000;
const BANGKOK_MS = 7 * 3_600_000;
const BEFORE_MS = 15 * 60_000; // a result may be posted a little before its scheduled time (clock differences)
const AFTER_MS = 120 * 60_000; // …and up to two hours after
const MIN_SCORE = 0.75;
const MIN_MARGIN = 0.1; // the best name must beat the runner-up clearly
const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
const MARKS = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g; // vowels above/below and tone marks: what OCR gets wrong most

const bangkokDate = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);

/** A lottery name in a form two spellings (and OCR slips in the marks) agree on. */
export function normalizeName(s) {
  let t = String(s ?? '').toLowerCase().replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));
  t = t.replace(/หุ้น|หวย/g, '').replace(/ทีวี/g, 'tv').replace(/วีซ่า/g, 'visa');
  t = t.replace(MARKS, '').replace(/นคเคอ/g, 'นเคอ'); // นิคเคอิ / นิเคอิ
  t = t.replace(/[^0-9a-z\u0E00-\u0E7F]/g, '');
  // what OCR makes of the Latin words in the bold card font: "VIP" → "งแอ"/"งเอ" at the end, "ST" → "ร1"
  return t.replace(/ร1/g, 'st').replace(/(?:ง?แอ|ง?เอ)$/, 'vip');
}

function levenshtein(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}
const similarity = (a, b) => (a.length || b.length ? 1 - levenshtein(a, b) / Math.max(a.length, b.length) : 0);

/** The scheduled instant of an 'HH:MM' Bangkok draw time nearest to `t` inside the posting window, or null. */
function drawInstantNear(drawTime, t) {
  const m = /^(\d{2}):(\d{2})/.exec(drawTime ?? '');
  if (!m) return null;
  const b = new Date(t + BANGKOK_MS);
  const today = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate(), Number(m[1]), Number(m[2])) - BANGKOK_MS;
  const fits = [today - DAY_MS, today, today + DAY_MS].filter((c) => t - c >= -BEFORE_MS && t - c <= AFTER_MS);
  return fits.length ? fits.reduce((best, c) => (Math.abs(t - c) < Math.abs(t - best) ? c : best)) : null;
}

/**
 * The lottery a card title names, among those drawing around the post time. `titles` may hold several readings of the
 * same title (e.g. the whole card and the title band alone): each lottery scores its best one.
 * @returns {{ slug, name, score, drawAt: Date } | { reason: string }}
 */
export function matchLottery(titles, postedAt, lotteries) {
  const readings = (Array.isArray(titles) ? titles : [titles]).map(normalizeName).filter(Boolean);
  const title = (Array.isArray(titles) ? titles.find(Boolean) : titles) ?? '';
  const t = postedAt.getTime();
  const candidates = lotteries
    .map((l) => ({ l, drawAt: drawInstantNear(l.drawTime, t) }))
    .filter((c) => c.drawAt !== null);
  if (!candidates.length) return { reason: 'ไม่มีหวยที่ออกผลช่วงเวลานี้' };
  const scored = candidates.map((c) => {
    const name = normalizeName(c.l.nameTh);
    return { ...c, score: Math.max(0, ...readings.map((r) => similarity(r, name))) };
  }).sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  if (!readings.length || best.score < MIN_SCORE || (second && best.score - second.score < MIN_MARGIN)) {
    return { reason: `ชื่อหวยไม่ชัด (อ่านได้ "${title ?? ''}")` };
  }
  return { slug: best.l.slug, name: best.l.nameTh, score: best.score, drawAt: new Date(best.drawAt) };
}

/**
 * Numbers checked against the lottery's usual shape, and the draw date as our data labels it.
 * @returns {{ draw: { slug, drawDate, drawTime, topNumber, bottomNumber } } | { reason: string }}
 */
/**
 * For lotteries whose 2 ตัวล่าง is always the same two digits of the full number (e.g. digits 1–2 of a Lao prize):
 * Map slug → { at, len }, learned from their last draws { slug, top, bottom } (at least 10, 95 % or more agreeing).
 */
export function learnBottomRules(rows) {
  const bySlug = new Map();
  for (const r of rows) {
    if (r.top?.length > 3) bySlug.set(r.slug, [...(bySlug.get(r.slug) ?? []), r]);
  }
  const out = new Map();
  for (const [slug, list] of bySlug) {
    const len = list[0].top.length;
    const same = list.filter((r) => r.top.length === len);
    if (same.length < 10) continue;
    for (let at = 0; at + 2 <= len; at++) {
      if (same.filter((r) => r.top.slice(at, at + 2) === r.bottom).length / same.length >= 0.95) {
        out.set(slug, { at, len });
        break;
      }
    }
  }
  return out;
}

/** `rule`: the lottery's 2 ตัวล่าง rule (learnBottomRules); a reading that follows it is `verified` (its boxes agree). */
export function toDraw(card, lottery, shape, offset, drawAt, rule = null) {
  const f = card.fields ?? {};
  const topLen = shape?.topLen ?? 3;
  const bottomLen = shape?.bottomLen ?? 2;
  const drawDate = bangkokDate(drawAt.getTime() + (offset ?? 0) * DAY_MS);
  if (card.pending) return { reason: 'ยังไม่ออกผล (การ์ดขึ้น "รอผล")', pending: true }; // the channel posts again with the result
  // a lottery we keep with the full number (5–6 digits) is filled with 3 ตัวบน when the card shows only that
  const full = topLen === 3 ? undefined : f.full ?? f.first;
  const top = full ?? f.top3 ?? (topLen === 3 && f.full?.length === 3 ? f.full : undefined);
  if (!top) return { reason: 'อ่าน 3 ตัวบนไม่ได้' };
  if (top.length !== (full ? topLen : 3)) return { reason: `เลขบน ${top.length} หลัก ไม่ตรงกับที่หวยนี้ใช้ (${full ? topLen : 3} หลัก)` };
  if (f.top3 && top.length > 3 && top.slice(-3) !== f.top3) return { reason: 'เลขบนกับ 3 ตัวบนไม่ตรงกัน' };
  if (f.top2 && top.slice(-2) !== f.top2) return { reason: 'เลขบนกับ 2 ตัวบนไม่ตรงกัน' };
  const ruled = Boolean(full && rule && rule.len === top.length);
  const fromRule = ruled ? top.slice(rule.at, rule.at + 2) : null;
  let bottom = f.bottom2 ?? f.last2;
  // unreadable 2 ตัวล่าง on a lottery whose rule gives it, while the prize agrees with its 3 ตัวบน box: take it from the prize
  if (!bottom && ruled && f.top3) bottom = fromRule;
  if (!bottom) return { reason: 'อ่าน 2 ตัวล่างไม่ได้' };
  if (bottom.length !== bottomLen) return { reason: `2 ตัวล่าง ${bottom.length} หลัก ไม่ตรงกับที่หวยนี้ใช้ (${bottomLen} หลัก)` };
  if (ruled && bottom !== fromRule) return { reason: `2 ตัวล่าง ${bottom} ไม่ตรงกับรางวัลพิเศษ (หวยนี้ใช้หลักที่ ${rule.at + 1}–${rule.at + 2})` };
  return { draw: { slug: lottery.slug, drawDate, drawTime: lottery.drawTime ?? null, topNumber: top, bottomNumber: bottom }, verified: ruled };
}

/**
 * What a reading means against what we already store: 3 ตัวบน agree with a full number that ends in them; a full
 * number read for a stored 3-digit one is 'longer' (it can complete it).
 */
export function compare(draw, stored) {
  if (!stored) return 'missing';
  const [a, b] = [stored.topNumber ?? '', draw.topNumber ?? ''];
  if (stored.bottomNumber !== draw.bottomNumber || Math.min(a.length, b.length) < 3) return 'mismatch';
  if (a === b || (a.length > b.length && a.endsWith(b))) return 'confirmed';
  return b.endsWith(a) ? 'longer' : 'mismatch';
}

/**
 * How our data labels each lottery's draw date relative to its scheduled draw instant (Bangkok): 0, or -1 when draws
 * after midnight carry the previous date. Learned from when results were published; only clear 0/-1 majorities count.
 */
export function learnDateOffsets(rows, lotteries) {
  const times = new Map(lotteries.map((l) => [l.slug, l.drawTime]));
  const counts = new Map();
  for (const r of rows) {
    const m = /^(\d{2}):(\d{2})/.exec(times.get(r.slug) ?? '');
    if (!m || !r.publishedAt) continue;
    const p = new Date(r.publishedAt).getTime();
    // the latest scheduled instant at or before the publish time (allowing a little early), within half a day
    const b = new Date(p + BEFORE_MS + BANGKOK_MS);
    let s = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate(), Number(m[1]), Number(m[2])) - BANGKOK_MS;
    if (s > p + BEFORE_MS) s -= DAY_MS;
    if (p - s > DAY_MS / 2) continue;
    const diff = Math.round((Date.parse(`${r.drawDate}T00:00:00Z`) - Date.parse(`${bangkokDate(s)}T00:00:00Z`)) / DAY_MS);
    const c = counts.get(r.slug) ?? new Map();
    c.set(diff, (c.get(diff) ?? 0) + 1);
    counts.set(r.slug, c);
  }
  const out = new Map();
  for (const [slug, c] of counts) {
    const [diff] = [...c].sort((a, b) => b[1] - a[1])[0];
    if (diff === 0 || diff === -1) out.set(slug, diff);
  }
  return out;
}
