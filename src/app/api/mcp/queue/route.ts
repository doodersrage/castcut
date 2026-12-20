import { NextResponse } from 'next/server';
import { mcpGetOnlyOptions, requireMcpScope } from '@/lib/auth/mcp-request-server';
import { mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { parseComfyJobList } from '@/lib/comfyui/jobs';
import { clampInt } from '@/lib/mcp/read-format';
import { comfyJobOwners } from '@/lib/sqlite/comfy-file-owners';

export const runtime = 'nodejs';

const ALLOWED_STATUSES = new Set(['pending', 'in_progress', 'completed', 'failed']);

export async function GET(request: Request) {
  const ctx = requireMcpScope(request, 'read:status');
  if (ctx instanceof NextResponse) return ctx;

  // Always use the server's configured ComfyUI address; ignore any `?comfyUrl=` query parameter.
  let baseUrl: string;
  try {
    baseUrl = getComfyUiBaseUrl().replace(/\/+$/, '');
  } catch {
    return mcpJsonResponse({ error: 'ComfyUI is not configured.' }, { status: 503 });
  }

  const { searchParams } = new URL(request.url);
  const statusParam = searchParams.get('status')?.trim().toLowerCase();
  const limit = clampInt(searchParams.get('limit'), 50, 1, 200);
  const query = new URLSearchParams({ limit: String(limit) });
  if (statusParam && ALLOWED_STATUSES.has(statusParam)) {
    query.set('status', statusParam);
  }

  try {
    const response = await fetch(`${baseUrl}/api/jobs?${query.toString()}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
      redirect: 'manual',
    });
    if (response.status === 404) {
      return mcpJsonResponse({ ok: true, jobs: [], unsupported: true });
    }
    if (!response.ok) {
      return mcpJsonResponse(
        { ok: false, error: 'ComfyUI queue is unavailable.' },
        { status: 502 }
      );
    }
    const parsed = parseComfyJobList(await response.json());
    // Strictly own rows when sign-in is on (even for admin MCP tokens — no untraced/shared jobs).
    const filtered = ctx.authEnabled
      ? parsed.filter(job => {
          try {
            return comfyJobOwners(job.id).includes(ctx.token.userId);
          } catch {
            return false;
          }
        })
      : parsed;

    const jobs = filtered.map(job => ({
      id: job.id,
      status: job.status,
      ...(job.createTime !== undefined ? { createTime: job.createTime } : {}),
      ...(job.outputsCount !== undefined ? { outputsCount: job.outputsCount } : {}),
    }));

    return mcpJsonResponse({ ok: true, jobs });
  } catch {
    return mcpJsonResponse({ ok: false, error: 'ComfyUI queue is unavailable.' }, { status: 502 });
  }
}

export async function OPTIONS() {
  return mcpGetOnlyOptions();
}
