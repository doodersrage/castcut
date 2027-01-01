import { NextResponse } from 'next/server';
import { acceptedRequestOrigins, isTrustedOriginHost } from '@/lib/server/same-origin-host';
import type { NextRequest } from 'next/server';
import {
  checkRateLimit,
  isHighVolumeMediaRoute,
  mediaRateLimitMax,
  rateLimitClientKey,
} from '@/lib/server/api-rate-limit';
import { firstAllowedPage, isMovedDashboard } from '@/lib/app/moved-routes';
import { resolveUserIdFromApiKey } from '@/lib/auth/api-keys';
import { readSessionFromRequest } from '@/lib/auth/session';
import { findUserById, isAuthEnabled, listAllowedFeatures, listGroups } from '@/lib/auth/store';
import { checkUserRateLimit } from '@/lib/user/quotas';
import { logApiUsage } from '@/lib/server/api-usage-log';
import { authorizeAppRequest, resolveRequestUser } from '@/lib/auth/access';
import { isMcpApiPath, isMcpTokenString } from '@/lib/auth/mcp-scopes';
import { authorizeMcpRequest, logMcpDenied, mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { phoneViewRedirect, VIEW_COOKIE } from '@/lib/app/phone-view';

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
  const isMcpRoute = isMcpApiPath(path);
  const providedToken = extractToken(request);
  const isMcpToken = isMcpTokenString(providedToken);
  const omitWildcardCors = isMcpRoute || isMcpToken;

  if (isApiRoute) {
    const session = isMcpToken ? null : readSessionFromRequest(request);
    const apiKeyUserId = isMcpToken ? null : resolveUserIdFromApiKey(providedToken);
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
          headers: omitWildcardCors
            ? {
                'Retry-After': String(limit.retryAfterSec),
                'Cache-Control': 'private, no-store',
                Vary: 'Cookie, Authorization, X-Prompt-Api-Token',
              }
            : {
                'Retry-After': String(limit.retryAfterSec),
                'Access-Control-Allow-Origin': '*',
              },
        }
      );
    }

    if (isMcpToken) {
      const mcpResult = authorizeMcpRequest({
        token: providedToken,
        method: request.method,
        pathname: path,
      });
      logApiUsage({
        at: started,
        method: request.method,
        path,
        status: mcpResult.ok ? 200 : mcpResult.status,
        durationMs: Date.now() - started,
        clientKey,
      });
      if (!mcpResult.ok) {
        if (mcpResult.status === 403 && mcpResult.token) {
          logMcpDenied({
            token: mcpResult.token,
            method: request.method,
            pathname: path,
            reason: mcpResult.error,
            clientKey,
          });
        }
        return mcpJsonResponse({ error: mcpResult.error }, { status: mcpResult.status });
      }
      return NextResponse.next();
    }

    const expected = process.env.PROMPT_API_TOKEN?.trim();
    if (expected && request.method !== 'OPTIONS') {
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
              headers: omitWildcardCors
                ? {
                    'Cache-Control': 'private, no-store',
                    Vary: 'Cookie, Authorization, X-Prompt-Api-Token',
                  }
                : {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                    'Access-Control-Allow-Headers':
                      'Content-Type, Authorization, X-Prompt-Api-Token',
                  },
            }
          );
        }
      }
    }
  }

  if (!isApiRoute && isMcpToken) {
    return mcpJsonResponse(
      { error: 'This endpoint is not allowed for MCP tokens.' },
      { status: 403 }
    );
  }

  // Castcut's old Dashboard address: Film, or the first page this person may open (a viewer has
  // no Film). It only names a page; that page's own request is checked below like any other.
  if (isMovedDashboard(path)) {
    const user = isAuthEnabled() ? resolveRequestUser(request) : null;
    const page = user ? firstAllowedPage(listAllowedFeatures(user)) : null;
    return NextResponse.redirect(new URL(page ?? '/play', request.url));
  }

  if (!hasValidServiceToken(request)) {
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
            headers: omitWildcardCors
              ? {
                  'Cache-Control': 'private, no-store',
                  Vary: 'Cookie, Authorization, X-Prompt-Api-Token',
                }
              : { 'Access-Control-Allow-Origin': '*' },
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
