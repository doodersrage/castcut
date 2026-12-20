import { NextResponse } from 'next/server';
import { mcpGetOnlyOptions, requireMcpScope } from '@/lib/auth/mcp-request-server';
import { mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { gatherJobSources, jobSummariesFor } from '@/lib/play/job-status-server';
import { checkLlmHealth, getExpandedComfyUiHealth } from '@/lib/server/service-health';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const ctx = requireMcpScope(request, 'read:status');
  if (ctx instanceof NextResponse) return ctx;

  const [llmOk, comfyOk, sources] = await Promise.all([
    checkLlmHealth()
      .then(result => Boolean(result?.ok))
      .catch(() => false),
    getExpandedComfyUiHealth()
      .then(result => Boolean(result?.ok))
      .catch(() => false),
    gatherJobSources().catch(() => null),
  ]);

  if (!sources) {
    return mcpJsonResponse({ error: 'Could not read the jobs.' }, { status: 500 });
  }

  // Strictly scope to the token's own user when sign-in is on (no admin widening, no usernames).
  const viewer = {
    userId: ctx.authEnabled ? ctx.token.userId : null,
    all: !ctx.authEnabled,
  };
  const jobs = jobSummariesFor(sources, viewer);

  return mcpJsonResponse({
    ok: true,
    authEnabled: ctx.authEnabled,
    storage: isServerStorageEnabled(),
    llm: { ok: llmOk },
    comfyui: { ok: comfyOk },
    jobs,
  });
}

export async function OPTIONS() {
  return mcpGetOnlyOptions();
}
