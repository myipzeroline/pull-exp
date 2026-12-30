const DRAW_COLUMNS = `d.lottery_slug AS slug, d.draw_date AS drawDate, d.draw_time AS drawTime,
  d.top_number AS topNumber, d.bottom_number AS bottomNumber, d.updated_at AS updatedAt`;
const RESULT_COLUMNS = `${DRAW_COLUMNS}, l.name_th AS nameTh, l.type, l.flag, l.sort_order AS sortOrder`;

/** @param {{ query: Function }} db mysql2 pool or connection */
export function createDrawsRepo(db) {
  return {
    /**
     * Store draws idempotently. Only new or changed rows are written; the counts say which.
     * Unknown slugs get a stub lottery first so the foreign key holds (list sync fills in the rest).
     */
    async upsertMany(draws) {
      if (!draws.length) return { inserted: 0, updated: 0, unchanged: 0 };

      const stubs = [...new Map(draws.map((d) => [d.slug, d])).values()];
      await db.query(
        `INSERT INTO lotteries (slug, name_th, type, flag, draw_time) VALUES ?
         ON DUPLICATE KEY UPDATE slug = slug`,
        [stubs.map((d) => [d.slug, d.nameTh, d.type, d.flag, d.drawTime])],
      );

      const [existing] = await db.query(
        `SELECT lottery_slug AS slug, draw_date AS drawDate, draw_time AS drawTime,
                top_number AS topNumber, bottom_number AS bottomNumber
         FROM draws WHERE lottery_slug IN (?) AND draw_date IN (?)`,
        [stubs.map((d) => d.slug), [...new Set(draws.map((d) => d.drawDate))]],
      );
      const byKey = new Map(existing.map((r) => [`${r.slug}|${r.drawDate}`, r]));

      let inserted = 0;
      let updated = 0;
      let unchanged = 0;
      const toWrite = [];
      for (const d of draws) {
        const prev = byKey.get(`${d.slug}|${d.drawDate}`);
        if (!prev) {
          inserted += 1;
          toWrite.push(d);
        } else if (
          prev.topNumber !== d.topNumber ||
          prev.bottomNumber !== d.bottomNumber ||
          (prev.drawTime ?? null) !== (d.drawTime ?? null)
        ) {
          updated += 1;
          toWrite.push(d);
        } else {
          unchanged += 1;
        }
      }

      if (toWrite.length) {
        await db.query(
          `INSERT INTO draws (lottery_slug, draw_date, draw_time, top_number, bottom_number, source_id, source_updated_at)
           VALUES ?
           ON DUPLICATE KEY UPDATE draw_time = VALUES(draw_time), top_number = VALUES(top_number),
             bottom_number = VALUES(bottom_number), source_id = VALUES(source_id),
             source_updated_at = VALUES(source_updated_at)`,
          [toWrite.map((d) => [d.slug, d.drawDate, d.drawTime, d.topNumber, d.bottomNumber, d.sourceId, d.sourceUpdatedAt])],
        );
      }
      return { inserted, updated, unchanged };
    },

    /** The most recent draw of every lottery (one row each), in source display order. */
    async latestPerLottery({ type } = {}) {
      const [rows] = await db.query(
        `SELECT ${RESULT_COLUMNS}
         FROM (SELECT lottery_slug, MAX(draw_date) AS max_date FROM draws GROUP BY lottery_slug) m
         JOIN draws d ON d.lottery_slug = m.lottery_slug AND d.draw_date = m.max_date
         JOIN lotteries l ON l.slug = d.lottery_slug
         ${type ? 'WHERE l.type = ?' : ''}
         ORDER BY l.sort_order, l.slug`,
        type ? [type] : [],
      );
      return rows;
    },

    async byDate(date, { type } = {}) {
      const [rows] = await db.query(
        `SELECT ${RESULT_COLUMNS}
         FROM draws d JOIN lotteries l ON l.slug = d.lottery_slug
         WHERE d.draw_date = ? ${type ? 'AND l.type = ?' : ''}
         ORDER BY l.sort_order, l.slug`,
        type ? [date, type] : [date],
      );
      return rows;
    },

    async latestFor(slug) {
      const [rows] = await db.query(
        `SELECT ${DRAW_COLUMNS} FROM draws d WHERE d.lottery_slug = ? ORDER BY d.draw_date DESC LIMIT 1`,
        [slug],
      );
      return rows[0] ?? null;
    },

    /** Newest-first page of one lottery's draws, optionally limited to [from, to]. */
    async history(slug, { page = 1, limit = 30, from, to } = {}) {
      const where = ['d.lottery_slug = ?'];
      const params = [slug];
      if (from) {
        where.push('d.draw_date >= ?');
        params.push(from);
      }
      if (to) {
        where.push('d.draw_date <= ?');
        params.push(to);
      }
      const clause = where.join(' AND ');
      const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM draws d WHERE ${clause}`, params);
      const [items] = await db.query(
        `SELECT ${DRAW_COLUMNS} FROM draws d WHERE ${clause} ORDER BY d.draw_date DESC LIMIT ? OFFSET ?`,
        [...params, limit, (page - 1) * limit],
      );
      return { items, total: Number(total) };
    },

    async count() {
      const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM draws');
      return Number(n);
    },
  };
}
