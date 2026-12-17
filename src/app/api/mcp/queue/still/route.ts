import { NextResponse } from 'next/server';
import {
  mcpPostOnlyOptions,
  parseConfirmedMcpPostBody,
  requireMcpScope,
} from '@/lib/auth/mcp-request-server';
import { logMcpAction, mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { queueTakeToComfyUi } from '@/lib/comfyui/queue-take-server';
import { recordComfyJobOwner } from '@/lib/sqlite/comfy-file-owners';

export const runtime = 'nodejs';

const MAX_PROMPT_LENGTH = 4000;

function optionalFiniteNumber(
  value: unknown,
  min: number,
  max: number,
  integer = false
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const clamped = Math.max(min, Math.min(max, value));
  return integer ? Math.floor(clamped) : clamped;
}

export async function POST(request: Request) {
  const ctx = requireMcpScope(request, 'write:queue');
  if (ctx instanceof NextResponse) return ctx;

  const body = await parseConfirmedMcpPostBody<{
    prompt?: unknown;
    negativePrompt?: unknown;
    model?: unknown;
    seed?: unknown;
    width?: unknown;
    height?: unknown;
    steps?: unknown;
    cfg?: unknown;
  }>(request);
  if (body instanceof NextResponse) return body;

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt) {
    return mcpJsonResponse({ error: 'prompt is required.' }, { status: 400 });
  }
  if (prompt.length > MAX_PROMPT_LENGTH) {
    return mcpJsonResponse(
      { error: `prompt must be at most ${MAX_PROMPT_LENGTH} characters.` },
      { status: 400 }
    );
  }

  const negativePrompt =
    typeof body.negativePrompt === 'string'
      ? body.negativePrompt.trim().slice(0, MAX_PROMPT_LENGTH) || undefined
      : undefined;
  const model =
    typeof body.model === 'string' ? body.model.trim().slice(0, 120) || undefined : undefined;

  const seed = optionalFiniteNumber(body.seed, 0, Number.MAX_SAFE_INTEGER, true);
  const width = optionalFiniteNumber(body.width, 64, 4096, true);
  const height = optionalFiniteNumber(body.height, 64, 4096, true);
  const steps = optionalFiniteNumber(body.steps, 1, 150, true);
  const cfg = optionalFiniteNumber(body.cfg, 0, 30, false);

  const params = {
    ...(seed !== undefined ? { seed } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(cfg !== undefined ? { cfg } : {}),
  };

  // Strictly own user reader when sign-in is on; ignore any workflow/comfyUrl/engineUrl fields.
  const fileReader = ctx.authEnabled
    ? ({ kind: 'user', id: ctx.token.userId } as const)
    : ({ kind: 'local' } as const);

  try {
    const result = await queueTakeToComfyUi(
      {
        negativePrompt,
        model,
        ...(Object.keys(params).length > 0 ? { params } : {}),
      },
      prompt,
      { fileReader }
    );

    if (result.status === 404) {
      logMcpAction({ token: ctx.token, action: 'queue_still', outcome: 'refused:404' });
      return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
    }
    if (!result.ok || !result.promptId) {
      logMcpAction({ token: ctx.token, action: 'queue_still', outcome: 'failed:502' });
      return mcpJsonResponse({ ok: false, error: 'Could not queue the still.' }, { status: 502 });
    }

    try {
      recordComfyJobOwner(result.promptId, ctx.galleryOwner, {
        comfyUrl: result.comfyUrl ?? null,
      });
    } catch {
      // Do not hide a queued prompt id if owner recording fails.
    }

    logMcpAction({
      token: ctx.token,
      action: 'queue_still',
      target: result.promptId,
      outcome: 'ok',
    });

    return mcpJsonResponse({
      ok: true,
      promptId: result.promptId,
    });
  } catch {
    logMcpAction({ token: ctx.token, action: 'queue_still', outcome: 'error:502' });
    return mcpJsonResponse({ ok: false, error: 'Could not queue the still.' }, { status: 502 });
  }
}

export async function OPTIONS() {
  return mcpPostOnlyOptions();
}
