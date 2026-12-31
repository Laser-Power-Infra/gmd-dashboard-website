/**
 * Self-check for the mobile OTP rules (lib/otp.ts).
 *
 *   node scripts/check-otp.mjs
 *
 * Plain assert script, like the other checks here. No database, no SMS.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* Node has no tsconfig "paths", so teach it the "@/" alias lib/otp.ts uses. */
module.registerHooks({
  resolve(spec, ctx, next) {
    if (!spec.startsWith('@/')) return next(spec, ctx);
    const base = path.join(root, spec.slice(2));
    const file = ['.ts', '.tsx', ''].map((ext) => base + ext).find((p) => fs.existsSync(p));
    return { url: pathToFileURL(file ?? base).href, shortCircuit: true };
  },
});

process.env.NEXTAUTH_SECRET = 'check-secret';
const { OTP_MAX_ATTEMPTS, hashOtp, otpBlocked, otpText } = await import('../lib/otp.ts');
const { MOBILE_RE } = await import('../lib/auth/schemas.ts');

const now = new Date('2026-11-30T10:00:00Z');
const later = new Date(now.getTime() + 1);

assert.match(otpBlocked(null, now), /expired/, 'no challenge');
assert.match(otpBlocked({ expiresAt: now, attempts: 0 }, now), /expired/, 'expires exactly at expiresAt');
assert.equal(otpBlocked({ expiresAt: later, attempts: OTP_MAX_ATTEMPTS - 1 }, now), null, '5th attempt allowed');
assert.match(otpBlocked({ expiresAt: later, attempts: OTP_MAX_ATTEMPTS }, now), /Too many/, '6th attempt refused');

assert.equal(hashOtp('9876543210', '123456'), hashOtp('9876543210', '123456'));
assert.notEqual(hashOtp('9876543210', '123456'), hashOtp('9876543210', '123457'));
assert.notEqual(hashOtp('9876543210', '123456'), hashOtp('9876543211', '123456'), 'a code is bound to its number');

for (const ok of ['9876543210', '6000000000']) assert.ok(MOBILE_RE.test(ok), ok);
for (const bad of ['5876543210', '987654321', '98765432100', '+919876543210', '98765 43210']) {
  assert.ok(!MOBILE_RE.test(bad), bad);
}

assert.match(otpText('012345'), /code is 012345\. It is valid for 5 minutes/, 'text carries the code and validity');

console.log('check-otp: ok');
