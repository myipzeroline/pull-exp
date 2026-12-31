import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { runMigrations } from '../../src/db/migrate.js';
import { createRepos } from '../../src/db/index.js';
import { createAuth } from '../../src/console/auth.js';
import { buildApp } from '../../src/api/app.js';
import { loadConfig } from '../../src/config.js';
import { createVault, totpAt } from '../../src/lib/security.js';
import { todayBangkok } from '../../src/lib/time.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

const SECRET = randomBytes(32).toString('base64');
const PASSWORD = 'Correct-pass-123';

/** The whole app (public API + console) over one rolled-back connection. */
async function consoleApp(conn, env = {}) {
  const config = loadConfig({ ...process.env, CONSOLE_SECRET: SECRET, LOG_LEVEL: 'silent', REQUIRE_ADMIN_2FA: 'false', ...env });
  const repos = createRepos(conn);
  const auth = createAuth({ db: conn, vault: createVault(SECRET), audit: repos.audit, settings: config.console });
  const app = await buildApp({ config, repos, auth, logger: false });
  return { app, auth, repos };
}

/** A signed-in client: keeps the session cookie and sends the CSRF header on changes. */
function client(app) {
  const c = { cookie: '', csrf: '' };
  c.req = (method, url, body, headers = {}) => app.inject({
    method, url: `/admin/api${url}`,
    headers: { ...(c.cookie ? { cookie: c.cookie } : {}), ...(method !== 'GET' ? { 'x-csrf-token': c.csrf } : {}), ...headers },
    ...(method !== 'GET' ? { payload: body ?? {} } : {}),
  });
  c.login = async (email, password) => {
    const res = await c.req('POST', '/login', { email, password });
    const set = res.headers['set-cookie'];
    if (set) c.cookie = String(set).split(';')[0];
    if (res.statusCode === 200 && !res.json().data.mfaRequired) {
      const me = await c.req('GET', '/me');
      if (me.statusCode === 200) c.csrf = me.json().data.csrf;
    }
    return res;
  };
  return c;
}

/** An admin who already changed the one-time password. */
async function readyUser(auth, { email = 'zz-admin@example.com', role = 'admin' } = {}) {
  const { user, password } = await auth.createUser({ email, name: `ทดสอบ ${role}`, role }, null, null);
  const { token } = await auth.login({ email, password });
  const s = await auth.authenticate(token);
  await auth.changePassword(s.user, password, PASSWORD, { keepSession: s.session.id });
  await auth.logout(token);
  return user;
}

