import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { buildApp } from '../../src/api/app.js';
import { loadConfig } from '../../src/config.js';

const VALID_KEY = 'lt_validKEY0123456789abcdefghijklmn';
const ORIGIN_KEY = 'lt_originKEY123456789abcdefghijklm';
const SLOW_KEY = 'lt_twoPerMinute456789abcdefghijklm';
const NOW = new Date('2026-12-30T08:00:00.000Z'); // 15:00 in Bangkok

const LOTTERIES = [
  { slug: 'goverment', sourceId: 1, code: 'goverment', nameTh: 'รัฐบาลไทย', type: 'official', flag: 'thailand', drawTime: '16:00', sourceUrl: 'https://news.sanook.com/lotto/', isActive: true, sortOrder: 0, historySyncedAt: null },
  { slug: 'dji', sourceId: 71, code: 'dji', nameTh: 'ดาวโจนส์', type: 'stock', flag: 'united-states', drawTime: '04:00', sourceUrl: 'https://www.google.com/finance/quote/.DJI:INDEXDJX', isActive: true, sortOrder: 1, historySyncedAt: null },
  { slug: 'laosvip', sourceId: 51, code: 'laosvip', nameTh: 'ลาว VIP', type: 'laos', flag: 'laos', drawTime: '21:30', sourceUrl: 'https://www.laosviplot.com/', isActive: false, sortOrder: 2, historySyncedAt: null },
];
const U = new Date('2026-12-29T21:40:30.032Z');
const DRAWS = [
  { slug: 'goverment', drawDate: '2026-12-17', drawTime: '16:00', topNumber: '605203', bottomNumber: '01', updatedAt: U },
  { slug: 'goverment', drawDate: '2026-12-01', drawTime: '16:00', topNumber: '272375', bottomNumber: '83', updatedAt: U },
  { slug: 'dji', drawDate: '2026-12-29', drawTime: '03:30', topNumber: '594', bottomNumber: '98', updatedAt: U },
  { slug: 'laosvip', drawDate: '2026-12-29', drawTime: '21:30', topNumber: '83120', bottomNumber: '31', updatedAt: U },
];

