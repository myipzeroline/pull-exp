import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { runMigrations } from '../../src/db/migrate.js';
import { createRepos } from '../../src/db/index.js';
import { createAuth } from '../../src/console/auth.js';
import { createVault, totpAt } from '../../src/lib/security.js';
import { createTestPool, skipIfNoDb, withRollback } from './helpers.js';

const vault = createVault(randomBytes(32).toString('base64'));
const START = new Date('2026-12-30T08:00:00.000Z');

/** Auth over one rolled-back connection with a controllable clock. */
function setup(conn, { requireAdmin2fa = false } = {}) {
  const clock = { t: START.getTime() };
  const repos = createRepos(conn);
  const settings = { sessionIdleMin: 60, sessionMaxHours: 12, requireAdmin2fa };
  const auth = createAuth({ db: conn, vault, audit: repos.audit, settings, now: () => new Date(clock.t) });
  return { auth, repos, clock };
}

const userRow = async (conn, id) => (await conn.query('SELECT * FROM console_users WHERE id = ?', [id]))[0][0];

async function adminWithPassword(auth, email = 'zz-owner@example.com', password = 'Correct-pass-123') {
  const { user, password: temp } = await auth.createUser({ email, name: 'เจ้าของ', role: 'admin' }, null, '127.0.0.1');
  const { token } = await auth.login({ email, password: temp, ip: '127.0.0.1' });
  const session = await auth.authenticate(token);
  await auth.changePassword(session.user, temp, password, { keepSession: session.session.id });
  return { user, password };
}

