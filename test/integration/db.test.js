import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../../src/db/migrate.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

describe('database schema and session', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('migrations are idempotent and recorded', async () => {
    assert.deepEqual(await runMigrations(pool), []);
    const [rows] = await pool.query('SELECT version FROM schema_migrations');
    assert.ok(rows.some((r) => r.version === '001_init'));
  });

  test('creates every table', async () => {
    const [rows] = await pool.query(
      'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()',
    );
    const names = rows.map((r) => r.name);
    for (const t of ['lotteries', 'draws', 'api_keys', 'job_status', 'schema_migrations']) {
      assert.ok(names.includes(t), `missing table ${t}`);
    }
  });

  test('every session runs in UTC with strict sql_mode', async () => {
    const [[row]] = await pool.query('SELECT @@session.time_zone AS tz, @@session.sql_mode AS mode');
    assert.equal(row.tz, '+00:00');
    assert.match(row.mode, /STRICT_TRANS_TABLES/);
  });

  test('strict mode rejects data that does not fit instead of truncating it', async () => {
    await withRollback(pool, async (conn) => {
      await assert.rejects(
        conn.query('INSERT INTO lotteries (slug, name_th, type) VALUES (?, ?, ?)', ['x'.repeat(65), 'ทดสอบ', 'zztest']),
        (err) => err.code === 'ER_DATA_TOO_LONG',
      );
    });
  });

  test('Thai text round-trips and DATE comes back as a plain string', async () => {
    await withRollback(pool, async (conn) => {
      await conn.query('INSERT INTO lotteries (slug, name_th, type) VALUES (?, ?, ?)', ['zz-test-db', 'รัฐบาลไทย ฮานอย', 'zztest']);
      await conn.query(
        'INSERT INTO draws (lottery_slug, draw_date, top_number, bottom_number) VALUES (?, ?, ?, ?)',
        ['zz-test-db', '2026-12-17', '605203', '01'],
      );
      const [[row]] = await conn.query(
        'SELECT l.name_th, d.draw_date FROM draws d JOIN lotteries l ON l.slug = d.lottery_slug WHERE d.lottery_slug = ?',
        ['zz-test-db'],
      );
      assert.equal(row.name_th, 'รัฐบาลไทย ฮานอย');
      assert.equal(row.draw_date, '2026-12-17');
    });
  });

  test('withRollback leaves nothing behind', async () => {
    await withRollback(pool, (conn) =>
      conn.query('INSERT INTO lotteries (slug, name_th, type) VALUES (?, ?, ?)', ['zz-test-gone', 'x', 'zztest']),
    );
    const [rows] = await pool.query('SELECT slug FROM lotteries WHERE slug = ?', ['zz-test-gone']);
    assert.equal(rows.length, 0);
  });

  test('a draw for an unknown lottery is rejected by the foreign key', async () => {
    await withRollback(pool, async (conn) => {
      await assert.rejects(
        conn.query('INSERT INTO draws (lottery_slug, draw_date, top_number, bottom_number) VALUES (?, ?, ?, ?)', [
          'zz-no-such-lottery',
          '2026-12-17',
          '1',
          '2',
        ]),
        (err) => err.code === 'ER_NO_REFERENCED_ROW_2',
      );
    });
  });
});
