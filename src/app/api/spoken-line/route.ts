import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import { serverSpokenLineHeat } from '@/lib/audio/spoken-line';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { suggestSpokenLine } from '@/lib/audio/spoken-line-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/spoken-line');
}

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/**
 * POST { scene, setting?, when?, name?, personality?, lead?, heat?, avoid?, replyTo?, continues?,
 * kind? } → { line }. kind 'narration': the film's voice-over over the shot; `continues`: the
 * lines already said in the clip, in order — the next one follows them.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const line = await suggestSpokenLine(
      {
        scene: text(body.scene, 400),
        setting: text(body.setting, 200) || undefined,
        when: text(body.when, 40) || undefined,
        name: text(body.name, 60) || undefined,
        personality: text(body.personality, 300) || undefined,
        lead: body.lead === 'man' ? 'man' : 'woman',
        // The server's own adult setting caps it (an adult heat is never the page's to unlock).
        heat: serverSpokenLineHeat(body.heat, isNsfwGeneratorEnabledServer()),
        replyTo: text(body.replyTo, 160) || undefined,
        kind: body.kind === 'narration' ? 'narration' : 'line',
        avoid: Array.isArray(body.avoid)
          ? body.avoid
              .filter((entry): entry is string => typeof entry === 'string')
              .map(entry => entry.slice(0, 160))
              .slice(0, 6)
          : undefined,
        continues: Array.isArray(body.continues)
          ? body.continues
              .filter((entry): entry is string => typeof entry === 'string')
              .map(entry => entry.slice(0, 160))
              .slice(0, 8)
          : undefined,
      },
      parseLlmRequestOptions(body as Parameters<typeof parseLlmRequestOptions>[0])
    );
    return apiJson({ line });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not suggest a line.';
    return apiError(message, /first|needs the LLM/i.test(message) ? 400 : 502);
  }
}
