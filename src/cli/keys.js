// API key management.
//   npm run key -- create --name "เว็บ A" [--origins https://a.com,https://b.com] [--rpm 300]
//   npm run key -- list
//   npm run key -- revoke <id|prefix>
import { parseArgs } from 'node:util';
import { loadConfig, loadDotEnv } from '../config.js';
import { createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { createRepos } from '../db/index.js';
import { runCli, UsageError } from './run.js';

const USAGE = `Usage:
  npm run key -- create --name "<name>" [--origins https://a.com,https://b.com] [--rpm <requests per minute>]
  npm run key -- list
  npm run key -- revoke <id|prefix>

Example:
  npm run key -- create --name "My website" --origins https://mysite.com`;

await runCli(
  async () => {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { name: { type: 'string' }, origins: { type: 'string' }, rpm: { type: 'string' } },
    });
    const [command, target] = positionals;
    if (!command) {
      console.log(USAGE);
      return 0;
    }

    // Validate everything that needs no database first.
    let createArgs;
    if (command === 'create') {
      if (!values.name?.trim()) throw new UsageError('--name is required');
      const rpm = values.rpm === undefined ? null : Number(values.rpm);
      if (rpm !== null && (!Number.isInteger(rpm) || rpm < 1)) throw new UsageError('--rpm must be a positive integer');
      const allowedOrigins = values.origins ? values.origins.split(',').map((s) => s.trim()).filter(Boolean) : [];
      createArgs = { name: values.name.trim(), allowedOrigins, rateLimitPerMin: rpm };
    } else if (command === 'revoke') {
      if (!target) throw new UsageError('give the key id or prefix to revoke');
    } else if (command !== 'list') {
      throw new UsageError(`Unknown command "${command}"`);
    }

    loadDotEnv();
    const pool = createPool(loadConfig().db);
    try {
      await runMigrations(pool);
      const { apiKeys } = createRepos(pool);

      if (command === 'create') {
        const { id, key, prefix } = await apiKeys.create(createArgs);
        console.log(`Created API key #${id} (${prefix}…) for "${createArgs.name}"`);
        console.log(
          `Allowed websites: ${createArgs.allowedOrigins.length ? createArgs.allowedOrigins.join(', ') : 'any'} | limit: ${createArgs.rateLimitPerMin ?? 'server default'} req/min`,
        );
        console.log('\n  ' + key + '\n');
        console.log('Copy it now: only its hash is stored, it cannot be shown again.');
        return 0;
      }

      if (command === 'list') {
        const rows = await apiKeys.list();
        if (!rows.length) console.log('No API keys yet. Create one with: npm run key -- create --name "my site"');
        console.table(
          rows.map((k) => ({
            id: k.id,
            name: k.name,
            prefix: k.prefix,
            active: k.isActive,
            origins: k.allowedOrigins.join(' ') || 'any',
            'req/min': k.rateLimitPerMin ?? 'default',
            requests: k.requestCount,
            lastUsed: k.lastUsedAt ? k.lastUsedAt.toISOString() : '-',
          })),
        );
        return 0;
      }

      const n = await apiKeys.revoke(target);
      console.log(n ? `Revoked ${n} key(s). Cached copies stop working within 60 s.` : `No active key matches "${target}".`);
      return n ? 0 : 1;
    } finally {
      await pool.end();
    }
  },
  { usage: USAGE },
);
