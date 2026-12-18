import 'server-only';

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getStudioDb } from '@/lib/sqlite/studio-db';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { appendAuditLog } from './audit-log';
import {
  MCP_TOKEN_PREFIX,
  isMcpTokenString,
  matchMcpRoute,
  normalizeMcpScopes,
  type McpScope,
} from './mcp-scopes';
import { findUserById, isAuthEnabled, userCanAccessFeature } from './store';
import type { AuthUser } from './types';

export type McpTokenRecord = {
  id: string;
  /** Signed-in user id when auth is on; `''` for the single local owner when auth is off. */
  userId: string;
  label: string;
  prefix: string;
  hash: string;
  scopes: McpScope[];
  createdAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
};

export type McpTokenSummary = Omit<McpTokenRecord, 'hash'>;

type McpTokenRow = {
  id: string;
  user_id: string;
  label: string;
  prefix: string;
  hash: string;
  scopes: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
};

const LAST_USED_THROTTLE_MS = 60_000;
const DENIED_LOG_THROTTLE_MS = 60_000;
const DENIED_LOG_MAX_KEYS = 500;
const deniedLogSeen = new Map<string, number>();

export const MCP_NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie, Authorization, X-Prompt-Api-Token',
} as const;

/** JSON response for `/api/mcp/*` without wildcard CORS and never cached. */
export function mcpJsonResponse(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> }
): NextResponse {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: { ...init?.headers, ...MCP_NO_STORE_HEADERS },
  });
}

function hashMcpToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function parseScopesColumn(raw: string): McpScope[] {
  try {
    return normalizeMcpScopes(JSON.parse(raw));
  } catch {
    return [];
  }
}

function rowToRecord(row: McpTokenRow): McpTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    label: row.label,
    prefix: row.prefix,
    hash: row.hash,
    scopes: parseScopesColumn(row.scopes),
    createdAt: row.created_at,
    ...(typeof row.last_used_at === 'number' ? { lastUsedAt: row.last_used_at } : {}),
    ...(typeof row.revoked_at === 'number' ? { revokedAt: row.revoked_at } : {}),
  };
}

function toSummary(record: McpTokenRecord): McpTokenSummary {
  return {
    id: record.id,
    userId: record.userId,
    label: record.label,
    prefix: record.prefix,
    scopes: record.scopes,
    createdAt: record.createdAt,
    ...(record.lastUsedAt !== undefined ? { lastUsedAt: record.lastUsedAt } : {}),
    ...(record.revokedAt !== undefined ? { revokedAt: record.revokedAt } : {}),
  };
}

