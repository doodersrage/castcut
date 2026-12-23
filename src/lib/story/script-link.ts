/**
 * A Story's link to the script made from it ("Take this to Script", Story brief item 1): which
 * Cast and script, and which Story scenes went into it (`<beat id>@<at>`, the keys Cut gives
 * them) — what tells the scenes played since from the ones the script has. Stored on Story's
 * settings and its library snapshots (`scriptLink`); optional, so a save from before has none.
 * Pure.
 */
import type { RoleplayStoryBeat } from './roleplay';

export type StoryScriptLink = {
  castId: string;
  scriptId: string;
  /** The Story scenes taken, in order (`<beat id>@<at>`). */
  beats: string[];
  takenAt: number;
};

/** The longest list of scenes kept on a link (a Story keeps 12; a script may gather more). */
const LINK_BEATS_MAX = 200;

/** A stored link read back, or undefined when it can't be read (an old save has none). */
export function normalizeStoryScriptLink(raw: unknown): StoryScriptLink | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const link = raw as Partial<Record<keyof StoryScriptLink, unknown>>;
  const castId = typeof link.castId === 'string' ? link.castId.trim().slice(0, 120) : '';
  const scriptId = typeof link.scriptId === 'string' ? link.scriptId.trim().slice(0, 80) : '';
  if (!castId || !scriptId) return undefined;
  const beats = Array.isArray(link.beats)
    ? [
        ...new Set(
          link.beats
            .filter((key): key is string => typeof key === 'string')
            .map(key => key.trim().slice(0, 200))
            .filter(Boolean)
        ),
      ].slice(0, LINK_BEATS_MAX)
    : [];
  const takenAt =
    typeof link.takenAt === 'number' && Number.isFinite(link.takenAt) && link.takenAt > 0
      ? link.takenAt
      : 0;
  return { castId, scriptId, beats, takenAt };
}

/**
 * The reel's link, while it is the same story: at least one scene it took is still in the reel.
 * A reel started over, a new story or a story opened from the library over this one keeps none
 * of them, so a link left behind on the settings is read as none.
 */
export function storyScriptLinkFor(
  raw: unknown,
  story: ReadonlyArray<Pick<RoleplayStoryBeat, 'id' | 'at'>> | undefined
): StoryScriptLink | undefined {
  const link = normalizeStoryScriptLink(raw);
  if (!link) return undefined;
  const taken = new Set(link.beats);
  return (story ?? []).some(beat => taken.has(`${beat.id}@${beat.at}`)) ? link : undefined;
}
