/**
 * The Cut preview's timeline: where each shot sits, how long it holds, which part of a clip
 * plays, and how two shots overlap in a crossfade — the same arithmetic the encodes use
 * (cut-timeline.ts), so the preview plays the cut as it will come out. Pure.
 */

import {
  cutJoins,
  cutStarts,
  type CutTransitionIn,
  type CutTransitionKind,
} from '../video/cut-timeline';
import { clipTrimWindow } from '../clip/trim';
import { DEFAULT_STILL_HOLD_SEC, type FilmPlaylistShot } from '../media/kind';
import { filmShotCaption, STILL_MOTION_FPS, TITLE_CARD_SEC } from '../video/polish';
import { planJoinCrossfades } from '../video/join-crossfade';
import { soundOverlap } from '../video/cut-sound';
import { FILM_FPS } from '../video/film-fps';

export type PreviewItem = {
  kind: 'title' | 'still' | 'clip';
  /** Index in the cut's shots (−1 for the title card, −2 for the end credits). */
  shot: number;
  /** Position among all pieces (title included): the push-in / pull-out direction. */
  stillIndex: number;
  startSec: number;
  durSec: number;
  /** Clips: where in the file this piece starts. */
  fromSec: number;
  /** Clips: file seconds per cut second (1 = as shot). */
  speed?: number;
  caption: string;
  /** How long it overlaps the piece before, and how it comes in (cut-timeline.ts). */
  inSec: number;
  transition: CutTransitionKind;
  /**
   * Clips: how much of the planned piece the export's join plan cuts off its start / end (a hard
   * cut between two clips with sound, join-crossfade.ts) — `fromSec` and `durSec` are what plays.
   * Trims and the editor project read the planned piece (`plannedClipPiece`), never the cut one.
   */
  shaveInSec?: number;
  shaveOutSec?: number;
};

/** The end credits' place in `PreviewItem.shot`. */
export const CREDITS_SHOT = -2;

export type PreviewTimeline = { items: PreviewItem[]; totalSec: number; crossfadeSec: number };

/**
 * A clip's piece of the cut: how long it plays, where in the file it starts and how fast. With
 * its length unknown (`fullSec` null) it is the planned length — its trim, else its hold, else 4 s.
 */
export function clipPiece(
  shot: FilmPlaylistShot,
  fullSec: number | null
): { durSec: number; fromSec: number; speed: number } {
  const trim = clipTrimWindow(shot, fullSec);
  const end = trim.end ?? fullSec ?? (shot.holdSec && shot.holdSec > 0 ? shot.holdSec : 4);
  const speed =
    typeof shot.speed === 'number' && shot.speed > 0 ? Math.min(4, Math.max(0.25, shot.speed)) : 1;
  return { durSec: Math.max(0.5, (end - trim.start) / speed), fromSec: trim.start, speed };
}