export function createMcpToken(input: {
  userId: string;
  label: string;
  scopes: unknown;
}): { record: McpTokenSummary; plaintext: string } | { error: string } {
  const scopes = normalizeMcpScopes(input.scopes);
  if (scopes.length === 0) {
    return { error: 'At least one valid scope is required.' };
  }
  const label = input.label.trim().slice(0, 80) || 'MCP token';
  const raw = randomBytes(32).toString('base64url');
  const plaintext = `${MCP_TOKEN_PREFIX}${raw}`;
  const prefix = plaintext.slice(0, 12);
  const hash = hashMcpToken(plaintext);
  const id = `mcp-${randomBytes(8).toString('hex')}`;
  const createdAt = Date.now();
  const userId = input.userId.trim();

  getStudioDb()
    .prepare(
      `INSERT INTO mcp_tokens (id, user_id, label, prefix, hash, scopes, created_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
    )
    .run(id, userId, label, prefix, hash, JSON.stringify(scopes), createdAt);

  return {
    record: { id, userId, label, prefix, scopes, createdAt },
    plaintext,
  };
}

export function listMcpTokens(userId: string): McpTokenSummary[] {
  const rows = getStudioDb()
    .prepare(
      `SELECT id, user_id, label, prefix, hash, scopes, created_at, last_used_at, revoked_at
       FROM mcp_tokens
       WHERE user_id = ? AND revoked_at IS NULL
       ORDER BY created_at DESC`
    )
    .all(userId.trim()) as McpTokenRow[];
  return rows.map(row => toSummary(rowToRecord(row)));
}

export function revokeMcpToken(userId: string, tokenId: string): McpTokenSummary | null {
  const trimmedId = tokenId.trim();
  const trimmedUser = userId.trim();
  if (!trimmedId) {
    return null;
  }
  const db = getStudioDb();
  const existing = db
    .prepare(
      `SELECT id, user_id, label, prefix, hash, scopes, created_at, last_used_at, revoked_at
       FROM mcp_tokens
       WHERE id = ? AND user_id = ? AND revoked_at IS NULL`
    )
    .get(trimmedId, trimmedUser) as McpTokenRow | undefined;
  if (!existing) {
    return null;
  }
  const revokedAt = Date.now();
  db.prepare('UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ?').run(
    revokedAt,
    trimmedId,
    trimmedUser
  );
  return toSummary({ ...rowToRecord(existing), revokedAt });
}

export function verifyMcpToken(token: string | undefined | null): McpTokenSummary | null {
  if (!isMcpTokenString(token) || !isServerStorageEnabled()) {
    return null;
  }
  const hash = hashMcpToken(token);
  const db = getStudioDb();
  const row = db
    .prepare(
      `SELECT id, user_id, label, prefix, hash, scopes, created_at, last_used_at, revoked_at
       FROM mcp_tokens
       WHERE hash = ? AND revoked_at IS NULL`
    )
    .get(hash) as McpTokenRow | undefined;
  if (!row) {
    return null;
  }
  const left = Buffer.from(row.hash);
  const right = Buffer.from(hash);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return null;
  }
  const record = rowToRecord(row);
  const now = Date.now();
  if (record.lastUsedAt === undefined || now - record.lastUsedAt >= LAST_USED_THROTTLE_MS) {
    db.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?').run(now, record.id);
    record.lastUsedAt = now;
  }
  return toSummary(record);
}

export type McpAuthResult =
  | { ok: true; token: McpTokenSummary; user: AuthUser | null; authEnabled: boolean }
  | { ok: false; status: 401 | 403; error: string; token?: McpTokenSummary };

/**
 * Verifies an `mcp_` token exclusively (no fallback to session cookies, same-origin checks, or
 * `PROMPT_API_TOKEN`), checks auth-mode symmetry, and enforces the explicit route allowlist.
 */
export function authorizeMcpRequest(input: {
  token: string;
  method: string;
  pathname: string;
  authEnabled?: boolean;
}): McpAuthResult {
  const authEnabled = input.authEnabled ?? isAuthEnabled();
  const record = verifyMcpToken(input.token);
  if (!record) {
    return { ok: false, status: 401, error: 'Invalid or revoked MCP token.' };
  }

  let user: AuthUser | null = null;
  if (authEnabled) {
    if (!record.userId) {
      return {
        ok: false,
        status: 401,
        error:
          'This MCP token was created with sign-in off and cannot be used while sign-in is on.',
      };
    }
    const found = findUserById(record.userId);
    if (!found || !found.enabled) {
      return { ok: false, status: 401, error: 'Account is disabled or unavailable.' };
    }
    user = found;
  } else if (record.userId) {
    return {
      ok: false,
      status: 401,
      error: 'This MCP token requires sign-in to be enabled.',
    };
  }

  const rule = matchMcpRoute(input.method, input.pathname);
  if (!rule) {
    return {
      ok: false,
      status: 403,
      error: 'This endpoint is not allowed for MCP tokens.',
      token: record,
    };
  }

  if (!record.scopes.includes(rule.scope)) {
    return {
      ok: false,
      status: 403,
      error: `MCP token is missing required scope: ${rule.scope}.`,
      token: record,
    };
  }

  if (authEnabled && user && rule.feature && !userCanAccessFeature(user, rule.feature)) {
    return {
      ok: false,
      status: 403,
      error: `Access to ${rule.feature} is blocked for your account.`,
      token: record,
    };
  }

  return { ok: true, token: record, user, authEnabled };
}

/**
 * Records a denied call for a recognized `mcp_` token, throttled per token + client + route so a
 * 403 loop cannot evict the 500-row admin `audit_log`.
 */
export function logMcpDenied(input: {
  token: McpTokenSummary;
  method: string;
  pathname: string;
  reason: string;
  clientKey: string;
}): void {
  const now = Date.now();
  const key = `${input.token.id}:${input.clientKey}:${input.method.toUpperCase()}:${input.pathname}`;
  const previous = deniedLogSeen.get(key);
  if (previous !== undefined && now - previous < DENIED_LOG_THROTTLE_MS) {
    return;
  }
  if (deniedLogSeen.size >= DENIED_LOG_MAX_KEYS) {
    for (const [entryKey, seenAt] of deniedLogSeen) {
      if (now - seenAt >= DENIED_LOG_THROTTLE_MS) {
        deniedLogSeen.delete(entryKey);
      }
    }
    if (deniedLogSeen.size >= DENIED_LOG_MAX_KEYS) {
      const oldest = deniedLogSeen.keys().next().value;
      if (oldest) deniedLogSeen.delete(oldest);
    }
  }
  deniedLogSeen.set(key, now);
  try {
    appendAuditLog({
      actorUserId: input.token.userId || 'local',
      actorUsername: `mcp:${input.token.label}`,
      action: 'mcp.denied',
      target: `${input.method.toUpperCase()} ${input.pathname}`,
      details: `${input.token.prefix}… (${input.reason})`,
    });
  } catch {
    // Audit logging must not break request handling.
  }
}

export function resetMcpDeniedLogThrottleForTests(): void {
  deniedLogSeen.clear();
}

/**
 * Durably records every confirmed Phase 2 MCP write action (never raw tokens, prompts, or bytes).
 */
export function logMcpAction(input: {
  token: McpTokenSummary;
  action: 'queue_still' | 'run_start' | 'run_pause' | 'run_cancel' | 'recheck';
  target?: string;
  outcome: string;
}): void {
  try {
    appendAuditLog({
      actorUserId: input.token.userId || 'local',
      actorUsername: `mcp:${input.token.label}`,
      action: `mcp.action.${input.action}`,
      ...(input.target ? { target: input.target } : {}),
      details: `${input.token.prefix}… (${input.outcome})`,
    });
  } catch {
    // Audit logging must not break request handling.
  }
}
