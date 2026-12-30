// Console accounts from the terminal (the first admin, or a reset when nobody can sign in).
//   npm run admin -- create --email you@example.com --name "ชื่อ" [--role admin|viewer]
//   npm run admin -- reset-password --email you@example.com
//   npm run admin -- reset-2fa --email you@example.com   (lost phone and recovery codes)
//   npm run admin -- list
import { parseArgs } from 'node:util';
import { loadConfig, loadDotEnv, publicBase } from '../config.js';
import { createPool } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { createRepos } from '../db/index.js';
import { createAuth } from '../console/auth.js';
import { createVault } from '../lib/security.js';
import { runCli, UsageError } from './run.js';

const USAGE = `Usage:
  npm run admin -- create --email <email> --name "<name>" [--role admin|viewer]
  npm run admin -- reset-password --email <email>
  npm run admin -- reset-2fa --email <email>
  npm run admin -- list`;

await runCli(async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' } },
  });
  const [command] = positionals;
  if (!command) {
    console.log(USAGE);
    return 0;
  }
  if (command === 'create') {
    if (!values.email) throw new UsageError('--email is required');
    if (!values.name?.trim()) throw new UsageError('--name is required');
    if (values.role && !['admin', 'viewer'].includes(values.role)) throw new UsageError('--role must be admin or viewer');
  } else if (command === 'reset-password' || command === 'reset-2fa') {
    if (!values.email) throw new UsageError('--email is required');
  } else if (command !== 'list') {
    throw new UsageError(`Unknown command "${command}"`);
  }

  loadDotEnv();
  const config = loadConfig();
  const pool = createPool(config.db);
  try {
    await runMigrations(pool);
    const repos = createRepos(pool);
    const auth = createAuth({
      db: pool, vault: config.console.secret ? createVault(config.console.secret) : null, audit: repos.audit, settings: config.console,
    });
    const url = `${publicBase(config)}/admin`;

    if (command === 'create') {
      const { user, password } = await auth.createUser({ email: values.email, name: values.name, role: values.role ?? 'admin' }, null, 'cli');
      console.log(`Created ${user.role} "${user.name}" <${user.email}>`);
      console.log(`\n  Sign in:            ${url}\n  Email:              ${user.email}\n  Temporary password: ${password}\n`);
      console.log('Shown once. They must choose their own password at first sign-in.');
      if (!config.console.enabled) console.log('\nNote: the console is off until CONSOLE_SECRET is set in .env (see .env.example).');
      return 0;
    }
    if (command === 'reset-password') {
      const user = (await auth.listUsers()).find((u) => u.email === values.email.trim().toLowerCase());
      if (!user) throw new Error(`No console user with email ${values.email}`);
      const password = await auth.resetPassword(user.id, null, 'cli');
      console.log(`New temporary password for ${user.email}: ${password}\n(shown once; all their sessions were signed out)`);
      return 0;
    }
    if (command === 'reset-2fa') {
      const user = (await auth.listUsers()).find((u) => u.email === values.email.trim().toLowerCase());
      if (!user) throw new Error(`No console user with email ${values.email}`);
      await auth.resetTotp(user.id, null, 'cli');
      console.log(`2FA and recovery codes removed for ${user.email}; all their sessions were signed out.`);
      if (user.role === 'admin' && config.console.requireAdmin2fa) console.log('They will be asked to set up 2FA again right after signing in.');
      return 0;
    }
    const users = await auth.listUsers();
    if (!users.length) console.log('No console users yet. Create one with: npm run admin -- create --email you@example.com --name "Your name"');
    console.table(users.map((u) => ({
      id: u.id, email: u.email, name: u.name, role: u.role, active: u.isActive, '2fa': u.totpEnabled,
      lastLogin: u.lastLoginAt ? new Date(u.lastLoginAt).toISOString() : '-',
    })));
    return 0;
  } finally {
    await pool.end();
  }
}, { usage: USAGE });
