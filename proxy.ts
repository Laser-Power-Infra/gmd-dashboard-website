import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { encode, getToken } from 'next-auth/jwt';
import { SESSION_MAX_AGE } from '@/lib/auth/schemas';

/**
 * Runs on every page and API request (not static files, not NextAuth's own routes).
 *
 * 1. Anonymous requests to /admin/* and /cost are redirected to /login before
 *    any page renders (/purchase is public for SEO). Role checks happen in the
 *    layouts (requireAdmin / requireAuth), which remain the real security authority.
 * 2. Sliding session: a signed-in request gets its session token re-issued for
 *    another hour, so the session ends 1 hour after the last request. The expiry
 *    is inside the signed token and is checked by the server on every read.
 */
export async function proxy(request: NextRequest) {
  const token = await getToken({ req: request });
  if (!token) {
    const { pathname } = request.nextUrl;
    if (pathname !== '/cost' && !pathname.startsWith('/admin')) return NextResponse.next();
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Same cookie name and "secure" rule as next-auth's own defaults.
  const secure = process.env.NEXTAUTH_URL?.startsWith('https://') ?? !!process.env.VERCEL;
  const response = NextResponse.next();
  response.cookies.set(
    `${secure ? '__Secure-' : ''}next-auth.session-token`,
    await encode({ token, secret: process.env.NEXTAUTH_SECRET!, maxAge: SESSION_MAX_AGE }),
    { httpOnly: true, sameSite: 'lax', path: '/', secure, maxAge: SESSION_MAX_AGE }
  );
  return response;
}

export const config = {
  // /api/auth is left out so this cookie never competes with the one NextAuth sets on sign-in / sign-out.
  matcher: ['/((?!api/auth|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpe?g|svg|webp|avif|gif|ico|css|js|map|txt|xml|woff2?)$).*)'],
};
