/**
 * A Cut film with a shot whose file is missing (the delivery check's "the file is missing"):
 * "Use the still" and "Cut anyway" render the shot's planned frames from its still — black when
 * it has none — so every shot after it keeps the plan's timing, its subtitles and its place in
 * the music; "Leave out" drops it, as chosen. The planned length is the preview's own
 * (cut-preview.ts clipPiece, through clipFallbackShot). The export notes say what happened. Pure.
 */
import { DEFAULT_STILL_HOLD_SEC, type FilmPlaylistShot } from '../media/kind';
import type { KeyedShot } from './cut-plan';
import { clipPiece } from './cut-preview';
import { clipFallbackShot } from './cut-preview-fallback';

/** A 2×2 black PNG: the slot of a missing shot with no still (the encode fills the frame). */
export const BLACK_STILL_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAC0lEQVR4nGNgQAYAAA4AAamRc7EAAAAASUVORK5CYII=';

/** A problem reason that means the shot's file is gone (delivery-check.ts shotDeliveryReasons). */
export function isMissingFileReason(reason: string): boolean {
  return reason.startsWith('the file is missing');
}

/** The shot's planned length (seconds): a still's hold, a clip's planned piece. */
export function plannedShotSec(shot: FilmPlaylistShot, clipSec: number | null = null): number {
  if (shot.kind === 'clip') return clipPiece(shot, clipSec).durSec;
  return shot.holdSec && shot.holdSec > 0 ? shot.holdSec : DEFAULT_STILL_HOLD_SEC;
}

/**
 * A missing shot as the film renders it: its still (a clip's thumbUrl) held for its planned
 * length, else black for that length. The clip's own line isn't said or subtitled (a still can't
 * say it); a voice-over over the slot and subtitles set in Cut stay.
 */
export function missingShotForExport<S extends FilmPlaylistShot>(
  shot: S
): { shot: S; black: boolean; plannedSec: number } {
  const plannedSec = plannedShotSec(shot);
  const still = shot.kind === 'clip' ? clipFallbackShot(shot) : { ...shot };
  const fromStill = shot.kind === 'clip' ? still.url.trim() : '';
  const out = {
    ...still,
    kind: 'still' as const,
    url: fromStill || BLACK_STILL_URL,
    holdSec: Math.round(plannedSec * 1000) / 1000,
    holdFixed: true,
    motion: 'none' as const,
  } as S;
  // The clip's own line isn't heard from a still; a voice-over over the slot still plays.
  delete out.spoken;
  return { shot: out, black: !fromStill, plannedSec };
}

const secLabel = (sec: number) => `${Math.round(sec * 10) / 10} s`;
const listNumbers = (numbers: number[]) =>
  numbers.length === 1
    ? String(numbers[0])
    : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;

export type MissingShotOutcome = { number: number; sec: number };

/** The export notes (the reviewer's wording), each only when it applies. */
export function missingShotNotes(input: {
  stills?: MissingShotOutcome[];
  black?: MissingShotOutcome[];
  leftOut?: MissingShotOutcome[];
}): string[] {
  const notes: string[] = [];
  const sorted = (list: MissingShotOutcome[] = []) => [...list].sort((a, b) => a.number - b.number);
  const stills = sorted(input.stills);
  if (stills.length === 1) {
    notes.push(
      `Shot ${stills[0]!.number} had no clip file, so its still plays for its planned ${secLabel(stills[0]!.sec)}.`
    );
  } else if (stills.length > 1) {
    notes.push(
      `Shots ${listNumbers(stills.map(s => s.number))} had no clip files, so their stills play for their planned length.`
    );
  }
  const black = sorted(input.black);
  if (black.length === 1) {
    notes.push(
      `Shot ${black[0]!.number} had no clip file or still, so its planned ${secLabel(black[0]!.sec)} are black.`
    );
  } else if (black.length > 1) {
    notes.push(
      `Shots ${listNumbers(black.map(s => s.number))} had no clip files or stills, so their planned length is black.`
    );
  }
  const leftOut = sorted(input.leftOut);
  if (leftOut.length) {
    const total = leftOut.reduce((sum, s) => sum + s.sec, 0);
    notes.push(
      leftOut.length === 1
        ? `Shot ${leftOut[0]!.number} was left out, as you chose: the film is ${secLabel(total)} shorter, and the shots after it start earlier.`
        : `Shots ${listNumbers(leftOut.map(s => s.number))} were left out, as you chose: the film is ${secLabel(total)} shorter, and the shots after them start earlier.`
    );
  }
  return notes;
}

/**
 * The film's shots with each missing one (by key) rendered from its still or black, and the
 * outcome by shot number (`numberOf`: the shot list's 1-based position).
 */
export function withMissingShotsAsStills<S extends KeyedShot>(
  shots: readonly S[],
  missingKeys: ReadonlySet<string>,
  numberOf: (key: string) => number
): { shots: S[]; stills: MissingShotOutcome[]; black: MissingShotOutcome[] } {
  const stills: MissingShotOutcome[] = [];
  const black: MissingShotOutcome[] = [];
  const out = shots.map(shot => {
    if (!missingKeys.has(shot.key)) return shot;
    const made = missingShotForExport(shot);
    // A missing still is black whatever its kind; a missing clip with its still is "its still".
    (made.black ? black : stills).push({ number: numberOf(shot.key), sec: made.plannedSec });
    return made.shot;
  });
  return { shots: out, stills, black };
}
