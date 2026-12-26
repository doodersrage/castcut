/**
 * A Cast voice kept before voice clips were cut, on a run (settings-parity audit B11, option D):
 * the run cuts the clip and reads its words for itself, in memory, once per run per Cast — the
 * same cut and words step as Cast → Voice (/api/cast-voice: voice-anchor-server.ts), on the run's
 * own ComfyUI. Nothing is written: not the Cast, not the bundle. A clip that can't be cut, or
 * whose words are unknown (Whisper #376), makes no talking clip (voice-words.ts) — never the
 * 5 s sample in its place.
 */
import type { CastVoice, CharacterRecord } from '../character/os';
import {
  VOICE_CLIP_NOT_CUT,
  VOICE_CLIP_NOT_RECORDED,
  VOICE_WORDS_UNREADABLE,
  voiceWordsUnknown,
} from '../cast/voice-words';

/** A voice clip ready for this run, or why it isn't. */
export type RunVoiceClipOutcome = { clip: string; words: string } | { notReady: string };

export type RunVoiceClipSteps = {
  /** Cut the voice clip from the clip the voice came from (voiceAnchorFromClipUrl). */
  cut: (fromClipUrl: string) => Promise<{ clip: string; words?: string } | null>;
  /** What a kept clip says (voiceAnchorWords): undefined when it couldn't be read. */
  words: (clip: string) => Promise<string | undefined>;
};

type RunVoiceCache = {
  outcomes: Map<string, Promise<RunVoiceClipOutcome | null>>;
  announced: Set<string>;
};
const perRun = new WeakMap<object, RunVoiceCache>();

/**
 * One run's voice clips. `run`: what stays the same for the whole run (its bundle), so a clip
 * is cut once however many talking clips the Cast has.
 */
export function runVoiceClips(run: object, steps: RunVoiceClipSteps) {
  let cache = perRun.get(run);
  if (!cache) {
    cache = { outcomes: new Map(), announced: new Set() };
    perRun.set(run, cache);
  }
  const { outcomes, announced } = cache;
  return {
    /**
     * This voice's clip for the run: null when there is nothing to prepare (no voice, a voice
     * from the player's own recording, or a clip with its words already known).
     */
    ensure(
      castId: string,
      voice: CastVoice | null | undefined
    ): Promise<RunVoiceClipOutcome | null> {
      const id = castId.trim();
      if (!id || !voice) return Promise.resolve(null);
      const kept = voice.clip?.trim();
      const from = voice.fromClipUrl?.trim();
      if (kept && !voiceWordsUnknown(voice.clipWords)) return Promise.resolve(null);
      if (!kept && !from) return Promise.resolve(null);
      let pending = outcomes.get(id);
      if (!pending) {
        pending = prepare(kept, from, steps).catch((error: unknown): RunVoiceClipOutcome => ({
          notReady: kept
            ? VOICE_WORDS_UNREADABLE
            : error instanceof Error && error.message === VOICE_CLIP_NOT_RECORDED
              ? VOICE_CLIP_NOT_RECORDED
              : VOICE_CLIP_NOT_CUT,
        }));
        outcomes.set(id, pending);
      }
      return pending;
    },
    /** True the first time a Cast's prepared clip is to be said in What it did. */
    announce(castId: string): boolean {
      if (announced.has(castId)) return false;
      announced.add(castId);
      return true;
    },
  };
}

async function prepare(
  kept: string | undefined,
  from: string | undefined,
  steps: RunVoiceClipSteps
): Promise<RunVoiceClipOutcome> {
  if (kept) {
    const words = await steps.words(kept);
    return voiceWordsUnknown(words)
      ? { notReady: VOICE_WORDS_UNREADABLE }
      : { clip: kept, words: words!.trim() };
  }
  const cut = await steps.cut(from!);
  if (!cut?.clip?.trim()) return { notReady: VOICE_CLIP_NOT_CUT };
  if (voiceWordsUnknown(cut.words)) return { notReady: VOICE_WORDS_UNREADABLE };
  return { clip: cut.clip.trim(), words: cut.words!.trim() };
}

/**
 * The run's `ensureVoiceClip` step (day-animate-run.ts): a prepared clip is put on the run's own
 * copy of the Cast record (`castById`, in memory), so the clip is queued as a kept one would be;
 * the bundle's record itself is never changed. Prepared Casts are added to `prepared` once.
 */
export function runEnsureVoiceClip(
  castById: Map<string, CharacterRecord>,
  clips: ReturnType<typeof runVoiceClips>,
  prepared: Array<{ castId: string; who: string }>
) {
  return async (castId: string | null | undefined): Promise<RunVoiceClipOutcome | null> => {
    const id = castId?.trim();
    const record = id ? castById.get(id) : undefined;
    if (!id || !record) return null;
    const voice = record.voice?.sample?.trim() ? record.voice : null;
    const outcome = await clips.ensure(id, voice);
    if (outcome && 'clip' in outcome && voice) {
      castById.set(id, {
        ...record,
        voice: { ...voice, clip: outcome.clip, clipWords: outcome.words },
      });
      if (clips.announce(id)) prepared.push({ castId: id, who: record.name ?? '' });
    }
    return outcome;
  };
}