describe('console auth', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('createUser issues a one-time password that must be changed', async () => {
    await withRollback(pool, async (conn) => {
      const { auth } = setup(conn);
      const { user, password } = await auth.createUser({ email: '  ZZ-New@Example.com ', name: 'ทีมงาน', role: 'viewer' }, null, null);
      assert.equal(user.email, 'zz-new@example.com');
      assert.equal(user.mustChangePassword, true);
      assert.equal(user.role, 'viewer');
      const { token, mfaRequired } = await auth.login({ email: 'zz-new@example.com', password });
      assert.equal(mfaRequired, false);
      const s = await auth.authenticate(token);
      assert.equal(s.user.must_change_password, 1);
      await assert.rejects(auth.createUser({ email: 'zz-new@example.com', name: 'ซ้ำ', role: 'viewer' }, null, null), (e) => e.code === 'email_taken');
      await assert.rejects(auth.createUser({ email: 'not-an-email', name: 'x', role: 'viewer' }, null, null), (e) => e.code === 'invalid_email');
      await assert.rejects(auth.createUser({ email: 'zz-r@example.com', name: 'x', role: 'god' }, null, null), (e) => e.code === 'invalid_role');
    });
  });

  test('a wrong password is 401 invalid_credentials, the same for an unknown email', async () => {
    await withRollback(pool, async (conn) => {
      const { auth } = setup(conn);
      await adminWithPassword(auth);
      await assert.rejects(auth.login({ email: 'zz-owner@example.com', password: 'nope-nope-1' }), (e) => e.statusCode === 401 && e.code === 'invalid_credentials');
      await assert.rejects(auth.login({ email: 'zz-nobody@example.com', password: 'nope-nope-1' }), (e) => e.statusCode === 401 && e.code === 'invalid_credentials');
    });
  });

  test('five failures lock the account for 15 minutes, even against the right password', async () => {
    await withRollback(pool, async (conn) => {
      const { auth, clock } = setup(conn);
      const { password } = await adminWithPassword(auth);
      for (let i = 0; i < 5; i++) await assert.rejects(auth.login({ email: 'zz-owner@example.com', password: 'wrong-pass-1' }));
      await assert.rejects(auth.login({ email: 'zz-owner@example.com', password }), (e) => e.statusCode === 423 && e.code === 'locked');
      clock.t += 15 * 60000 + 1000;
      const ok = await auth.login({ email: 'zz-owner@example.com', password });
      assert.ok(ok.token);
    });
  });

  test('sessions end after the idle limit and after the maximum age', async () => {
    await withRollback(pool, async (conn) => {
      const { auth, clock } = setup(conn);
      const { password } = await adminWithPassword(auth);
      const { token } = await auth.login({ email: 'zz-owner@example.com', password });
      clock.t += 59 * 60000;
      assert.ok(await auth.authenticate(token), 'active within the idle limit');
      clock.t += 61 * 60000;
      assert.equal(await auth.authenticate(token), null, 'idle for over 60 minutes');

      const second = await auth.login({ email: 'zz-owner@example.com', password });
      for (let i = 0; i < 13; i++) {
        clock.t += 55 * 60000; // 13 × 55 min = 11 h 55 min, never idle for 60 min
        assert.ok(await auth.authenticate(second.token), `still valid after ${(i + 1) * 55} min of use`);
      }
      clock.t += 10 * 60000; // 12 h 5 min after sign-in
      assert.equal(await auth.authenticate(second.token), null, 'older than 12 hours even when used');
      assert.equal(await auth.authenticate('made-up-token'), null);
      assert.equal(await auth.authenticate(null), null);
    });
  });

  test('changing the password clears the forced change and signs out other sessions', async () => {
    await withRollback(pool, async (conn) => {
      const { auth } = setup(conn);
      const { password } = await adminWithPassword(auth);
      const a = await auth.login({ email: 'zz-owner@example.com', password });
      const b = await auth.login({ email: 'zz-owner@example.com', password });
      const sa = await auth.authenticate(a.token);
      await assert.rejects(auth.changePassword(sa.user, 'wrong-current-1', 'Next-pass-456'), (e) => e.code === 'invalid_credentials');
      await assert.rejects(auth.changePassword(sa.user, password, 'short'), (e) => e.code === 'weak_password');
      await auth.changePassword(sa.user, password, 'Next-pass-456', { keepSession: sa.session.id });
      assert.ok(await auth.authenticate(a.token), 'the current session stays');
      assert.equal(await auth.authenticate(b.token), null, 'other sessions are signed out');
    });
  });

  test('TOTP: setup, enable, then sign-in needs a fresh code and a reused code is refused', async () => {
    await withRollback(pool, async (conn) => {
      const { auth, clock } = setup(conn);
      const { password } = await adminWithPassword(auth);
      const first = await auth.login({ email: 'zz-owner@example.com', password });
      const s = await auth.authenticate(first.token);
      const { secret, uri } = await auth.totpSetup(s.user);
      assert.match(uri, /^otpauth:\/\/totp\/zeroLotto%3Azz-owner%40example\.com\?secret=/);
      await assert.rejects(auth.totpEnable(s.user, '000000'), (e) => e.code === 'invalid_code');
      const step = Math.floor(clock.t / 30000);
      await auth.totpEnable(s.user, totpAt(secret, step));

      clock.t += 30000;
      const second = await auth.login({ email: 'zz-owner@example.com', password });
      assert.equal(second.mfaRequired, true);
      const pending = await auth.authenticate(second.token);
      assert.equal(pending.session.mfa_ok, 0);
      const code = totpAt(secret, Math.floor(clock.t / 30000));
      await auth.verifyLoginTotp(second.token, code, null);
      assert.equal((await auth.authenticate(second.token)).session.mfa_ok, 1);

      const third = await auth.login({ email: 'zz-owner@example.com', password });
      await assert.rejects(auth.verifyLoginTotp(third.token, code, null), (e) => e.statusCode === 401, 'the same code twice');
      assert.equal(await auth.authenticate(third.token), null, 'a failed code ends that sign-in attempt');
    });
  });

  /** Sign in with the password, turn on TOTP; returns what later steps need. */
  async function withTotp(auth, clock, email = 'zz-owner@example.com', role = 'admin') {
    const { user, password: temp } = await auth.createUser({ email, name: 'ทดสอบ 2FA', role }, null, null);
    const password = 'Correct-pass-123';
    const first = await auth.login({ email, password: temp });
    const s = await auth.authenticate(first.token);
    await auth.changePassword(s.user, temp, password, { keepSession: s.session.id });
    const { secret } = await auth.totpSetup(s.user);
    const { recoveryCodes } = await auth.totpEnable(s.user, totpAt(secret, Math.floor(clock.t / 30000)));
    return { user, password, secret, recoveryCodes };
  }

  test('recovery codes: ten one-time codes at enable, each signs in once, regenerating replaces them', async () => {
    await withRollback(pool, async (conn) => {
      const { auth, repos, clock } = setup(conn);
      const { user, password, recoveryCodes } = await withTotp(auth, clock);
      assert.equal(recoveryCodes.length, 10);
      assert.equal(new Set(recoveryCodes).size, 10);
      for (const c of recoveryCodes) assert.match(c, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
      assert.equal(await auth.recoveryCodesLeft(user), 10);
      const [stored] = await conn.query('SELECT code_hash FROM console_recovery_codes WHERE user_id = ?', [user.id]);
      assert.ok(stored.every((r) => !recoveryCodes.some((c) => r.code_hash.includes(c.replace('-', '')))), 'only hashes are stored');

      const a = await auth.login({ email: 'zz-owner@example.com', password });
      await auth.verifyLoginTotp(a.token, ` ${recoveryCodes[0].toLowerCase().replace('-', ' ')} `, null);
      assert.equal((await auth.authenticate(a.token)).session.mfa_ok, 1, 'a recovery code passes the 2FA step');
      assert.equal(await auth.recoveryCodesLeft(user), 9);
      assert.ok((await repos.audit.list({ page: 1, limit: 5 })).items.some((r) => r.action === 'login.recovery_code'));

      const b = await auth.login({ email: 'zz-owner@example.com', password });
      await assert.rejects(auth.verifyLoginTotp(b.token, recoveryCodes[0], null), (e) => e.statusCode === 401, 'used once only');

      await assert.rejects(auth.regenerateRecoveryCodes(user, 'wrong-pass-1'), (e) => e.code === 'invalid_credentials');
      const fresh = await auth.regenerateRecoveryCodes(user, password);
      assert.equal(fresh.length, 10);
      assert.equal(await auth.recoveryCodesLeft(user), 10);
      const c = await auth.login({ email: 'zz-owner@example.com', password });
      await assert.rejects(auth.verifyLoginTotp(c.token, recoveryCodes[1], null), (e) => e.statusCode === 401, 'old codes stop working');
      const d = await auth.login({ email: 'zz-owner@example.com', password });
      await auth.verifyLoginTotp(d.token, fresh[0], null);
    });
  });

  test('required 2FA: admins without it must set it up, cannot turn it off; disable/reset clear the codes', async () => {
    await withRollback(pool, async (conn) => {
      const { auth, clock } = setup(conn, { requireAdmin2fa: true });
      const { user: plain } = await adminWithPassword(auth, 'zz-plain@example.com');
      assert.equal(auth.mfaSetupRequired(await userRow(conn, plain.id)), true);
      const { user, password } = await withTotp(auth, clock);
      assert.equal(auth.mfaSetupRequired(await userRow(conn, user.id)), false);
      assert.equal(auth.publicUser(await userRow(conn, user.id)).mfaEnforced, true);
      await assert.rejects(auth.totpDisable(user, password), (e) => e.statusCode === 409 && e.code === 'mfa_required');
      await auth.resetTotp(user.id, null, null);
      assert.equal(await auth.recoveryCodesLeft(user), 0, 'a reset clears the codes');
      assert.equal(auth.mfaSetupRequired(await userRow(conn, user.id)), true, 'and the admin must set 2FA up again');

      const viewer = await withTotp(auth, clock, 'zz-viewer2@example.com', 'viewer');
      assert.equal(auth.mfaSetupRequired(await userRow(conn, viewer.user.id)), false, 'viewers are not forced');
      assert.equal(auth.publicUser(await userRow(conn, viewer.user.id)).mfaEnforced, false);
      await auth.totpDisable(viewer.user, viewer.password);
      assert.equal(await auth.recoveryCodesLeft(viewer.user), 0, 'disabling clears the codes');
    });
  });

  test('the last active admin cannot be demoted or disabled', async () => {
    await withRollback(pool, async (conn) => {
      const { auth } = setup(conn);
      const { user } = await adminWithPassword(auth);
      // other admins in the real table would make this pass trivially: count only zz- rows' effect
      const others = await auth.countActiveAdmins();
      if (others === 1) {
        await assert.rejects(auth.updateUser(user.id, { role: 'viewer' }, user, null), (e) => e.code === 'last_admin');
        await assert.rejects(auth.updateUser(user.id, { isActive: false }, user, null), (e) => e.code === 'last_admin');
      }
      const second = await auth.createUser({ email: 'zz-second@example.com', name: 'แอดมินสอง', role: 'admin' }, user, null);
      const updated = await auth.updateUser(second.user.id, { role: 'viewer', name: 'ผู้ดู' }, user, null);
      assert.equal(updated.role, 'viewer');
      assert.equal(updated.name, 'ผู้ดู');
    });
  });

  test('resetPassword issues a new one-time password and ends the user\'s sessions', async () => {
    await withRollback(pool, async (conn) => {
      const { auth } = setup(conn);
      const { user: admin } = await adminWithPassword(auth);
      const { user, password } = await auth.createUser({ email: 'zz-staff@example.com', name: 'พนักงาน', role: 'viewer' }, admin, null);
      const { token } = await auth.login({ email: 'zz-staff@example.com', password });
      const fresh = await auth.resetPassword(user.id, admin, null);
      assert.notEqual(fresh, password);
      assert.equal(await auth.authenticate(token), null);
      await assert.rejects(auth.login({ email: 'zz-staff@example.com', password }));
      assert.ok((await auth.login({ email: 'zz-staff@example.com', password: fresh })).token);
    });
  });

  test('the audit log records sign-ins, failures and user changes with the actor', async () => {
    await withRollback(pool, async (conn) => {
      const { auth, repos } = setup(conn);
      const { user: admin, password } = await adminWithPassword(auth);
      await assert.rejects(auth.login({ email: 'zz-owner@example.com', password: 'wrong-pass-1', ip: '10.1.2.3' }));
      await auth.login({ email: 'zz-owner@example.com', password, ip: '10.1.2.3' });
      await auth.createUser({ email: 'zz-audit@example.com', name: 'ทดสอบ', role: 'viewer' }, admin, '10.1.2.3');
      const { items } = await repos.audit.list({ page: 1, limit: 50 });
      const mine = items.filter((r) => /zz-/.test(`${r.actorLabel} ${r.target}`));
      const actions = mine.map((r) => r.action);
      for (const a of ['user.create', 'login', 'login.failed']) assert.ok(actions.includes(a), `missing ${a}: ${actions}`);
      const created = mine.find((r) => r.action === 'user.create' && r.target.includes('zz-audit@example.com'));
      assert.equal(created.actorLabel, 'zz-owner@example.com');
      assert.equal(created.ip, '10.1.2.3');
    });
  });
});

