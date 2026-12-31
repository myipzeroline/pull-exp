import os from 'node:os';
import { randomBytes } from 'node:crypto';
import pino from 'pino';
import { ConfigError, loadConfig, loadDotEnv } from './config.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { createRepos } from './db/index.js';
import { buildApp } from './api/app.js';
import { startWorker } from './jobs/worker.js';
import { createStatusKeeper } from './jobs/lottery-status.js';
import { WORKER_LEASE } from './db/leases-repo.js';
import { createTelegramReader } from './telegram/reader.js';
import { createAuth } from './console/auth.js';
import { createVault } from './lib/security.js';

const SHUTDOWN_TIMEOUT_MS = 20000;
// the worker renews its lease every ~60 s; a crashed worker is replaced within about 3 min
const LEASE_TTL_MS = 180_000;

loadDotEnv();
let config;
try {
  config = loadConfig();
} catch (err) {
  console.error(err instanceof ConfigError ? err.message : err);
  process.exit(1);
}

const log = pino({ level: config.logLevel, base: { app: 'lt-api', role: config.role } });

async function main() {
  const pool = createPool(config.db, { log });
  const applied = await runMigrations(pool);
  if (applied.length) log.info({ applied }, 'applied database migrations');
  const repos = createRepos(pool);

  let app;
  let worker;
  let telegram;
  let status;

  if (config.role !== 'worker') {
    const auth = config.console.enabled
      ? createAuth({ db: pool, vault: createVault(config.console.secret), audit: repos.audit, settings: config.console })
      : null;
    if (!auth) log.warn('admin console is off: set CONSOLE_SECRET in .env to enable /admin');
    app = await buildApp({ config, repos, auth });
    await app.listen({ host: config.host, port: config.port });
    if (auth) log.info({ url: `http://localhost:${config.port}/admin` }, 'admin console ready');
  }

  if (config.role !== 'api') {
    const holder = `${os.hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;
    // the Telegram reader runs only while this worker holds the lease: one session must never be used twice
    telegram = createTelegramReader({ config: config.telegram, repos, log: log.child({ component: 'telegram' }) });
    // lotteries open/close by their results (hourly, on the worker only)
    status = createStatusKeeper({ repos, log: log.child({ component: 'status' }) });
    worker = startWorker({
      log: log.child({ component: 'worker' }),
      onHeldChange: (held) => {
        if (held) status.start();
        else status.stop();
        return held ? telegram.start() : telegram.stop();
      },
      extraState: () => ({ telegram: telegram.state() }),
      lease: {
        acquire: (state) => repos.leases.acquire(WORKER_LEASE, holder, { ttlMs: LEASE_TTL_MS, now: new Date(), state }),
        release: () => repos.leases.release(WORKER_LEASE, holder),
      },
    });
    log.info({ holder }, 'worker started: reads results from Telegram while it holds the lease (one worker per database)');
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      log.error('shutdown took too long; exiting');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    force.unref();
    try {
      status?.stop();
      await telegram?.stop();
      await worker?.stop();
      await app?.close();
      await pool.end();
    } catch (err) {
      log.error({ err }, 'error during shutdown');
    }
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (err) => {
  log.fatal({ err }, 'unhandled promise rejection');
  process.exit(1);
});

main().catch((err) => {
  log.fatal({ err }, 'failed to start');
  process.exit(1);
});
