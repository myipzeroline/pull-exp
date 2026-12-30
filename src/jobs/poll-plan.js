// When to poll the source's /result page next. Results come out at each lottery's draw time, so instead of a
// fixed beat we poll soon while a result is due and otherwise sleep until just after the next draw time.

const DAY_MS = 86_400_000;
const BANGKOK_OFFSET_MS = 7 * 3_600_000; // Asia/Bangkok, no daylight saving
const DUE_WINDOW_MS = 45 * 60_000; // a result is expected within 45 min of its draw time
const EARLY_RESULT_MS = 60 * 60_000; // a row stored up to 1 h before the draw time is this draw's result (clock drift)
const LEAD_MS = 60_000;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)/;

/** The draw instants just before and after `t` for a daily Bangkok draw time. */
function drawInstants(hours, minutes, t) {
  const b = new Date(t + BANGKOK_OFFSET_MS);
  const todayAt = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate(), hours, minutes) - BANGKOK_OFFSET_MS;
  return todayAt > t + LEAD_MS ? { prevAt: todayAt - DAY_MS, nextAt: todayAt } : { prevAt: todayAt, nextAt: todayAt + DAY_MS };
}

/**
 * - a lottery is "due" from its draw time until 45 min later, unless its newest result has already arrived;
 * - due → poll again in hotMs–1.5×hotMs;
 * - otherwise → 30–90 s after the next draw time, but no later than idleMs–1.5×idleMs, and never sooner than hotMs.
 * @param {{ schedule: {slug: string, drawTime: string|null}[], arrivals: Map<string, Date>, now: Date,
 *           hotMs: number, idleMs: number, random?: () => number }} input
 * @returns {{ mode: 'due'|'idle', due: string[], nextDrawAt: Date|null, delayMs: number }}
 */
export function planPoll({ schedule, arrivals, now, hotMs, idleMs, random = Math.random }) {
  const t = now.getTime();
  const due = [];
  let next = Infinity;
  for (const { slug, drawTime } of schedule) {
    const m = HHMM.exec(drawTime ?? '');
    if (!m) continue;
    const { prevAt, nextAt } = drawInstants(Number(m[1]), Number(m[2]), t);
    const arrived = arrivals.get(slug);
    const resultIn = arrived instanceof Date && arrived.getTime() >= prevAt - EARLY_RESULT_MS;
    if (t - prevAt <= DUE_WINDOW_MS && !resultIn) due.push(slug);
    next = Math.min(next, nextAt);
  }
  const nextDrawAt = Number.isFinite(next) ? new Date(next) : null;
  if (due.length) return { mode: 'due', due, nextDrawAt, delayMs: Math.round(hotMs * (1 + 0.5 * random())) };
  const idle = idleMs * (1 + 0.5 * random());
  const untilNext = nextDrawAt ? next - t + 30_000 + 60_000 * random() : Infinity;
  return { mode: 'idle', due, nextDrawAt, delayMs: Math.round(Math.max(hotMs, Math.min(idle, untilNext))) };
}

/** The planner the scheduler calls after each poll: reads the schedule and the arrivals, then plans. */
export function createPollPlanner({ repos, hotMs, idleMs, now = () => new Date(), random = Math.random }) {
  return async function plan() {
    const [schedule, arrivals] = await Promise.all([repos.lotteries.list({ activeOnly: true }), repos.draws.latestArrivals()]);
    return planPoll({ schedule, arrivals, now: now(), hotMs, idleMs, random });
  };
}
