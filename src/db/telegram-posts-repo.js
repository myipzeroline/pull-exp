const COLUMNS = `channel, message_id AS messageId, posted_at AS postedAt, status, reason, title, lottery_slug AS lotterySlug,
  draw_date AS drawDate, top_number AS topNumber, bottom_number AS bottomNumber, stored_top AS storedTop, stored_bottom AS storedBottom`;
const STATUSES = ['inserted', 'upgraded', 'corrected', 'confirmed', 'read', 'mismatch', 'pending', 'skipped'];

/** Telegram result posts and what was done with each (one row per channel message). */
export function createTelegramPostsRepo(db) {
  return {
    /** Insert or update the outcome for one post. */
    async record(p) {
      const v = [p.channel, p.messageId, p.postedAt, p.status, p.reason ?? null, p.title ?? null, p.lotterySlug ?? null, p.drawDate ?? null,
        p.topNumber ?? null, p.bottomNumber ?? null, p.storedTop ?? null, p.storedBottom ?? null, p.ocrText ?? null];
      await db.query(
        `INSERT INTO telegram_posts (channel, message_id, posted_at, status, reason, title, lottery_slug, draw_date, top_number, bottom_number, stored_top, stored_bottom, ocr_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE posted_at = VALUES(posted_at), status = VALUES(status), reason = VALUES(reason), title = VALUES(title),
           lottery_slug = VALUES(lottery_slug), draw_date = VALUES(draw_date), top_number = VALUES(top_number), bottom_number = VALUES(bottom_number),
           stored_top = VALUES(stored_top), stored_bottom = VALUES(stored_bottom), ocr_text = VALUES(ocr_text)`,
        v,
      );
    },

    async get(channel, messageId) {
      const [rows] = await db.query(`SELECT ${COLUMNS} FROM telegram_posts WHERE channel = ? AND message_id = ?`, [channel, messageId]);
      return rows[0] ? { ...rows[0], messageId: Number(rows[0].messageId) } : null;
    },

    /** The team stored this post's result by hand (they picked the lottery). */
    async assign({ channel, messageId, slug, drawDate, top, bottom, reason }) {
      await db.query(
        `UPDATE telegram_posts SET status = 'inserted', lottery_slug = ?, draw_date = ?, top_number = ?, bottom_number = ?, reason = ?,
           stored_top = NULL, stored_bottom = NULL WHERE channel = ? AND message_id = ?`,
        [slug, drawDate, top, bottom, reason, channel, messageId],
      );
    },

    async has(channel, messageId) {
      const [rows] = await db.query('SELECT 1 FROM telegram_posts WHERE channel = ? AND message_id = ?', [channel, messageId]);
      return rows.length > 0;
    },

    /** Ids of posts since `since` whose outcome is one of `statuses` (e.g. only read or skipped), oldest first. */
    async unstored({ channel, since, statuses, limit = 200 }) {
      const [rows] = await db.query(
        `SELECT message_id AS id FROM telegram_posts WHERE channel = ? AND posted_at >= ? AND status IN (?) ORDER BY message_id LIMIT ?`,
        [channel, since, statuses, limit],
      );
      return rows.map((r) => Number(r.id));
    },

    /** The post whose reading a draw's result came from (stored, completed or corrected by it), or null. */
    async storedBy({ slug, drawDate }) {
      const [rows] = await db.query(
        `SELECT channel, message_id AS messageId FROM telegram_posts
         WHERE lottery_slug = ? AND draw_date = ? AND status IN ('inserted', 'upgraded', 'corrected') ORDER BY updated_at DESC LIMIT 1`,
        [slug, drawDate],
      );
      return rows[0] ? { channel: rows[0].channel, messageId: Number(rows[0].messageId) } : null;
    },

    /** Posts since `since` stored or confirmed with a 3-digit reading: [{ id, slug }] (the caller knows which keep more). */
    async shortReadings({ channel, since, limit = 200 }) {
      const [rows] = await db.query(
        `SELECT message_id AS id, lottery_slug AS slug FROM telegram_posts
         WHERE channel = ? AND posted_at >= ? AND status IN ('confirmed', 'inserted') AND CHAR_LENGTH(top_number) = 3
         ORDER BY message_id LIMIT ?`,
        [channel, since, limit],
      );
      return rows.map((r) => ({ id: Number(r.id), slug: r.slug }));
    },

    async lastMessageId(channel) {
      const [[r]] = await db.query('SELECT MAX(message_id) AS id FROM telegram_posts WHERE channel = ?', [channel]);
      return r.id === null ? null : Number(r.id);
    },

    /** Newest posts first, with the matched lottery's name. */
    async recent({ channel, limit = 20 }) {
      const [rows] = await db.query(
        `SELECT ${COLUMNS.replace(/(^|, |\n\s*)(?=[a-z_]+( AS |,|$))/g, '$1t.')}, l.name_th AS name, t.ocr_text AS ocrText
         FROM telegram_posts t LEFT JOIN lotteries l ON l.slug = t.lottery_slug
         WHERE t.channel = ? ORDER BY t.message_id DESC LIMIT ?`,
        [channel, limit],
      );
      return rows.map((r) => ({ ...r, messageId: Number(r.messageId) }));
    },

    /** Readings that still differ from what we store (fixed ones drop out), newest first, with the lottery's name. */
    async openMismatches({ channel, since, limit = 20 }) {
      const [rows] = await db.query(
        `SELECT t.message_id AS messageId, t.posted_at AS postedAt, t.lottery_slug AS lotterySlug, t.draw_date AS drawDate,
                t.top_number AS topNumber, t.bottom_number AS bottomNumber, d.top_number AS storedTop, d.bottom_number AS storedBottom,
                l.name_th AS name, l.flag
         FROM telegram_posts t
         JOIN draws d ON d.lottery_slug = t.lottery_slug AND d.draw_date = t.draw_date
         JOIN lotteries l ON l.slug = t.lottery_slug
         WHERE t.channel = ? AND t.status = 'mismatch' AND t.posted_at >= ?
           AND (d.top_number <> t.top_number OR d.bottom_number <> t.bottom_number)
         ORDER BY t.message_id DESC LIMIT ?`,
        [channel, since, limit],
      );
      return rows.map((r) => ({ ...r, messageId: Number(r.messageId) }));
    },

    /** Counts per status since a time, plus the newest post time. */
    async summary({ channel, since }) {
      const [rows] = await db.query(
        'SELECT status, COUNT(*) AS n FROM telegram_posts WHERE channel = ? AND posted_at >= ? GROUP BY status',
        [channel, since],
      );
      const [[last]] = await db.query('SELECT MAX(posted_at) AS at FROM telegram_posts WHERE channel = ?', [channel]);
      const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
      for (const r of rows) out[r.status] = Number(r.n);
      return { ...out, total: rows.reduce((sum, r) => sum + Number(r.n), 0), lastPostAt: last.at ?? null };
    },
  };
}
