import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { writeDayPremiseBeats } from '@/lib/day/premise-server';
import { parseLlmRequestOptions } from '@/lib/llm/request-options';
import { DAY_LENGTH_MAX, normalizeDayMood } from '@/lib/day/planner';
import { stopsWithPage } from '@/lib/server/request-abort-server';

export const runtime = 'nodejs';

export async function GET() {
  return apiMethodNotAllowed(['POST'], '/api/day-premise');
}

async function handlePost(request: Request) {
  try {
    const body = (await request.json()) as {
      premise?: string;
      slotIds?: unknown;
      slotTimes?: unknown;
      companions?: boolean;
      previousBeats?: unknown;
      mood?: unknown;
      intimateMix?: unknown;
      playful?: unknown;
      llmTemperature?: number;
      allowTemplateFallback?: boolean;
      llmModel?: string;
      llmVisionModel?: string;
      llmEnabled?: boolean;
      llmProvider?: string;
      llmApiKey?: string;
    };
    const slotIds = Array.isArray(body.slotIds)
      ? body.slotIds
          .filter((id): id is string => typeof id === 'string' && /^[a-z]+(?:-\d+)?$/.test(id))
          .slice(0, DAY_LENGTH_MAX)
      : [];
    const beats = await writeDayPremiseBeats({
      premise: typeof body.premise === 'string' ? body.premise : '',
      slotIds,
      // A moment's chosen time of day, by its id (dayparts only).
      slotTimes: Object.fromEntries(
        Object.entries(
          body.slotTimes && typeof body.slotTimes === 'object' ? body.slotTimes : {}
        ).filter(
          ([id, part]) =>
            slotIds.includes(id) && /^(morning|afternoon|evening|night)$/.test(String(part))
        )
      ) as Record<string, string>,
      companions: body.companions === true,
      previousBeats: Array.isArray(body.previousBeats)
        ? body.previousBeats
            .filter((beat): beat is string => typeof beat === 'string')
            .map(beat => beat.slice(0, 260))
            .slice(0, 8)
        : undefined,
      // Only a known mood (Suggestive writes in its own words); anything else is everyday.
      ...(typeof body.mood === 'string' ? { mood: normalizeDayMood(body.mood) } : {}),
      // Intimate's people and tone (the card's Solo / Duo / Mixed, Playful).
      ...(body.intimateMix === 'solo' || body.intimateMix === 'duo' || body.intimateMix === 'mixed'
        ? { intimateMix: body.intimateMix }
        : {}),
      ...(body.playful === true ? { playful: true } : {}),
      llm: parseLlmRequestOptions(body),
    });
    return apiJson({ beats });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'A short from an idea failed.';
    return apiError(
      message,
      /first|no slots|needs the LLM|needs adult content/i.test(message) ? 400 : 500
    );
  }
}

/** The LLM call stops when the page goes away (issue #142). */
export const POST = stopsWithPage(handlePost);
