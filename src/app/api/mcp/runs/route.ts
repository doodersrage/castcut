import { NextResponse } from 'next/server';
import { mcpGetOnlyOptions, requireMcpScope } from '@/lib/auth/mcp-request-server';
import { mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { clampInt, summarizeMcpRun } from '@/lib/mcp/read-format';
import { readSceneRuns } from '@/lib/sqlite/scene-runs';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const ctx = requireMcpScope(request, 'read:runs');
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const castId = searchParams.get('castId')?.trim() || undefined;
  const limit = clampInt(searchParams.get('limit'), 20, 1, 100);

  const runs = readSceneRuns(ctx.ownerScope, castId).slice(0, limit).map(summarizeMcpRun);

  return mcpJsonResponse({ runs });
}

export async function OPTIONS() {
  return mcpGetOnlyOptions();
}
