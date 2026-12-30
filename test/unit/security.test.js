import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  hashPassword, verifyPassword, passwordProblem, temporaryPassword, createVault,
  totpAt, verifyTotp, newTotpSecret, base32Encode, otpauthUri, safeEqual, newRecoveryCode, canonicalRecoveryCode,
} from '../../src/lib/security.js';

// RFC 6238 appendix B, SHA1, seed "12345678901234567890" (truncated to 6 digits)
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('TOTP matches the RFC 6238 SHA1 test vectors', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(totpAt(RFC_SECRET, Math.floor(59 / 30)), '287082');
  assert.equal(totpAt(RFC_SECRET, Math.floor(1111111109 / 30)), '081804');
});

test('verifyTotp accepts the current code within one step and refuses replays', () => {
  const now = 1111111109 * 1000;
  const step = verifyTotp(RFC_SECRET, '081804', { now });
  assert.equal(step, Math.floor(1111111109 / 30));
  assert.equal(verifyTotp(RFC_SECRET, '081804', { now, lastStep: step }), null, 'a used code never works twice');
  assert.equal(verifyTotp(RFC_SECRET, '000000', { now }), null);
  assert.equal(verifyTotp(RFC_SECRET, '12345', { now }), null, 'must be 6 digits');
  assert.equal(verifyTotp(RFC_SECRET, '081804', { now: now + 10 * 60000 }), null, 'expired after the window');
});

test('new TOTP secrets are 32 base32 characters (160 bits)', () => {
  assert.match(newTotpSecret(), /^[A-Z2-7]{32}$/);
});

test('otpauth URI names the issuer and account', () => {
  assert.equal(
    otpauthUri({ secret: 'ABC', account: 'a@b.co', issuer: 'zeroLotto' }),
    'otpauth://totp/zeroLotto%3Aa%40b.co?secret=ABC&issuer=zeroLotto&algorithm=SHA1&digits=6&period=30',
  );
});

test('passwords hash with scrypt and verify only the same password', async () => {
  const stored = await hashPassword('abcdefgh12');
  assert.match(stored, /^scrypt\$32768\$8\$1\$/);
  assert.equal(await verifyPassword('abcdefgh12', stored), true);
  assert.equal(await verifyPassword('abcdefgh13', stored), false);
  assert.equal(await verifyPassword('abcdefgh12', 'not-a-hash'), false);
  assert.notEqual(await hashPassword('abcdefgh12'), stored, 'salted');
});

test('passwordProblem enforces length and letters+digits', () => {
  assert.equal(passwordProblem('abcdefgh12'), null);
  assert.match(passwordProblem('short1'), /10/);
  assert.match(passwordProblem('onlyletterspassword'), /ตัวเลข/);
  assert.match(passwordProblem('1234567890123'), /ตัวอักษร/);
});

test('temporary passwords satisfy the password rules', () => {
  for (let i = 0; i < 20; i++) assert.equal(passwordProblem(temporaryPassword()), null);
});

test('the vault round-trips and detects tampering', () => {
  const vault = createVault(randomBytes(32).toString('base64'));
  const blob = vault.encrypt('JBSWY3DPEHPK3PXP');
  assert.notEqual(blob, 'JBSWY3DPEHPK3PXP');
  assert.equal(vault.decrypt(blob), 'JBSWY3DPEHPK3PXP');
  const parts = blob.split('.');
  parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => vault.decrypt(parts.join('.')));
  assert.throws(() => createVault(randomBytes(16).toString('base64')), /32/);
});

test('safeEqual compares without throwing on different lengths', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual(undefined, 'x'), false);
});

test('recovery codes: XXXX-XXXX from an unambiguous alphabet; typing variants normalize; others are not codes', () => {
  for (let i = 0; i < 200; i += 1) assert.match(newRecoveryCode(), /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
  assert.equal(canonicalRecoveryCode(' abcd-efgh '), 'ABCDEFGH');
  assert.equal(canonicalRecoveryCode('ABCD EFGH'), 'ABCDEFGH');
  assert.equal(canonicalRecoveryCode('123456'), null, 'a TOTP code is not a recovery code');
  assert.equal(canonicalRecoveryCode('ABCD-EFG0'), null, '0 is not in the alphabet');
  assert.equal(canonicalRecoveryCode(undefined), null);
});

test('vault.mac is a keyed, deterministic hash (a leaked table alone cannot be brute-forced)', () => {
  const a = createVault(randomBytes(32).toString('base64'));
  const b = createVault(randomBytes(32).toString('base64'));
  assert.match(a.mac('ABCDEFGH'), /^[0-9a-f]{64}$/);
  assert.equal(a.mac('ABCDEFGH'), a.mac('ABCDEFGH'));
  assert.notEqual(a.mac('ABCDEFGH'), b.mac('ABCDEFGH'));
  assert.notEqual(a.mac('ABCDEFGH'), a.mac('ABCDEFGJ'));
});
