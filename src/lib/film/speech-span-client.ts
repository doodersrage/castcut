'use client';

export type SpeechSpanAnswer = { startSec: number; endSec: number; resumeSec?: number } | null;

/**
 * Where each clip's speech starts and ends (POST /api/film/speech-spans). The answer holds only
 * the clips the server read: a span, or `null` for a clip with no speech. A clip it couldn't read
 * is left out. `null` for the whole call when the request failed (unreachable, an error answer,
 * the page leaving, unreadable JSON) — nothing to keep then (#505: that used to be kept as "no
 * speech" for every clip asked about).
 */
export async function requestSpeechSpans(
  shots: ReadonlyArray<{ key: string; url: string; entryId?: string; spoken?: string }>
): Promise<Record<string, SpeechSpanAnswer> | null> {
  if (!shots.length) return {};
  const response = await fetch('/api/film/speech-spans', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ shots }),
  }).catch(() => null);
  if (!response?.ok) return null;
  const json = (await response.json().catch(() => null)) as {
    spans?: Record<string, SpeechSpanAnswer>;
  } | null;
  if (!json || !json.spans || typeof json.spans !== 'object') return null;
  return json.spans;
}

/**
 * What to keep for each clip asked about (`line-span-v4:` values): a span as JSON, "none" for a
 * clip the server read and found no speech in, and nothing for a clip with no answer — not in
 * the answer, or the whole request failed. Pure.
 */
export function speechSpansToKeep(
  asked: ReadonlyArray<string>,
  answer: Record<string, SpeechSpanAnswer> | null
): Record<string, string> {
  const keep: Record<string, string> = {};
  if (!answer) return keep;
  for (const key of asked) {
    if (!Object.prototype.hasOwnProperty.call(answer, key)) continue;
    const span = answer[key];
    if (span === null) keep[key] = 'none';
    else if (
      span &&
      typeof span.startSec === 'number' &&
      Number.isFinite(span.startSec) &&
      typeof span.endSec === 'number' &&
      Number.isFinite(span.endSec)
    )
      keep[key] = JSON.stringify(span);
  }
  return keep;
}
