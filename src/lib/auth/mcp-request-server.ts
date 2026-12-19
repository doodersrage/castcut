import 'server-only';

import { NextResponse } from 'next/server';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { isMcpTokenString, type McpScope } from './mcp-scopes';
import {
  MCP_NO_STORE_HEADERS,
  authorizeMcpRequest,
  mcpJsonResponse,
  type McpTokenSummary,
} from './mcp-tokens-server';
import type { AuthUser } from './types';

function extractMcpBearer(request: Request): string | undefined {
  const authorization = request.headers.get('authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    const token = authorization.slice(7).trim();
    if (token) return token;
  }
  return request.headers.get('x-prompt-api-token')?.trim() || undefined;
}

export type VerifiedMcpContext = {
  token: McpTokenSummary;
  user: AuthUser | null;
  authEnabled: boolean;
  /** SQLite kv / scene_runs scope (`user:<id>` when auth is on, `global` when off). */
  ownerScope: string;
  /** SQLite gallery_entries owner (`<id>` when auth is on, `''` when off). */
  galleryOwner: string;
};

/**
 * Defense-in-depth auth check for `/api/mcp/*` read routes. Verifies the `mcp_` token directly
 * (in addition to `src/proxy.ts`), checks `requiredScope`, and returns strictly owner-scoped keys.
 */
export function requireMcpScope(
  request: Request,
  requiredScope: McpScope
): VerifiedMcpContext | NextResponse {
  if (!isServerStorageEnabled()) {
    return mcpJsonResponse(
      { error: 'Server storage is disabled. Set PROMPT_DATA_DIR to use MCP endpoints.' },
      { status: 503 }
    );
  }
  const rawToken = extractMcpBearer(request);
  if (!isMcpTokenString(rawToken)) {
    return mcpJsonResponse({ error: 'An MCP bearer token is required.' }, { status: 401 });
  }
  const pathname = new URL(request.url).pathname;
  const result = authorizeMcpRequest({
    token: rawToken,
    method: request.method,
    pathname,
  });
  if (!result.ok) {
    return mcpJsonResponse({ error: result.error }, { status: result.status });
  }
  if (!result.token.scopes.includes(requiredScope)) {
    return mcpJsonResponse(
      { error: `MCP token is missing required scope: ${requiredScope}.` },
      { status: 403 }
    );
  }
  const userId = result.authEnabled ? result.token.userId : null;
  return {
    token: result.token,
    user: result.user,
    authEnabled: result.authEnabled,
    ownerScope: kvScopeForUser(userId),
    galleryOwner: userId ?? '',
  };
}

export function mcpGetOnlyOptions(): NextResponse {
  return new NextResponse(null, {
    status: 405,
    headers: {
      Allow: 'GET',
      ...MCP_NO_STORE_HEADERS,
    },
  });
}

export function mcpPostOnlyOptions(): NextResponse {
  return new NextResponse(null, {
    status: 405,
    headers: {
      Allow: 'POST',
      ...MCP_NO_STORE_HEADERS,
    },
  });
}

export async function parseConfirmedMcpPostBody<T extends Record<string, unknown>>(
  request: Request
): Promise<T | NextResponse> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (contentType.split(';')[0]?.trim() !== 'application/json') {
    return mcpJsonResponse({ error: 'Content-Type must be application/json.' }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return mcpJsonResponse({ error: 'A JSON body is required.' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return mcpJsonResponse({ error: 'A JSON object body is required.' }, { status: 400 });
  }
  if ((body as { confirm?: unknown }).confirm !== true) {
    return mcpJsonResponse(
      { error: 'Explicit confirmation is required (set "confirm": true).' },
      { status: 400 }
    );
  }
  return body as T;
}