describe('console API', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('sign-in sets an HttpOnly SameSite=Strict cookie; /me needs it', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      await readyUser(auth);
      const c = client(app);
      assert.equal((await c.req('GET', '/me')).statusCode, 401);
      const bad = await c.login('zz-admin@example.com', 'wrong-pass-9');
      assert.equal(bad.statusCode, 401);
      assert.equal(bad.json().error.code, 'invalid_credentials');
      const res = await c.login('zz-admin@example.com', PASSWORD);
      assert.equal(res.statusCode, 200);
      const cookie = String(res.headers['set-cookie']);
      assert.match(cookie, /^zl_sid=[^;]+; Path=\/; HttpOnly; SameSite=Strict;/);
      const me = await c.req('GET', '/me');
      assert.equal(me.statusCode, 200);
      assert.equal(me.json().data.user.email, 'zz-admin@example.com');
      assert.match(me.headers['cache-control'], /no-store/);
      await app.close();
    });
  });

  test('changes need the CSRF header and a same-site Origin', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const noCsrf = await c.req('POST', '/keys', { name: 'zz-key' }, { 'x-csrf-token': '' });
      assert.equal(noCsrf.statusCode, 403);
      assert.equal(noCsrf.json().error.code, 'csrf');
      const foreign = await c.req('POST', '/keys', { name: 'zz-key' }, { origin: 'https://evil.example' });
      assert.equal(foreign.statusCode, 403);
      assert.equal(foreign.json().error.code, 'bad_origin');
      const ok = await c.req('POST', '/keys', { name: 'zz-key' }, { origin: 'http://localhost:80', host: 'localhost:80' });
      assert.equal(ok.statusCode, 200);
      await app.close();
    });
  });

  test('a key created in the console is shown once, listed by prefix, works on /v1, and can be revoked', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const created = await c.req('POST', '/keys', { name: 'zz-เว็บทดสอบ', allowedOrigins: ['https://a.example'], rateLimitPerMin: 300 });
      assert.equal(created.statusCode, 200);
      const { id, key, prefix } = created.json().data;
      assert.match(key, /^lt_/);
      const list = (await c.req('GET', '/keys')).json().data;
      const row = list.find((k) => k.id === id);
      assert.equal(row.prefix, prefix);
      assert.equal(row.key, undefined, 'the full key is never listed');
      assert.deepEqual(row.allowedOrigins, ['https://a.example']);
      const v1 = await app.inject({ method: 'GET', url: '/v1/types', headers: { 'x-api-key': key } });
      assert.equal(v1.statusCode, 200);
      const edited = await c.req('PATCH', `/keys/${id}`, { rateLimitPerMin: null, allowedOrigins: [] });
      assert.equal(edited.statusCode, 200);
      assert.deepEqual([edited.json().data.rateLimitPerMin, edited.json().data.allowedOrigins], [null, []]);
      assert.equal((await c.req('POST', `/keys/${id}/revoke`)).statusCode, 200);
      assert.equal((await c.req('GET', '/keys')).json().data.find((k) => k.id === id).isActive, false);
      assert.equal((await c.req('POST', `/keys/${id}/revoke`)).statusCode, 404, 'already revoked');
      const audit = (await c.req('GET', '/audit?limit=20')).json().data;
      const actions = audit.filter((r) => r.actorLabel === 'zz-admin@example.com').map((r) => r.action);
      for (const a of ['key.create', 'key.update', 'key.revoke']) assert.ok(actions.includes(a), `${a} missing from ${actions}`);
      const bad = await c.req('POST', '/keys', { name: 'zz-bad', allowedOrigins: ['not a url'] });
      assert.equal(bad.statusCode, 400);
      assert.equal(bad.json().error.code, 'invalid_origin');
      await app.close();
    });
  });

  test('a viewer can read but not change, and never sees the team page', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      await readyUser(auth, { email: 'zz-viewer@example.com', role: 'viewer' });
      const c = client(app);
      await c.login('zz-viewer@example.com', PASSWORD);
      assert.equal((await c.req('GET', '/keys')).statusCode, 200);
      assert.equal((await c.req('GET', '/overview')).statusCode, 200);
      const create = await c.req('POST', '/keys', { name: 'zz-nope' });
      assert.equal(create.statusCode, 403);
      assert.equal(create.json().error.code, 'forbidden');
      assert.equal((await c.req('GET', '/users')).statusCode, 403);
      await app.close();
    });
  });

  test('a one-time password must be changed before anything else', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      const { password } = await auth.createUser({ email: 'zz-fresh@example.com', name: 'ใหม่', role: 'admin' }, null, null);
      const c = client(app);
      await c.login('zz-fresh@example.com', password);
      assert.equal((await c.req('GET', '/me')).json().data.user.mustChangePassword, true);
      const blocked = await c.req('GET', '/overview');
      assert.equal(blocked.statusCode, 403);
      assert.equal(blocked.json().error.code, 'password_change_required');
      assert.equal((await c.req('POST', '/me/password', { current: password, next: 'Brand-new-pass-1' })).statusCode, 200);
      assert.equal((await c.req('GET', '/overview')).statusCode, 200);
      await app.close();
    });
  });

  test('two-factor: setup shows a QR, then sign-in asks for the code', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const setup = (await c.req('POST', '/me/totp/setup')).json().data;
      assert.match(setup.qr, /^data:image\/svg\+xml;base64,/);
      assert.equal((await c.req('POST', '/me/totp/enable', { code: totpAt(setup.secret, Math.floor(Date.now() / 30000)) })).statusCode, 200);
      await c.req('POST', '/logout');
      const second = client(app);
      const res = await second.login('zz-admin@example.com', PASSWORD);
      assert.equal(res.json().data.mfaRequired, true);
      const me = await second.req('GET', '/me');
      assert.equal(me.statusCode, 401);
      assert.equal(me.json().error.code, 'mfa_required');
      // the code of the next step (the enable call used the current one)
      const next = totpAt(setup.secret, Math.floor(Date.now() / 30000) + 1);
      assert.equal((await second.req('POST', '/login/totp', { code: next })).statusCode, 200);
      assert.equal((await second.req('GET', '/me')).statusCode, 200);
      await app.close();
    });
  });

  test('admins manage teammates; the last admin cannot demote themselves', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      const me = await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const created = await c.req('POST', '/users', { email: 'zz-mate@example.com', name: 'เพื่อนร่วมทีม', role: 'viewer' });
      assert.equal(created.statusCode, 200);
      assert.ok(created.json().data.password.length >= 10);
      const mateId = created.json().data.user.id;
      assert.equal((await c.req('PATCH', `/users/${mateId}`, { role: 'admin' })).json().data.role, 'admin');
      assert.ok((await c.req('POST', `/users/${mateId}/reset-password`)).json().data.password);
      if ((await auth.countActiveAdmins()) === 2) {
        await c.req('PATCH', `/users/${mateId}`, { isActive: false });
        const self = await c.req('PATCH', `/users/${me.id}`, { role: 'viewer' });
        assert.equal(self.statusCode, 409);
        assert.equal(self.json().error.code, 'last_admin');
      }
      await app.close();
    });
  });

  test('overview, lotteries, results and jobs answer for a signed-in user', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn);
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const ov = (await c.req('GET', '/overview')).json().data;
      assert.ok(['ok', 'degraded'].includes(ov.health.status));
      assert.match(ov.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(typeof ov.counts.lotteries, 'number');
      assert.ok(Array.isArray(ov.today));
      const lotteries = await c.req('GET', '/lotteries');
      assert.equal(lotteries.statusCode, 200);
      assert.ok(Array.isArray(lotteries.json().data));
      assert.equal((await c.req('GET', '/results?date=2026-02-30')).statusCode, 400);
      assert.equal((await c.req('GET', '/lotteries/zz-none')).statusCode, 404);
      const receiver = (await c.req('GET', '/receiver')).json().data;
      assert.equal(typeof receiver.telegram.configured, 'boolean');
      assert.equal((await c.req('GET', '/jobs')).statusCode, 404, 'the old scraper page is gone');
      await app.close();
    });
  });

  test('sign-in attempts are throttled per address', async () => {
    await withRollback(pool, async (conn) => {
      const { app } = await consoleApp(conn);
      const c = client(app);
      let last;
      for (let i = 0; i < 11; i++) last = await c.req('POST', '/login', { email: 'zz-throttle@example.com', password: 'x' });
      assert.equal(last.statusCode, 429);
      assert.equal(last.json().error.code, 'RATE_LIMITED');
      await app.close();
    });
  });
});

