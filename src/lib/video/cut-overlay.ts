/**
 * Cut overlays: a lower third on a shot (a name or a line, bottom left), a picture in a corner of
 * a shot (picture-in-picture) and a logo / watermark over the whole film. The render
 * (video-server-encode.ts) and the monitor (useCutPreview.ts) place them from the same numbers.
 */

/** What an encode laid nothing down for though the cut asked for it (server-encode.ts). */
export type FilmLeftOut = {
  /** The shots (by index) made without the picture or clip over them: it couldn't be had. */
  overlays: number[];
  /** The film has no logo: it couldn't be had. */
  logo?: 'unread';
  /** How many placed sounds, a room tone included, couldn't be had. */
  sounds?: number;
  /** How many shots' narration couldn't be had. */
  lines?: number;
  /** Titles, captions, credits or burnt-in subtitles were asked for and there's no font here. */
  titles?: boolean;
};

const LEFT_OUT = 'left out ';

const listed = (words: string[]) =>
  words.length > 2 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words.join(' and ');

/** What the encode left out, for the film's notes; undefined when nothing was. */
export function filmLeftOutNote(left: FilmLeftOut | null | undefined): string | undefined {
  const count = left?.overlays.length ?? 0;
  const sounds = left?.sounds ?? 0;
  const lines = left?.lines ?? 0;
  const unread = [
    ...(count > 0 ? [count === 1 ? 'an overlay' : `${count} overlays`] : []),
    ...(left?.logo === 'unread' ? ['the logo'] : []),
    ...(sounds > 0 ? [sounds === 1 ? 'a sound' : `${sounds} sounds`] : []),
    ...(lines > 0 ? [lines === 1 ? 'a narration line' : `${lines} narration lines`] : []),
  ];
  const parts = [
    ...(unread.length > 0 ? [`${listed(unread)} (couldn’t be read)`] : []),
    ...(left?.titles ? ['the titles and captions (this server has no font to draw them)'] : []),
  ];
  return parts.length > 0 ? `${LEFT_OUT}${parts.join(' and ')}` : undefined;
}

/** Is this note filmLeftOutNote's? (A finished render keeps it with the sound's, in one text.) */
export const isFilmLeftOutNote = (note: string): boolean => note.startsWith(LEFT_OUT);

/** Notice for a film recorded in the browser (which draws neither overlay pictures nor logo) (#773). */
export function browserRecordedFilmLeftOutNote(input: {
  hasOverlays: boolean;
  hasLogo: boolean;
}): string | null {
  const parts = [
    ...(input.hasOverlays ? ['overlay pictures'] : []),
    ...(input.hasLogo ? ['the logo'] : []),
  ];
  if (!parts.length) return null;
  return `Recording in the browser leaves out ${parts.join(' and ')}.`;
}

export type OverlayCorner = 'tl' | 'tr' | 'bl' | 'br';

export const OVERLAY_CORNERS: ReadonlyArray<{ id: OverlayCorner; label: string }> = [
  { id: 'tr', label: 'top right' },
  { id: 'tl', label: 'top left' },
  { id: 'br', label: 'bottom right' },
  { id: 'bl', label: 'bottom left' },
];

export function normalizeOverlayCorner(value: unknown, fallback: OverlayCorner): OverlayCorner {
  return value === 'tl' || value === 'tr' || value === 'bl' || value === 'br' ? value : fallback;
}

/** A picture-in-picture is this share of the frame's width; a logo this share. */
export const PIP_WIDTH = 0.32;
export const LOGO_WIDTH = 0.12;
/** Gap from the frame's edge, as a share of its shorter side. */
export const OVERLAY_MARGIN = 0.04;

/** Where an overlay of `w`×`h` goes in a `frameW`×`frameH` frame. */
export function overlayBox(
  corner: OverlayCorner,
  frame: { width: number; height: number },
  size: { width: number; height: number }
): { x: number; y: number } {
  const margin = Math.round(Math.min(frame.width, frame.height) * OVERLAY_MARGIN);
  const x = corner === 'tl' || corner === 'bl' ? margin : frame.width - size.width - margin;
  const y = corner === 'tl' || corner === 'tr' ? margin : frame.height - size.height - margin;
  return { x: Math.round(x), y: Math.round(y) };
}

/** ffmpeg overlay x / y for a corner (W/H the frame, w/h the overlay). */
export function overlayFfmpegXY(corner: OverlayCorner, marginPx: number): string {
  const x = corner === 'tl' || corner === 'bl' ? `${marginPx}` : `W-w-${marginPx}`;
  const y = corner === 'tl' || corner === 'tr' ? `${marginPx}` : `H-h-${marginPx}`;
  return `x=${x}:y=${y}`;
}

/** Lower-third text kept to one short line each. */
export function cleanLowerThird(value: unknown, max = 60): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** A lower third's opacity at `local` seconds into a `hold`-second shot: in at 0.4 s, out before the end. */
export function lowerThirdAlpha(local: number, hold: number): number {
  const fade = 0.35;
  const start = Math.min(0.4, hold * 0.1);
  const end = Math.max(start + fade, hold - 0.3);
  if (local < start) return 0;
  if (local < start + fade) return (local - start) / fade;
  if (local > end) return 0;
  if (local > end - fade) return (end - local) / fade;
  return 1;
}

/** The same fade as an ffmpeg drawtext alpha expression. */
export function lowerThirdAlphaExpr(hold: number): string {
  const fade = 0.35;
  const start = Math.min(0.4, hold * 0.1);
  const end = Math.max(start + fade, hold - 0.3);
  const f = (v: number) => v.toFixed(3);
  return (
    `if(lt(t,${f(start)}),0,if(lt(t,${f(start + fade)}),(t-${f(start)})/${fade},` +
    `if(gt(t,${f(end)}),0,if(gt(t,${f(end - fade)}),(${f(end)}-t)/${fade},1))))`
  );
}

/**
 * A cutaway: the shot's overlay picture full frame over part of it (shot seconds), while the
 * shot's own sound carries on — an insert over a talking clip, without a second picture track.
 * Null when the window is missing or too short; `holdSec` clamps it to the shot.
 */
export function normalizeCutaway(
  fromSec: unknown,
  toSec: unknown,
  holdSec?: number
): { fromSec: number; toSec: number } | null {
  const num = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const from = num(fromSec);
  let to = num(toSec);
  if (from == null || to == null) return null;
  if (holdSec != null && holdSec > 0) to = Math.min(to, holdSec);
  if (to - from < 0.3) return null;
  return { fromSec: Math.round(from * 100) / 100, toSec: Math.round(to * 100) / 100 };
}
