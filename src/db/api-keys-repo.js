import { createHash, randomBytes } from 'node:crypto';

const COLUMNS = `id, name, key_prefix AS prefix, allowed_origins AS allowedOrigins, rate_limit_per_min AS rateLimitPerMin,
  is_active AS isActive, request_count AS requestCount, last_used_at AS lastUsedAt, created_at AS createdAt`;

/** Keys are stored only as sha256 hex; the plain key is shown once, at creation. */
export const hashKey = (key) => createHash('sha256').update(key).digest('hex');

const toRow = (r) => ({
  ...r,
  allowedOrigins: r.allowedOrigins ? r.allowedOrigins.split('\n').filter(Boolean) : [],
  isActive: Boolean(r.isActive),
  requestCount: Number(r.requestCount),
});

function normalizeOrigin(value) {
  try {
    const url = new URL(String(value).trim());
    if (!/^https?:$/.test(url.protocol)) throw new Error('protocol');
    return url.origin;
  } catch {
    throw new Error(`Invalid origin "${value}" (expected e.g. https://example.com)`);
  }
}

/** @param {{ query: Function }} db mysql2 pool or connection */
export function createApiKeysRepo(db) {
  return {
    async create({ name, allowedOrigins = [], rateLimitPerMin = null }) {
      const origins = [...new Set(allowedOrigins.map(normalizeOrigin))];
      const key = `lt_${randomBytes(24).toString('base64url')}`;
      const prefix = key.slice(0, 10);
      const [res] = await db.query(
        'INSERT INTO api_keys (name, key_prefix, key_hash, allowed_origins, rate_limit_per_min) VALUES (?, ?, ?, ?, ?)',
        [name, prefix, hashKey(key), origins.length ? origins.join('\n') : null, rateLimitPerMin],
      );
      return { id: res.insertId, key, prefix };
    },

    async findActiveByKey(key) {
      if (typeof key !== 'string' || !key.startsWith('lt_') || key.length > 128) return null;
      const [rows] = await db.query(`SELECT ${COLUMNS} FROM api_keys WHERE key_hash = ? AND is_active = 1`, [hashKey(key)]);
      return rows[0] ? toRow(rows[0]) : null;
    },

    async list() {
      const [rows] = await db.query(`SELECT ${COLUMNS} FROM api_keys ORDER BY id`);
      return rows.map(toRow);
    },

    async get(id) {
      const [rows] = await db.query(`SELECT ${COLUMNS} FROM api_keys WHERE id = ?`, [id]);
      return rows[0] ? toRow(rows[0]) : null;
    },

    /** Change a key's name, allowed origins (empty = any) or per-minute limit (null = server default). */
    async update(id, { name, allowedOrigins, rateLimitPerMin } = {}) {
      const sets = [];
      const params = [];
      if (name !== undefined) {
        sets.push('name = ?');
        params.push(String(name).trim());
      }
      if (allowedOrigins !== undefined) {
        const origins = [...new Set(allowedOrigins.map(normalizeOrigin))];
        sets.push('allowed_origins = ?');
        params.push(origins.length ? origins.join('\n') : null);
      }
      if (rateLimitPerMin !== undefined) {
        sets.push('rate_limit_per_min = ?');
        params.push(rateLimitPerMin);
      }
      if (!sets.length) return 0;
      const [res] = await db.query(`UPDATE api_keys SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
      return res.affectedRows;
    },

    /** Revoke by numeric id or by displayed prefix. Returns how many keys were revoked. */
    async revoke(idOrPrefix) {
      const value = String(idOrPrefix).trim();
      const byId = /^\d+$/.test(value);
      const [res] = await db.query(
        `UPDATE api_keys SET is_active = 0, revoked_at = CURRENT_TIMESTAMP(3)
         WHERE is_active = 1 AND ${byId ? 'id = ?' : 'key_prefix = ?'}`,
        [byId ? Number(value) : value],
      );
      return res.affectedRows;
    },

    /** Add batched usage counters: [{ id, count, lastUsedAt }]. */
    async addUsage(entries) {
      for (const { id, count, lastUsedAt } of entries) {
        await db.query(
          `UPDATE api_keys SET request_count = request_count + ?,
             last_used_at = GREATEST(COALESCE(last_used_at, ?), ?) WHERE id = ?`,
          [count, lastUsedAt, lastUsedAt, id],
        );
      }
    },
  };
}
