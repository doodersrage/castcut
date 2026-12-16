import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { suggestSpokenLine } from '@/lib/audio/spoken-line-server';
import {
  SPOKEN_LINE_MANNER_MAX,
  SPOKEN_LINE_SAMPLE_CHARS,
  SPOKEN_LINE_SAMPLE_LINES,
} from '@/lib/audio/spoken-line';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/spoken-line');
}

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

/**
 * POST { scene, setting?, when?, name?, personality?, manner?, sampleLines?, lead?, heat?, avoid?, replyTo?, continues?,
 * kind? } → { line }. kind 'narration': the film's voice-over over the shot; `continues`: the
 * lines already said in the clip, in order — the next one follows them.
 */
async function handlePost(request: Request) {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const line = await suggestSpokenLine(
      {
        scene: text(body.scene, 400),
        setting: text(body.setting, 200) || undefined,
        when: text(body.when, 40) || undefined,
        name: text(body.name, 60) || undefined,
        personality: text(body.personality, 300) || undefined,
        manner: text(body.manner, SPOKEN_LINE_MANNER_MAX) || undefined,
        sampleLines: Array.isArray(body.sampleLines)
          ? body.sampleLines
              .filter((entry): entry is string => typeof entry === 'string')
              .map(entry => entry.trim().slice(0, SPOKEN_LINE_SAMPLE_CHARS))
              .filter(Boolean)
              .slice(0, SPOKEN_LINE_SAMPLE_LINES)
          : undefined,
        lead: body.lead === 'man' ? 'man' : 'woman',
        heat:
          body.heat === 'flirty' || body.heat === 'sensual' || body.heat === 'explicit'
            ? body.heat
            : 'clean',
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

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
