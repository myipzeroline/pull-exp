import { loadConfig } from '../../src/config.js';
import { createPool } from '../../src/db/pool.js';

/** Integration tests need a database; without DB_HOST they are skipped, not failed. */
export const skipIfNoDb = process.env.DB_HOST ? false : 'DB_HOST not set (integration tests need a database)';

export function createTestPool() {
  const { db } = loadConfig();
  return createPool({ ...db, poolSize: 3 });
}

/**
 * Run `fn(conn)` inside a transaction that is always rolled back,
 * so tests against a real database never leave rows behind.
 */
export async function withRollback(pool, fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    return await fn(conn);
  } finally {
    try {
      await conn.rollback();
    } finally {
      conn.release();
    }
  }
}
