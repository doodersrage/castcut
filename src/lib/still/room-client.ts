import { sharedLlmRequestBody } from '../llm/request-options';
import { checkNotRun, type CheckNotRun } from '../gallery/play-checks';
import type { SharedToolSettings } from '../settings/cache';
import type { RoomVerdict } from './room';

/**
 * Same room as the scene's reference? `/api/room-check` (still/room.ts). Never throws: `{
 * unchecked: why }` when the check couldn't look (the LLM off or busy, no vision model, the reply
 * unreadable), null when the route itself couldn't be reached.
 */
export async function checkStillRoom(options: {
  imageUrl: string;
  referenceUrl: string;
  shared?: SharedToolSettings;
}): Promise<RoomVerdict | CheckNotRun | null> {
  try {
    const response = await fetch('/api/room-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        imageUrl: options.imageUrl,
        referenceUrl: options.referenceUrl,
        ...(options.shared ? sharedLlmRequestBody(options.shared) : {}),
      }),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      verdict?: RoomVerdict | null;
      unchecked?: unknown;
      detail?: unknown;
    };
    if (data.verdict) return data.verdict;
    const why = {
      unchecked: data.unchecked,
      ...(typeof data.detail === 'string' ? { detail: data.detail } : {}),
    };
    return checkNotRun(why) ? why : null;
  } catch {
    return null;
  }
}