/** In-memory repos with the same row shapes as src/db/*. Counts calls so caching is observable. */
function fakeRepos({ failing = false, pingFails = false, jobs, history, lastResultAt = null } = {}) {
  const calls = { latestPerLottery: 0, byDate: [], addUsage: [], history: [] };
  const fail = () => { throw new Error('connect ECONNREFUSED 10.0.0.5:3306 (secret detail)'); };
  const withLottery = (d) => {
    const l = LOTTERIES.find((x) => x.slug === d.slug);
    return { ...d, nameTh: l.nameTh, type: l.type, flag: l.flag, sortOrder: l.sortOrder };
  };
  const keys = {
    [VALID_KEY]: { id: 1, name: 'site-a', prefix: VALID_KEY.slice(0, 10), allowedOrigins: [], rateLimitPerMin: null, isActive: true, requestCount: 0, lastUsedAt: null, createdAt: U },
    [ORIGIN_KEY]: { id: 2, name: 'site-b', prefix: ORIGIN_KEY.slice(0, 10), allowedOrigins: ['https://allowed.example'], rateLimitPerMin: null, isActive: true, requestCount: 0, lastUsedAt: null, createdAt: U },
    [SLOW_KEY]: { id: 3, name: 'site-c', prefix: SLOW_KEY.slice(0, 10), allowedOrigins: [], rateLimitPerMin: 2, isActive: true, requestCount: 0, lastUsedAt: null, createdAt: U },
  };
  return {
    calls,
    lotteries: {
      async list({ type, activeOnly } = {}) {
        if (failing) fail();
        return LOTTERIES.filter((l) => (!type || l.type === type) && (!activeOnly || l.isActive));
      },
      async get(slug) {
        if (failing) fail();
        return LOTTERIES.find((l) => l.slug === slug) ?? null;
      },
      async countByType() {
        if (failing) fail();
        return [{ type: 'official', count: 1 }, { type: 'stock', count: 1 }];
      },
    },
    draws: {
      async latestPerLottery({ type } = {}) {
        if (failing) fail();
        calls.latestPerLottery += 1;
        const latest = new Map();
        for (const d of DRAWS) if (!latest.has(d.slug) || latest.get(d.slug).drawDate < d.drawDate) latest.set(d.slug, d);
        return [...latest.values()].map(withLottery).filter((r) => !type || r.type === type).sort((a, b) => a.sortOrder - b.sortOrder);
      },
      async byDate(date, { type } = {}) {
        if (failing) fail();
        calls.byDate.push(date);
        return DRAWS.filter((d) => d.drawDate === date).map(withLottery).filter((r) => !type || r.type === type);
      },
      async latestFor(slug) {
        if (failing) fail();
        return DRAWS.filter((d) => d.slug === slug).sort((a, b) => (a.drawDate < b.drawDate ? 1 : -1))[0] ?? null;
      },
      async latestResultAt() {
        return lastResultAt;
      },
      async history(slug, opts) {
        if (failing) fail();
        calls.history.push({ slug, ...opts });
        return history ?? { items: DRAWS.filter((d) => d.slug === slug), total: DRAWS.filter((d) => d.slug === slug).length };
      },
    },
    apiKeys: {
      async findActiveByKey(key) {
        if (failing) fail();
        return keys[key] ?? null;
      },
      async addUsage(entries) {
        calls.addUsage.push(...entries);
      },
    },
    jobStatus: {
      async all() {
        return jobs ?? [{ job: 'poll-latest', lastSuccessAt: new Date(NOW.getTime() - 60000), lastErrorAt: null, lastError: null, lastStats: { inserted: 1 } }];
      },
    },
    async ping() {
      if (pingFails || failing) fail();
    },
  };
}

const baseEnv = { DB_HOST: 'x', DB_NAME: 'x', DB_USER: 'x', DB_PASSWORD: 'x', LOG_LEVEL: 'silent' };

async function makeApp({ env = {}, repos = fakeRepos(), now = () => NOW, logger = false } = {}) {
  const config = loadConfig({ ...baseEnv, ...env });
  const app = await buildApp({ config, repos, logger, now });
  return { app, repos };
}

const get = (app, url, headers = {}) => app.inject({ method: 'GET', url, headers });
const key = (k = VALID_KEY) => ({ 'x-api-key': k });

