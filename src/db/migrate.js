import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));
const LOCK_NAME = 'lt_api_migrate';

/**
 * Apply pending `migrations/NNN_name.sql` files in order and record them in schema_migrations.
 * A named lock makes concurrent starts (several app instances) safe. Returns newly applied versions.
 */
export async function runMigrations(pool, dir = MIGRATIONS_DIR) {
  const conn = await pool.getConnection();
  try {
    const [[{ locked }]] = await conn.query('SELECT GET_LOCK(?, 30) AS locked', [LOCK_NAME]);
    if (locked !== 1) throw new Error('Could not acquire the migration lock within 30 s');
    try {
      await conn.query(
        `CREATE TABLE IF NOT EXISTS schema_migrations (
           version VARCHAR(128) NOT NULL PRIMARY KEY,
           applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      );
      const [rows] = await conn.query('SELECT version FROM schema_migrations');
      const done = new Set(rows.map((r) => r.version));
      const files = (await readdir(dir)).filter((f) => /^\d+_[\w-]+\.sql$/.test(f)).sort();

      const applied = [];
      for (const file of files) {
        const version = file.slice(0, -'.sql'.length);
        if (done.has(version)) continue;
        const sql = await readFile(path.join(dir, file), 'utf8');
        for (const statement of splitStatements(sql)) await conn.query(statement);
        await conn.query('INSERT INTO schema_migrations (version) VALUES (?)', [version]);
        applied.push(version);
      }
      return applied;
    } finally {
      await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
    }
  } finally {
    conn.release();
  }
}

/** Split a migration file into statements: `--` comment lines dropped, `;` at end of line ends a statement. */
export function splitStatements(sql) {
  return sql
    .replace(/^\s*--.*$/gm, '')
    .split(/;\s*$/m)
    .map((s) => s.trim())
    .filter(Boolean);
}

// CLI: `npm run migrate`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadConfig, loadDotEnv } = await import('../config.js');
  const { createPool } = await import('./pool.js');
  const { runCli } = await import('../cli/run.js');
  await runCli(
    async () => {
      loadDotEnv();
      const pool = createPool(loadConfig().db);
      try {
        const applied = await runMigrations(pool);
        console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database schema is up to date.');
      } finally {
        await pool.end();
      }
    },
    { usage: 'Usage: npm run migrate' },
  );
}
