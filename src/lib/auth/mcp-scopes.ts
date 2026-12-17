import type { AppFeatureId } from './features';

/** Distinct prefix for scoped MCP tokens. Older builds only accept `pt_` and reject `mcp_`. */
export const MCP_TOKEN_PREFIX = 'mcp_';

export const MCP_READ_SCOPES = ['read:status', 'read:runs', 'read:gallery'] as const;

export const MCP_WRITE_SCOPES = ['write:queue', 'write:runs', 'write:recheck'] as const;

export const MCP_MEDIA_SCOPES = ['read:media'] as const;

export const MCP_ALL_SCOPES = [
  ...MCP_READ_SCOPES,
  ...MCP_WRITE_SCOPES,
  ...MCP_MEDIA_SCOPES,
] as const;

export type McpScope = (typeof MCP_ALL_SCOPES)[number];

export type McpScopeDefinition = {
  id: McpScope;
  label: string;
  description: string;
};

export const MCP_SCOPE_DEFINITIONS: readonly McpScopeDefinition[] = [
  {
    id: 'read:status',
    label: 'Status and queue',
    description: 'Read server health, your job summary, and your ComfyUI queue state.',
  },
  {
    id: 'read:runs',
    label: 'Runs',
    description: 'List your shot runs and read their summaries and "What it did" logs.',
  },
  {
    id: 'read:gallery',
    label: 'Gallery search',
    description: 'Search your Gallery metadata (ids, prompts, tags, ratings). No pictures.',
  },
  {
    id: 'write:queue',
    label: 'Queue a still (write)',
    description:
      'Queue a single still prompt to the server-configured ComfyUI. Requires explicit confirmation.',
  },
  {
    id: 'write:runs',
    label: 'Control runs (write)',
    description: 'Start, pause, or cancel your own shot runs. Requires explicit confirmation.',
  },
  {
    id: 'write:recheck',
    label: 'Re-check pictures (write)',
    description:
      'Run the server adult-appearance check on one of your Gallery entries. Requires explicit confirmation.',
  },
  {
    id: 'read:media',
    label: 'Gallery pictures',
    description:
      'Fetch thumbnails or images for your own Gallery entries that have no held or withheld adult-check mark.',
  },
];

const VALID_SCOPE_SET = new Set<string>(MCP_ALL_SCOPES);

export function normalizeMcpScopes(raw: unknown): McpScope[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<McpScope>();
  const result: McpScope[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && VALID_SCOPE_SET.has(item)) {
      const scope = item as McpScope;
      if (!seen.has(scope)) {
        seen.add(scope);
        result.push(scope);
      }
    }
  }
  return result;
}

export function isMcpTokenString(token: string | undefined | null): token is string {
  return (
    typeof token === 'string' &&
    token.startsWith(MCP_TOKEN_PREFIX) &&
    token.length > MCP_TOKEN_PREFIX.length
  );
}

export type McpRouteRule = {
  method: 'GET' | 'POST';
  pattern: RegExp;
  scope: McpScope;
  feature?: AppFeatureId;
};

/**
 * Default-deny allowlist for `mcp_` tokens. Every other route and method returns 403.
 * `/api/mcp/tokens` is deliberately excluded so an MCP token can never manage tokens.
 */
export const MCP_ROUTE_ALLOWLIST: readonly McpRouteRule[] = [
  { method: 'GET', pattern: /^\/api\/mcp\/status$/, scope: 'read:status' },
  { method: 'GET', pattern: /^\/api\/mcp\/queue$/, scope: 'read:status', feature: 'comfyui-api' },
  { method: 'GET', pattern: /^\/api\/mcp\/runs$/, scope: 'read:runs' },
  { method: 'GET', pattern: /^\/api\/mcp\/runs\/[^/]+$/, scope: 'read:runs' },
  { method: 'GET', pattern: /^\/api\/mcp\/gallery$/, scope: 'read:gallery', feature: 'gallery' },
  {
    method: 'POST',
    pattern: /^\/api\/mcp\/queue\/still$/,
    scope: 'write:queue',
    feature: 'comfyui-api',
  },
  { method: 'POST', pattern: /^\/api\/mcp\/runs\/[^/]+\/action$/, scope: 'write:runs' },
  {
    method: 'POST',
    pattern: /^\/api\/mcp\/gallery\/recheck$/,
    scope: 'write:recheck',
    feature: 'gallery',
  },
  {
    method: 'GET',
    pattern: /^\/api\/mcp\/gallery\/[^/]+\/media$/,
    scope: 'read:media',
    feature: 'gallery',
  },
];

export function matchMcpRoute(method: string, pathname: string): McpRouteRule | null {
  const upper = method.toUpperCase();
  const path = pathname.split('?')[0] ?? pathname;
  for (const rule of MCP_ROUTE_ALLOWLIST) {
    if (rule.method === upper && rule.pattern.test(path)) {
      return rule;
    }
  }
  return null;
}

export function isMcpApiPath(pathname: string): boolean {
  const path = pathname.split('?')[0] ?? pathname;
  return path === '/api/mcp' || path.startsWith('/api/mcp/');
}
