import { DEFAULT_ROLEPLAY_TOOL_CACHE } from '@/lib/play/settings';
import { loadToolSettings } from '@/lib/settings/cache';
import { MAX_ROLEPLAY_STORY_BEATS, type RoleplayStoryBeat } from '@/lib/story/roleplay';
import { getRoleplayLibrarySession } from '@/lib/story/roleplay-library';

type SceneRef = Pick<RoleplayStoryBeat, 'id' | 'at'>;
type OpenStory = { sessionId: string | undefined; story: readonly SceneRef[] };

/**
 * The story a question was opened for ("Start the story over?", "Undo the last scene?"): the server's
 * answer or another browser can put another one, or more scenes, behind the open question. The
 * answer is for the story the person was asked about, so then nothing is cleared.
 */
export type AskedStory = OpenStory & {
  /** Scenes the list had then and Story didn't show. */
  listed: readonly SceneRef[];
};

const holds = (story: readonly SceneRef[], scene: SceneRef) =>
  story.some(entry => entry.id === scene.id && entry.at === scene.at);

const listedScenes = (sessionId: string | undefined) =>
  getRoleplayLibrarySession(sessionId ?? '')?.snapshot.story ?? [];

export function askedStory({ sessionId, story }: OpenStory): AskedStory {
  return { sessionId, story: [...story], listed: listedScenes(sessionId) };
}

/** The same story with the same scenes. A still, a clip or a text that is ready changes neither. */
export function isAskedStory(asked: AskedStory, now: OpenStory): boolean {
  // A story getting its first id (the library save) is the same story.
  if (asked.sessionId && asked.sessionId !== now.sessionId) return false;
  return (
    asked.story.length === now.story.length && now.story.every(scene => holds(asked.story, scene))
  );
}

/** Read as the answer is pressed, from the store too: it may be a step ahead of the page. */
export function isStillAskedStory(asked: AskedStory, page: OpenStory): boolean {
  if (!isAskedStory(asked, page)) return false;
  const draft = loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
  if (asked.sessionId && draft.activeSessionId && draft.activeSessionId !== asked.sessionId) {
    return false;
  }
  return [...(draft.story ?? []), ...listedScenes(page.sessionId)].every(
    scene => holds(asked.story, scene) || holds(asked.listed, scene)
  );
}

/**
 * Scenes put back in front of those there now, which stay as they are. A story holds only so many:
 * the ones put back go first, then the newer ones that fit, earliest first. `left` didn't.
 */
export function storyWithScenesBack(
  back: readonly RoleplayStoryBeat[],
  now: readonly RoleplayStoryBeat[]
): { story: RoleplayStoryBeat[]; left: RoleplayStoryBeat[] } {
  const isSame = (a: SceneRef) => (b: SceneRef) => a.id === b.id && a.at === b.at;
  const newer = now
    .filter((scene, at) => !holds(back, scene) && now.findIndex(isSame(scene)) === at)
    .sort((a, b) => a.at - b.at);
  const room = Math.max(0, MAX_ROLEPLAY_STORY_BEATS - back.length);
  return {
    story: [...back.map(scene => now.find(isSame(scene)) ?? scene), ...newer.slice(0, room)],
    left: newer.slice(room),
  };
}
