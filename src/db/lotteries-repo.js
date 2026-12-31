const COLUMNS = `slug, source_id AS sourceId, code, name_th AS nameTh, type, flag, draw_time AS drawTime,
  source_url AS sourceUrl, is_active AS isActive, sort_order AS sortOrder`;

const toRow = (r) => ({ ...r, isActive: Boolean(r.isActive) });

/** @param {{ query: Function }} db mysql2 pool or connection */
export function createLotteriesRepo(db) {
  return {
    /** Insert or update lotteries by slug. With deactivateMissing, lotteries not in `list` become inactive. */
    async upsertMany(list, { deactivateMissing = false } = {}) {
      if (!list.length) return { upserted: 0, deactivated: 0 };
      const rows = list.map((l) => [
        l.slug, l.sourceId, l.code, l.nameTh, l.type, l.flag, l.drawTime, l.sourceUrl, l.isActive ? 1 : 0, l.sortOrder ?? 0,
      ]);
      await db.query(
        `INSERT INTO lotteries (slug, source_id, code, name_th, type, flag, draw_time, source_url, is_active, sort_order)
         VALUES ?
         ON DUPLICATE KEY UPDATE source_id = VALUES(source_id), code = VALUES(code), name_th = VALUES(name_th),
           type = VALUES(type), flag = VALUES(flag), draw_time = VALUES(draw_time), source_url = VALUES(source_url),
           is_active = VALUES(is_active), sort_order = VALUES(sort_order)`,
        [rows],
      );
      let deactivated = 0;
      if (deactivateMissing) {
        const [res] = await db.query('UPDATE lotteries SET is_active = 0 WHERE is_active = 1 AND slug NOT IN (?)', [
          list.map((l) => l.slug),
        ]);
        deactivated = res.affectedRows;
      }
      return { upserted: list.length, deactivated };
    },

    async list({ type, activeOnly = false } = {}) {
      const where = [];
      const params = [];
      if (type) {
        where.push('type = ?');
        params.push(type);
      }
      if (activeOnly) where.push('is_active = 1');
      const [rows] = await db.query(
        `SELECT ${COLUMNS} FROM lotteries ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY sort_order, slug`,
        params,
      );
      return rows.map(toRow);
    },

    async get(slug) {
      const [rows] = await db.query(`SELECT ${COLUMNS} FROM lotteries WHERE slug = ?`, [slug]);
      return rows[0] ? toRow(rows[0]) : null;
    },

    /** Active lottery counts per type, in source display order. */
    async countByType() {
      const [rows] = await db.query(
        'SELECT type, COUNT(*) AS count FROM lotteries WHERE is_active = 1 GROUP BY type ORDER BY MIN(sort_order), type',
      );
      return rows.map((r) => ({ type: r.type, count: Number(r.count) }));
    },

    /** Every lottery with its newest draw date and number of stored draws (console list). */
    async listWithStats() {
      const [rows] = await db.query(
        `SELECT l.slug, l.source_id AS sourceId, l.code, l.name_th AS nameTh, l.type, l.flag, l.draw_time AS drawTime,
                l.source_url AS sourceUrl, l.is_active AS isActive, l.sort_order AS sortOrder,
                MAX(d.draw_date) AS lastDrawDate, COUNT(d.id) AS draws
         FROM lotteries l LEFT JOIN draws d ON d.lottery_slug = l.slug
         GROUP BY l.slug ORDER BY l.sort_order, l.slug`,
      );
      return rows.map((r) => ({ ...toRow(r), draws: Number(r.draws) }));
    },

    /**
     * Open the lotteries with a result since `since` (YYYY-MM-DD), close those without one. Returns the names changed.
     * @returns {Promise<{ opened: string[], closed: string[] }>}
     */
    async syncActive({ since }) {
      const [rows] = await db.query(
        `SELECT l.slug, l.name_th AS nameTh, l.is_active AS isActive,
                EXISTS (SELECT 1 FROM draws d WHERE d.lottery_slug = l.slug AND d.draw_date >= ?) AS drew
         FROM lotteries l`,
        [since],
      );
      const open = rows.filter((r) => !Number(r.isActive) && Number(r.drew));
      const close = rows.filter((r) => Number(r.isActive) && !Number(r.drew));
      if (open.length) await db.query('UPDATE lotteries SET is_active = 1 WHERE slug IN (?)', [open.map((r) => r.slug)]);
      if (close.length) await db.query('UPDATE lotteries SET is_active = 0 WHERE slug IN (?)', [close.map((r) => r.slug)]);
      return { opened: open.map((r) => r.nameTh), closed: close.map((r) => r.nameTh) };
    },

    async counts() {
      const [[r]] = await db.query(
        'SELECT COUNT(*) AS total, COALESCE(SUM(is_active), 0) AS active FROM lotteries',
      );
      return { total: Number(r.total), active: Number(r.active) };
    },
  };
}