describe('API keys', () => {
  test('a request without a key is rejected with API_KEY_REQUIRED', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/results/latest');
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.json().ok, false);
    assert.equal(res.json().error.code, 'API_KEY_REQUIRED');
  });

  test('a valid header key returns the latest result of every lottery', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/results/latest', key());
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.data.map((r) => r.slug), ['goverment', 'dji', 'laosvip']);
    assert.deepEqual(body.data[0], {
      slug: 'goverment',
      name: 'รัฐบาลไทย',
      type: 'official',
      typeName: 'หวยทางการ',
      flag: 'thailand',
      drawDate: '2026-12-17',
      drawTime: '16:00',
      number: '605203',
      top3: '203',
      top2: '03',
      bottom2: '01',
      revision: 1,
      correctedAt: null,
      updatedAt: '2026-12-29T21:40:30.032Z',
    });
    assert.equal(body.meta.count, 3);
  });

  test('a result the source corrected says so (revision and correctedAt)', async () => {
    const repos = fakeRepos();
    const original = repos.draws.latestPerLottery;
    repos.draws.latestPerLottery = async (o) => (await original(o)).map((r) => (r.slug === 'dji'
      ? { ...r, topNumber: '595', revision: 2, correctedAt: new Date('2026-12-30T05:00:00.000Z') } : r));
    const { app } = await makeApp({ repos });
    const dji = (await get(app, '/v1/results/latest', key())).json().data.find((r) => r.slug === 'dji');
    assert.deepEqual([dji.number, dji.revision, dji.correctedAt], ['595', 2, '2026-12-30T05:00:00.000Z']);
  });

  test('an unknown key is rejected with INVALID_API_KEY', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/results/latest', key('lt_doesNotExist0000000000000000000'));
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error.code, 'INVALID_API_KEY');
  });

  test('a key in ?api_key= works and is never written to the logs', async () => {
    const lines = [];
    const stream = new Writable({ write(chunk, _enc, cb) { lines.push(chunk.toString()); cb(); } });
    const { app } = await makeApp({ env: { LOG_LEVEL: 'info' }, logger: { stream } });
    const res = await get(app, `/v1/results/latest?api_key=${VALID_KEY}&type=stock`);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().data.map((r) => r.slug), ['dji']);
    await app.close();
    assert.ok(lines.length > 0, 'request was logged');
    assert.ok(!lines.join('').includes(VALID_KEY), 'API key leaked into logs');
  });

  test('a key restricted to some websites rejects other origins and echoes allowed ones', async () => {
    const { app } = await makeApp();
    const denied = await get(app, '/v1/results/latest', { ...key(ORIGIN_KEY), origin: 'https://evil.example' });
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.json().error.code, 'ORIGIN_NOT_ALLOWED');
    assert.equal(denied.headers['access-control-allow-origin'], 'https://evil.example', 'browser can still read the error');
    const allowed = await get(app, '/v1/results/latest', { ...key(ORIGIN_KEY), origin: 'https://allowed.example' });
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], 'https://allowed.example');
  });

  test('CORS preflight succeeds without a key', async () => {
    const { app } = await makeApp();
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/v1/results/latest',
      headers: { origin: 'https://site.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-api-key' },
    });
    assert.equal(res.statusCode, 204);
    assert.equal(res.headers['access-control-allow-origin'], 'https://site.example');
    assert.match(res.headers['access-control-allow-headers'], /x-api-key/i);
  });

  test('with REQUIRE_API_KEY=false the API is public', async () => {
    const { app } = await makeApp({ env: { REQUIRE_API_KEY: 'false' } });
    const res = await get(app, '/v1/results/latest');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['cache-control'], /^public/);
  });

  test('keyed responses are marked private for caches', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/results/latest', key());
    assert.match(res.headers['cache-control'], /^private, max-age=15/);
  });

  test('usage counts are flushed to the database when the app closes', async () => {
    const { app, repos } = await makeApp();
    await get(app, '/v1/results/latest', key());
    await get(app, '/v1/lotteries', key());
    await app.close();
    assert.equal(repos.calls.addUsage.length, 1);
    assert.equal(repos.calls.addUsage[0].id, 1);
    assert.equal(repos.calls.addUsage[0].count, 2);
    assert.ok(repos.calls.addUsage[0].lastUsedAt instanceof Date);
  });

  test('guessing keys from one IP is throttled before it reaches the database', async () => {
    const repos = fakeRepos();
    let lookups = 0;
    const find = repos.apiKeys.findActiveByKey;
    repos.apiKeys.findActiveByKey = async (k) => { lookups += 1; return find(k); };
    const { app } = await makeApp({ repos });
    assert.equal((await get(app, '/v1/results/latest', key())).statusCode, 200, 'a real client on the same IP');
    for (let i = 0; i < 30; i += 1) {
      const res = await get(app, '/v1/results/latest', key(`lt_guess${String(i).padStart(28, '0')}`));
      assert.equal(res.statusCode, 401);
    }
    const throttled = await get(app, '/v1/results/latest', key('lt_guess9999999999999999999999999999'));
    assert.equal(throttled.statusCode, 429);
    assert.equal(throttled.json().error.code, 'RATE_LIMITED');
    assert.equal(lookups, 31, '1 real key + 30 guesses; the 31st guess never hit the database');
    assert.equal((await get(app, '/v1/results/latest', key())).statusCode, 200, 'an already-validated key keeps working');
  });

  test('a per-key rate limit answers 429 RATE_LIMITED with Retry-After', async () => {
    const { app } = await makeApp();
    assert.equal((await get(app, '/v1/lotteries', key(SLOW_KEY))).statusCode, 200);
    assert.equal((await get(app, '/v1/lotteries', key(SLOW_KEY))).statusCode, 200);
    const limited = await get(app, '/v1/lotteries', key(SLOW_KEY));
    assert.equal(limited.statusCode, 429);
    assert.equal(limited.json().error.code, 'RATE_LIMITED');
    assert.ok(limited.headers['retry-after']);
    assert.equal((await get(app, '/v1/lotteries', key())).statusCode, 200, 'other keys are unaffected');
  });
});

