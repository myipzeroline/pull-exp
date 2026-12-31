const DRAW_COLUMNS = `d.lottery_slug AS slug, d.draw_date AS drawDate, d.draw_time AS drawTime,
  d.top_number AS topNumber, d.bottom_number AS bottomNumber, d.revision, d.corrected_at AS correctedAt,
  d.locked, d.locked_at AS lockedAt, d.locked_by AS lockedBy, d.locked_reason AS lockedReason,
  d.source_top AS sourceTop, d.source_bottom AS sourceBottom, d.origin, d.updated_at AS updatedAt`;
const RESULT_COLUMNS = `${DRAW_COLUMNS}, l.name_th AS nameTh, l.type, l.flag, l.sort_order AS sortOrder`;

const toRow = (r) => (r ? { ...r, revision: Number(r.revision ?? 1), locked: Boolean(r.locked) } : null);
const nums = (top, bottom) => ({ top, bottom });
const ms = (v) => (v ? new Date(v).getTime() : null);

/** @param {{ query: Function }} db mysql2 pool or connection */
export function createDrawsRepo(db) {
  const where = 'WHERE lottery_slug = ? AND draw_date = ?';

  /** Run fn(q) in one transaction (a pool lends a connection; an existing connection is used as is). */
  const withTx = async (fn) => {
    if (typeof db.getConnection !== 'function') return fn(db);
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  };

  const addRevision = ({ slug, drawDate, from, to, origin, actor = null, reason = null, at }, q = db) => q.query(
    `INSERT INTO draw_revisions (lottery_slug, draw_date, old_top, old_bottom, new_top, new_bottom, origin, actor_label, reason, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [slug, drawDate, from.top, from.bottom, to.top, to.bottom, origin, actor?.email ?? null, reason, at],
  );

  return {
    /**
     * Store draws from the source idempotently.
     * - new → inserted;
     * - numbers changed (unlocked) → corrected: revision +1, corrected_at, a draw_revisions row;
     * - locked by an admin → numbers never change; a differing source value is kept as a conflict;
     * - draw time only → updated (no revision);
     * - a copy older than what we already applied (its source timestamp is earlier, e.g. a history page still in the
     *   source's 1 h cache after /result showed the fix) is stale and ignored, so values never flap back and forth.
     * Unknown slugs get a stub lottery first so the foreign key holds.
     */
    async upsertMany(draws, { now = new Date() } = {}) {
      const stats = { inserted: 0, updated: 0, unchanged: 0, conflicts: 0, corrections: [], newConflicts: [] };
      if (!draws.length) return stats;

      const stubs = [...new Map(draws.map((d) => [d.slug, d])).values()];
      await db.query(
        `INSERT INTO lotteries (slug, name_th, type, flag, draw_time) VALUES ?
         ON DUPLICATE KEY UPDATE slug = slug`,
        [stubs.map((d) => [d.slug, d.nameTh, d.type, d.flag, d.drawTime])],
      );

      const [existing] = await db.query(
        `SELECT lottery_slug AS slug, draw_date AS drawDate, draw_time AS drawTime, top_number AS topNumber,
                bottom_number AS bottomNumber, locked, source_top AS sourceTop, source_bottom AS sourceBottom,
                source_updated_at AS sourceUpdatedAt
         FROM draws WHERE lottery_slug IN (?) AND draw_date IN (?)`,
        [stubs.map((d) => d.slug), [...new Set(draws.map((d) => d.drawDate))]],
      );
      const byKey = new Map(existing.map((r) => [`${r.slug}|${r.drawDate}`, r]));

      const inserts = [];
      for (const d of draws) {
        const prev = byKey.get(`${d.slug}|${d.drawDate}`);
        if (!prev) {
          stats.inserted += 1;
          inserts.push(d);
          continue;
        }
        const same = prev.topNumber === d.topNumber && prev.bottomNumber === d.bottomNumber;
        const seenAt = ms(prev.sourceUpdatedAt);
        const copyAt = ms(d.sourceUpdatedAt);
        if (seenAt !== null && copyAt !== null && copyAt < seenAt) {
          stats.unchanged += 1; // stale copy of a record we already have newer
          continue;
        }
        const newer = copyAt !== null && (seenAt === null || copyAt > seenAt);
        if (prev.locked) {
          if (same) {
            if (prev.sourceTop !== null || prev.sourceBottom !== null || newer) {
              await db.query(`UPDATE draws SET source_top = NULL, source_bottom = NULL, source_updated_at = COALESCE(?, source_updated_at) ${where}`,
                [d.sourceUpdatedAt, d.slug, d.drawDate]);
            }
            stats.unchanged += 1;
          } else {
            stats.conflicts += 1;
            const differs = prev.sourceTop !== d.topNumber || prev.sourceBottom !== d.bottomNumber;
            if (differs || newer) {
              await db.query(`UPDATE draws SET source_top = ?, source_bottom = ?, source_updated_at = COALESCE(?, source_updated_at) ${where}`,
                [d.topNumber, d.bottomNumber, d.sourceUpdatedAt, d.slug, d.drawDate]);
            }
            if (differs) {
              stats.newConflicts.push({
                slug: d.slug, drawDate: d.drawDate, locked: nums(prev.topNumber, prev.bottomNumber), source: nums(d.topNumber, d.bottomNumber),
              });
            }
          }
          continue;
        }
        if (!same) {
          const [res] = await db.query(
            `UPDATE draws SET top_number = ?, bottom_number = ?, draw_time = ?, source_id = ?, source_updated_at = COALESCE(?, source_updated_at),
               revision = revision + 1, corrected_at = ?, origin = 'source' ${where} AND locked = 0`,
            [d.topNumber, d.bottomNumber, d.drawTime, d.sourceId, d.sourceUpdatedAt, now, d.slug, d.drawDate],
          );
          if (res.affectedRows !== 1) {
            stats.unchanged += 1; // an admin locked it a moment ago: their value stands
            continue;
          }
          const from = nums(prev.topNumber, prev.bottomNumber);
          const to = nums(d.topNumber, d.bottomNumber);
          await addRevision({ slug: d.slug, drawDate: d.drawDate, from, to, origin: 'source', at: now });
          stats.updated += 1;
          stats.corrections.push({ slug: d.slug, drawDate: d.drawDate, from, to });
        } else if ((prev.drawTime ?? null) !== (d.drawTime ?? null)) {
          await db.query(`UPDATE draws SET draw_time = ?, source_updated_at = COALESCE(?, source_updated_at), origin = 'source' ${where}`, [d.drawTime, d.sourceUpdatedAt, d.slug, d.drawDate]);
          stats.updated += 1;
        } else {
          // same numbers; remember a newer source timestamp so an older cached copy is recognized as stale later
          // (a Telegram fill-in the main source now confirms becomes "source")
          if (newer) await db.query(`UPDATE draws SET source_updated_at = ?, origin = 'source' ${where}`, [d.sourceUpdatedAt, d.slug, d.drawDate]);
          stats.unchanged += 1;
        }
      }

      if (inserts.length) {
        await db.query(
          `INSERT INTO draws (lottery_slug, draw_date, draw_time, top_number, bottom_number, source_id, source_updated_at)
           VALUES ? ON DUPLICATE KEY UPDATE lottery_slug = lottery_slug`,
          [inserts.map((d) => [d.slug, d.drawDate, d.drawTime, d.topNumber, d.bottomNumber, d.sourceId, d.sourceUpdatedAt])],
        );
      }
      return stats;
    },

    async get(slug, drawDate) {
      const [rows] = await db.query(`SELECT ${DRAW_COLUMNS} FROM draws d WHERE d.lottery_slug = ? AND d.draw_date = ?`, [slug, drawDate]);
      return toRow(rows[0]);
    },

    /**
     * An admin sets a draw's numbers (creating the draw when the source never published it) and, by default, locks it.
     * The source's current value is remembered as a conflict when it differs. Returns { from, to, changed }.
     */
    async override(slug, drawDate, { top, bottom, reason, lock = true, actor = null, now = new Date() }) {
      return withTx(async (q) => {
        const [rows] = await q.query(
          `SELECT top_number AS topNumber, bottom_number AS bottomNumber, source_top AS sourceTop, source_bottom AS sourceBottom
           FROM draws ${where} FOR UPDATE`,
          [slug, drawDate],
        );
        const prev = rows[0];
        const lockCols = [lock ? 1 : 0, lock ? now : null, lock ? actor?.email ?? null : null, lock ? reason : null];
        if (!prev) {
          await q.query(
            `INSERT INTO draws (lottery_slug, draw_date, draw_time, top_number, bottom_number, locked, locked_at, locked_by, locked_reason, origin)
             VALUES (?, ?, (SELECT draw_time FROM lotteries WHERE slug = ?), ?, ?, ?, ?, ?, ?, 'manual')`,
            [slug, drawDate, slug, top, bottom, ...lockCols],
          );
          return { from: null, to: nums(top, bottom), changed: true };
        }
        const from = nums(prev.topNumber, prev.bottomNumber);
        const changed = from.top !== top || from.bottom !== bottom;
        // what the source says now: its pending conflict value, else the numbers it last agreed on
        const source = nums(prev.sourceTop ?? prev.topNumber, prev.sourceBottom ?? prev.bottomNumber);
        const disagrees = lock && (source.top !== top || source.bottom !== bottom);
        await q.query(
          `UPDATE draws SET top_number = ?, bottom_number = ?, revision = revision + ?, corrected_at = IF(?, ?, corrected_at),
             locked = ?, locked_at = ?, locked_by = ?, locked_reason = ?, source_top = ?, source_bottom = ? ${where}`,
          [top, bottom, changed ? 1 : 0, changed, now, ...lockCols, disagrees ? source.top : null, disagrees ? source.bottom : null, slug, drawDate],
        );
        if (changed) await addRevision({ slug, drawDate, from, to: nums(top, bottom), origin: 'manual', actor, reason, at: now }, q);
        return { from, to: nums(top, bottom), changed };
      });
    },

    /** Correction history, newest first; optionally for one lottery or one draw, or only changes from `since` on. */
    async revisions({ slug, date, since, page = 1, limit = 50 } = {}) {
      const conds = [];
      const params = [];
      if (since) {
        conds.push('r.at >= ?');
        params.push(since);
      }
      if (slug) {
        conds.push('r.lottery_slug = ?');
        params.push(slug);
      }
      if (date) {
        conds.push('r.draw_date = ?');
        params.push(date);
      }
      const clause = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM draw_revisions r ${clause}`, params);
      const [items] = await db.query(
        `SELECT r.id, r.lottery_slug AS slug, r.draw_date AS drawDate, r.old_top AS oldTop, r.old_bottom AS oldBottom,
                r.new_top AS newTop, r.new_bottom AS newBottom, r.origin, r.actor_label AS actorLabel, r.reason, r.at,
                l.name_th AS nameTh, l.type, l.flag
         FROM draw_revisions r JOIN lotteries l ON l.slug = r.lottery_slug
         ${clause} ORDER BY r.id DESC LIMIT ? OFFSET ?`,
        [...params, limit, (page - 1) * limit],
      );
      return { items, total: Number(total) };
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
      return rows.map(toRow);
    },

    async byDate(date, { type } = {}) {
      const [rows] = await db.query(
        `SELECT ${RESULT_COLUMNS}
         FROM draws d JOIN lotteries l ON l.slug = d.lottery_slug
         WHERE d.draw_date = ? ${type ? 'AND l.type = ?' : ''}
         ORDER BY l.sort_order, l.slug`,
        type ? [date, type] : [date],
      );
      return rows.map(toRow);
    },

    /**
     * A draw read from another channel: inserted only when we have none (never overwrites), with no source timestamp
     * so the main source can still correct it. Returns 'inserted' or 'exists'.
     */
    async fillIn(d) {
      const [res] = await db.query(
        `INSERT IGNORE INTO draws (lottery_slug, draw_date, draw_time, top_number, bottom_number, source_id, source_updated_at, origin)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, 'telegram')`,
        [d.slug, d.drawDate, d.drawTime ?? null, d.topNumber, d.bottomNumber],
      );
      return res.affectedRows > 0 ? 'inserted' : 'exists';
    },

    /** Usual number lengths per lottery (most common over its last 30 draws): Map slug → { topLen, bottomLen }. */
    async shapes() {
      const [rows] = await db.query(
        `SELECT slug, topLen, bottomLen, COUNT(*) AS n FROM (
           SELECT lottery_slug AS slug, CHAR_LENGTH(top_number) AS topLen, CHAR_LENGTH(bottom_number) AS bottomLen,
                  ROW_NUMBER() OVER (PARTITION BY lottery_slug ORDER BY draw_date DESC) AS rn
           FROM draws) t
         WHERE rn <= 30 GROUP BY slug, topLen, bottomLen`,
      );
      const best = new Map();
      for (const r of rows) {
        const prev = best.get(r.slug);
        if (!prev || Number(r.n) > prev.n) best.set(r.slug, { n: Number(r.n), topLen: Number(r.topLen), bottomLen: Number(r.bottomLen) });
      }
      return new Map([...best].map(([slug, { topLen, bottomLen }]) => [slug, { topLen, bottomLen }]));
    },

    /** When the newest result of a recent draw (draw_date ≥ since) was stored, from any source, or null. */
    async latestResultAt({ since }) {
      const [[r]] = await db.query('SELECT MAX(created_at) AS at FROM draws WHERE draw_date >= ?', [since]);
      return r.at ?? null;
    },

    /** When the source published each lottery's last 30 draws (for learning how draw dates are labelled). */
    async publishTimes() {
      const [rows] = await db.query(
        `SELECT slug, drawDate, publishedAt FROM (
           SELECT lottery_slug AS slug, draw_date AS drawDate, source_updated_at AS publishedAt,
                  ROW_NUMBER() OVER (PARTITION BY lottery_slug ORDER BY draw_date DESC) AS rn
           FROM draws WHERE source_updated_at IS NOT NULL) t
         WHERE rn <= 30 ORDER BY slug, drawDate DESC`,
      );
      return rows;
    },

    /**
     * A 3-digit result read from Telegram whose full number arrived with the same 3 ตัวบน and 2 ตัวล่าง: store the full
     * number (revision + 1, kept in the change history). Results the team set, or from elsewhere, are never touched.
     * @returns {Promise<'completed'|'unchanged'>}
     */
    async complete({ slug, drawDate, topNumber, bottomNumber, now = new Date() }) {
      return withTx(async (q) => {
        const [rows] = await q.query(
          `SELECT top_number AS topNumber, bottom_number AS bottomNumber, origin, locked FROM draws ${where} FOR UPDATE`,
          [slug, drawDate],
        );
        const cur = rows[0];
        if (!cur || cur.origin !== 'telegram' || cur.locked || cur.topNumber.length !== 3 || topNumber.length <= 3
          || !topNumber.endsWith(cur.topNumber) || cur.bottomNumber !== bottomNumber) return 'unchanged';
        await q.query(`UPDATE draws SET top_number = ?, revision = revision + 1, corrected_at = ? ${where}`, [topNumber, now, slug, drawDate]);
        await addRevision({
          slug, drawDate, from: nums(cur.topNumber, cur.bottomNumber), to: nums(topNumber, bottomNumber), origin: 'telegram',
          reason: 'เลขเต็มจากโพสต์ Telegram (3 ตัวบนและ 2 ตัวล่างตรงกับที่มี)', at: now,
        }, q);
        return 'completed';
      });
    },

    /**
     * Replace a Telegram result (never one the team set) that still holds `expected`, with a reading shown to be better.
     * @returns {Promise<'corrected'|'unchanged'>}
     */
    async correctFromTelegram({ slug, drawDate, topNumber, bottomNumber, expected, reason = null, now = new Date() }) {
      return withTx(async (q) => {
        const [rows] = await q.query(
          `SELECT top_number AS topNumber, bottom_number AS bottomNumber, origin, locked FROM draws ${where} FOR UPDATE`,
          [slug, drawDate],
        );
        const cur = rows[0];
        if (!cur || cur.origin !== 'telegram' || cur.locked || cur.topNumber !== expected.top || cur.bottomNumber !== expected.bottom) return 'unchanged';
        await q.query(`UPDATE draws SET top_number = ?, bottom_number = ?, revision = revision + 1, corrected_at = ? ${where}`,
          [topNumber, bottomNumber, now, slug, drawDate]);
        await addRevision({
          slug, drawDate, from: nums(cur.topNumber, cur.bottomNumber), to: nums(topNumber, bottomNumber), origin: 'telegram',
          reason: reason ?? 'แก้อัตโนมัติจากโพสต์ Telegram ที่ตรวจสอบได้', at: now,
        }, q);
        return 'corrected';
      });
    },

    /** The last 30 full-number draws of every lottery: [{ slug, top, bottom }] (to learn how its 2 ตัวล่าง relates). */
    async recentFull() {
      const [rows] = await db.query(
        `SELECT slug, top, bottom FROM (
           SELECT lottery_slug AS slug, top_number AS top, bottom_number AS bottom,
                  ROW_NUMBER() OVER (PARTITION BY lottery_slug ORDER BY draw_date DESC) AS rn
           FROM draws WHERE CHAR_LENGTH(top_number) > 3) t
         WHERE rn <= 30`,
      );
      return rows;
    },

    /** Results per lottery and weekday (0 = Sunday) for draw dates in [from, to). */
    async weekdayCounts({ from, to }) {
      const [rows] = await db.query(
        `SELECT lottery_slug AS slug, DAYOFWEEK(draw_date) - 1 AS dow, COUNT(*) AS n FROM draws
         WHERE draw_date >= ? AND draw_date < ? GROUP BY lottery_slug, dow`,
        [from, to],
      );
      return rows.map((r) => ({ slug: r.slug, dow: Number(r.dow), n: Number(r.n) }));
    },

    /** Which draws are stored from `date` on: [{ slug, drawDate }]. */
    async storedSince(date) {
      const [rows] = await db.query('SELECT lottery_slug AS slug, draw_date AS drawDate FROM draws WHERE draw_date >= ?', [date]);
      return rows;
    },

    /** When each lottery's newest draw was first stored (Map slug → Date): "has this draw's result arrived yet". */
    async latestArrivals() {
      const [rows] = await db.query(
        `SELECT d.lottery_slug AS slug, d.created_at AS createdAt
         FROM (SELECT lottery_slug, MAX(draw_date) AS max_date FROM draws GROUP BY lottery_slug) m
         JOIN draws d ON d.lottery_slug = m.lottery_slug AND d.draw_date = m.max_date`,
      );
      return new Map(rows.map((r) => [r.slug, r.createdAt]));
    },

    async latestFor(slug) {
      const [rows] = await db.query(
        `SELECT ${DRAW_COLUMNS} FROM draws d WHERE d.lottery_slug = ? ORDER BY d.draw_date DESC LIMIT 1`,
        [slug],
      );
      return toRow(rows[0]);
    },

    /** Newest-first page of one lottery's draws, optionally limited to [from, to]. */
    async history(slug, { page = 1, limit = 30, from, to } = {}) {
      const conds = ['d.lottery_slug = ?'];
      const params = [slug];
      if (from) {
        conds.push('d.draw_date >= ?');
        params.push(from);
      }
      if (to) {
        conds.push('d.draw_date <= ?');
        params.push(to);
      }
      const clause = conds.join(' AND ');
      const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM draws d WHERE ${clause}`, params);
      const [items] = await db.query(
        `SELECT ${DRAW_COLUMNS} FROM draws d WHERE ${clause} ORDER BY d.draw_date DESC LIMIT ? OFFSET ?`,
        [...params, limit, (page - 1) * limit],
      );
      return { items: items.map(toRow), total: Number(total) };
    },

    async count() {
      const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM draws');
      return Number(n);
    },
  };
}