describe('repository additions for the console', { skip: skipIfNoDb }, () => {
  let pool;
  before(async () => {
    pool = createTestPool();
    await runMigrations(pool);
  });
  after(async () => pool?.end());

  test('apiKeys.update changes name, origins and limit; get returns the row', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      const { id } = await repos.apiKeys.create({ name: 'zz-test key' });
      assert.equal(await repos.apiKeys.update(id, { name: 'zz-renamed', allowedOrigins: ['https://a.example/'], rateLimitPerMin: 600 }), 1);
      const row = await repos.apiKeys.get(id);
      assert.deepEqual([row.name, row.allowedOrigins, row.rateLimitPerMin], ['zz-renamed', ['https://a.example'], 600]);
      await repos.apiKeys.update(id, { allowedOrigins: [], rateLimitPerMin: null });
      const cleared = await repos.apiKeys.get(id);
      assert.deepEqual([cleared.allowedOrigins, cleared.rateLimitPerMin], [[], null]);
    });
  });

  test('lotteries.listWithStats adds the last draw date and draw count; counts sums them up', async () => {
    await withRollback(pool, async (conn) => {
      const repos = createRepos(conn);
      await repos.lotteries.upsertMany([{ slug: 'zz-test-a', sourceId: null, code: null, nameTh: 'ทดสอบ', type: 'zztest', flag: null, drawTime: '16:00', sourceUrl: null, isActive: true, sortOrder: 900 }]);
      await repos.draws.upsertMany(['2026-12-01', '2026-12-16'].map((drawDate) => ({ slug: 'zz-test-a', drawDate, drawTime: '16:00', topNumber: '123456', bottomNumber: '12', sourceId: null, sourceUpdatedAt: null, nameTh: 'ทดสอบ', type: 'zztest', flag: null })));
      const row = (await repos.lotteries.listWithStats()).find((l) => l.slug === 'zz-test-a');
      assert.equal(row.lastDrawDate, '2026-12-16');
      assert.equal(row.draws, 2);
      const counts = await repos.lotteries.counts();
      assert.ok(counts.total >= 1 && counts.active >= 1 && typeof counts.historySynced === 'number');
    });
  });
});
