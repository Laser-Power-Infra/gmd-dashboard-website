import { getServerSession, type NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { prisma } from '@/lib/prisma';
import { verifyPassword } from '@/lib/auth/password';
import { MOBILE_RE, SESSION_MAX_AGE, loginSchema } from '@/lib/auth/schemas';
import { OTP_MAX_ATTEMPTS, hashOtp, otpBlocked } from '@/lib/otp';

/**
 * NextAuth (v4) config, JWT sessions. Two ways in: email/password, and mobile
 * OTP (the code is sent by requestOtp in lib/auth/actions.ts).
 * Role, id and the verified mobile ride inside the JWT, so no DB hit per
 * request. Role changes only take effect at next sign-in (JWT limitation).
 *
 * The session lives for 1 hour of inactivity: the signed token carries its own
 * expiry, which the server checks on every read, and proxy.ts re-issues it on
 * every request.
 */
export const authOptions: NextAuthOptions = {
  session: { strategy: 'jwt', maxAge: SESSION_MAX_AGE },
  pages: { signIn: '/login' },
  providers: [
    CredentialsProvider({
      name: 'Email',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) return null;
        const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
        if (!user?.passwordHash) return null;
        if (!(await verifyPassword(parsed.data.password, user.passwordHash))) return null;
        return { id: user.id, name: user.name, email: user.email, role: user.role, mobile: user.mobile };
      },
    }),
    CredentialsProvider({
      id: 'otp',
      name: 'Mobile OTP',
      credentials: { mobile: { label: 'Mobile number' }, code: { label: 'OTP' } },
      /** A thrown message is what the form shows (signIn's `error`). */
      async authorize(credentials) {
        const mobile = credentials?.mobile ?? '';
        const code = credentials?.code ?? '';
        if (!MOBILE_RE.test(mobile) || !/^\d{6}$/.test(code)) throw new Error('Enter the 6-digit OTP.');

        const challenge = await prisma.otpChallenge.findFirst({
          where: { mobile, verifiedAt: null },
          orderBy: { createdAt: 'desc' },
        });
        const blocked = otpBlocked(challenge, new Date());
        if (!challenge || blocked) throw new Error(blocked ?? 'Please request a new OTP.');
        // Claim an attempt before comparing; the limit is in the WHERE, so parallel guesses cannot pass it.
        const attempt = await prisma.otpChallenge.updateMany({
          where: { id: challenge.id, attempts: { lt: OTP_MAX_ATTEMPTS } },
          data: { attempts: { increment: 1 } },
        });
        if (attempt.count !== 1) throw new Error(otpBlocked({ ...challenge, attempts: OTP_MAX_ATTEMPTS }, new Date())!);
        if (hashOtp(mobile, code) !== challenge.codeHash) throw new Error('Incorrect OTP. Please try again.');
        // Single use: only the request that flips verifiedAt gets in.
        const used = await prisma.otpChallenge.updateMany({
          where: { id: challenge.id, verifiedAt: null },
          data: { verifiedAt: new Date() },
        });
        if (used.count !== 1) throw new Error('Please request a new OTP.');

        const owner = await prisma.user.findUnique({ where: { mobile } });
        // An email-login user with no mobile yet is adding one: link it to that same account.
        const session = await getServerSession(authOptions);
        const me = session && (await prisma.user.findUnique({ where: { id: session.user.id } }));
        let user = owner;
        if (me && !me.mobile) {
          if (owner?.email) throw new Error('This mobile number is already linked to another account.');
          user = await prisma.$transaction(async (tx) => {
            if (owner) {
              // The number was verified earlier without signing in: fold that auto-created account into this one.
              await tx.costRequest.updateMany({ where: { userId: owner.id }, data: { userId: me.id } });
              await tx.user.delete({ where: { id: owner.id } });
            }
            // The price status of that account (approved, waiting, blocked) comes along with its company and GSTIN,
            // unless this account has already sent its own. A block always comes along.
            const gst =
              owner?.gstStatus && (!me.gstStatus || owner.gstStatus === 'BLOCKED')
                ? { gstStatus: owner.gstStatus, gstSubmittedAt: owner.gstSubmittedAt, gstNumber: owner.gstNumber, company: owner.company }
                : {};
            return tx.user.update({ where: { id: me.id }, data: { mobile, ...gst } });
          });
        }
        user ??= await prisma.user.create({ data: { mobile, contactNumber: mobile } });
        return { id: user.id, name: user.name, email: user.email, role: user.role, mobile };
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.mobile = user.mobile ?? null;
      }
      return token;
    },
    session({ session, token }) {
      session.user.id = token.id;
      session.user.role = token.role;
      session.user.mobile = token.mobile ?? null;
      return session;
    },
  },
};
