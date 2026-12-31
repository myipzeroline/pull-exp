import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError, publicBase } from '../../src/config.js';

const DB_ENV = { DB_HOST: 'db.local', DB_NAME: 'lottery', DB_USER: 'u', DB_PASSWORD: 'p' };

test('applies documented defaults when only DB vars are set', () => {
  const c = loadConfig({ ...DB_ENV });
  assert.equal(c.port, 5111);
  assert.equal(c.host, '0.0.0.0');
  assert.equal(c.role, 'all');
  assert.equal(c.trustProxy, false);
  assert.equal(c.db.port, 3306);
  assert.equal(c.db.poolSize, 10);
  assert.equal(c.api.requireApiKey, true);
  assert.equal(c.api.rateLimitPerMin, 120);
  assert.equal(c.api.corsOrigins, '*');
  assert.equal(c.scraper, undefined, 'results come from Telegram only');
  assert.ok(Object.isFrozen(c) && Object.isFrozen(c.db));
});

test('reports every missing required DB variable in one error', () => {
  assert.throws(
    () => loadConfig({ DB_NAME: 'x', DB_PASSWORD: 'p' }),
    (err) => err instanceof ConfigError && /DB_HOST/.test(err.message) && /DB_USER/.test(err.message),
  );
});

test('rejects an unknown ROLE', () => {
  assert.throws(() => loadConfig({ ...DB_ENV, ROLE: 'foo' }), (err) => err instanceof ConfigError && /ROLE/.test(err.message));
});

test('parses a comma-separated CORS_ORIGINS list', () => {
  const c = loadConfig({ ...DB_ENV, CORS_ORIGINS: 'https://a.com, https://b.com' });
  assert.deepEqual(c.api.corsOrigins, ['https://a.com', 'https://b.com']);
});

test('parses booleans and keeps the password byte-for-byte', () => {
  const c = loadConfig({ ...DB_ENV, DB_PASSWORD: ' a+b&c ', REQUIRE_API_KEY: 'false', TRUST_PROXY: '1' });
  assert.equal(c.api.requireApiKey, false);
  assert.equal(c.trustProxy, true);
  assert.equal(c.db.password, ' a+b&c ');
});

test('the console is off until CONSOLE_SECRET is set, then uses safe defaults', () => {
  assert.equal(loadConfig({ ...DB_ENV }).console.enabled, false);
  const secret = Buffer.alloc(32, 7).toString('base64');
  const c = loadConfig({ ...DB_ENV, CONSOLE_SECRET: secret });
  assert.deepEqual(c.console, { enabled: true, secret, sessionIdleMin: 60, sessionMaxHours: 12, cookieSecure: false, requireAdmin2fa: true });
  assert.equal(loadConfig({ ...DB_ENV, CONSOLE_SECRET: secret, REQUIRE_ADMIN_2FA: 'false' }).console.requireAdmin2fa, false);
  assert.equal(loadConfig({ ...DB_ENV, CONSOLE_SECRET: secret, NODE_ENV: 'production' }).console.cookieSecure, true);
  assert.equal(loadConfig({ ...DB_ENV, CONSOLE_SECRET: secret, NODE_ENV: 'production', COOKIE_SECURE: 'false' }).console.cookieSecure, false);
});

test('a CONSOLE_SECRET that is not 32 bytes of base64 is rejected', () => {
  assert.throws(() => loadConfig({ ...DB_ENV, CONSOLE_SECRET: 'too-short' }), /CONSOLE_SECRET/);
});

test('rejects non-numeric numbers instead of silently using NaN', () => {
  assert.throws(() => loadConfig({ ...DB_ENV, PORT: 'abc' }), /PORT/);
});

test('PUBLIC_URL: the address websites and the team use (origin only, optional)', () => {
  assert.equal(loadConfig({ ...DB_ENV }).publicUrl, null);
  assert.equal(loadConfig({ ...DB_ENV, PUBLIC_URL: 'https://lotto.example.com/' }).publicUrl, 'https://lotto.example.com');
  assert.throws(() => loadConfig({ ...DB_ENV, PUBLIC_URL: 'lotto.example.com' }), /PUBLIC_URL/);
  assert.equal(publicBase(loadConfig({ ...DB_ENV, PORT: '3001' })), 'http://localhost:3001');
  assert.equal(publicBase(loadConfig({ ...DB_ENV, PUBLIC_URL: 'https://lotto.example.com' })), 'https://lotto.example.com');
});

test('telegram: off until configured; the channel name has no default (it stays out of the code)', () => {
  const t = loadConfig({ ...DB_ENV }).telegram;
  assert.deepEqual(t, {
    apiId: 0, apiHash: null, sessionFile: 'data/telegram.session', stateFile: 'data/telegram.json',
    channel: null, channels: [], compareOnly: [], pollIntervalSec: 120, fillIn: true, catchUpHours: 24,
  });
  assert.equal(loadConfig({ ...DB_ENV, TG_CATCH_UP_HOURS: '48' }).telegram.catchUpHours, 48);
  assert.throws(() => loadConfig({ ...DB_ENV, TG_CATCH_UP_HOURS: '500' }), /TG_CATCH_UP_HOURS/, 'at most a week');
  const two = loadConfig({ ...DB_ENV, TG_SOURCE_CHANNEL: '@first, second', TG_COMPARE_ONLY: '@second' }).telegram;
  assert.deepEqual([two.channel, two.channels, two.compareOnly], ['first', ['first', 'second'], ['second']], 'several channels; the first is channel 1');
  const on = loadConfig({ ...DB_ENV, TG_API_ID: '12345', TG_API_HASH: 'abc', TG_SOURCE_CHANNEL: '@some_channel', TG_FILL_IN: 'true' }).telegram;
  assert.deepEqual([on.apiId, on.apiHash, on.channel, on.fillIn], [12345, 'abc', 'some_channel', true]);
  assert.throws(() => loadConfig({ ...DB_ENV, TG_API_ID: 'x' }), /TG_API_ID/);
  assert.throws(() => loadConfig({ ...DB_ENV, TG_POLL_INTERVAL_SEC: '5' }), /TG_POLL_INTERVAL_SEC/);
});
