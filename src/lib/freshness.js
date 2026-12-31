// Is the data fresh? Yes while the poll works, or while new results keep arriving from any source (e.g. Telegram
// filling in during a pause of the main source): the newest result of a recent draw was stored within 150 min.
export const RESULT_FRESH_SEC = 150 * 60;

const ageSec = (at, now) => (at ? Math.max(0, Math.round((now.getTime() - new Date(at).getTime()) / 1000)) : null);

/** @returns {{ status: 'ok'|'degraded', via: 'poll'|'results'|null, lastPollAgeSec: number|null, lastResultAgeSec: number|null }} */
export function freshness({ lastPollAt, lastResultAt, staleAfterSec, now }) {
  const lastPollAgeSec = ageSec(lastPollAt, now);
  const lastResultAgeSec = ageSec(lastResultAt, now);
  if (lastPollAgeSec !== null && lastPollAgeSec <= staleAfterSec) return { status: 'ok', via: 'poll', lastPollAgeSec, lastResultAgeSec };
  if (lastResultAgeSec !== null && lastResultAgeSec <= RESULT_FRESH_SEC) return { status: 'ok', via: 'results', lastPollAgeSec, lastResultAgeSec };
  return { status: 'degraded', via: null, lastPollAgeSec, lastResultAgeSec };
}
