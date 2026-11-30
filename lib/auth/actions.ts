'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import { hashPassword } from '@/lib/auth/password';
import { getCurrentUser } from '@/lib/auth/session';
import { randomInt, randomUUID } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import {
  MOBILE_RE,
  registerSchema,
  roleUpdateSchema,
  type AuthFormState,
} from '@/lib/auth/schemas';
import { OTP_SEND_LIMIT, OTP_TTL_MS, OTP_WINDOW_MS, hashOtp, sendOtp } from '@/lib/otp';

// ---------------------------------------------------------------------------
// MOBILE OTP - step 1: send the code. Step 2 is signIn('otp') (lib/auth/options.ts).
// ---------------------------------------------------------------------------

export async function requestOtp(input: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  const mobile = typeof input === 'string' ? input.trim() : '';
  if (!MOBILE_RE.test(mobile)) return { ok: false, message: 'Enter a valid 10-digit mobile number.' };

  const [head, jar] = await Promise.all([headers(), cookies()]);
  const ip = head.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
  let deviceId = jar.get('gmd_device')?.value;
  if (!deviceId) {
    deviceId = randomUUID();
    jar.set('gmd_device', deviceId, { httpOnly: true, sameSite: 'lax', secure: true, path: '/', maxAge: 365 * 24 * 60 * 60 });
  }

  // Every send is a row, so the limits are counts over the last 10 minutes.
  const createdAt = { gte: new Date(Date.now() - OTP_WINDOW_MS) };
  const [byMobile, byDevice, byIp] = await Promise.all([
    prisma.otpChallenge.count({ where: { mobile, createdAt } }),
    prisma.otpChallenge.count({ where: { deviceId, createdAt } }),
    prisma.otpChallenge.count({ where: { ip, createdAt } }),
  ]);
  if (byMobile >= OTP_SEND_LIMIT.mobile || byDevice >= OTP_SEND_LIMIT.device || byIp >= OTP_SEND_LIMIT.ip) {
    return { ok: false, message: 'Too many OTP requests. Please try again in 10 minutes.' };
  }

  const code = String(randomInt(1_000_000)).padStart(6, '0');
  await prisma.otpChallenge.create({
    data: {
      mobile,
      codeHash: hashOtp(mobile, code),
      ip,
      deviceId,
      userAgent: (head.get('user-agent') ?? '').slice(0, 300),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    },
  });
  if (!(await sendOtp(mobile, code))) {
    return { ok: false, message: 'We could not send the OTP just now. Please try again.' };
  }
  return { ok: true };
}

/**
 * Server actions for authentication.
 *
 * These run ONLY on the server (note the 'use server' directive). They are
 * called from client forms via `useActionState`, so each one receives
 * `(prevState, formData)` and returns the next state object.
 */

// ---------------------------------------------------------------------------
// REGISTER
// ---------------------------------------------------------------------------

export async function registerAction(
  _prevState: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const parsed = registerSchema.safeParse({
    name: formData.get('name'),
    company: formData.get('company'),
    email: formData.get('email'),
    password: formData.get('password'),
    contactNumber: formData.get('contactNumber'),
    gstNumber: formData.get('gstNumber'),
  });

  if (!parsed.success) {
    return { ok: false, errors: parsed.error.flatten().fieldErrors };
  }

  const { name, company, email, password, contactNumber, gstNumber } = parsed.data;

  // Make sure the email is not already taken.
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return { ok: false, errors: { email: ['An account with this email already exists'] } };
  }

  // New accounts always start as USER. The DEVELOPER account is created
  // manually in the database (only a DEVELOPER can promote other users).
  await prisma.user.create({
    data: {
      name,
      company,
      email,
      passwordHash: await hashPassword(password),
      contactNumber,
      gstNumber,
      role: 'USER',
    },
  });

  // Send the new user to the login page to sign in.
  redirect('/login?registered=1');
}

// ---------------------------------------------------------------------------
// ROLE UPDATE (DEVELOPER only)
// ---------------------------------------------------------------------------

export async function updateRoleAction(
  _prevState: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  // Only a DEVELOPER may change roles.
  const caller = await getCurrentUser();
  if (!caller || caller.role !== 'DEVELOPER') {
    return { ok: false, message: 'Forbidden: DEVELOPER role required' };
  }

  const parsed = roleUpdateSchema.safeParse({
    userId: formData.get('userId'),
    role: formData.get('role'),
  });
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.flatten().fieldErrors };
  }

  const { userId, role } = parsed.data;

  // Never allow a developer to demote themselves — that would lock everyone
  // out of the role-management page.
  if (userId === caller.id && role !== 'DEVELOPER') {
    return { ok: false, message: 'You cannot change your own role' };
  }

  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target) {
    return { ok: false, message: 'User not found' };
  }

  // Update the role. Note: we only allow ADMIN <-> USER <-> DEVELOPER
  // transitions for everyone except self (handled above).
  await prisma.user.update({
    where: { id: userId },
    data: { role },
  });

  // Refresh the /admin/users page so the dropdown reflects the change.
  revalidatePath('/admin/users');

  return { ok: true, message: `Role updated to ${role}` };
}
