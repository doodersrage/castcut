import { NextResponse } from 'next/server';
import { mcpGetOnlyOptions, requireMcpScope } from '@/lib/auth/mcp-request-server';
import { mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import {
  MCP_RUN_LOG_DEFAULT,
  MCP_RUN_LOG_MAX,
  clampInt,
  formatMcpRunLog,
  summarizeMcpRun,
} from '@/lib/mcp/read-format';
import { readSceneRun } from '@/lib/sqlite/scene-runs';

export const runtime = 'nodejs';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const ctx = requireMcpScope(request, 'read:runs');
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await context.params;
  const runId = id.trim();
  if (!runId) {
    return mcpJsonResponse({ error: 'Run id is required.' }, { status: 400 });
  }

  const run = readSceneRun(ctx.ownerScope, runId);
  if (!run) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }

  const { searchParams } = new URL(request.url);
  const logLimit = clampInt(
    searchParams.get('logLimit') ?? searchParams.get('limit'),
    MCP_RUN_LOG_DEFAULT,
    1,
    MCP_RUN_LOG_MAX
  );
  const afterRaw = searchParams.get('after');
  const after = afterRaw ? Number(afterRaw) : 0;

  return mcpJsonResponse({
    run: summarizeMcpRun(run),
    whatItDid: formatMcpRunLog(run, {
      limit: logLimit,
      after: Number.isFinite(after) ? after : 0,
    }),
  });
}

export async function OPTIONS() {
  return mcpGetOnlyOptions();
}