describe('results and lotteries', () => {
  test('results by date default to today in Bangkok', async () => {
    const { app, repos } = await makeApp({ now: () => new Date('2026-12-30T17:30:00.000Z') });
    const res = await get(app, '/v1/results', key());
    assert.equal(res.statusCode, 200);
    assert.deepEqual(repos.calls.byDate, ['2026-12-31']);
    assert.equal(res.json().meta.date, '2026-12-31');
  });

  test('results by an explicit date return that day only', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/results?date=2026-12-29', key());
    assert.deepEqual(res.json().data.map((r) => r.slug), ['dji', 'laosvip']);
    assert.deepEqual(res.json().meta, { date: '2026-12-29', count: 2 });
  });

  test('an impossible date is a 400 INVALID_REQUEST', async () => {
    const { app } = await makeApp();
    for (const date of ['2026-02-30', '30-12-2026', 'today']) {
      const res = await get(app, `/v1/results?date=${date}`, key());
      assert.equal(res.statusCode, 400, date);
      assert.equal(res.json().error.code, 'INVALID_REQUEST');
    }
  });

  test('lottery list, filters and Thai type names', async () => {
    const { app } = await makeApp();
    const all = (await get(app, '/v1/lotteries', key())).json();
    assert.deepEqual(all.data[0], {
      slug: 'goverment', name: 'รัฐบาลไทย', type: 'official', typeName: 'หวยทางการ', flag: 'thailand',
      drawTime: '16:00', sourceUrl: 'https://news.sanook.com/lotto/', isActive: true,
    });
    assert.equal(all.meta.count, 3);
    const active = (await get(app, '/v1/lotteries?active=true', key())).json();
    assert.deepEqual(active.data.map((l) => l.slug), ['goverment', 'dji']);
    const types = (await get(app, '/v1/types', key())).json();
    assert.deepEqual(types.data, [{ type: 'official', name: 'หวยทางการ', count: 1 }, { type: 'stock', name: 'หวยหุ้นปกติ', count: 1 }]);
  });

  test('a single lottery includes its latest draw', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/lotteries/goverment', key());
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().data.slug, 'goverment');
    assert.deepEqual(res.json().data.latest, {
      drawDate: '2026-12-17', drawTime: '16:00', number: '605203', top3: '203', top2: '03', bottom2: '01', revision: 1, correctedAt: null, updatedAt: '2026-12-29T21:40:30.032Z',
    });
  });

  test('bad slugs are 400, unknown slugs are 404 NOT_FOUND', async () => {
    const { app } = await makeApp();
    assert.equal((await get(app, '/v1/lotteries/NOPE!/results', key())).statusCode, 400);
    const missing = await get(app, '/v1/lotteries/zz-nope/results', key());
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, 'NOT_FOUND');
    assert.equal((await get(app, '/v1/lotteries/zz-nope', key())).statusCode, 404);
  });

  test('history pagination meta and limits', async () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ ...DRAWS[0], drawDate: `2026-11-${String(20 - i).padStart(2, '0')}` }));
    const { app, repos } = await makeApp({ repos: fakeRepos({ history: { items, total: 25 } }) });
    const res = await get(app, '/v1/lotteries/goverment/results?page=2&limit=10&from=2026-01-01&to=2026-12-31', key());
    assert.equal(res.statusCode, 200);
    const { meta, data } = res.json();
    assert.equal(data.length, 10);
    assert.deepEqual({ ...meta, lottery: meta.lottery.slug }, { lottery: 'goverment', page: 2, limit: 10, total: 25, totalPages: 3 });
    assert.deepEqual(repos.calls.history[0], { slug: 'goverment', page: 2, limit: 10, from: '2026-01-01', to: '2026-12-31' });
    assert.equal((await get(app, '/v1/lotteries/goverment/results?limit=101', key())).statusCode, 400);
    assert.equal((await get(app, '/v1/lotteries/goverment/results?page=0', key())).statusCode, 400);
    assert.equal((await get(app, '/v1/lotteries/goverment/results?from=2026-12-31&to=2026-01-01', key())).statusCode, 400);
  });

  test('responses are cached briefly so polling clients do not hammer the database', async () => {
    const { app, repos } = await makeApp();
    await get(app, '/v1/results/latest', key());
    await get(app, '/v1/results/latest', key());
    assert.equal(repos.calls.latestPerLottery, 1);
  });

  test('an unknown route is a 404 NOT_FOUND envelope', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/nothing-here', key());
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error.code, 'NOT_FOUND');
  });
});

