import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../../src/config.js';

const DB_ENV = { DB_HOST: 'db.local', DB_NAME: 'lottery', DB_USER: 'u', DB_PASSWORD: 'p' };

test('applies documented defaults when only DB vars are set', () => {
  const c = loadConfig({ ...DB_ENV });
  assert.equal(c.port, 3000);
  assert.equal(c.host, '0.0.0.0');
  assert.equal(c.role, 'all');
  assert.equal(c.trustProxy, false);
  assert.equal(c.db.port, 3306);
  assert.equal(c.db.poolSize, 10);
  assert.equal(c.api.requireApiKey, true);
  assert.equal(c.api.rateLimitPerMin, 120);
  assert.equal(c.api.corsOrigins, '*');
  assert.equal(c.scraper.baseUrl, 'https://exphuay.com');
  assert.equal(c.scraper.minDelayMs, 1500);
  assert.equal(c.scraper.timeoutMs, 15000);
  assert.equal(c.scraper.retries, 3);
  assert.equal(c.scraper.pollIntervalMs, 60000);
  assert.equal(c.scraper.historyIntervalMs, 21600000);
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

test('refuses impolite scraping settings below the floors', () => {
  assert.throws(() => loadConfig({ ...DB_ENV, POLL_INTERVAL_SEC: '5' }), /POLL_INTERVAL_SEC/);
  assert.throws(() => loadConfig({ ...DB_ENV, SCRAPER_MIN_DELAY_MS: '100' }), /SCRAPER_MIN_DELAY_MS/);
});

test('rejects non-numeric numbers instead of silently using NaN', () => {
  assert.throws(() => loadConfig({ ...DB_ENV, PORT: 'abc' }), /PORT/);
});