describe('console API: receiver status', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('the receiver page shows which worker reads Telegram and its state', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn);
      await readyUser(auth);
      await conn.query("DELETE FROM worker_leases WHERE name = 'scraper'"); // rolled back: hides a real worker's row
      const telegram = { configured: true, connected: true, fillIn: true, lastPostAt: null, lastError: null, handled: 0 };
      await repos.leases.acquire('scraper', 'zz-host:1:abc', { ttlMs: 180000, now: new Date(), state: { telegram } });
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const data = (await c.req('GET', '/receiver')).json().data;
      assert.deepEqual([data.worker.holder, data.worker.active], ['zz-host:1:abc', true]);
      assert.equal(data.telegram.state.connected, true);
      assert.doesNotMatch(JSON.stringify(data), /pollInterval|historyInterval|coolingDown/i, 'nothing about the old scraper');
      await app.close();
    });
  });

  test('the receiver page shows the Telegram reader (today, recent posts) without naming the channel', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn, { TG_API_ID: '1', TG_API_HASH: 'x', TG_SOURCE_CHANNEL: 'zz_channel', TG_FILL_IN: 'false' });
      await readyUser(auth);
      await conn.query("DELETE FROM worker_leases WHERE name = 'scraper'");
      // the worker's own mode counts (this console may run on another machine with another .env)
      const telegram = { connected: true, fillIn: true, lastPostAt: new Date().toISOString(), lastError: null, handled: 2 };
      await repos.leases.acquire('scraper', 'zz-host:1:abc', { ttlMs: 180000, now: new Date(), state: { telegram } });
      await repos.lotteries.upsertMany([{ slug: 'zz-test-tgc', sourceId: null, code: null, nameTh: 'ทดสอบเทเลแกรม', type: 'zztest', flag: null, drawTime: '16:00', sourceUrl: null, isActive: true, sortOrder: 900 }]);
      const at = new Date();
      await repos.telegramPosts.record({ channel: 'zz_channel', messageId: 1, postedAt: at, status: 'read', title: 'x', lotterySlug: 'zz-test-tgc', drawDate: '2026-12-31', topNumber: '484', bottomNumber: '80' });
      await repos.telegramPosts.record({ channel: 'zz_channel', messageId: 2, postedAt: at, status: 'skipped', reason: 'ชื่อหวยไม่ชัด' });
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const tg = (await c.req('GET', '/receiver')).json().data.telegram;
      assert.deepEqual([tg.configured, tg.fillIn, tg.state.connected], [true, true, true]);
      assert.deepEqual([tg.today.read, tg.today.skipped, tg.today.total], [1, 1, 2]);
      assert.deepEqual(tg.recent.map((r) => [r.status, r.name ?? null]), [['skipped', null], ['read', 'ทดสอบเทเลแกรม']]);
      assert.doesNotMatch(JSON.stringify(tg), /zz_channel/);
      await app.close();
    });
  });

  test('a skipped post shows the numbers read from it; an admin picks its lottery and the result is stored', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn, { TG_API_ID: '1', TG_API_HASH: 'x', TG_SOURCE_CHANNEL: 'zz_channel' });
      await readyUser(auth);
      await readyUser(auth, { email: 'zz-viewer@example.com', role: 'viewer' });
      await repos.lotteries.upsertMany([{ slug: 'zz-test-as', sourceId: null, code: null, nameTh: 'ทดสอบเลือกหวย', type: 'zztest', flag: null, drawTime: '15:30', sourceUrl: null, isActive: true, sortOrder: 900 }]);
      const at = new Date(Date.now() - 60000);
      await repos.telegramPosts.record({ channel: 'zz_channel', messageId: 501, postedAt: at, status: 'skipped', title: 'AY VIP', reason: 'ชื่อหวยไม่ชัด (อ่านได้ "AY VIP")',
        ocrText: 'uA VIP\nล 3ตัวบน\n239 )\nล 2ตัวล่าง\n47 |\nผลรางวัลโดย zz_channel.com' });
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const listed = (await c.req('GET', '/receiver')).json().data.telegram.recent.find((r) => r.messageId === 501);
      assert.deepEqual(listed.read, { top: '239', bottom: '47' });
      assert.equal(listed.ocrText, undefined, 'the OCR text (it credits the channel) is never sent');
      const v = client(app);
      await v.login('zz-viewer@example.com', PASSWORD);
      const body = { slug: 'zz-test-as', date: '2026-12-30', top: '239', bottom: '47', reason: 'ตรวจกับรูปในกลุ่มแล้ว' };
      assert.equal((await v.req('POST', '/receiver/posts/1/501/assign', body)).statusCode, 403);
      assert.equal((await c.req('POST', '/receiver/posts/1/999999/assign', body)).statusCode, 404);
      assert.equal((await c.req('POST', '/receiver/posts/1/501/assign', { ...body, slug: 'zz-test-none' })).statusCode, 404);
      const res = await c.req('POST', '/receiver/posts/1/501/assign', body);
      assert.equal(res.statusCode, 200);
      const d = await repos.draws.get('zz-test-as', '2026-12-30');
      assert.deepEqual([d.topNumber, d.bottomNumber, d.locked, d.origin], ['239', '47', true, 'manual']);
      const post = (await repos.telegramPosts.recent({ channel: 'zz_channel', limit: 5 })).find((r) => r.messageId === 501);
      assert.deepEqual([post.status, post.lotterySlug, post.drawDate, post.topNumber], ['inserted', 'zz-test-as', '2026-12-30', '239']);
      assert.ok((await c.req('GET', '/audit?limit=5')).json().data.some((r) => r.action === 'draw.telegram_assign'));
      assert.equal((await c.req('POST', '/receiver/posts/1/501/assign', body)).statusCode, 409, 'stored already');
      await repos.telegramPosts.record({ channel: 'zz_channel', messageId: 502, postedAt: at, status: 'skipped', reason: 'x' });
      assert.equal((await c.req('POST', '/receiver/posts/1/502/assign', body)).statusCode, 409, 'that draw has a result: correct it on the lottery page instead');
      await app.close();
    });
  });

  test('two channels: each has its own numbers by position (never its name); a compare-only one is marked', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn, { TG_API_ID: '1', TG_API_HASH: 'x', TG_SOURCE_CHANNEL: 'zz_first,zz_second', TG_COMPARE_ONLY: 'zz_second' });
      await readyUser(auth);
      const at = new Date();
      await repos.telegramPosts.record({ channel: 'zz_first', messageId: 1, postedAt: at, status: 'inserted', topNumber: '484', bottomNumber: '80' });
      await repos.telegramPosts.record({ channel: 'zz_second', messageId: 1, postedAt: new Date(at.getTime() + 1000), status: 'confirmed', topNumber: '65484', bottomNumber: '80' });
      await repos.telegramPosts.record({ channel: 'zz_second', messageId: 2, postedAt: new Date(at.getTime() + 2000), status: 'skipped', reason: 'x', ocrText: 'ทดสอบ\n3ตัวบน 111\n2ตัวล่าง 22' });
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const tg = (await c.req('GET', '/receiver')).json().data.telegram;
      assert.deepEqual(tg.sources.map((x) => [x.index, x.compareOnly, x.today.total]), [[1, false, 1], [2, true, 2]]);
      assert.deepEqual([tg.today.inserted, tg.today.confirmed, tg.today.skipped, tg.today.total], [1, 1, 1, 3], 'all channels together');
      assert.deepEqual(tg.recent.map((r) => [r.source, r.messageId, r.status]), [[2, 2, 'skipped'], [2, 1, 'confirmed'], [1, 1, 'inserted']], 'newest first');
      assert.deepEqual(tg.recent[0].read, { top: '111', bottom: '22' });
      assert.doesNotMatch(JSON.stringify(tg), /zz_first|zz_second/);
      assert.equal((await c.req('POST', '/receiver/posts/3/2/assign', { slug: 'x', date: '2026-12-30', top: '111', bottom: '22', reason: 'ทดสอบ' })).statusCode, 404, 'no channel 3');
      await app.close();
    });
  });

  test('overview: a lottery past its draw time with no result is listed as overdue', async () => {
    await withRollback(pool, async (conn) => {
      const now = () => new Date('2026-12-31T21:15:00+07:00'); // a Thursday
      const config = loadConfig({ ...process.env, CONSOLE_SECRET: SECRET, LOG_LEVEL: 'silent', REQUIRE_ADMIN_2FA: 'false' });
      const repos = createRepos(conn);
      const auth = createAuth({ db: conn, vault: createVault(SECRET), audit: repos.audit, settings: config.console });
      const app = await buildApp({ config, repos, auth, logger: false, now });
      await readyUser(auth);
      const lot = (slug, drawTime) => ({ slug, sourceId: null, code: null, nameTh: `ทดสอบ ${slug}`, type: 'zztest', flag: null, drawTime, sourceUrl: null, isActive: true, sortOrder: 900 });
      await repos.lotteries.upsertMany([lot('zz-test-od1', '20:30'), lot('zz-test-od2', '20:30')]);
      for (const d of ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24']) {
        for (const slug of ['zz-test-od1', 'zz-test-od2']) await repos.draws.fillIn({ slug, drawDate: d, drawTime: '20:30', topNumber: '484', bottomNumber: '80' });
      }
      await repos.draws.fillIn({ slug: 'zz-test-od2', drawDate: '2026-12-31', drawTime: '20:30', topNumber: '111', bottomNumber: '22' });
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const ov = (await c.req('GET', '/overview')).json().data;
      const mine = ov.overdue.items.filter((i) => i.slug.startsWith('zz-test-od'));
      assert.deepEqual(mine.map((i) => [i.slug, i.drawDate, i.drawTime, i.lateMin]), [['zz-test-od1', '2026-12-31', '20:30', 45]]);
      assert.ok(Array.isArray(ov.overdue.holidays));
      await app.close();
    });
  });

  test('overview: freshness comes from arriving results, fill-ins carry their origin, open mismatches are listed', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn, { TG_API_ID: '1', TG_API_HASH: 'x', TG_SOURCE_CHANNEL: 'zz_channel' });
      await readyUser(auth);
      const lot = (slug) => ({ slug, sourceId: null, code: null, nameTh: `ทดสอบ ${slug}`, type: 'zztest', flag: null, drawTime: '16:00', sourceUrl: null, isActive: true, sortOrder: 900 });
      await repos.lotteries.upsertMany([lot('zz-test-ov1'), lot('zz-test-ov2')]);
      const today = todayBangkok(new Date());
      await repos.draws.fillIn({ slug: 'zz-test-ov1', drawDate: today, drawTime: '16:00', topNumber: '484', bottomNumber: '80' });
      await repos.draws.upsertMany([{ slug: 'zz-test-ov2', drawDate: today, drawTime: '16:00', topNumber: '999', bottomNumber: '11', sourceId: null, sourceUpdatedAt: null, nameTh: 'ทดสอบ zz-test-ov2', type: 'zztest', flag: null }]);
      await repos.telegramPosts.record({ channel: 'zz_channel', messageId: 77, postedAt: new Date(), status: 'mismatch', lotterySlug: 'zz-test-ov2', drawDate: today, topNumber: '182', bottomNumber: '19', storedTop: '999', storedBottom: '11' });
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const ov = (await c.req('GET', '/overview')).json().data;
      assert.equal(ov.health.status, 'ok', 'a result just arrived');
      assert.equal(ov.jobs, undefined, 'no scraper jobs any more');
      assert.equal(ov.today.find((r) => r.slug === 'zz-test-ov1').origin, 'telegram');
      assert.deepEqual(ov.telegramMismatches.map((m) => [m.slug, m.name, m.topNumber, m.storedTop]), [['zz-test-ov2', 'ทดสอบ zz-test-ov2', '182', '999']]);
      const hist = (await c.req('GET', '/lotteries/zz-test-ov1/results')).json().data.items;
      assert.equal(hist[0].origin, 'telegram');
      assert.doesNotMatch(JSON.stringify(ov), /zz_channel/);
      await app.close();
    });
  });

  test('/me tells the console the public address for API examples', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn, { PUBLIC_URL: 'https://lotto.example.com' });
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      assert.equal((await c.req('GET', '/me')).json().data.publicUrl, 'https://lotto.example.com');
      await app.close();
    });
  });
});