export function previewTimeline(input: {
  shots: FilmPlaylistShot[];
  /** Measured clip lengths (null when unknown). */
  clipSecs: Array<number | null>;
  crossfadeSec: number;
  titleCard: boolean;
  captions: boolean;
  /** End credits after the last shot, this long (0 / unset: none). */
  creditsSec?: number;
  /**
   * Whether each clip's file has a sound track (clip-sound-client.ts; null / unset: unknown). A
   * hard cut between two clips with sound is cut 2 frames inside each, as the export cuts it
   * (join-crossfade.ts); unknown is taken as no sound, so its joins keep every frame.
   */
  voiced?: ReadonlyArray<boolean | null | undefined>;
}): PreviewTimeline {
  const pieces: Array<Omit<PreviewItem, 'startSec' | 'inSec' | 'transition'>> = [];
  const transitions: Array<CutTransitionIn | undefined> = [];
  if (input.titleCard) {
    pieces.push({
      kind: 'title',
      shot: -1,
      stillIndex: -1,
      durSec: TITLE_CARD_SEC,
      fromSec: 0,
      caption: '',
    });
    transitions.push(undefined);
  }
  input.shots.forEach((shot, index) => {
    const caption = input.captions ? filmShotCaption(shot) : '';
    if (shot.kind === 'clip') {
      const { durSec, fromSec, speed } = clipPiece(shot, input.clipSecs[index] ?? null);
      pieces.push({
        kind: 'clip',
        shot: index,
        stillIndex: -1,
        durSec,
        fromSec,
        ...(speed !== 1 ? { speed } : {}),
        caption,
      });
      transitions.push(shot.transitionIn);
      return;
    }
    pieces.push({
      kind: 'still',
      shot: index,
      // The server encode alternates zoom direction by position in its graph (title and clips
      // count), so the preview does too.
      stillIndex: pieces.length,
      durSec: shot.holdSec && shot.holdSec > 0 ? shot.holdSec : DEFAULT_STILL_HOLD_SEC,
      fromSec: 0,
      caption,
    });
    transitions.push(shot.transitionIn);
  });
  if (input.creditsSec && input.creditsSec > 0) {
    pieces.push({
      kind: 'title',
      shot: CREDITS_SHOT,
      stillIndex: -1,
      durSec: input.creditsSec,
      fromSec: 0,
      caption: '',
    });
    transitions.push(undefined);
  }
  const joins = cutJoins({
    count: pieces.length,
    crossfadeSec: input.crossfadeSec,
    transitions,
  });
  // The export's own join plan (#477): at a hard cut between two clips with sound the picture is
  // cut 2 frames inside each clip (their sound plays on through them, crossfaded), so the export
  // is 4 frames shorter per such cut. The preview and the Cut timeline lay the cut out the same.
  const shotOf = (piece: (typeof pieces)[number]) =>
    piece.kind === 'clip' ? input.shots[piece.shot] : undefined;
  // A J / L cut set by hand keeps its join as it is (the export's soundOverlap, as read).
  const edges = pieces.map(piece => {
    const shot = shotOf(piece);
    return shot
      ? soundOverlap({
          fromSec: piece.fromSec,
          holdSec: piece.durSec,
          fullSec: input.clipSecs[piece.shot] ?? null,
          speed: piece.speed ?? 1,
          reverse: shot.reverse === true,
          leadSec: shot.soundLeadSec,
          tailSec: shot.soundTailSec,
        })
      : { leadSec: 0, tailSec: 0 };
  });
  const plan = planJoinCrossfades({
    kinds: pieces.map(piece => piece.kind),
    holdSecs: pieces.map(piece => piece.durSec),
    trimStarts: pieces.map(piece => (piece.kind === 'clip' ? piece.fromSec : null)),
    soundLeads: edges.map(edge => edge.leadSec),
    soundTails: edges.map(edge => edge.tailSec),
    voiced: pieces.map(piece => {
      const shot = shotOf(piece);
      return Boolean(shot) && input.voiced?.[piece.shot] === true && shot!.volume !== 0;
    }),
    overlaps: joins.overlaps,
    speeds: pieces.map(piece => piece.speed ?? 1),
    reverses: pieces.map(piece => shotOf(piece)?.reverse === true),
    chainIns: pieces.map(piece => shotOf(piece)?.chainIn),
    chainOuts: pieces.map(piece => shotOf(piece)?.chainOut),
    fps: FILM_FPS,
  });
  const shaves = pieces.map((piece, index) => {
    const durSec = plan.holdSecs[index]!;
    if (piece.kind !== 'clip' || durSec === piece.durSec) return null;
    const fromSec = plan.trimStarts[index] ?? piece.fromSec;
    const inSec = round3(fromSec - piece.fromSec);
    const outSec = round3(piece.durSec - durSec - inSec);
    piece.durSec = durSec;
    piece.fromSec = fromSec;
    return {
      ...(inSec > 0 ? { shaveInSec: inSec } : {}),
      ...(outSec > 0 ? { shaveOutSec: outSec } : {}),
    };
  });
  const { starts, total } = cutStarts(
    pieces.map(piece => piece.durSec),
    joins.overlaps
  );
  const items: PreviewItem[] = pieces.map((piece, index) => ({
    ...piece,
    startSec: starts[index]!,
    inSec: joins.overlaps[index] ?? 0,
    transition: joins.kinds[index] ?? 'cut',
    ...shaves[index],
  }));
  return {
    items,
    totalSec: Math.round(total * 1000) / 1000,
    crossfadeSec: pieces.length >= 2 ? Math.max(0, input.crossfadeSec) : 0,
  };
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * A clip item's planned piece — before the export's join plan cut its edges (PreviewItem
 * `shaveInSec` / `shaveOutSec`): what a trim edits and the editor project lays out, so neither
 * bakes the join's 2 frames into the saved trim.
 */
export function plannedClipPiece(item: PreviewItem): { fromSec: number; durSec: number } {
  const inSec = item.shaveInSec ?? 0;
  const outSec = item.shaveOutSec ?? 0;
  if (!inSec && !outSec) return { fromSec: item.fromSec, durSec: item.durSec };
  return {
    fromSec: round3(item.fromSec - inSec * (item.speed ?? 1)),
    durSec: round3(item.durSec + inSec + outSec),
  };
}

/**
 * What is on screen at `t`: the shot playing, and — inside a crossfade — the next one fading
 * in over it (`alpha` 0→1).
 */
export function previewFrameAt(
  timeline: PreviewTimeline,
  t: number
): Array<{ item: PreviewItem; local: number; alpha: number; progress?: number }> {
  const on = timeline.items.filter(item => t >= item.startSec && t < item.startSec + item.durSec);
  if (on.length === 0) {
    const last = timeline.items[timeline.items.length - 1];
    return last && t >= timeline.totalSec ? [{ item: last, local: last.durSec, alpha: 1 }] : [];
  }
  return on.map((item, index) => {
    const progress =
      index === 0 || item.inSec <= 0
        ? 1
        : Math.min(1, Math.max(0, (t - item.startSec) / item.inSec));
    return {
      item,
      local: t - item.startSec,
      // A crossfade blends; the other transitions are drawn by the player from `progress`.
      alpha: item.transition === 'fade' || index === 0 ? progress : 1,
      ...(index > 0 && item.inSec > 0 ? { progress } : {}),
    };
  });
}

/**
 * Timecode at the film's frame rate (video/film-fps.ts, the render's): hours:minutes:seconds:frames — what
 * `,` and `.` step through.
 */
export function formatCutTimecode(sec: number, fps = STILL_MOTION_FPS): string {
  const frames = Math.max(0, Math.round(sec * fps));
  const pad = (value: number) => String(value).padStart(2, '0');
  const total = Math.floor(frames / fps);
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}:${pad(frames % fps)}`;
}
