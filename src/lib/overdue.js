// Draws whose time has passed with no result yet, judged by when each lottery drew over the last 4 weeks.
const DAY_MS = 86_400_000;
const BANGKOK_MS = 7 * 3_600_000;
const MIN_WEEKS = 3; // it drew on this weekday in at least 3 of the last 4 weeks (lotteries on set dates never qualify)
const HOLIDAY_SHARE = 0.7; // most stock lotteries of a day without a result: probably a market holiday
const HOLIDAY_MIN = 3;

const bangkokDate = (ms) => new Date(ms + BANGKOK_MS).toISOString().slice(0, 10);
export const shiftDate = (ymd, days) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Map slug → results per weekday (index 0 = Sunday) from rows { slug, dow, n }. */
export function expectedWeekdays(rows) {
  const out = new Map();
  for (const r of rows) {
    const counts = out.get(r.slug) ?? [0, 0, 0, 0, 0, 0, 0];
    counts[Number(r.dow)] = Number(r.n);
    out.set(r.slug, counts);
  }
  return out;
}

/**
 * Overdue = a lottery that draws on that weekday (judged by its results, not by the old "off" flag), whose draw time passed more than `graceMin` ago (within the
 * last `windowHours`), with no stored result for its draw date (`offsets`: -1 for draws after midnight labelled the day
 * before). Stock lotteries of a day that mostly have no result are reported once as a probable market holiday.
 * @returns {{ items: object[], holidays: { type, day, count, due, names }[] }}
 */
export function overdueDraws({ lotteries, weekdays, offsets, stored, now, graceMin = 30, windowHours = 24 }) {
  const t = now.getTime();
  const today = bangkokDate(t);
  const due = [];
  for (const l of lotteries) {
    const m = /^(\d{2}):(\d{2})/.exec(l.drawTime ?? '');
    const counts = weekdays.get(l.slug);
    if (!m || !counts) continue;
    for (const day of [shiftDate(today, -1), today]) {
      const dueAt = Date.parse(`${day}T${m[1]}:${m[2]}:00+07:00`);
      if (dueAt + graceMin * 60_000 > t || t - dueAt > windowHours * 3_600_000) continue;
      const drawDate = shiftDate(day, offsets.get(l.slug) ?? 0);
      if (counts[new Date(`${drawDate}T00:00:00Z`).getUTCDay()] < MIN_WEEKS) continue;
      due.push({ l, day, drawDate, dueAt, drawTime: `${m[1]}:${m[2]}`, missing: !stored.has(`${l.slug}|${drawDate}`) });
    }
  }
  const holidays = [];
  const holidayDays = new Set();
  for (const day of new Set(due.filter((d) => d.l.type === 'stock').map((d) => d.day))) {
    const ofDay = due.filter((d) => d.l.type === 'stock' && d.day === day);
    const missing = ofDay.filter((d) => d.missing);
    if (ofDay.length >= HOLIDAY_MIN && missing.length / ofDay.length >= HOLIDAY_SHARE) {
      holidayDays.add(day);
      holidays.push({ type: 'stock', day, count: missing.length, due: ofDay.length, names: missing.map((d) => d.l.nameTh) });
    }
  }
  const items = due
    .filter((d) => d.missing && !(d.l.type === 'stock' && holidayDays.has(d.day)))
    .sort((a, b) => b.dueAt - a.dueAt)
    .map((d) => ({
      slug: d.l.slug, name: d.l.nameTh, type: d.l.type, flag: d.l.flag ?? null, drawTime: d.drawTime, drawDate: d.drawDate,
      dueAt: new Date(d.dueAt).toISOString(), lateMin: Math.floor((t - d.dueAt) / 60_000),
    }));
  return { items, holidays };
}
