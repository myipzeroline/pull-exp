/**
 * Security primitives for the admin console (same scheme as the owner's abateleg console):
 * scrypt password hashing, AES-256-GCM encryption at rest, random tokens and TOTP (RFC 6238).
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, len: 32, maxmem: 96 * 1024 * 1024 };

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256hex = (value) => crypto.createHash('sha256').update(value).digest('hex');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---------- passwords ----------

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scryptAsync(String(password).normalize('NFKC'), salt, SCRYPT.len, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const parts = String(stored ?? '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scryptAsync(String(password).normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(actual, expected);
}

let dummyHash = null;
/** Same cost as a real check, so "no such user" and "wrong password" take the same time. */
export async function dummyPasswordCheck() {
  dummyHash ??= await hashPassword(randomToken());
  await verifyPassword('not-the-password', dummyHash);
}

/** Thai message describing what is wrong with a new password, or null when it is acceptable. */
export function passwordProblem(password) {
  const pw = String(password ?? '');
  if (pw.length < 10) return 'รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร';
  if (pw.length > 200) return 'รหัสผ่านยาวเกินไป';
  if (!/[A-Za-z]/.test(pw)) return 'รหัสผ่านต้องมีตัวอักษรภาษาอังกฤษอย่างน้อย 1 ตัว';
  if (!/\d/.test(pw)) return 'รหัสผ่านต้องมีตัวเลขอย่างน้อย 1 ตัว';
  return null;
}

/** Readable one-time password for new users (they must change it at first sign-in). */
export function temporaryPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let out = '';
  for (const b of crypto.randomBytes(14)) out += alphabet[b % alphabet.length];
  return `${out.slice(0, 7)}-${out.slice(7)}7`;
}

// ---------- 2FA recovery codes ----------

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I
const RECOVERY_RE = new RegExp(`^[${RECOVERY_ALPHABET}]{8}$`);

/** One recovery code, `XXXX-XXXX` (40 random bits). */
export function newRecoveryCode() {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

/** What the person typed as a recovery code (any case, spaces or hyphen), or null if it cannot be one. */
export function canonicalRecoveryCode(input) {
  const c = String(input ?? '').toUpperCase().replace(/[\s-]/g, '');
  return RECOVERY_RE.test(c) ? c : null;
}

// ---------- encryption at rest ----------

export function createVault(masterKeyBase64) {
  const key = Buffer.from(String(masterKeyBase64 ?? ''), 'base64');
  if (key.length !== 32) throw new Error('CONSOLE_SECRET must be 32 random bytes in base64');
  // a separate key for hashing, so the encryption key is never used for two things
  const macKey = Buffer.from(crypto.hkdfSync('sha256', key, Buffer.alloc(0), 'zerolotto/mac', 32));
  return {
    /** Keyed hash (HMAC-SHA256, hex): a leaked table of these cannot be brute-forced without CONSOLE_SECRET. */
    mac: (text) => crypto.createHmac('sha256', macKey).update(String(text)).digest('hex'),
    encrypt(plain) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
      return ['v1', iv.toString('base64url'), body.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
    },
    decrypt(blob) {
      const [version, iv, body, tag] = String(blob ?? '').split('.');
      if (version !== 'v1' || !iv || !body || !tag) throw new Error('unreadable encrypted value');
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
    },
  };
}

// ---------- TOTP (Google Authenticator & co.) ----------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));

export function totpAt(secret, step, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const offset = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

/** Returns the matched time step, or null. `lastStep` refuses a code that was already used. */
export function verifyTotp(secret, code, { now = Date.now(), window = 1, lastStep = null } = {}) {
  const given = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const current = Math.floor(now / 30_000);
  for (let w = -window; w <= window; w++) {
    const step = current + w;
    if (lastStep != null && step <= lastStep) continue;
    if (safeEqual(totpAt(secret, step), given)) return step;
  }
  return null;
}

export const otpauthUri = ({ secret, account, issuer }) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
