import { ApiError } from '../api/errors.js';
import {
  canonicalRecoveryCode, dummyPasswordCheck, hashPassword, newRecoveryCode, newTotpSecret, otpauthUri, passwordProblem,
  randomToken, sha256hex, temporaryPassword, verifyPassword, verifyTotp,
} from '../lib/security.js';

export const ROLES = ['admin', 'viewer'];
const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;
const TOUCH_EVERY_MS = 60_000;
const ISSUER = 'zeroLotto';
const RECOVERY_CODES = 10;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;

const normalizeEmail = (email) => String(email ?? '').trim().toLowerCase();

/**
 * Console accounts, sessions, passwords and two-factor sign-in (same model as the owner's abateleg console).
 * `db` is a pool or one connection; `now` is injectable for tests. Errors are ApiErrors with Thai messages.
 */
export function createAuth({ db, vault, audit = null, settings, now = () => new Date() }) {
  const idleMs = settings.sessionIdleMin * 60_000;
  const maxMs = settings.sessionMaxHours * 3_600_000;
  const log = (entry) => audit?.record(entry);

  const actorOf = (u) => (u ? { id: u.id, email: u.email } : null);
  /** 2FA is mandatory for this account (admins, unless REQUIRE_ADMIN_2FA=false). */
  const enforced = (u) => Boolean(settings.requireAdmin2fa) && u.role === 'admin';

  function publicUser(u) {
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      totpEnabled: Boolean(u.totp_enabled),
      mfaEnforced: enforced(u),
      mustChangePassword: Boolean(u.must_change_password),
      isActive: Boolean(u.is_active),
      lastLoginAt: u.last_login_at ?? null,
      createdAt: u.created_at ?? null,
    };
  }

  async function userById(id) {
    const [rows] = await db.query('SELECT * FROM console_users WHERE id = ?', [id]);
    return rows[0] ?? null;
  }

  async function userByEmail(email) {
    const [rows] = await db.query('SELECT * FROM console_users WHERE email = ?', [normalizeEmail(email)]);
    return rows[0] ?? null;
  }

  async function newSession(u, { ip, userAgent }) {
    const token = randomToken(32);
    const csrf = randomToken(24);
    const t = now();
    await db.query(
      `INSERT INTO console_sessions (id, user_id, csrf, mfa_ok, ip, user_agent, created_at, last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [sha256hex(token), u.id, csrf, u.totp_enabled ? 0 : 1, ip ?? null, userAgent ? String(userAgent).slice(0, 300) : null,
        t, t, new Date(t.getTime() + maxMs)],
    );
    return { token, csrf };
  }

  const endSessions = (userId, { except = null } = {}) => (except
    ? db.query('DELETE FROM console_sessions WHERE user_id = ? AND id <> ?', [userId, except])
    : db.query('DELETE FROM console_sessions WHERE user_id = ?', [userId]));

  function checkName(name) {
    const n = String(name ?? '').trim();
    if (!n || n.length > 150) throw new ApiError(400, 'invalid_name', 'ใส่ชื่อ 1–150 ตัวอักษร');
    return n;
  }

  function checkRole(role) {
    if (!ROLES.includes(role)) throw new ApiError(400, 'invalid_role', 'สิทธิ์ต้องเป็น admin หรือ viewer');
    return role;
  }

  /** Replace a user's recovery codes with ten new ones; only their keyed hashes are stored. */
  async function issueRecoveryCodes(userId) {
    const codes = new Set();
    while (codes.size < RECOVERY_CODES) codes.add(newRecoveryCode());
    const list = [...codes];
    const t = now();
    await db.query('DELETE FROM console_recovery_codes WHERE user_id = ?', [userId]);
    await db.query('INSERT INTO console_recovery_codes (user_id, code_hash, created_at) VALUES ?',
      [list.map((c) => [userId, vault.mac(canonicalRecoveryCode(c)), t])]);
    return list;
  }

  const dropRecoveryCodes = (userId) => db.query('DELETE FROM console_recovery_codes WHERE user_id = ?', [userId]);

  async function recoveryCodesLeft(user) {
    const [[r]] = await db.query('SELECT COUNT(*) AS n FROM console_recovery_codes WHERE user_id = ? AND used_at IS NULL', [user.id]);
    return Number(r.n);
  }

  async function countActiveAdmins() {
    const [[r]] = await db.query("SELECT COUNT(*) AS n FROM console_users WHERE role = 'admin' AND is_active = 1");
    return Number(r.n);
  }

  return {
    publicUser,
    countActiveAdmins,
    recoveryCodesLeft,

    /** An admin who must turn on 2FA before anything else (the console only lets them reach the setup). */
    mfaSetupRequired: (u) => enforced(u) && !u.totp_enabled,

    async login({ email, password, ip = null, userAgent = null }) {
      const u = await userByEmail(email);
      const invalid = new ApiError(401, 'invalid_credentials', 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
      if (!u || !u.is_active) {
        await dummyPasswordCheck();
        await log({ actor: { email: normalizeEmail(email).slice(0, 200) }, action: 'login.failed', ip });
        throw invalid;
      }
      const t = now();
      if (u.locked_until && new Date(u.locked_until) > t) {
        const mins = Math.max(1, Math.ceil((new Date(u.locked_until) - t) / 60_000));
        throw new ApiError(423, 'locked', `บัญชีถูกล็อกชั่วคราวเพราะใส่รหัสผิดหลายครั้ง ลองใหม่ในอีก ${mins} นาที`);
      }
      if (!(await verifyPassword(password, u.password_hash))) {
        const fails = u.failed_logins + 1;
        const lock = fails >= MAX_FAILURES;
        await db.query('UPDATE console_users SET failed_logins = ?, locked_until = ? WHERE id = ?',
          [lock ? 0 : fails, lock ? new Date(t.getTime() + LOCK_MINUTES * 60_000) : null, u.id]);
        await log({ actor: actorOf(u), action: lock ? 'login.locked' : 'login.failed', ip });
        throw invalid;
      }
      await db.query('UPDATE console_users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?', [t, u.id]);
      const { token, csrf } = await newSession(u, { ip, userAgent });
      await log({ actor: actorOf(u), action: 'login', ip });
      return { token, csrf, mfaRequired: Boolean(u.totp_enabled), user: publicUser(u) };
    },

    /**
     * Second step of sign-in: a code from the authenticator app, or one unused recovery code (spent on use).
     * A wrong or reused code ends this attempt (the password is needed again).
     */
    async verifyLoginTotp(token, code, ip = null) {
      const id = token ? sha256hex(token) : '';
      const [rows] = await db.query('SELECT * FROM console_sessions WHERE id = ?', [id]);
      const s = rows[0];
      if (!s || new Date(s.expires_at) <= now()) throw new ApiError(401, 'unauthorized', 'กรุณาเข้าสู่ระบบ');
      const u = await userById(s.user_id);
      const recovery = canonicalRecoveryCode(code);
      let ok = false;
      if (u?.totp_enabled && recovery) {
        const [res] = await db.query(
          'UPDATE console_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL',
          [now(), u.id, vault.mac(recovery)],
        );
        ok = res.affectedRows === 1;
        if (ok) await log({ actor: actorOf(u), action: 'login.recovery_code', details: { left: await recoveryCodesLeft(u) }, ip });
      } else if (u?.totp_enabled && u.totp_secret_enc) {
        const step = verifyTotp(vault.decrypt(u.totp_secret_enc), code, { now: now().getTime(), lastStep: u.totp_last_step });
        ok = step != null;
        if (ok) await db.query('UPDATE console_users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)', [step, u.id, step]);
      }
      if (!ok) {
        await db.query('DELETE FROM console_sessions WHERE id = ?', [id]);
        await log({ actor: actorOf(u), action: 'login.mfa_failed', ip });
        throw new ApiError(401, 'unauthorized', 'รหัส 2FA ไม่ถูกต้อง เข้าสู่ระบบใหม่อีกครั้ง');
      }
      await db.query('UPDATE console_sessions SET mfa_ok = 1, last_seen_at = ? WHERE id = ?', [now(), id]);
    },

    /** The session behind a cookie token, or null when missing, expired, idle too long, or its user is disabled. */
    async authenticate(token) {
      if (!token) return null;
      const id = sha256hex(token);
      const [rows] = await db.query('SELECT * FROM console_sessions WHERE id = ?', [id]);
      const s = rows[0];
      if (!s) return null;
      const t = now();
      if (new Date(s.expires_at) <= t || t - new Date(s.last_seen_at) > idleMs) {
        await db.query('DELETE FROM console_sessions WHERE id = ?', [id]);
        return null;
      }
      const u = await userById(s.user_id);
      if (!u || !u.is_active) return null;
      if (t - new Date(s.last_seen_at) > TOUCH_EVERY_MS) {
        await db.query('UPDATE console_sessions SET last_seen_at = ? WHERE id = ?', [t, id]);
      }
      return { user: u, session: s };
    },

    async logout(token) {
      if (token) await db.query('DELETE FROM console_sessions WHERE id = ?', [sha256hex(token)]);
    },

    async changePassword(user, current, next, { keepSession = null, ip = null } = {}) {
      const u = await userById(user.id);
      if (!u || !(await verifyPassword(current, u.password_hash))) {
        throw new ApiError(400, 'invalid_credentials', 'รหัสผ่านปัจจุบันไม่ถูกต้อง');
      }
      const problem = passwordProblem(next);
      if (problem) throw new ApiError(400, 'weak_password', problem);
      if (await verifyPassword(next, u.password_hash)) throw new ApiError(400, 'weak_password', 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม');
      await db.query('UPDATE console_users SET password_hash = ?, must_change_password = 0 WHERE id = ?', [await hashPassword(next), u.id]);
      await endSessions(u.id, { except: keepSession });
      await log({ actor: actorOf(u), action: 'me.password', ip });
    },

    async totpSetup(user) {
      const secret = newTotpSecret();
      await db.query('UPDATE console_users SET totp_pending_enc = ? WHERE id = ?', [vault.encrypt(secret), user.id]);
      return { secret, uri: otpauthUri({ secret, account: user.email, issuer: ISSUER }) };
    },

    /** Turns 2FA on and returns ten recovery codes (shown once by the caller). */
    async totpEnable(user, code, { ip = null } = {}) {
      const u = await userById(user.id);
      if (!u?.totp_pending_enc) throw new ApiError(400, 'invalid_code', 'เริ่มตั้งค่า 2FA ใหม่อีกครั้ง');
      const secret = vault.decrypt(u.totp_pending_enc);
      const step = verifyTotp(secret, code, { now: now().getTime() });
      if (step == null) throw new ApiError(400, 'invalid_code', 'รหัสไม่ถูกต้อง ตรวจเวลาในมือถือแล้วลองใหม่');
      await db.query(
        'UPDATE console_users SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL, totp_enabled = 1, totp_last_step = ? WHERE id = ?',
        [step, u.id],
      );
      const recoveryCodes = await issueRecoveryCodes(u.id);
      await log({ actor: actorOf(u), action: 'me.totp_enable', ip });
      return { recoveryCodes };
    },

    /** New recovery codes (the old ones stop working). Needs the password and 2FA on. */
    async regenerateRecoveryCodes(user, password, { ip = null } = {}) {
      const u = await userById(user.id);
      if (!u || !(await verifyPassword(password, u.password_hash))) throw new ApiError(400, 'invalid_credentials', 'รหัสผ่านไม่ถูกต้อง');
      if (!u.totp_enabled) throw new ApiError(409, 'totp_off', 'เปิด 2FA ก่อน จึงจะสร้างรหัสสำรองได้');
      const codes = await issueRecoveryCodes(u.id);
      await log({ actor: actorOf(u), action: 'me.recovery_codes', ip });
      return codes;
    },

    async totpDisable(user, password, { ip = null } = {}) {
      const u = await userById(user.id);
      if (u && enforced(u)) throw new ApiError(409, 'mfa_required', 'บัญชี admin ต้องเปิด 2FA ไว้เสมอ');
      if (!u || !(await verifyPassword(password, u.password_hash))) throw new ApiError(400, 'invalid_credentials', 'รหัสผ่านไม่ถูกต้อง');
      await db.query('UPDATE console_users SET totp_enabled = 0, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL WHERE id = ?', [u.id]);
      await dropRecoveryCodes(u.id);
      await log({ actor: actorOf(u), action: 'me.totp_disable', ip });
    },

    async listUsers() {
      const [rows] = await db.query('SELECT * FROM console_users ORDER BY id');
      return rows.map(publicUser);
    },

    async getUser(id) {
      const u = await userById(id);
      return u ? publicUser(u) : null;
    },

    /** A new teammate with a one-time password (shown once by the caller; they must change it at first sign-in). */
    async createUser({ email, name, role }, actor = null, ip = null) {
      const e = normalizeEmail(email);
      if (!EMAIL_RE.test(e) || e.length > 200) throw new ApiError(400, 'invalid_email', 'รูปแบบอีเมลไม่ถูกต้อง');
      const n = checkName(name);
      checkRole(role);
      const password = temporaryPassword();
      try {
        const [res] = await db.query(
          'INSERT INTO console_users (email, name, role, password_hash, must_change_password) VALUES (?, ?, ?, ?, 1)',
          [e, n, role, await hashPassword(password)],
        );
        await log({ actor: actorOf(actor), action: 'user.create', target: `${n} <${e}>`, details: { role }, ip });
        return { user: publicUser(await userById(res.insertId)), password };
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') throw new ApiError(409, 'email_taken', 'อีเมลนี้มีผู้ใช้แล้ว');
        throw err;
      }
    },

    async updateUser(id, { name, role, isActive } = {}, actor = null, ip = null) {
      const u = await userById(id);
      if (!u) throw new ApiError(404, 'not_found', 'ไม่พบผู้ใช้');
      const next = {
        name: name === undefined ? u.name : checkName(name),
        role: role === undefined ? u.role : checkRole(role),
        isActive: isActive === undefined ? Boolean(u.is_active) : Boolean(isActive),
      };
      const losesAdmin = u.role === 'admin' && u.is_active && (next.role !== 'admin' || !next.isActive);
      if (losesAdmin && (await countActiveAdmins()) <= 1) {
        throw new ApiError(409, 'last_admin', 'ต้องมี admin ที่ใช้งานได้อย่างน้อย 1 คน');
      }
      await db.query('UPDATE console_users SET name = ?, role = ?, is_active = ? WHERE id = ?', [next.name, next.role, next.isActive ? 1 : 0, id]);
      const changes = {};
      if (next.name !== u.name) changes.name = [u.name, next.name];
      if (next.role !== u.role) changes.role = [u.role, next.role];
      if (next.isActive !== Boolean(u.is_active)) changes.isActive = [Boolean(u.is_active), next.isActive];
      if (changes.role || changes.isActive) await endSessions(id); // rights changed: sign in again
      if (Object.keys(changes).length) await log({ actor: actorOf(actor), action: 'user.update', target: `${next.name} <${u.email}>`, details: changes, ip });
      return publicUser(await userById(id));
    },

    async resetPassword(id, actor = null, ip = null) {
      const u = await userById(id);
      if (!u) throw new ApiError(404, 'not_found', 'ไม่พบผู้ใช้');
      const password = temporaryPassword();
      await db.query(
        'UPDATE console_users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?',
        [await hashPassword(password), id],
      );
      await endSessions(id);
      await log({ actor: actorOf(actor), action: 'user.reset_password', target: `${u.name} <${u.email}>`, ip });
      return password;
    },

    async resetTotp(id, actor = null, ip = null) {
      const u = await userById(id);
      if (!u) throw new ApiError(404, 'not_found', 'ไม่พบผู้ใช้');
      await db.query('UPDATE console_users SET totp_enabled = 0, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL WHERE id = ?', [id]);
      await dropRecoveryCodes(id);
      await endSessions(id);
      await log({ actor: actorOf(actor), action: 'user.reset_totp', target: `${u.name} <${u.email}>`, ip });
    },
  };
}
