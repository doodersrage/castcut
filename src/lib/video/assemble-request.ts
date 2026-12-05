/**
 * A film encode request as `/api/film/assemble` and Cut's render queue (`/api/cut/renders`)
 * receive it: every field read and checked, anything unreadable dropped.
 */

import type { StoredLut } from './cut-lut';
import type { StartFilmAssembleInput } from './assemble-jobs';
import { loadStoredLut } from './cut-lut';
import { normalizeContentCredentialsRequest } from './content-credentials';
import { normalizeOverlayCorner } from './cut-overlay';
import { normalizeFilmKeepRequest } from './film-keep';
import { normalizeCutSound } from './cut-sound';
import { parseFilmPlaylistShots } from './film-shot-parse';
import {
  normalizeFilmChapters,
  normalizeFilmLoudnessTarget,
  normalizeFilmRange,
} from './film-finish';
import { normalizeFilmCredits, normalizeFilmTitleCard } from './polish';
import { normalizeSubtitleStyle } from './subtitle-style';
import { normalizeMusicLevel, normalizeVoiceLevel } from '../audio/mix-levels';

/** The encode's input from a request body; null when it has no shot to cut. */
export function parseFilmAssembleRequest(
  body: Record<string, unknown>,
  context: { requestOrigin?: string; userId?: string | null }
): StartFilmAssembleInput | null {
  const shots = parseFilmPlaylistShots(body.shots);
  if (shots.length === 0) return null;
  return {
    shots,
    resolution: typeof body.resolution === 'string' ? body.resolution : undefined,
    crossfadeSec: typeof body.crossfadeSec === 'number' ? body.crossfadeSec : undefined,
    audioBedUrl: typeof body.audioBedUrl === 'string' ? body.audioBedUrl : undefined,
    stillMotion: body.stillMotion === true,
    captions: body.captions === true,
    subtitles: body.subtitles === true,
    titleCard: normalizeFilmTitleCard(body.titleCard),
    musicLevel: normalizeMusicLevel(body.musicLevel),
    voiceLevel: normalizeVoiceLevel(body.voiceLevel),
    look: typeof body.look === 'string' ? body.look : undefined,
    lookStrength: typeof body.lookStrength === 'number' ? body.lookStrength : undefined,
    matchShots: body.matchShots === true,
    followFaces: body.followFaces !== false,
    smoothMotion: body.smoothMotion === true,
    sharpen: body.sharpen === true,
    subtitleStyle: normalizeSubtitleStyle(body.subtitleStyle),
    logo:
      body.logo &&
      typeof body.logo === 'object' &&
      typeof (body.logo as { url?: unknown }).url === 'string'
        ? {
            url: String((body.logo as { url: string }).url)
              .trim()
              .slice(0, 4_000_000),
            corner: normalizeOverlayCorner((body.logo as { corner?: unknown }).corner, 'br'),
          }
        : null,
    sound: normalizeCutSound(body.sound),
    range: normalizeFilmRange(body.range),
    chapters: normalizeFilmChapters(body.chapters),
    leadShots:
      typeof body.leadShots === 'number' && Number.isInteger(body.leadShots) && body.leadShots > 0
        ? Math.min(50, body.leadShots)
        : 0,
    loudness: normalizeFilmLoudnessTarget(body.loudness),
    stems: body.stems === true,
    subtitleTrack: body.subtitleTrack === true,
    contentCredentials: normalizeContentCredentialsRequest(body.contentCredentials),
    master: body.master === true,
    reviewBurnIn: body.reviewBurnIn === true,
    matchTo:
      typeof body.matchTo === 'number' && Number.isInteger(body.matchTo) && body.matchTo >= 0
        ? body.matchTo
        : null,
    // A LUT that doesn't read is dropped, not an error (the film renders without it).
    lut:
      loadStoredLut(body.lut) && typeof (body.lut as { name?: unknown }).name === 'string'
        ? (body.lut as StoredLut)
        : null,
    credits: normalizeFilmCredits(
      Array.isArray(body.credits) ? body.credits.map(String).join('\n') : ''
    ),
    keepAs: normalizeFilmKeepRequest(body.keepAs),
    requestOrigin: context.requestOrigin,
    userId: context.userId,
  };
}