describe('failures and health', () => {
  test('a database failure is a 500 INTERNAL_ERROR without internal details', async () => {
    const { app } = await makeApp({ repos: fakeRepos({ failing: true }), env: { REQUIRE_API_KEY: 'false' } });
    const res = await get(app, '/v1/results/latest');
    assert.equal(res.statusCode, 500);
    assert.equal(res.json().ok, false);
    assert.equal(res.json().error.code, 'INTERNAL_ERROR');
    assert.ok(!res.body.includes('ECONNREFUSED') && !res.body.includes('secret detail'));
  });

  test('health is public and ok when the DB is up and polling is fresh', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/v1/health');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().data.status, 'ok');
    assert.equal(res.json().data.db, 'up');
    assert.equal(res.headers['cache-control'], 'no-store');
  });

  test('health is 503 with db "down" when the DB is unreachable', async () => {
    const { app } = await makeApp({ repos: fakeRepos({ pingFails: true }) });
    const res = await get(app, '/v1/health');
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().data.db, 'down');
    assert.equal(res.json().data.status, 'down');
  });

  test('health stays ok through a quiet gap between draws (6 min since the last poll)', async () => {
    const quiet = [{ job: 'poll-latest', lastSuccessAt: new Date(NOW.getTime() - 6 * 60000), lastErrorAt: null, lastError: null, lastStats: null }];
    const { app } = await makeApp({ repos: fakeRepos({ jobs: quiet }) });
    assert.equal((await get(app, '/v1/health')).json().data.status, 'ok');
  });

  test('health is degraded when the last successful poll is older than the longest planned gap (13 min)', async () => {
    const stale = [{ job: 'poll-latest', lastSuccessAt: new Date(NOW.getTime() - 13 * 60000), lastErrorAt: NOW, lastError: 'HTTP 503', lastStats: null }];
    const { app } = await makeApp({ repos: fakeRepos({ jobs: stale }) });
    const res = await get(app, '/v1/health');
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().data.status, 'degraded');
    assert.equal(res.json().data.jobs['poll-latest'].lastErrorAt, NOW.toISOString());
  });

  test('the public docs never name the data source; with PUBLIC_URL they point at the real address', async () => {
    const { app } = await makeApp();
    const doc = (await get(app, '/openapi.json')).body;
    assert.doesNotMatch(doc, /exphuay/i);
    assert.equal(JSON.parse(doc).servers, undefined, 'no server list without PUBLIC_URL');
    const { app: real } = await makeApp({ env: { PUBLIC_URL: 'https://lotto.example.com' } });
    assert.deepEqual((await get(real, '/openapi.json')).json().servers, [{ url: 'https://lotto.example.com' }]);
  });

  test('health stays ok while new results keep arriving, even when the poll is paused', async () => {
    const stale = [{ job: 'poll-latest', lastSuccessAt: new Date(NOW.getTime() - 3 * 3600000), lastErrorAt: NOW, lastError: 'x', lastStats: null }];
    const fresh = await makeApp({ repos: fakeRepos({ jobs: stale, lastResultAt: new Date(NOW.getTime() - 20 * 60000) }) });
    const body = (await get(fresh.app, '/v1/health')).json().data;
    assert.deepEqual([body.status, body.lastResultAgeSec], ['ok', 1200]);
    const old = await makeApp({ repos: fakeRepos({ jobs: stale, lastResultAt: new Date(NOW.getTime() - 3 * 3600000) }) });
    assert.equal((await get(old.app, '/v1/health')).json().data.status, 'degraded');
  });

  test('public health never shows error messages kept inside job stats (old rows included)', async () => {
    const jobs = [{ job: 'sync-history', lastSuccessAt: NOW, lastErrorAt: null, lastError: null,
      lastStats: { pages: 3, errors: [{ slug: 'x', message: 'HTTP 404 from https://source.example/backward/x' }] } }];
    const { app } = await makeApp({ repos: fakeRepos({ jobs }) });
    const res = await get(app, '/v1/health');
    assert.doesNotMatch(res.body, /source\.example|HTTP 404/);
    assert.equal(res.json().data.jobs['sync-history'].lastStats.errors, 1);
  });

  test('public health never reveals internal error messages', async () => {
    const failing = [{ job: 'poll-latest', lastSuccessAt: null, lastErrorAt: NOW, lastError: 'connect ECONNREFUSED 10.0.0.5:3306', lastStats: null }];
    const { app } = await makeApp({ repos: fakeRepos({ jobs: failing }) });
    const res = await get(app, '/v1/health');
    assert.ok(!res.body.includes('ECONNREFUSED') && !res.body.includes('10.0.0.5'), res.body);
  });

  test('health probes the database at most once per 5 seconds', async () => {
    let t = NOW.getTime();
    const repos = fakeRepos();
    let pings = 0;
    const ping = repos.ping;
    repos.ping = async () => { pings += 1; return ping(); };
    const { app } = await makeApp({ repos, now: () => new Date(t) });
    await get(app, '/v1/health');
    await get(app, '/v1/health');
    assert.equal(pings, 1);
    t += 5000;
    await get(app, '/v1/health');
    assert.equal(pings, 2);
  });

  test('a database outage seen by health is also cached (no reconnect storm)', async () => {
    const repos = fakeRepos({ pingFails: true });
    let pings = 0;
    const ping = repos.ping;
    repos.ping = async () => { pings += 1; return ping(); };
    const { app } = await makeApp({ repos });
    assert.equal((await get(app, '/v1/health')).statusCode, 503);
    assert.equal((await get(app, '/v1/health')).statusCode, 503);
    assert.equal(pings, 1);
  });

  test('the OpenAPI document lists the public endpoints', async () => {
    const { app } = await makeApp();
    const res = await get(app, '/openapi.json');
    assert.equal(res.statusCode, 200);
    const paths = Object.keys(res.json().paths);
    for (const p of ['/v1/results/latest', '/v1/results', '/v1/lotteries', '/v1/lotteries/{slug}', '/v1/lotteries/{slug}/results', '/v1/types', '/v1/health']) {
      assert.ok(paths.includes(p), `missing ${p}`);
    }
  });
});
