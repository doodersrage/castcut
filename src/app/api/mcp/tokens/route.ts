import { NextResponse } from 'next/server';
import { appendAuditLog } from '@/lib/auth/audit-log';
import { MCP_SCOPE_DEFINITIONS, isMcpTokenString } from '@/lib/auth/mcp-scopes';
import {
  MCP_NO_STORE_HEADERS,
  createMcpToken,
  listMcpTokens,
  mcpJsonResponse,
  revokeMcpToken,
} from '@/lib/auth/mcp-tokens-server';
import { readSessionFromRequest } from '@/lib/auth/session';
import { findUserById, isAuthEnabled } from '@/lib/auth/store';
import { isSameOriginRequest } from '@/lib/server/same-origin-host';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

export const runtime = 'nodejs';

/**
 * Rejects any request carrying a Bearer `mcp_` / `pt_` token or `X-Prompt-Api-Token`.
 * MCP tokens may only be managed from a browser session (or same-origin browser page when
 * sign-in is off) — never from an API key or MCP token itself.
 */
function hasDisallowedTokenHeader(request: Request): boolean {
  if (request.headers.get('x-prompt-api-token')?.trim()) {
    return true;
  }
  const authorization = request.headers.get('authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    const token = authorization.slice(7).trim();
    if (token.startsWith('pt_') || isMcpTokenString(token)) {
      return true;
    }
  }
  return false;
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  return contentType.split(';')[0]?.trim() === 'application/json';
}

type TokenManagerActor = {
  userId: string;
  actorUsername: string;
  authEnabled: boolean;
};

function resolveTokenManager(
  request: Request,
  requireJson: boolean
): TokenManagerActor | NextResponse {
  if (hasDisallowedTokenHeader(request)) {
    return mcpJsonResponse(
      { error: 'MCP tokens cannot be managed using an API key or MCP token.' },
      { status: 403 }
    );
  }
  if (!isServerStorageEnabled()) {
    return mcpJsonResponse(
      { error: 'Server storage is disabled. Set PROMPT_DATA_DIR to use MCP tokens.' },
      { status: 503 }
    );
  }
  const authEnabled = isAuthEnabled();
  if (authEnabled) {
    const session = readSessionFromRequest(request);
    const user = session ? findUserById(session.userId) : null;
    if (!user?.enabled) {
      return mcpJsonResponse({ error: 'Sign in required.' }, { status: 401 });
    }
    if (requireJson && !hasJsonContentType(request)) {
      return mcpJsonResponse({ error: 'Content-Type must be application/json.' }, { status: 415 });
    }
    return { userId: user.id, actorUsername: user.username, authEnabled: true };
  }

  // Sign-in off: same-origin check blocks cross-origin browser pages (and rejects
  // `sec-fetch-site: none`). Note: it cannot stop another local process on the same host.
  if (!isSameOriginRequest(request)) {
    return mcpJsonResponse(
      { error: 'MCP tokens can only be managed from this app.' },
      { status: 403 }
    );
  }
  if (requireJson && !hasJsonContentType(request)) {
    return mcpJsonResponse({ error: 'Content-Type must be application/json.' }, { status: 415 });
  }
  return { userId: '', actorUsername: 'local', authEnabled: false };
}

export async function GET(request: Request) {
  const actor = resolveTokenManager(request, false);
  if (actor instanceof NextResponse) return actor;
  return mcpJsonResponse({
    tokens: listMcpTokens(actor.userId),
    authEnabled: actor.authEnabled,
    scopes: MCP_SCOPE_DEFINITIONS,
  });
}

export async function POST(request: Request) {
  const actor = resolveTokenManager(request, true);
  if (actor instanceof NextResponse) return actor;
  let body: { label?: unknown; scopes?: unknown };
  try {
    body = (await request.json()) as { label?: unknown; scopes?: unknown };
  } catch {
    return mcpJsonResponse({ error: 'A JSON body is required.' }, { status: 400 });
  }
  const label = typeof body.label === 'string' ? body.label : '';
  const created = createMcpToken({
    userId: actor.userId,
    label,
    scopes: body.scopes,
  });
  if ('error' in created) {
    return mcpJsonResponse({ error: created.error }, { status: 400 });
  }
  try {
    appendAuditLog({
      actorUserId: actor.userId || 'local',
      actorUsername: actor.actorUsername,
      action: 'mcp.token.create',
      target: created.record.id,
      details: `${created.record.prefix}… (${created.record.scopes.join(', ')})`,
    });
  } catch {
    // Audit log failures must not discard the created token response.
  }
  return mcpJsonResponse(
    {
      token: created.record,
      plaintext: created.plaintext,
    },
    { status: 201 }
  );
}

export async function DELETE(request: Request) {
  const actor = resolveTokenManager(request, true);
  if (actor instanceof NextResponse) return actor;
  let body: { id?: unknown };
  try {
    body = (await request.json()) as { id?: unknown };
  } catch {
    return mcpJsonResponse({ error: 'A JSON body is required.' }, { status: 400 });
  }
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) {
    return mcpJsonResponse({ error: 'id is required.' }, { status: 400 });
  }
  const revoked = revokeMcpToken(actor.userId, id);
  if (!revoked) {
    return mcpJsonResponse({ error: 'MCP token not found.' }, { status: 404 });
  }
  try {
    appendAuditLog({
      actorUserId: actor.userId || 'local',
      actorUsername: actor.actorUsername,
      action: 'mcp.token.revoke',
      target: revoked.id,
      details: `${revoked.prefix}…`,
    });
  } catch {
    // Audit log failures must not break revocation response.
  }
  return mcpJsonResponse({ ok: true });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 405,
    headers: {
      Allow: 'GET, POST, DELETE',
      ...MCP_NO_STORE_HEADERS,
    },
  });
}
