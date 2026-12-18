/**
 * Zero-dependency JSON-RPC 2.0 Model Context Protocol (MCP) server core for Castcut.
 * Calls Castcut's read-only `/api/mcp/*` HTTP endpoints using a scoped `mcp_` bearer token.
 * Nothing listens on the network; stdio transport lives in `scripts/mcp-server.mjs`.
 */

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_SERVER_INFO = { name: 'castcut-mcp', version: '0.1.0' };
export const DEFAULT_CASTCUT_URL = 'http://127.0.0.1:47832';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_ACTION_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

export const MCP_TOOLS = [
  {
    name: 'castcut_status',
    description:
      'Get Castcut health (LLM, ComfyUI, storage, sign-in) and your active job summaries.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'castcut_queue',
    description: 'List your ComfyUI queue jobs on the server-configured ComfyUI instance.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['pending', 'in_progress', 'completed', 'failed'],
          description: 'Optional status filter.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max jobs (default 50).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'castcut_runs',
    description: 'List your shot runs (newest first).',
    inputSchema: {
      type: 'object',
      properties: {
        castId: { type: 'string', description: 'Optional Cast member id filter.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max runs (default 20).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'castcut_run_detail',
    description: 'Inspect one shot run summary and its recent "What it did" log.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Run id.' },
        logLimit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Max log entries (default 50, max 200).',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'castcut_what_it_did',
    description: 'Read the sanitized "What it did" log entries for one shot run.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Run id.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Max log entries (default 50, max 200).',
        },
        after: {
          type: 'number',
          description: 'Only return entries strictly newer than this timestamp (ms).',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'castcut_gallery_search',
    description:
      'Search your Gallery metadata (ids, prompts, tags, ratings). Returns no pictures, URLs, or held items.',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Substring match across prompts, tags, and group.' },
        tag: { type: 'string', description: 'Exact tag match (case-insensitive).' },
        status: { type: 'string', description: 'Exact status match.' },
        favorite: { type: 'boolean', description: 'When true, return only favorites.' },
        minRating: {
          type: 'number',
          minimum: 0,
          maximum: 5,
          description: 'Minimum review rating.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description: 'Page size (default 20).',
        },
        offset: { type: 'integer', minimum: 0, description: 'Pagination offset (default 0).' },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: 'castcut_queue_still',
    description:
      'Queue a single still prompt to the server-configured ComfyUI (requires write:queue and confirm: true).',
    inputSchema: {
      type: 'object',
      properties: {
        confirm: {
          type: 'boolean',
          const: true,
          description: 'Must be true to confirm queuing a GPU job.',
        },
        prompt: { type: 'string', minLength: 1, maxLength: 4000, description: 'Positive prompt.' },
        negativePrompt: {
          type: 'string',
          maxLength: 4000,
          description: 'Optional negative prompt.',
        },
        model: { type: 'string', maxLength: 120, description: 'Optional model id.' },
        seed: { type: 'integer', minimum: 0, description: 'Optional seed.' },
        width: { type: 'integer', minimum: 64, maximum: 4096, description: 'Optional width.' },
        height: { type: 'integer', minimum: 64, maximum: 4096, description: 'Optional height.' },
        steps: { type: 'integer', minimum: 1, maximum: 150, description: 'Optional step count.' },
        cfg: { type: 'number', minimum: 0, maximum: 30, description: 'Optional CFG scale.' },
      },
      required: ['confirm', 'prompt'],
      additionalProperties: false,
    },
    annotations: WRITE_ACTION_ANNOTATIONS,
  },
  {
    name: 'castcut_run_action',
    description:
      'Start, pause, or cancel one of your own shot runs (requires write:runs and confirm: true).',
    inputSchema: {
      type: 'object',
      properties: {
        confirm: {
          type: 'boolean',
          const: true,
          description: 'Must be true to confirm changing run state.',
        },
        id: { type: 'string', minLength: 1, description: 'Run id.' },
        action: { type: 'string', enum: ['start', 'pause', 'cancel'], description: 'Run action.' },
      },
      required: ['confirm', 'id', 'action'],
      additionalProperties: false,
    },
    annotations: WRITE_ACTION_ANNOTATIONS,
  },
  {
    name: 'castcut_recheck',
    description:
      'Run the server adult-appearance check on one of your kept Gallery entries (requires write:recheck and confirm: true).',
    inputSchema: {
      type: 'object',
      properties: {
        confirm: {
          type: 'boolean',
          const: true,
          description: 'Must be true to confirm running a vision check.',
        },
        entryId: { type: 'string', minLength: 1, description: 'Gallery entry id.' },
        clothed: { type: 'boolean', description: 'Optional clothed-mood check flag.' },
        index: { type: 'integer', minimum: 0, description: 'Optional output image index.' },
      },
      required: ['confirm', 'entryId'],
      additionalProperties: false,
    },
    annotations: WRITE_ACTION_ANNOTATIONS,
  },
  {
    name: 'castcut_gallery_image',
    description:
      'Fetch a thumbnail or original image (max 4 MiB) of one of your own Gallery entries whose adult check has passed (requires read:media). An older picture is checked the first time it is asked for: until then the answer says it is waiting, and to try again in a few minutes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1, description: 'Gallery entry id.' },
        variant: {
          type: 'string',
          enum: ['thumb', 'original'],
          description: 'Image variant (default thumb).',
        },
        index: { type: 'integer', minimum: 0, description: 'Optional output image index.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
];

/**
 * Validates `CASTCUT_URL`. Plain `http://` is allowed only on loopback hosts unless
 * `allowRemoteHttp` is true (`CASTCUT_MCP_ALLOW_REMOTE_HTTP=1`), so tokens are not sent in
 * plaintext over a network by accident.
 */
export function validateCastcutUrl(rawUrl, allowRemoteHttp = false) {
  const input = (rawUrl || DEFAULT_CASTCUT_URL).trim();
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('CASTCUT_URL is not a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('CASTCUT_URL must use http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('CASTCUT_URL must not contain embedded credentials.');
  }
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(host) && !allowRemoteHttp) {
      throw new Error(
        'Refusing plaintext http:// for a non-loopback CASTCUT_URL. Use https:// or set CASTCUT_MCP_ALLOW_REMOTE_HTTP=1.'
      );
    }
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function redactToken(text, token) {
  if (!token || typeof text !== 'string') return String(text ?? '');
  return text.split(token).join('[redacted-token]');
}

function buildQuery(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function toolTextResult(payload, isError = false) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return isError
    ? { content: [{ type: 'text', text }], isError: true }
    : { content: [{ type: 'text', text }] };
}

export function createMcpServer({ baseUrl, token, allowRemoteHttp = false, fetchImpl = fetch }) {
  const normalizedUrl = validateCastcutUrl(baseUrl, allowRemoteHttp);
  if (typeof token !== 'string' || !token.startsWith('mcp_') || token.length <= 4) {
    throw new Error('CASTCUT_MCP_TOKEN must be set to a scoped mcp_ token.');
  }

  async function apiGet(pathAndQuery) {
    const response = await fetchImpl(`${normalizedUrl}${pathAndQuery}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      redirect: 'manual',
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const msg =
        typeof body?.error === 'string' && body.error.trim()
          ? body.error.trim()
          : `Castcut API returned HTTP ${response.status}.`;
      return { ok: false, error: redactToken(msg, token) };
    }
    return { ok: true, data: body };
  }

  async function apiPost(path, payload) {
    const response = await fetchImpl(`${normalizedUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const msg =
        typeof body?.error === 'string' && body.error.trim()
          ? body.error.trim()
          : `Castcut API returned HTTP ${response.status}.`;
      return { ok: false, error: redactToken(msg, token) };
    }
    return { ok: true, data: body };
  }

  async function callTool(name, args = {}) {
    const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    try {
      switch (name) {
        case 'castcut_status': {
          const res = await apiGet('/api/mcp/status');
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_queue': {
          const q = buildQuery({ status: input.status, limit: input.limit });
          const res = await apiGet(`/api/mcp/queue${q}`);
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_runs': {
          const q = buildQuery({ castId: input.castId, limit: input.limit });
          const res = await apiGet(`/api/mcp/runs${q}`);
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_run_detail': {
          const id = typeof input.id === 'string' ? input.id.trim() : '';
          if (!id) return toolTextResult('id is required.', true);
          const q = buildQuery({ logLimit: input.logLimit });
          const res = await apiGet(`/api/mcp/runs/${encodeURIComponent(id)}${q}`);
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_what_it_did': {
          const id = typeof input.id === 'string' ? input.id.trim() : '';
          if (!id) return toolTextResult('id is required.', true);
          const q = buildQuery({ limit: input.limit, after: input.after });
          const res = await apiGet(`/api/mcp/runs/${encodeURIComponent(id)}${q}`);
          if (!res.ok) return toolTextResult(res.error, true);
          return toolTextResult({
            runId: res.data?.run?.id ?? id,
            label: res.data?.run?.label,
            whatItDid: res.data?.whatItDid,
          });
        }
        case 'castcut_gallery_search': {
          const q = buildQuery({
            q: input.q,
            tag: input.tag,
            status: input.status,
            favorite: input.favorite === true ? 'true' : undefined,
            minRating: input.minRating,
            limit: input.limit,
            offset: input.offset,
          });
          const res = await apiGet(`/api/mcp/gallery${q}`);
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_queue_still': {
          if (input.confirm !== true) {
            return toolTextResult('confirm: true is required to queue a still.', true);
          }
          const res = await apiPost('/api/mcp/queue/still', {
            confirm: true,
            prompt: input.prompt,
            ...(input.negativePrompt !== undefined ? { negativePrompt: input.negativePrompt } : {}),
            ...(input.model !== undefined ? { model: input.model } : {}),
            ...(input.seed !== undefined ? { seed: input.seed } : {}),
            ...(input.width !== undefined ? { width: input.width } : {}),
            ...(input.height !== undefined ? { height: input.height } : {}),
            ...(input.steps !== undefined ? { steps: input.steps } : {}),
            ...(input.cfg !== undefined ? { cfg: input.cfg } : {}),
          });
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_run_action': {
          if (input.confirm !== true) {
            return toolTextResult('confirm: true is required to change a run.', true);
          }
          const id = typeof input.id === 'string' ? input.id.trim() : '';
          if (!id) return toolTextResult('id is required.', true);
          const res = await apiPost(`/api/mcp/runs/${encodeURIComponent(id)}/action`, {
            confirm: true,
            action: input.action,
          });
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_recheck': {
          if (input.confirm !== true) {
            return toolTextResult('confirm: true is required to run a re-check.', true);
          }
          const res = await apiPost('/api/mcp/gallery/recheck', {
            confirm: true,
            entryId: input.entryId,
            ...(input.clothed !== undefined ? { clothed: input.clothed } : {}),
            ...(input.index !== undefined ? { index: input.index } : {}),
          });
          return res.ok ? toolTextResult(res.data) : toolTextResult(res.error, true);
        }
        case 'castcut_gallery_image': {
          const id = typeof input.id === 'string' ? input.id.trim() : '';
          if (!id) return toolTextResult('id is required.', true);
          const variant = input.variant === 'original' ? 'original' : 'thumb';
          const q = buildQuery({ variant, index: input.index });
          const response = await fetchImpl(
            `${normalizedUrl}/api/mcp/gallery/${encodeURIComponent(id)}/media${q}`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'image/*',
              },
              redirect: 'manual',
            }
          );
          if (!response.ok) {
            const errBody = await response.json().catch(() => ({}));
            const msg =
              typeof errBody?.error === 'string' && errBody.error.trim()
                ? errBody.error.trim()
                : `Castcut API returned HTTP ${response.status}.`;
            return toolTextResult(redactToken(msg, token), true);
          }
          const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim();
          if (!mimeType.startsWith('image/')) {
            return toolTextResult('Castcut did not return an image.', true);
          }
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.byteLength > 4 * 1024 * 1024) {
            return toolTextResult('Image exceeds the 4 MiB MCP limit.', true);
          }
          return {
            content: [
              {
                type: 'image',
                data: Buffer.from(bytes).toString('base64'),
                mimeType,
              },
            ],
          };
        }
        default:
          return toolTextResult(`Unknown tool: ${name}`, true);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request to Castcut failed.';
      return toolTextResult(redactToken(message, token), true);
    }
  }

  /**
   * Handles one parsed JSON-RPC 2.0 message. Returns `null` for notifications (no `id`).
   */
  async function handleMessage(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      return jsonRpcError(null, -32600, 'Invalid JSON-RPC request.');
    }
    const { id, method, params } = message;
    const hasId = id !== undefined && id !== null;

    if (typeof method !== 'string') {
      return hasId ? jsonRpcError(id, -32600, 'Missing method.') : null;
    }

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }

    switch (method) {
      case 'initialize':
        return jsonRpcResult(id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: MCP_SERVER_INFO,
        });
      case 'ping':
        return jsonRpcResult(id, {});
      case 'tools/list':
        return jsonRpcResult(id, { tools: MCP_TOOLS });
      case 'tools/call': {
        const toolName = typeof params?.name === 'string' ? params.name : '';
        if (!toolName) {
          return jsonRpcError(id, -32602, 'tools/call requires params.name.');
        }
        const result = await callTool(toolName, params?.arguments);
        return jsonRpcResult(id, result);
      }
      default:
        return hasId ? jsonRpcError(id, -32601, `Method not found: ${method}`) : null;
    }
  }

  return { baseUrl: normalizedUrl, handleMessage };
}
