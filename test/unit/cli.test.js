import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Run a CLI from an empty directory (no .env, so no database is ever reached). */
function runCli(script, args) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'lt-cli-'));
  try {
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.startsWith('DB_')) delete env[name];
    const res = spawnSync(process.execPath, [path.join(ROOT, script), ...args], { cwd, env, encoding: 'utf8', timeout: 15000 });
    return { status: res.status, output: `${res.stdout}${res.stderr}` };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const hasStackTrace = (output) => /^\s+at .+[:(]/m.test(output);

test('keys: a mistyped option prints the problem and usage, not a stack trace', () => {
  const { status, output } = runCli('src/cli/keys.js', ['create', '--zerolt', 'Test in Local']);
  assert.equal(status, 1);
  assert.match(output, /Unknown option '--zerolt'/);
  assert.match(output, /npm run key -- create --name/);
  assert.ok(!hasStackTrace(output), output);
});

test('keys: create without --name is rejected before touching the database', () => {
  const { status, output } = runCli('src/cli/keys.js', ['create']);
  assert.equal(status, 1);
  assert.match(output, /--name is required/);
  assert.doesNotMatch(output, /DB_HOST/, 'argument errors must be reported before config/DB');
  assert.ok(!hasStackTrace(output), output);
});

test('keys: missing database settings are explained without a stack trace', () => {
  const { status, output } = runCli('src/cli/keys.js', ['list']);
  assert.equal(status, 1);
  assert.match(output, /DB_HOST is required/);
  assert.ok(!hasStackTrace(output), output);
});

test('keys: no command prints usage and exits 0', () => {
  const { status, output } = runCli('src/cli/keys.js', []);
  assert.equal(status, 0);
  assert.match(output, /npm run key -- create --name/);
});


test('migrate: missing database settings are explained without a stack trace', () => {
  const { status, output } = runCli('src/db/migrate.js', []);
  assert.equal(status, 1);
  assert.match(output, /DB_HOST is required/);
  assert.ok(!hasStackTrace(output), output);
});

test('admin: reset-2fa without --email is rejected before touching the database', () => {
  const { status, output } = runCli('src/cli/admin.js', ['reset-2fa']);
  assert.equal(status, 1);
  assert.match(output, /--email is required/);
  assert.match(output, /npm run admin -- reset-2fa --email/);
  assert.ok(!hasStackTrace(output), output);
});

test('tg:check: a bad --days is rejected before anything connects', () => {
  const { status, output } = runCli('src/cli/tg-check.js', ['--days', '0']);
  assert.equal(status, 1);
  assert.match(output, /--days must be between 1 and 14/);
  assert.match(output, /npm run tg:check -- --days/);
  assert.ok(!hasStackTrace(output), output);
});

test('tg:check: a bad --channel is rejected before anything connects', () => {
  const { status, output } = runCli('src/cli/tg-check.js', ['--channel', '0']);
  assert.equal(status, 1);
  assert.match(output, /--channel must be a channel number/);
  assert.match(output, /--channel 2/);
  assert.ok(!hasStackTrace(output), output);
});

test('tg:setup and tg:login explain missing settings without a stack trace', () => {
  for (const script of ['src/cli/tg-setup.js', 'src/cli/tg-login.js']) {
    const { status, output } = runCli(script, []);
    assert.equal(status, 1, script);
    assert.match(output, /DB_HOST is required|TG_API_ID/, script);
    assert.ok(!hasStackTrace(output), output);
  }
});
