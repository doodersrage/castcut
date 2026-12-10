import { NextResponse } from 'next/server';
import { acceptedRequestOrigins, isTrustedOriginHost } from '@/lib/server/same-origin-host';
import type { NextRequest } from 'next/server';
import {
  checkRateLimit,
  isHighVolumeMediaRoute,
  mediaRateLimitMax,
  rateLimitClientKey,
} from '@/lib/server/api-rate-limit';
import { resolveUserIdFromApiKey } from '@/lib/auth/api-keys';
import { readSessionFromRequest } from '@/lib/auth/session';
import { findUserById, listGroups } from '@/lib/auth/store';
import { checkUserRateLimit } from '@/lib/user/quotas';
import { logApiUsage } from '@/lib/server/api-usage-log';
import { authorizeAppRequest } from '@/lib/auth/access';
import { phoneViewRedirect, VIEW_COOKIE } from '@/lib/app/phone-view';
import { isInternalCall } from '@/lib/auth/internal-call-server';

function timingSafeEqualString(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
}

function extractToken(request: NextRequest): string | undefined {
  const authorization = request.headers.get('authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    const token = authorization.slice(7).trim();
    if (token) {
      return token;
    }
  }
  return request.headers.get('x-prompt-api-token')?.trim() || undefined;
}

function isTrustedSameOrigin(request: NextRequest): boolean {
  const accepted = acceptedRequestOrigins({
    serverOrigin: request.nextUrl.origin,
    host: request.headers.get('host'),
    protocol: request.nextUrl.protocol,
    forwardedProto: request.headers.get('x-forwarded-proto'),
    trustedHosts: process.env.PROMPT_TRUSTED_HOSTS,
    forwardedHost: request.headers.get('x-forwarded-host'),
  });
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      return (
        accepted.includes(new URL(origin).origin) ||
        isTrustedOriginHost(origin, process.env.PROMPT_TRUSTED_HOSTS)
      );
    } catch {
      return false;
    }
  }
  const site = request.headers.get('sec-fetch-site');
  if (site === 'same-origin' || site === 'none') {
    return true;
  }
  // Embedded browsers (Cursor IDE) often omit Origin + Sec-Fetch-Site on fetch.
  const referer = request.headers.get('referer');
  if (referer) {
    try {
      return (
        accepted.includes(new URL(referer).origin) ||
        isTrustedOriginHost(referer, process.env.PROMPT_TRUSTED_HOSTS)
      );
    } catch {
      return false;
    }
  }
  return false;
}

// Matches ONLY the shared PROMPT_API_TOKEN secret. This gate decides whether
// authorizeAppRequest() (which enforces user.enabled and blocked-feature checks)
// gets skipped entirely, so it must never also accept a personal (`pt_`) API key —
// otherwise a disabled or feature-blocked user could keep full access via their own
// key whenever an operator has PROMPT_API_TOKEN configured. Personal-key holders
// still authenticate fine through authorizeAppRequest()'s own resolveRequestUser().
function hasValidServiceToken(request: NextRequest): boolean {
  const expected = process.env.PROMPT_API_TOKEN?.trim();
  if (!expected) {
    return false;
  }
  const provided = extractToken(request);
  if (!provided) {
    return false;
  }
  return timingSafeEqualString(provided, expected);
}

export function proxy(request: NextRequest) {
  const started = Date.now();
  const path = request.nextUrl.pathname;
  const clientKey = rateLimitClientKey(request);
  const isApiRoute = path.startsWith('/api/');
  // The server's own call to one of the few routes its internal key opens (resumed work after a
  // restart, the scheduled batch's steps; auth/internal-call-server.ts): no user, no token.
  const internal =
    isApiRoute &&
    isInternalCall({ method: request.method, pathname: path, headers: request.headers });

  if (isApiRoute) {
    const session = readSessionFromRequest(request);
    const apiKeyUserId = resolveUserIdFromApiKey(extractToken(request));
    const user =
      session && !apiKeyUserId
        ? findUserById(session.userId)
        : apiKeyUserId
          ? findUserById(apiKeyUserId)
          : null;
    const limit = isHighVolumeMediaRoute(path)
      ? checkRateLimit(clientKey, path, mediaRateLimitMax())
      : user && user.enabled
        ? checkUserRateLimit({
            user,
            groups: listGroups(),
            clientKey,
            path,
          })
        : checkRateLimit(clientKey, path);
    if (!limit.allowed) {
      logApiUsage({
        at: started,
        method: request.method,
        path,
        status: 429,
        durationMs: Date.now() - started,
        clientKey,
        rateLimited: true,
      });
      return NextResponse.json(
        { error: 'Rate limit exceeded. Try again later.' },
        {
          status: 429,
          headers: {
            'Retry-After': String(limit.retryAfterSec),
            'Access-Control-Allow-Origin': '*',
          },
        }
      );
    }

    const expected = process.env.PROMPT_API_TOKEN?.trim();
    if (expected && request.method !== 'OPTIONS' && !internal) {
      const provided = extractToken(request);
      const userKeyOk = provided?.startsWith('pt_') && resolveUserIdFromApiKey(provided);
      if (!provided || (!timingSafeEqualString(provided, expected) && !userKeyOk)) {
        if (!isTrustedSameOrigin(request)) {
          logApiUsage({
            at: started,
            method: request.method,
            path,
            status: 401,
            durationMs: Date.now() - started,
            clientKey,
          });
          return NextResponse.json(
            {
              error:
                'Unauthorized. Set Authorization: Bearer <PROMPT_API_TOKEN> (or X-Prompt-Api-Token).',
            },
            {
              status: 401,
              headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Prompt-Api-Token',
              },
            }
          );
        }
      }
    }
  }

  if (!internal && !hasValidServiceToken(request)) {
    const authResult = authorizeAppRequest(request);
    if (!authResult.ok) {
      if (isApiRoute) {
        logApiUsage({
          at: started,
          method: request.method,
          path,
          status: authResult.status,
          durationMs: Date.now() - started,
          clientKey,
        });
        return NextResponse.json(
          { error: authResult.error },
          {
            status: authResult.status,
            headers: { 'Access-Control-Allow-Origin': '*' },
          }
        );
      }

      if (authResult.status === 403) {
        return NextResponse.redirect(new URL('/forbidden', request.url));
      }

      const loginUrl = new URL('/login', request.url);
      loginUrl.searchParams.set('next', `${path}${request.nextUrl.search}`);
      return NextResponse.redirect(loginUrl);
    }
  }

  // A phone opening a desk page gets the phone app, unless it picked Desk (lib/app/phone-view.ts).
  if (!isApiRoute && (request.method === 'GET' || request.method === 'HEAD')) {
    const phonePath = phoneViewRedirect({
      pathname: path,
      search: request.nextUrl.search,
      userAgent: request.headers.get('user-agent'),
      viewCookie: request.cookies.get(VIEW_COOKIE)?.value,
    });
    if (phonePath) {
      return NextResponse.redirect(new URL(phonePath, request.url));
    }
  }

  const response = NextResponse.next();
  if (isApiRoute) {
    logApiUsage({
      at: started,
      method: request.method,
      path,
      status: 200,
      durationMs: Date.now() - started,
      clientKey,
    });
  }
  return response;
}

export const config = {
  matcher: [
    '/api/:path*',
    '/((?!_next/static|_next/image|favicon.ico|manifest.json|manifest-mobile.json|icons|sw.js|sw-gallery.js|wildcards|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
