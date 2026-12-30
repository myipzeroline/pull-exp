import mysql from 'mysql2/promise';

export const SESSION_SQL_MODE =
  'STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION';

/**
 * mysql2 promise pool tuned for this app:
 * - utf8mb4_unicode_ci (Thai text), UTC everywhere (driver `timezone: 'Z'` + session time_zone),
 * - strict sql_mode per session (the server default silently truncates),
 * - DATE columns returned as 'YYYY-MM-DD' strings (no timezone shifting of calendar dates).
 */
export function createPool(db, { log } = {}) {
  const pool = mysql.createPool({
    host: db.host,
    port: db.port,
    user: db.user,
    password: db.password,
    database: db.database,
    connectionLimit: db.poolSize,
    waitForConnections: true,
    queueLimit: 0,
    charset: 'UTF8MB4_UNICODE_CI',
    timezone: 'Z',
    dateStrings: ['DATE'],
    supportBigNumbers: true,
    connectTimeout: 10000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
    multipleStatements: false,
  });

  // Runs before any other query on a new physical connection (queries are queued in order).
  pool.on('connection', (conn) => {
    conn.query(`SET time_zone = '+00:00', sql_mode = '${SESSION_SQL_MODE}'`, (err) => {
      if (err) log?.error?.({ err }, 'failed to initialise DB session');
    });
  });

  return pool;
}
