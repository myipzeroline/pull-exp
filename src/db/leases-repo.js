/** The lease the scraping worker holds (one per database). */
export const SCRAPER_LEASE = 'scraper';

/** @param {{ query: Function }} db mysql2 pool or connection */
export function createLeasesRepo(db) {
  return {
    /** Take or renew a lease; true when `holder` owns it afterwards. `state` (JSON) replaces what the holder published. */
    async acquire(name, holder, { ttlMs, now = new Date(), state = null }) {
      const expiresAt = new Date(now.getTime() + ttlMs);
      const json = state === null ? null : JSON.stringify(state);
      const [res] = await db.query(
        'UPDATE worker_leases SET holder = ?, expires_at = ?, state = ? WHERE name = ? AND (holder = ? OR expires_at < ?)',
        [holder, expiresAt, json, name, holder, now],
      );
      if (res.affectedRows > 0) return true;
      const [ins] = await db.query(
        'INSERT IGNORE INTO worker_leases (name, holder, expires_at, state) VALUES (?, ?, ?, ?)',
        [name, holder, expiresAt, json],
      );
      return ins.affectedRows > 0;
    },

    /** Give the lease up (only its holder can). */
    async release(name, holder) {
      await db.query('DELETE FROM worker_leases WHERE name = ? AND holder = ?', [name, holder]);
    },

    async get(name) {
      const [rows] = await db.query(
        'SELECT holder, expires_at AS expiresAt, state, updated_at AS updatedAt FROM worker_leases WHERE name = ?',
        [name],
      );
      if (!rows[0]) return null;
      let state = null;
      try {
        state = rows[0].state ? JSON.parse(rows[0].state) : null;
      } catch {
        state = null;
      }
      return { ...rows[0], state };
    },
  };
}

/**
 * What the last scraping worker published, for a restart or a backfill to keep honoring:
 * - pause: the source asked us to stop until then (null if not);
 * - recovery: still easing back in after a push-back (published, or derived from a pause or a block streak).
 */
export async function publishedState(leases, { now = Date.now() } = {}) {
  const state = (await leases.get(SCRAPER_LEASE).catch(() => null))?.state ?? null;
  const source = state?.source ?? null;
  const until = Date.parse(source?.coolingDownUntil ?? '');
  const pause = Number.isFinite(until)
    ? { coolingDownUntil: until, reason: source.reason ?? null, status: source.status ?? null, streak: source.streak ?? 0 }
    : null;
  let recovery = state?.recovery ?? null;
  if (!recovery && (pause || (source?.streak ?? 0) > 0)) {
    const since = pause ? until : now;
    recovery = { since: new Date(since).toISOString(), okPolls: 0, slowUntil: new Date(since + 24 * 3_600_000).toISOString() };
  }
  return { pause, recovery };
}

/** The pause the last scraping worker published, or null. */
export async function publishedPause(leases) {
  return (await publishedState(leases)).pause;
}
