import type { DefaultSession } from 'next-auth';

declare module 'next-auth' {
  interface User {
    role: string;
    mobile?: string | null;
  }
  interface Session {
    /** `mobile` is the OTP-verified number; prices are sent only to sessions that carry one. */
    user: { id: string; role: string; mobile?: string | null } & DefaultSession['user'];
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id: string;
    role: string;
    mobile?: string | null;
  }
}
