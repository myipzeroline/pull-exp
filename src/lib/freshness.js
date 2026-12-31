// Is the data fresh? Yes while new results keep arriving: the newest result of a recent draw was stored within 150 min.
export const RESULT_FRESH_SEC = 150 * 60;

const ageSec = (at, now) => (at ? Math.max(0, Math.round((now.getTime() - new Date(at).getTime()) / 1000)) : null);

/** @returns {{ status: 'ok'|'degraded', lastResultAgeSec: number|null }} */
export function freshness({ lastResultAt, now }) {
  const lastResultAgeSec = ageSec(lastResultAt, now);
  const status = lastResultAgeSec !== null && lastResultAgeSec <= RESULT_FRESH_SEC ? 'ok' : 'degraded';
  return { status, lastResultAgeSec };
}
