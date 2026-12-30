// API key management.
//   npm run key -- create --name "เว็บ A" [--origins https://a.com,https://b.com] [--rpm 300]
//   npm run key -- list
//   npm run key -- revoke <id|prefix>
import { parseArgs } from 'node:util';
import { loadConfig, loadDotEnv } from '../config.js';
import { createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { createRepos } from '../db/index.js';

const USAGE = `Usage:
  npm run key -- create --name <name> [--origins https://a.com,https://b.com] [--rpm <requests per minute>]
  npm run key -- list
  npm run key -- revoke <id|prefix>`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { name: { type: 'string' }, origins: { type: 'string' }, rpm: { type: 'string' } },
});
const [command, target] = positionals;

loadDotEnv();
const pool = createPool(loadConfig().db);
try {
  await runMigrations(pool);
  const { apiKeys } = createRepos(pool);

  if (command === 'create') {
    if (!values.name) throw new Error('--name is required');
    const rpm = values.rpm === undefined ? null : Number(values.rpm);
    if (rpm !== null && (!Number.isInteger(rpm) || rpm < 1)) throw new Error('--rpm must be a positive integer');
    const origins = values.origins ? values.origins.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const { id, key, prefix } = await apiKeys.create({ name: values.name, allowedOrigins: origins, rateLimitPerMin: rpm });
    console.log(`Created API key #${id} (${prefix}…) for "${values.name}"`);
    console.log(`Allowed websites: ${origins.length ? origins.join(', ') : 'any'} | limit: ${rpm ?? 'server default'} req/min`);
    console.log('\n  ' + key + '\n');
    console.log('Copy it now: only its hash is stored, it cannot be shown again.');
  } else if (command === 'list') {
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
  } else if (command === 'revoke') {
    if (!target) throw new Error('give the key id or prefix to revoke');
    const n = await apiKeys.revoke(target);
    console.log(n ? `Revoked ${n} key(s). Cached copies stop working within 60 s.` : `No active key matches "${target}".`);
    if (!n) process.exitCode = 1;
  } else {
    console.log(USAGE);
    process.exitCode = command ? 1 : 0;
  }
} catch (err) {
  console.error(`Error: ${err.message}\n\n${USAGE}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
