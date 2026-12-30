import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { runMigrations } from '../../src/db/migrate.js';
import { createRepos } from '../../src/db/index.js';
import { createAuth } from '../../src/console/auth.js';
import { buildApp } from '../../src/api/app.js';
import { loadConfig } from '../../src/config.js';
import { createVault, totpAt } from '../../src/lib/security.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

const SECRET = randomBytes(32).toString('base64');
const PASSWORD = 'Correct-pass-123';

/** The whole app (public API + console) over one rolled-back connection. */
async function consoleApp(conn, env = {}) {
  const config = loadConfig({ ...process.env, CONSOLE_SECRET: SECRET, LOG_LEVEL: 'silent', ...env });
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
      const jobs = (await c.req('GET', '/jobs')).json().data;
      assert.equal(typeof jobs.source.pollIntervalSec, 'number');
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