describe('console API: result corrections', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  const seed = async (repos) => {
    await repos.lotteries.upsertMany([{ slug: 'zz-test-k', sourceId: null, code: null, nameTh: 'ทดสอบแก้ผล', type: 'zztest', flag: 'thailand', drawTime: '16:00', sourceUrl: null, isActive: true, sortOrder: 900 }]);
    await repos.draws.upsertMany([{ slug: 'zz-test-k', drawDate: '2026-12-30', drawTime: '16:00', topNumber: '999999', bottomNumber: '11', sourceId: null, sourceUpdatedAt: null, nameTh: 'ทดสอบแก้ผล', type: 'zztest', flag: 'thailand' }]);
  };

  test('an admin overrides a wrong result with a reason; it is locked, logged and served', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn);
      await seed(repos);
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const res = await c.req('POST', '/draws/zz-test-k/2026-12-30/override', { top: '605203', bottom: '01', reason: 'ตรวจกับประกาศทางการแล้ว' });
      assert.equal(res.statusCode, 200);
      const d = (await c.req('GET', '/draws/zz-test-k/2026-12-30')).json().data;
      assert.deepEqual([d.number, d.bottom2, d.locked, d.revision], ['605203', '01', true, 2]);
      assert.equal(d.sourceTop, undefined, 'no other source to disagree with');
      assert.deepEqual(d.revisions.map((r) => [r.origin, r.oldTop, r.newTop]), [['manual', '999999', '605203']]);
      assert.equal((await c.req('GET', '/conflicts')).statusCode, 404);
      const ov = (await c.req('GET', '/overview')).json().data;
      assert.ok(ov.corrections.some((x) => x.slug === 'zz-test-k'));
      assert.ok(Number.isInteger(ov.correctionsWeek) && ov.correctionsWeek >= 1, 'how many changes in 7 days (for the status line)');
      assert.equal(ov.conflicts, undefined);
      const audit = (await c.req('GET', '/audit?limit=10')).json().data.map((r) => r.action);
      assert.ok(audit.includes('draw.override'));
      const list = (await c.req('GET', '/corrections?limit=10')).json().data;
      assert.equal(list[0].slug, 'zz-test-k');
      await app.close();
    });
  });

  test('a correction is undone by correcting again (there is no other source to go back to)', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn);
      await seed(repos);
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      await c.req('POST', '/draws/zz-test-k/2026-12-30/override', { top: '605203', bottom: '01', reason: 'ทดสอบแก้ผล' });
      assert.equal((await c.req('POST', '/draws/zz-test-k/2026-12-30/unlock', { reason: 'ย้อนกลับ' })).statusCode, 404);
      await c.req('POST', '/draws/zz-test-k/2026-12-30/override', { top: '999999', bottom: '11', reason: 'ย้อนกลับเป็นเลขเดิม' });
      const d = (await c.req('GET', '/draws/zz-test-k/2026-12-30')).json().data;
      assert.deepEqual([d.number, d.bottom2, d.revisions.length], ['999999', '11', 2]);
      await app.close();
    });
  });

  test('viewers cannot change results; bad input is refused', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth, repos } = await consoleApp(conn);
      await seed(repos);
      await readyUser(auth);
      await readyUser(auth, { email: 'zz-viewer@example.com', role: 'viewer' });
      const v = client(app);
      await v.login('zz-viewer@example.com', PASSWORD);
      assert.equal((await v.req('POST', '/draws/zz-test-k/2026-12-30/override', { top: '1', bottom: '2', reason: 'ไม่มีสิทธิ์' })).statusCode, 403);
      assert.equal((await v.req('GET', '/draws/zz-test-k/2026-12-30')).statusCode, 200, 'viewers can look');
      const a = client(app);
      await a.login('zz-admin@example.com', PASSWORD);
      assert.equal((await a.req('POST', '/draws/zz-test-k/2026-12-30/override', { top: 'abc', bottom: '01', reason: 'ทดสอบ' })).statusCode, 400);
      assert.equal((await a.req('POST', '/draws/zz-test-k/2026-12-30/override', { top: '123', bottom: '01', reason: 'x' })).statusCode, 400, 'a reason is required');
      assert.equal((await a.req('POST', '/draws/zz-test-k/2026-02-30/override', { top: '123', bottom: '01', reason: 'วันที่ผิด' })).statusCode, 400);
      assert.equal((await a.req('POST', '/draws/zz-nope/2026-12-30/override', { top: '123', bottom: '01', reason: 'ไม่มีหวยนี้' })).statusCode, 404);
      assert.equal((await a.req('POST', '/draws/zz-test-k/2099-01-01/override', { top: '123', bottom: '01', reason: 'ยังไม่ถึงวัน' })).statusCode, 400, 'no results for future dates');
      assert.equal((await a.req('POST', '/draws/zz-test-k/2026-12-30/override', { top: '123', bottom: '01', reason: '     ' })).statusCode, 400, 'a blank reason is not a reason');
      assert.equal((await a.req('GET', '/draws/zz-test-k/2026-12-29')).statusCode, 404);
      await app.close();
    });
  });
});

