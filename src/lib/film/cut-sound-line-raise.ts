/**
 * Cut's monitor: each shot's sound-only raise (sound-line-raise.ts), asked of the server
 * (api/film/sound-line-raises), which works it out as the film build does — so what the monitor
 * plays is what the film will. Client side; the request is skipped when the cut has no
 * sound-only line.
 */

import {
  SOUND_LINE_RAISES_NO_FFMPEG,
  normalizeSoundLineRaise,
  soundLineLinearGain,
  soundLineRaisable,
  soundLineRaiseOpenAt,
  soundLineRole,
  type SoundLineRaise,
} from '../clip/sound-line-raise';

type RaiseShot = { url: string; kind: string; spoken?: string; entryId?: string };

/**
 * What the raises depend on (each clip's file and line); '' when no shot is a sound-only line,
 * alone or sharing its clip with a spoken one (#307).
 */
export function soundLineRaisesKey(shots: ReadonlyArray<RaiseShot>): string {
  if (!shots.some(soundLineRaisable)) return '';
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

/** How long the monitor waits after an edit before asking (ms). */
export const SOUND_LINE_RAISES_DEBOUNCE_MS = 1000;

/** Why the server gave no raises: it couldn't be asked or failed, or it has no ffmpeg. */
export type SoundLineRaisesFailure = 'server' | 'no-ffmpeg';

/**
 * Each shot's raise for the monitor; all none when it can't be had, with `failed` saying why —
 * never an error. Skipped (no request) when the cut has no sound-only line.
 */
export async function fetchSoundLineRaises(
  shots: ReadonlyArray<RaiseShot>,
  signal?: AbortSignal
): Promise<{ raises: Array<SoundLineRaise | null>; failed?: SoundLineRaisesFailure }> {
  const none = shots.map(() => null);
  if (!soundLineRaisesKey(shots)) return { raises: none };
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
    if (!response.ok) return { raises: none, failed: 'server' };
    const answer: unknown = await response.json();
    if ((answer as { unraised?: unknown } | null)?.unraised === SOUND_LINE_RAISES_NO_FFMPEG) {
      return { raises: none, failed: 'no-ffmpeg' };
    }
    return { raises: soundLineRaisesFromAnswer(answer, shots.length) };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { raises: none, failed: 'server' };
  }
}

/** How many of the shots are sound-only lines, alone or sharing a clip (soundLineRaisable). */
export function soundLineShotCount(shots: ReadonlyArray<RaiseShot>): number {
  return shots.filter(soundLineRaisable).length;
}

/**
 * A shot's raise as the monitor applies it: the gain factor, the limiter's ceiling, and whether
 * it applies at `fileSec` (the clip's playing position, file seconds) — a sound sharing its clip
 * with a spoken line is raised only inside its window (#307), the spoken part plays as recorded.
 */
export function cutShotRaise(
  raise: SoundLineRaise | null | undefined,
  fileSec?: number
): {
  linear: number;
  limitDbtp: number | null;
  open: boolean;
} {
  return {
    linear: soundLineLinearGain(raise),
    limitDbtp: raise?.raised ? raise.limitDbtp : null,
    open: soundLineRaiseOpenAt(raise, fileSec),
  };
}
