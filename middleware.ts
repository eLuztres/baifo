import { NextResponse, type NextRequest } from 'next/server';
import { getSessionCookie } from 'better-auth/cookies';
import { URL_LOCALE_HEADER, urlLocaleOf } from '@/lib/i18n-core';
import { buildContentSecurityPolicy, FRAMABLE_PATH } from '@/lib/security-headers';
import { MIX_COOKIE, MIX_COOKIE_DAYS, needsNewMix, newMixSeed, renewMix, withCookie } from '@/lib/fresh-mix';
import { QUIET_REFRESH_COOKIE } from '@/lib/quiet-refresh';

// Pages that need a signed-in user. Roles (admin) are checked on the server, not here.
const PROTECTED_PATHS = [
  /^\/(user|admin)(\/|$)/,
];

// Old links to the removed cart, checkout and orders, the price search and the offers, lead home.
const SHOWCASE_MODE = process.env.SHOWCASE_MODE === 'true';
const SHOP_ONLY_PATHS = /^\/(cart|search|shipping-address|payment-method|place-order|order|user\/orders|ofertas)(\/|$)/;

// A private preview (PREVIEW_PASSWORD set) asks for the shared password; any user name goes.
function hasPreviewPassword(request: NextRequest, password: string) {
  const [scheme, encoded] = request.headers.get('authorization')?.split(' ') ?? [];
  if (scheme !== 'Basic' || !encoded) return false;
  try {
    const credentials = atob(encoded);
    return credentials.slice(credentials.indexOf(':') + 1) === password;
  } catch {
    return false; // not base64: a 401, not a crash
  }
}

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  const previewPassword = process.env.PREVIEW_PASSWORD;
  if (previewPassword && !hasPreviewPassword(request, previewPassword)) {
    return new NextResponse('Password required', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="preview", charset="UTF-8"' },
    });
  }

  if (SHOP_ONLY_PATHS.test(pathname) && (SHOWCASE_MODE || pathname !== '/search')) {
    return NextResponse.redirect(new URL('/', request.nextUrl.origin));
  }

  // Only checks that a session cookie exists; the pages verify it for real.
  if (!getSessionCookie(request) && PROTECTED_PATHS.some((path) => path.test(pathname))) {
    // A relative callbackUrl, so it survives the safeCallbackUrl check on any host.
    const signInUrl = new URL('/sign-in', request.nextUrl.origin);
    signInUrl.searchParams.set('callbackUrl', `${pathname}${search}`);
    // 303 so form posts / server actions from an expired session arrive as a GET.
    return NextResponse.redirect(signInUrl, request.method === 'GET' ? 307 : 303);
  }

  // `?lang=` reaches getLocale as a header; unknown values are ignored there. Browsing on from a page keeps its
  // language, so a shared link stays in its language without touching the visitor's saved one.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete(URL_LOCALE_HEADER);
  const urlLocale = urlLocaleOf(request.nextUrl, request.headers.get('referer'));
  if (urlLocale) requestHeaders.set(URL_LOCALE_HEADER, urlLocale);

  // Next.js reads the nonce from the request's CSP header and puts it on its own scripts; the layout reads x-nonce.
  const nonce = btoa(crypto.randomUUID());
  const contentSecurityPolicy = buildContentSecurityPolicy({ nonce, isDev: process.env.NODE_ENV === 'development', isFramable: pathname.startsWith(FRAMABLE_PATH) });
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', contentSecurityPolicy);
  // The page reads the new seed on this very request, so the first view and the way back show the same order.
  const mixCookie = pathname === '/explore' ? request.cookies.get(MIX_COOKIE)?.value : undefined;
  const newSeed = pathname === '/explore' && needsNewMix(mixCookie, request.cookies.has(QUIET_REFRESH_COOKIE)) ? newMixSeed() : undefined;
  if (newSeed) requestHeaders.set('cookie', withCookie(request.headers.get('cookie'), MIX_COOKIE, newSeed));
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', contentSecurityPolicy);
  // A kept seed is marked as seen now, so coming back from a listing never reshuffles the list behind it.
  const mixValue = newSeed ?? (mixCookie && renewMix(mixCookie));
  if (mixValue) response.cookies.set(MIX_COOKIE, mixValue, { maxAge: MIX_COOKIE_DAYS * 24 * 60 * 60, httpOnly: true, sameSite: 'lax', path: '/' });

  return response;
}

// Pages and server-action posts only: they need the sign-in guard.
export const config = {
  matcher: ['/((?!api|_vercel|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|webp|svg|ico|woff2|mp4|glb|gif)$).*)'],
};