describe('console API: required 2FA and recovery codes', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  const nowCode = (secret) => totpAt(secret, Math.floor(Date.now() / 30000));

  test('an admin without 2FA can only reach the setup until it is on; viewers are not forced', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn, { REQUIRE_ADMIN_2FA: 'true' });
      await readyUser(auth);
      await readyUser(auth, { email: 'zz-viewer@example.com', role: 'viewer' });
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const me = (await c.req('GET', '/me')).json().data;
      assert.deepEqual([me.user.mfaEnforced, me.user.totpEnabled, me.recoveryCodesLeft], [true, false, 0]);
      const blocked = await c.req('GET', '/overview');
      assert.equal(blocked.statusCode, 403);
      assert.equal(blocked.json().error.code, 'mfa_setup_required');
      const setup = await c.req('POST', '/me/totp/setup');
      assert.equal(setup.statusCode, 200);
      const enabled = await c.req('POST', '/me/totp/enable', { code: nowCode(setup.json().data.secret) });
      assert.equal(enabled.statusCode, 200);
      assert.equal(enabled.json().data.recoveryCodes.length, 10);
      assert.equal((await c.req('GET', '/overview')).statusCode, 200);

      const v = client(app);
      await v.login('zz-viewer@example.com', PASSWORD);
      assert.equal((await v.req('GET', '/overview')).statusCode, 200);
      assert.equal((await v.req('GET', '/me')).json().data.user.mfaEnforced, false);
      await app.close();
    });
  });

  test('a recovery code works once at the 2FA step; new codes need the password; admins cannot turn 2FA off', async () => {
    await withRollback(pool, async (conn) => {
      const { app, auth } = await consoleApp(conn, { REQUIRE_ADMIN_2FA: 'true' });
      await readyUser(auth);
      const c = client(app);
      await c.login('zz-admin@example.com', PASSWORD);
      const { secret } = (await c.req('POST', '/me/totp/setup')).json().data;
      const { recoveryCodes } = (await c.req('POST', '/me/totp/enable', { code: nowCode(secret) })).json().data;
      await c.req('POST', '/logout');

      const r = client(app);
      assert.equal((await r.login('zz-admin@example.com', PASSWORD)).json().data.mfaRequired, true);
      assert.equal((await r.req('POST', '/login/totp', { code: recoveryCodes[0] })).statusCode, 200);
      const me = (await r.req('GET', '/me')).json().data;
      r.csrf = me.csrf;
      assert.equal(me.recoveryCodesLeft, 9);
      assert.equal((await r.req('POST', '/me/recovery-codes', { password: 'wrong-pass-9' })).statusCode, 400);
      const fresh = await r.req('POST', '/me/recovery-codes', { password: PASSWORD });
      assert.equal(fresh.statusCode, 200);
      assert.equal(fresh.json().data.recoveryCodes.length, 10);
      const off = await r.req('POST', '/me/totp/disable', { password: PASSWORD });
      assert.equal(off.statusCode, 409);
      assert.equal(off.json().error.code, 'mfa_required');

      const again = client(app);
      await again.login('zz-admin@example.com', PASSWORD);
      assert.equal((await again.req('POST', '/login/totp', { code: recoveryCodes[0] })).statusCode, 401, 'a used code is refused');
      await app.close();
    });
  });
});
