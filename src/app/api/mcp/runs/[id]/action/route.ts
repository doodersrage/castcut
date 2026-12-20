import { NextResponse } from 'next/server';
import {
  mcpPostOnlyOptions,
  parseConfirmedMcpPostBody,
  requireMcpScope,
} from '@/lib/auth/mcp-request-server';
import { logMcpAction, mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { userCanAccessFeature } from '@/lib/auth/store';
import { SERVER_RUN_CANCELLED } from '@/lib/day/run-loop-server';
import { pauseServerRun, startServerRunFromPage } from '@/lib/day/run-service-server';
import { readSceneRun } from '@/lib/sqlite/scene-runs';

export const runtime = 'nodejs';

const START_FEATURES = ['play', 'comfyui-api'] as const;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const ctx = requireMcpScope(request, 'write:runs');
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await context.params;
  const runId = id.trim();
  if (!runId) {
    return mcpJsonResponse({ error: 'Run id is required.' }, { status: 400 });
  }

  const body = await parseConfirmedMcpPostBody<{ action?: unknown }>(request);
  if (body instanceof NextResponse) return body;

  const action = body.action;
  if (action !== 'start' && action !== 'pause' && action !== 'cancel') {
    return mcpJsonResponse(
      { error: "action must be 'start', 'pause', or 'cancel'." },
      { status: 400 }
    );
  }

  // Strictly own-scope lookup (even for an admin's MCP token).
  const existing = readSceneRun(ctx.ownerScope, runId);
  if (!existing) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }

  const auditAction =
    action === 'start' ? 'run_start' : action === 'pause' ? 'run_pause' : 'run_cancel';

  if (action === 'pause' || action === 'cancel') {
    const stopped = pauseServerRun(
      ctx.ownerScope,
      runId,
      action === 'cancel' ? SERVER_RUN_CANCELLED : 'Paused'
    );
    logMcpAction({
      token: ctx.token,
      action: auditAction,
      target: runId,
      outcome: stopped ? 'ok' : 'not-active:409',
    });
    if (!stopped) {
      return mcpJsonResponse({ error: 'The server is not rendering that run.' }, { status: 409 });
    }
    return mcpJsonResponse({ ok: true, runId, action });
  }

  // Starting renders: with sign-in on, the account needs Play and the ComfyUI API (stopping never
  // widens anything, so pause and cancel need neither).
  if (ctx.authEnabled) {
    for (const feature of START_FEATURES) {
      if (!userCanAccessFeature(ctx.user, feature)) {
        logMcpAction({
          token: ctx.token,
          action: auditAction,
          target: runId,
          outcome: `blocked:${feature}`,
        });
        return mcpJsonResponse(
          { error: `Access to ${feature} is blocked for your account.` },
          { status: 403 }
        );
      }
    }
  }

  const started = await startServerRunFromPage(ctx.ownerScope, runId, new URL(request.url).origin);
  if (!started.ok) {
    logMcpAction({
      token: ctx.token,
      action: auditAction,
      target: runId,
      outcome: `failed:${started.status}`,
    });
    return mcpJsonResponse(
      { error: started.error || 'Could not start that run.' },
      { status: started.status }
    );
  }
  logMcpAction({
    token: ctx.token,
    action: auditAction,
    target: runId,
    outcome: started.started ? 'started' : 'already-running',
  });
  return mcpJsonResponse({ ok: true, runId, action, started: started.started });
}

export async function OPTIONS() {
  return mcpPostOnlyOptions();
}
