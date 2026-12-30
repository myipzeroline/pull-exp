// Fill the database now instead of waiting for the scheduler.
//   npm run backfill                       # lottery list + today + full history of every lottery
//   npm run backfill -- --slug goverment   # one lottery
//   npm run backfill -- --max-pages 1      # only the newest 30 draws of each lottery
import { parseArgs } from 'node:util';
import pino from 'pino';
import { loadConfig, loadDotEnv } from '../config.js';
import { createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { createRepos } from '../db/index.js';
import { createFetcher } from '../source/fetcher.js';
import { createPollLatest } from '../jobs/poll-latest.js';
import { createSyncHistory } from '../jobs/sync-history.js';

const { values } = parseArgs({ options: { slug: { type: 'string', multiple: true }, 'max-pages': { type: 'string' } } });
const maxPages = values['max-pages'] === undefined ? Infinity : Number(values['max-pages']);
if (!(maxPages >= 1)) {
  console.error('--max-pages must be >= 1');
  process.exit(1);
}

loadDotEnv();
const config = loadConfig();
const log = pino({ level: config.logLevel === 'info' ? 'warn' : config.logLevel });
const pool = createPool(config.db, { log });
const controller = new AbortController();
process.once('SIGINT', () => {
  console.log('\nStopping after the current request… (progress is saved; re-run to continue)');
  controller.abort();
});

try {
  await runMigrations(pool);
  const repos = createRepos(pool);
  const fetcher = createFetcher({ ...config.scraper, log });

  const poll = await createPollLatest({ fetcher, repos, log })();
  console.log(`Lottery list synced; today's results: ${poll.draws} (new ${poll.inserted}, changed ${poll.updated}).`);

  const started = Date.now();
  const stats = await createSyncHistory({ fetcher, repos, log })({
    slugs: values.slug,
    maxPages,
    signal: controller.signal,
    onProgress: ({ slug, done, total, pages, inserted, error }) => {
      const mins = ((Date.now() - started) / 60000).toFixed(1);
      console.log(`[${done}/${total}] ${slug.padEnd(26)} ${error ? `ERROR ${error}` : 'ok'} | pages ${pages} | new draws ${inserted} | ${mins} min`);
    },
  });
  console.log(`\nDone: ${stats.lotteries} lotteries, ${stats.pages} pages, ${stats.inserted} new draws, ${stats.updated} corrected, ${stats.errors.length} errors.`);
  for (const e of stats.errors) console.log(`  ✗ ${e.slug}: ${e.message}`);
  console.log(`Draws in database: ${await repos.draws.count()}`);
  if (stats.errors.length) process.exitCode = 1;
} catch (err) {
  console.error(`Backfill failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
