/**
 * Cut's monitor: each shot's sound-only raise (sound-line-raise.ts), asked of the server
 * (api/film/sound-line-raises), which works it out as the film build does — so what the monitor
 * plays is what the film will. Client side; the request is skipped when the cut has no
 * sound-only line.
 */

import {
  normalizeSoundLineRaise,
  soundLineLinearGain,
  soundLineRole,
  type SoundLineRaise,
} from '../clip/sound-line-raise';

type RaiseShot = { url: string; kind: string; spoken?: string; entryId?: string };

/** What the raises depend on (each clip's file and line); '' when no shot is a sound-only line. */
export function soundLineRaisesKey(shots: ReadonlyArray<RaiseShot>): string {
  if (!shots.some(shot => soundLineRole(shot) === 'sound')) return '';
  return JSON.stringify(
    shots.map(shot =>
      soundLineRole(shot) ? [shot.url, shot.spoken?.trim() ?? '', shot.entryId ?? ''] : null
    )
  );
}

/** The server's answer read as raises, one per shot (null: none, or not readable). */
export function soundLineRaisesFromAnswer(
  answer: unknown,
  count: number
): Array<SoundLineRaise | null> {
  const list = (answer as { raises?: unknown } | null)?.raises;
  return Array.from({ length: count }, (_, i) =>
    Array.isArray(list) ? normalizeSoundLineRaise(list[i]) : null
  );
}

/** Each shot's raise for the monitor; all none when it can't be had (no raise, never an error). */
export async function fetchSoundLineRaises(
  shots: ReadonlyArray<RaiseShot>,
  signal?: AbortSignal
): Promise<Array<SoundLineRaise | null>> {
  const none = shots.map(() => null);
  if (!soundLineRaisesKey(shots)) return none;
  try {
    const response = await fetch('/api/film/sound-line-raises', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shots: shots.map(shot => ({
          url: shot.url,
          kind: shot.kind,
          ...(shot.spoken?.trim() ? { spoken: shot.spoken.trim() } : {}),
          ...(shot.entryId ? { entryId: shot.entryId } : {}),
        })),
      }),
      signal,
    });
    if (!response.ok) return none;
    return soundLineRaisesFromAnswer(await response.json(), shots.length);
  } catch {
    return none;
  }
}

/** A shot's raise as the monitor applies it: the gain factor and the limiter's ceiling. */
export function cutShotRaise(raise: SoundLineRaise | null | undefined): {
  linear: number;
  limitDbtp: number | null;
} {
  return {
    linear: soundLineLinearGain(raise),
    limitDbtp: raise?.raised ? raise.limitDbtp : null,
  };
}
