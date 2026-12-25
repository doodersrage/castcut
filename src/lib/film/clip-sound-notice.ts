/**
 * What the Cut monitor and Preview the mix say about clips' sound tracks (#491). Pure.
 * - Notice A: a clip whose sound couldn't be checked (clip-sound-client.ts: unknown), where that
 *   moves the timing — at a straight cut next to a clip with sound the export cuts 2 frames on
 *   each side, the monitor keeps them (it plans unknown as no sound).
 * - Notice B: a clip known to have sound that the mix couldn't fetch or decode here.
 * - Notice C: the sounds the film has that the mix never plays (#509 review).
 */
import type { FilmPlaylistShot } from '../media/kind';
import { cutTrackGain, heardEffects, type CutSoundOptions } from '../video/cut-sound';
import { previewTimeline } from './cut-preview';

/**
 * The shots (indexes in `shots`) whose sound is unknown and whose own place in the cut would
 * differ were it known: planned with every unknown clip as "sound", then as "no sound".
 */
export function uncheckedSoundShots(input: {
  shots: FilmPlaylistShot[];
  clipSecs: Array<number | null>;
  crossfadeSec: number;
  titleCard: boolean;
  voiced?: ReadonlyArray<boolean | null | undefined>;
}): number[] {
  const unknown = input.shots.flatMap((shot, index) =>
    shot.kind === 'clip' && typeof input.voiced?.[index] !== 'boolean' ? [index] : []
  );
  if (!unknown.length) return [];
  const plan = (asSound: boolean) =>
    previewTimeline({
      shots: input.shots,
      clipSecs: input.clipSecs,
      crossfadeSec: input.crossfadeSec,
      titleCard: input.titleCard,
      captions: false,
      voiced: input.shots.map((_, index) =>
        typeof input.voiced?.[index] === 'boolean' ? input.voiced[index] : asSound
      ),
    }).items;
  const withSound = plan(true);
  const without = plan(false);
  return unknown.filter(index => {
    const a = withSound.find(item => item.shot === index);
    const b = without.find(item => item.shot === index);
    return Boolean(a && b) && (a!.durSec !== b!.durSec || a!.fromSec !== b!.fromSec);
  });
}

/** "Shot 3" / "Shot 3 and 2 more" (1-based numbers, as the shot list counts them). */
function named(numbers: readonly number[]): { first: number; more: number } | null {
  if (!numbers.length) return null;
  const sorted = [...numbers].sort((a, b) => a - b);
  return { first: sorted[0]!, more: sorted.length - 1 };
}

/** Notice A under the Cut monitor; null for none. */
export function monitorUncheckedSoundNotice(numbers: readonly number[]): string | null {
  const n = named(numbers);
  if (!n) return null;
  return n.more === 0
    ? `Shot ${n.first}'s sound couldn't be checked, so the monitor keeps all its frames at its cuts. The film may be up to 4 frames shorter at each of those cuts. Reload the page to check again.`
    : `Shot ${n.first} and ${n.more} more couldn't have their sound checked, so the monitor keeps all their frames at their cuts. The film may be up to 4 frames shorter at each of those cuts. Reload the page to check again.`;
}

/** Notice A in Preview the mix's status (Cut, Day, Story); null for none. */
export function mixUncheckedSoundNote(numbers: readonly number[]): string | null {
  const n = named(numbers);
  if (!n) return null;
  return n.more === 0
    ? `Shot ${n.first}'s sound couldn't be checked, so this preview may run a few frames long against the film from there.`
    : `Shot ${n.first} and ${n.more} more couldn't have their sound checked, so this preview may run a few frames long against the film from there.`;
}

/** Notice B in Preview the mix's status; null for none. */
export function mixUnplayedSoundNote(numbers: readonly number[]): string | null {
  const n = named(numbers);
  if (!n) return null;
  return n.more === 0
    ? `Shot ${n.first}'s sound couldn't play here, so the mix leaves it out; the film still has it.`
    : `Shot ${n.first} and ${n.more} more couldn't play their sound here, so the mix leaves them out; the film still has them.`;
}

/**
 * Notice C in Preview the mix's status: what this film has beside the music and the clips' own
 * sound, which is all the mix plays. Muted sounds aren't in the film, so aren't named; null for none.
 */
export function mixLeftOutNote(input: {
  sound?: CutSoundOptions;
  /** A shot of the cut has a voice-over: narration, a still's line read, a description. */
  narrated: boolean;
}): string | null {
  const { sound } = input;
  const effects = cutTrackGain(sound, 'effects') ? heardEffects(sound) : [];
  const left = [
    input.narrated && cutTrackGain(sound, 'narration') ? 'narration' : '',
    sound?.ambienceUrl?.trim() && cutTrackGain(sound, 'ambience') ? 'ambience' : '',
    effects.some(effect => !effect.duck) ? 'effects' : '',
    effects.some(effect => effect.duck) ? 'music by scene' : '',
  ].filter(Boolean);
  return left.length ? `Not in this preview: ${left.join(', ')}` : null;
}
