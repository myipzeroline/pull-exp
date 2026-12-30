/** Change log of everything done through the console (who, what, when, from where). */
export function createAuditRepo(db) {
  return {
    /** `actor` is `{ id, email }` (a console user) or null (system / unknown). */
    async record({ actor = null, action, target = null, details = null, ip = null, at = null }) {
      await db.query(
        'INSERT INTO audit_log (at, actor_id, actor_label, action, target, details, ip) VALUES (COALESCE(?, CURRENT_TIMESTAMP(3)), ?, ?, ?, ?, ?, ?)',
        [at, actor?.id ?? null, actor?.email ?? actor?.label ?? null, action, target ? String(target).slice(0, 255) : null,
          details ? JSON.stringify(details) : null, ip],
      );
    },

    async list({ page = 1, limit = 50 } = {}) {
      const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM audit_log');
      const [rows] = await db.query(
        `SELECT id, at, actor_id AS actorId, actor_label AS actorLabel, action, target, details, ip
         FROM audit_log ORDER BY id DESC LIMIT ? OFFSET ?`,
        [limit, (page - 1) * limit],
      );
      return { items: rows.map((r) => ({ ...r, details: parse(r.details) })), total: Number(total) };
    },
  };
}

function parse(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
