/**
 * The lease the worker holds (one per database): only its holder runs the Telegram reader. The row keeps its old
 * name so a process on older code and one on newer code can never both hold a Telegram session during a deploy.
 */
export const WORKER_LEASE = 'scraper';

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

    /** Give the lease up (only its holder can): it expires now, so another worker can take it at once; what it published stays visible. */
    async release(name, holder, { now = new Date() } = {}) {
      await db.query('UPDATE worker_leases SET expires_at = ? WHERE name = ? AND holder = ?', [now, name, holder]);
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
