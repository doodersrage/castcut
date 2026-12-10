import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { narrationInputFrom } from '@/lib/film/narration-input';
import { renderNarration } from '@/lib/film/narration-server';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';
export const maxDuration = 200;

/** A narration line for a Day shot: { line, speaker, voiceSample, seed, comfyUrl } → { url }. */
async function handlePost(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    body = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  try {
    return apiJson(await renderNarration({ ...narrationInputFrom(body), signal: request.signal }));
  } catch (error) {
    return apiError(error instanceof Error ? error.message : 'Narration failed.', 502);
  }
}

export function GET() {
  return apiMethodNotAllowed(['POST'], '/api/film/narration');
}

export const POST = stopsWithPage(handlePost);
