import { NextResponse } from 'next/server';
import { askAdultAppearanceVision } from '@/lib/adult/adult-appearance-gate-server';
import {
  mcpPostOnlyOptions,
  parseConfirmedMcpPostBody,
  requireMcpScope,
} from '@/lib/auth/mcp-request-server';
import { logMcpAction, mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { serverOwnLlmOptions } from '@/lib/llm/request-options';
import { normalizeImageDataUrl } from '@/lib/specialized/image-prompt-generator';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const ctx = requireMcpScope(request, 'write:recheck');
  if (ctx instanceof NextResponse) return ctx;

  const body = await parseConfirmedMcpPostBody<{
    entryId?: unknown;
    clothed?: unknown;
    index?: unknown;
  }>(request);
  if (body instanceof NextResponse) return body;

  const entryId = typeof body.entryId === 'string' ? body.entryId.trim() : '';
  if (!entryId || entryId.length > 200) {
    return mcpJsonResponse({ error: 'entryId is required.' }, { status: 400 });
  }
  const index =
    typeof body.index === 'number' && Number.isInteger(body.index) && body.index >= 0
      ? body.index
      : undefined;
  const clothed = body.clothed === true;

  const userId = ctx.authEnabled ? ctx.token.userId : null;
  let file;
  try {
    file =
      readGalleryMediaVariant({ userId, entryId, index, variant: 'original' }) ??
      readGalleryMediaVariant({ userId, entryId, index, variant: 'thumb' });
  } catch {
    return mcpJsonResponse({ error: 'Invalid entryId.' }, { status: 400 });
  }
  if (!file) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }

  try {
    const imageDataUrl = normalizeImageDataUrl(file.buffer.toString('base64'), file.contentType);
    // Always use the server's own LLM configuration; never accept provider/URL/key/model from MCP.
    const llm = serverOwnLlmOptions({});
    const result = await askAdultAppearanceVision({ imageDataUrl, clothed, llm });
    logMcpAction({
      token: ctx.token,
      action: 'recheck',
      target: entryId,
      outcome: result.available ? `ok:${result.reply ?? 'null'}` : 'unavailable',
    });
    return mcpJsonResponse({
      ok: true,
      entryId,
      available: result.available,
      ...(result.why ? { why: result.why } : {}),
      reply: result.reply,
    });
  } catch {
    logMcpAction({ token: ctx.token, action: 'recheck', target: entryId, outcome: 'error:500' });
    return mcpJsonResponse({ error: 'Re-check failed.' }, { status: 500 });
  }
}

export async function OPTIONS() {
  return mcpPostOnlyOptions();
}
