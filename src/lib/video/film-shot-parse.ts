/**
 * The shots of a film encode request (/api/film/assemble), read from untrusted JSON: every field
 * the server encode uses (video-server-encode.ts), each checked. M4 F5 found this list short — a
 * server encode dropped Cut's speed, reverse, J / L sound, lower thirds, picture-in-picture and
 * hand-set moves, so the film didn't match the edit. Pure.
 */
import type { FilmPlaylistShot } from '../media/kind';
import { normalizeCutFraming } from './cut-move';
import { cleanLowerThird, normalizeCutaway, normalizeOverlayCorner } from './cut-overlay';
import { normalizeCutTransition } from './cut-timeline';
import { cleanSubtitleCues } from './cut-subtitle-track';
import { normalizeShotGrade } from './cut-look';
import { normalizeCutLevelKeys } from './cut-sound';

const TEXT_MAX = 300;

function positiveSec(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

function clampNumber(raw: unknown, min: number, max: number): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(max, Math.max(min, raw))
    : undefined;
}

const text = (raw: unknown, max = TEXT_MAX) =>
  typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, max) : '';

export function parseFilmPlaylistShots(raw: unknown): FilmPlaylistShot[] {
  if (!Array.isArray(raw)) return [];
  const shots: FilmPlaylistShot[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const url = typeof record.url === 'string' ? record.url.trim() : '';
    const title = typeof record.title === 'string' ? record.title.trim() : 'shot';
    const kind = record.kind === 'still' ? 'still' : record.kind === 'clip' ? 'clip' : null;
    if (!url || !kind) continue;
    const clip = kind === 'clip';
    const holdSec =
      typeof record.holdSec === 'number' && Number.isFinite(record.holdSec)
        ? record.holdSec
        : undefined;
    const entryId = typeof record.entryId === 'string' ? record.entryId.trim() : undefined;
    // The still a clip was made from: the adult check holds the clip while it holds the still.
    const stillEntryId =
      clip && typeof record.stillEntryId === 'string'
        ? record.stillEntryId.trim().slice(0, 200)
        : '';
    // What a framed still was cut from: the page's word, so it can only add a reason to refuse.
    const cutFrom =
      url.startsWith('data:') && typeof record.cutFrom === 'string'
        ? record.cutFrom.trim().slice(0, 4000)
        : '';
    // Edited in the Cut shot list — dropping it burned the shot title instead.
    const caption = typeof record.caption === 'string' ? record.caption.trim() : '';
    const trimStartSec = positiveSec(record.trimStartSec);
    const trimEndSec = positiveSec(record.trimEndSec);
    const speed = clampNumber(record.speed, 0.25, 4);
    const soundLeadSec = clampNumber(record.soundLeadSec, 0, 3);
    const soundTailSec = clampNumber(record.soundTailSec, 0, 3);
    const lowerThird = cleanLowerThird(record.lowerThird);
    const lowerThirdSub = cleanLowerThird(record.lowerThirdSub);
    const pipUrl = typeof record.pipUrl === 'string' ? record.pipUrl.trim() : '';
    const moveFrom = normalizeCutFraming(record.moveFrom);
    const moveTo = normalizeCutFraming(record.moveTo);
    const spoken = text(record.spoken);
    // The script scene it belongs to: the shot match grades a scene as one (cut-look.ts).
    const sceneGroup =
      typeof record.sceneGroup === 'string' ? record.sceneGroup.trim().slice(0, 200) : '';
    const narrationText = text(record.narrationText);
    const subtitleFromSec = clampNumber(record.subtitleFromSec, 0, 600);
    const subtitleToSec = clampNumber(record.subtitleToSec, 0, 600);
    shots.push({
      url,
      title: title || 'shot',
      kind,
      ...(holdSec != null ? { holdSec } : {}),
      ...(entryId ? { entryId } : {}),
      ...(stillEntryId ? { stillEntryId } : {}),
      ...(cutFrom && !cutFrom.startsWith('data:') ? { cutFrom } : {}),
      ...(caption ? { caption } : {}),
      ...(record.captionless === true ? { captionless: true } : {}),
      ...(record.holdFixed === true ? { holdFixed: true } : {}),
      ...(typeof record.narrationUrl === 'string' &&
      record.narrationUrl.startsWith('/api/comfyui/view?')
        ? { narrationUrl: record.narrationUrl }
        : {}),
      ...(spoken ? { spoken } : {}),
      ...(sceneGroup ? { sceneGroup } : {}),
      // A continuous take's join: the hard-cut crossfade leaves its frames (join-crossfade.ts).
      ...(clip && record.chainIn === true ? { chainIn: true as const } : {}),
      ...(clip && record.chainOut === true ? { chainOut: true as const } : {}),
      ...(narrationText ? { narrationText } : {}),
      // Set in Cut (M4 F5); '' is kept: no subtitle on this shot.
      ...(typeof record.subtitle === 'string'
        ? { subtitle: record.subtitle.replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX) }
        : {}),
      ...(subtitleFromSec !== undefined ? { subtitleFromSec } : {}),
      ...(subtitleToSec !== undefined ? { subtitleToSec } : {}),
      ...(cleanSubtitleCues(record.subtitleCues).length
        ? { subtitleCues: cleanSubtitleCues(record.subtitleCues) }
        : {}),
      ...(typeof record.volume === 'number' && Number.isFinite(record.volume)
        ? { volume: Math.min(2, Math.max(0, record.volume)) }
        : {}),
      ...(record.motion === 'in' ||
      record.motion === 'out' ||
      record.motion === 'none' ||
      (record.motion === 'custom' && moveFrom && moveTo)
        ? { motion: record.motion }
        : {}),
      ...(record.motion === 'custom' && moveFrom && moveTo ? { moveFrom, moveTo } : {}),
      ...(normalizeCutTransition(record.transitionIn)
        ? { transitionIn: normalizeCutTransition(record.transitionIn) }
        : {}),
      ...(clip && trimStartSec != null ? { trimStartSec } : {}),
      ...(clip && trimEndSec != null ? { trimEndSec } : {}),
      ...(clip && speed != null && speed !== 1 ? { speed } : {}),
      ...(clip && record.reverse === true ? { reverse: true } : {}),
      ...(normalizeShotGrade(record.grade) ? { grade: normalizeShotGrade(record.grade)! } : {}),
      ...(clip && (record.clipMove === 'in' || record.clipMove === 'out')
        ? { clipMove: record.clipMove }
        : {}),
      ...(clip && normalizeCutLevelKeys(record.volumeKeys).length
        ? { volumeKeys: normalizeCutLevelKeys(record.volumeKeys) }
        : {}),
      ...(clip && soundLeadSec ? { soundLeadSec } : {}),
      ...(clip && soundTailSec ? { soundTailSec } : {}),
      ...(lowerThird ? { lowerThird, ...(lowerThirdSub ? { lowerThirdSub } : {}) } : {}),
      ...(pipUrl ? { pipUrl, pipCorner: normalizeOverlayCorner(record.pipCorner, 'br') } : {}),
      ...(pipUrl && record.pipFull === true && normalizeCutaway(record.pipFromSec, record.pipToSec)
        ? {
            pipFull: true,
            ...(record.pipKind === 'clip' ? { pipKind: 'clip' as const } : {}),
            pipFromSec: normalizeCutaway(record.pipFromSec, record.pipToSec)!.fromSec,
            pipToSec: normalizeCutaway(record.pipFromSec, record.pipToSec)!.toSec,
          }
        : {}),
    });
  }
  return shots;
}
