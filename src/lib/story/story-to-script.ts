'use client';

/**
 * "Take this to Script" (Story brief item 1, PR 2): the Story made into a script with
 * storyAsScript (day/story-as-script.ts), saved where Script and Shot keep theirs — the script
 * in the scripts store, its Scenes in Shot's settings — the way Short's saveDayAsShort does. The
 * Story is left as it is; the caller keeps the returned link on it. A story already taken (its
 * link names a script that is still there) isn't taken twice: its script is returned.
 *
 * Nothing renders. Its Scenes use the script, so it never counts in the scripts a Cast keeps on
 * its list (scene-scripts.ts scriptsInUse), as a short's doesn't.
 */
import { getCharacter } from '../character/os';
import { getGalleryCache } from '../gallery/comfyui-gallery';
import { awaitFullGalleryHydration } from '../gallery/db-store';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { DEFAULT_SCENE_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import { normalizeSavedScenes, settleWorking, upsertScene, type SavedScene } from '../day/scenes';
import { addScriptPatch } from '../day/scene-scripts';
import { scriptsCacheOf } from '../day/scene-script-store';
import {
  applySceneScriptsPatch,
  loadSceneScriptStore,
  syncSceneScriptsWithServer,
} from '../day/scene-script-store-client';
import { whenBrowserStorageReady } from '../storage/browser-storage';
import { scriptBibleFromCast, withSceneNote } from '../day/script-bible';
import { episodeCastAbout } from '../day/episode-cast';
import {
  storyAsScript,
  type StoryAsScriptRefusal,
  type StoryNotCarried,
} from '../day/story-as-script';
import { storyLeadIsMan } from './lead-gender';
import { storyScriptLinkFor, type StoryScriptLink } from './script-link';

export type StoryToScriptResult =
  | {
      ok: true;
      scriptId: string;
      castId: string;
      link: StoryScriptLink;
      /** It was taken before: nothing new was made. */
      already?: true;
      held: number;
      notCarried: StoryNotCarried[];
    }
  | { ok: false; message: string };

/** What to say for a refusal. */
export function storyToScriptRefusalMessage(refusal: StoryAsScriptRefusal): string {
  switch (refusal.refused) {
    case 'empty':
      return 'Play a scene first: there is nothing to take to Script yet.';
    case 'no-cast':
      return 'Save this story to Cast first: a script belongs to a Cast member.';
    case 'rendering': {
      const names = refusal.titles.map(title => `“${title}”`).join(', ');
      return `Still rendering: ${names}. Take it to Script once that's done — nothing is re-rendered.`;
    }
    case 'adult-off':
      return 'Adult content is off on this server, so an adult story can’t be taken to Script.';
    case 'unreadable':
      return 'The script came out wrong (a scene went missing) — nothing was saved. Please report this.';
  }
}

/** The reel's scenes played since the story was taken to Script (none when it wasn't). */
export function storyScenesNotInScript(toolSettings: RoleplayToolCache): number {
  const link = storyScriptLinkFor(toolSettings.scriptLink, toolSettings.story);
  if (!link) return 0;
  const taken = new Set(link.beats);
  return (toolSettings.story ?? []).filter(beat => !taken.has(`${beat.id}@${beat.at}`)).length;
}

/** The script a linked story was taken to, when it is still there (for that Cast). */
export function linkedStoryScriptId(toolSettings: RoleplayToolCache): string | undefined {
  const link = storyScriptLinkFor(toolSettings.scriptLink, toolSettings.story);
  if (!link) return undefined;
  const scripts = scriptsCacheOf(loadSceneScriptStore()).scripts ?? [];
  return scripts.some(script => script.id === link.scriptId && script.castId === link.castId)
    ? link.scriptId
    : undefined;
}

/**
 * Take the Story to Script: the script and its Scenes saved, the link to keep on the Story
 * returned. Writes the scripts store and Shot's settings; Story's own settings are the caller's.
 */
export async function saveStoryAsScript(input: {
  toolSettings: RoleplayToolCache;
  castId: string;
  /** Adult content is on (the page's read of the server setting). */
  adultEnabled: boolean;
  now?: number;
}): Promise<StoryToScriptResult> {
  const now = input.now ?? Date.now();
  const story = input.toolSettings.story ?? [];
  // The scripts as the server keeps them, first: taken on another device (or before this page's
  // store loaded), the script isn't in the browser's copy yet, and a second one would be made.
  // The server out of reach: the browser's copy is what there is.
  await whenBrowserStorageReady();
  await syncSceneScriptsWithServer().catch(() => undefined);
  const existing = linkedStoryScriptId(input.toolSettings);
  const link0 = storyScriptLinkFor(input.toolSettings.scriptLink, story);
  if (existing && link0) {
    return {
      ok: true,
      scriptId: existing,
      castId: link0.castId,
      link: link0,
      already: true,
      held: 0,
      notCarried: [],
    };
  }
  // The Story's own Cast (each scene is stamped with it), else the one the page names.
  const castId = story.find(beat => beat.castId?.trim())?.castId?.trim() || input.castId.trim();
  const cast = castId ? getCharacter(castId) : undefined;
  if (!cast) return { ok: false, message: storyToScriptRefusalMessage({ refused: 'no-cast' }) };
  const bio = input.toolSettings.bio;
  const leadName = cast.name?.trim() || bio?.name?.trim() || 'Her';
  const leadIsMan = storyLeadIsMan({
    look: bio?.look,
    descriptor: cast.descriptor,
    traits: cast.traits,
  });
  // The script's bible: who the lead is (from the Cast), what happened (each Story scene).
  const about = episodeCastAbout(cast);
  const bible = story.reduce(
    (sofar, beat) => withSceneNote(sofar, { happened: beat.title }),
    scriptBibleFromCast(about ? `${leadName} — ${about}` : leadName, [])
  );
  // The whole Gallery, not its first page: each picture's adult mark is read from it, and a take
  // only goes in under its Gallery entry's id (live 2026-12-11: read before it loaded, every
  // still came out "not in the Gallery").
  await awaitFullGalleryHydration();
  const made = storyAsScript({
    story: input.toolSettings,
    castId: cast.id,
    leadName,
    leadIsMan,
    title: `${leadName}’s story`,
    gallery: getGalleryCache(),
    adultEnabled: input.adultEnabled,
    bible,
    now,
  });
  if ('refused' in made) return { ok: false, message: storyToScriptRefusalMessage(made) };

  const scripts = addScriptPatch(scriptsCacheOf(loadSceneScriptStore()), made.script);
  applySceneScriptsPatch({ scripts: scripts.scripts });
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  // The open Scene's working copy written back first (as saveDayAsShort does).
  const settled = settleWorking(cache);
  const scenes = normalizeSavedScenes(
    made.scenes.reduce<SavedScene[]>(
      (all, scene) => upsertScene(all, scene),
      normalizeSavedScenes(settled.scenes ?? cache.scenes ?? [])
    )
  );
  saveToolSettings('scene', { ...cache, scenes, ...(settled.working ?? {}) });
  return {
    ok: true,
    scriptId: made.script.id,
    castId: cast.id,
    link: { castId: cast.id, scriptId: made.script.id, beats: made.beatKeys, takenAt: now },
    held: made.held,
    notCarried: made.notCarried,
  };
}
