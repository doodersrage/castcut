import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { narrationInputFrom } from '@/lib/film/narration-input';
import { renderNarration } from '@/lib/film/narration-server';
import { abandonedReply } from '@/lib/server/request-abandoned';

export const runtime = 'nodejs';
export const maxDuration = 200;

/** A narration line for a Day shot: { line, speaker, voiceSample, seed, comfyUrl } → { url }. */
export async function POST(request: Request) {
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
    return (
      abandonedReply(request) ??
      apiError(error instanceof Error ? error.message : 'Narration failed.', 502)
    );
  }
}

export function GET() {
  return apiMethodNotAllowed(['POST'], '/api/film/narration');
}
