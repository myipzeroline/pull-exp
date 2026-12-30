const MAX_ERROR_LENGTH = 1000;

/** @param {{ query: Function }} db mysql2 pool or connection */
export function createJobStatusRepo(db) {
  return {
    /** Record one run. A failed run keeps the previous last_success_at; a successful run keeps the last error. */
    async record(job, { startedAt, finishedAt, ok, stats = null, error = null }) {
      await db.query(
        `INSERT INTO job_status (job, last_started_at, last_finished_at, last_success_at, last_error_at, last_error, last_stats)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           last_started_at = VALUES(last_started_at),
           last_finished_at = VALUES(last_finished_at),
           last_success_at = COALESCE(VALUES(last_success_at), last_success_at),
           last_error = IF(VALUES(last_error_at) IS NULL, last_error, VALUES(last_error)),
           last_error_at = COALESCE(VALUES(last_error_at), last_error_at),
           last_stats = COALESCE(VALUES(last_stats), last_stats)`,
        [
          job,
          startedAt,
          finishedAt,
          ok ? finishedAt : null,
          ok ? null : finishedAt,
          ok ? null : String(error ?? 'unknown error').slice(0, MAX_ERROR_LENGTH),
          stats ? JSON.stringify(stats) : null,
        ],
      );
    },

    async all() {
      const [rows] = await db.query(
        `SELECT job, last_started_at AS lastStartedAt, last_finished_at AS lastFinishedAt, last_success_at AS lastSuccessAt,
                last_error_at AS lastErrorAt, last_error AS lastError, last_stats AS lastStats
         FROM job_status ORDER BY job`,
      );
      return rows.map((r) => ({ ...r, lastStats: parseJson(r.lastStats) }));
    },
  };
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
