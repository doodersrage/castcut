/**
 * A Story photo's cut-out takes a while, and the person can open another Cast's story meanwhile.
 * It used to go into whichever story was open when it was done (#741). Now it goes to the story it
 * was started for: the open one, or that one's saved copy, or, when that is gone, the Gallery.
 */

import { getCharacter } from '../character/os';
import { roleplayLookPlateFieldsFromCharacter } from '../fitting/room';
import {
  ownedPlateUrlIs,
  persistOwnedPlateImage,
  sessionPlateMediaId,
  storyPlateMediaId,
} from '../gallery/media-client';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../play/settings';
import { loadSettingsCache, loadToolSettings } from '../settings/cache';
import {
  getRoleplayLibrarySession,
  putPhotoInSavedStory,
  roleplayLibraryIdForCharacter,
} from './roleplay-library';
import { castIdForStorySession } from './session-guard';

/** The story open on the page: one object per story, so a new one's first id changes nothing. */
export type OpenStory = { sessionId: string | undefined };

type Photo = Pick<
  RoleplayToolCache,
  | 'playAs'
  | 'referenceImageUrl'
  | 'referenceImageFilename'
  | 'referenceOriginalUrl'
  | 'referenceOriginalFilename'
>;

export type StoryPhotoRun = {
  story: OpenStory;
  castId: string | undefined;
  /** The story's photo when this one was started. */
  before: Photo;
};

const storedDraft = () => loadToolSettings('roleplay', DEFAULT_ROLEPLAY_TOOL_CACHE);
const activeCast = () => loadSettingsCache().shared.activeCharacterId?.trim() || undefined;

export function startStoryPhoto(story: OpenStory, before: Photo): StoryPhotoRun {
  return { story, castId: castIdForStorySession(story.sessionId) ?? activeCast(), before };
}

export function sameStory(a: OpenStory, b: OpenStory): boolean {
  return a === b || (Boolean(a.sessionId) && a.sessionId === b.sessionId);
}

/** The run's story is the open one: on the page, and in the stored draft (the page may be gone). */
export function storyPhotoIsOpen(run: StoryPhotoRun, open: OpenStory): boolean {
  const { story } = run;
  return (
    sameStory(story, open) &&
    (storedDraft().activeSessionId?.trim() || undefined) === story.sessionId &&
    // A story with no id yet is only known by its Cast.
    (Boolean(story.sessionId) || activeCast() === run.castId)
  );
}

const samePicture = (a: Photo, b: Photo): boolean => {
  const names = (photo: Photo) =>
    [
      photo.referenceImageUrl,
      photo.referenceImageFilename,
      photo.referenceOriginalUrl,
      photo.referenceOriginalFilename,
    ].filter(Boolean);
  const own = names(a);
  return names(b).some(name => own.includes(name));
};

/** The person has picked another photo for the story since, or cleared it (Clear plays from text). */
function pickedMeanwhile(run: StoryPhotoRun, now: Photo): boolean {
  if (!now.referenceImageUrl?.trim() && !now.referenceImageFilename?.trim()) {
    // A Cast change empties it too, but leaves how the story plays.
    return run.before.playAs === 'photo' && now.playAs === 'text';
  }
  if (samePicture(run.before, now)) return false;
  // Story puts the Cast's own plate in by itself.
  const plate = roleplayLookPlateFieldsFromCharacter(getCharacter(run.castId));
  return !plate || !samePicture(plate as Photo, now);
}

/** Off the page, a result that has no story left, or a cut-out that failed, is said in the tray. */
async function say(text: string, tone: 'warning' | 'danger', href?: string): Promise<void> {
  const { pushAppToast } = await import('../app/toast');
  pushAppToast({ text, tone, ttlMs: 0, ...(href ? { href } : {}) });
}

export function sayLatePhotoFailed(text: string): Promise<void> {
  return say(text, 'danger');
}

/** Lets what is on its way to the page and the stored draft (a Cast change) arrive first. */
const settled = () => new Promise<void>(resolve => setTimeout(resolve, 0));

/**
 * Keeps the finished picture and puts it where it belongs. 'open': it is in the story on the page.
 * 'superseded': the person has picked another photo for that story since.
 */
export async function finishStoryPhoto(input: {
  run: StoryPhotoRun;
  /** The story open on the page now. */
  open: () => OpenStory;
  updateToolSettings: (patch: Partial<RoleplayToolCache>) => void;
  /** Another photo was started for the same story. */
  superseded?: () => boolean;
  file: File;
  /** The picture's name in ComfyUI, and its address there. */
  filename: string;
  viewUrl: string;
  /** Used on the page when the picture could not be kept. */
  pageUrl?: () => string;
  madeFrom: string;
  fields: Partial<RoleplayToolCache>;
}): Promise<'open' | 'saved' | 'gallery' | 'superseded'> {
  const { run, file, filename, madeFrom } = input;
  const fields = {
    ...input.fields,
    referenceImageFilename: filename,
    referenceCharacterId: run.castId,
  };
  const isOpen = () => storyPhotoIsOpen(run, input.open());
  const keep = (mediaId: string) => persistOwnedPlateImage({ madeFrom, mediaId, file, filename });
  const putInOpen = (url: string) => {
    if (input.superseded?.() || pickedMeanwhile(run, storedDraft())) return 'superseded' as const;
    input.updateToolSettings({ ...fields, referenceImageUrl: url });
    return 'open' as const;
  };

  await settled();
  if (input.superseded?.()) return 'superseded';
  if (isOpen()) {
    const url = await keep(sessionPlateMediaId('story'));
    await settled();
    if (isOpen()) return putInOpen(url || input.pageUrl?.() || input.viewUrl);
  }

  const sessionId = run.story.sessionId;
  const saved = () => (sessionId ? getRoleplayLibrarySession(sessionId) : null);
  if (sessionId && saved()) {
    if (pickedMeanwhile(run, saved()!.snapshot)) return 'superseded';
    // Not the shared file: that is what the open story shows.
    const mediaId = storyPlateMediaId(sessionId);
    const url = (mediaId && (await keep(mediaId))) || input.viewUrl;
    await settled();
    if (isOpen()) return putInOpen(url);
    const session = saved();
    if (session) {
      if (input.superseded?.() || pickedMeanwhile(run, session.snapshot)) return 'superseded';
      putPhotoInSavedStory(session, { ...fields, referenceImageUrl: url });
      return 'saved';
    }
  }

  const { importLocalImagesToGallery } = await import('../gallery/local-import');
  const result = await importLocalImagesToGallery([file], {
    ...(getCharacter(run.castId) ? { characterId: run.castId } : {}),
    ...(madeFrom ? { madeFromUrl: madeFrom } : {}),
  });
  await (result.imported > 0
    ? say(
        'The story this photo was for is no longer there. The photo is in the Gallery.',
        'warning',
        '/gallery'
      )
    : say(
        `The story this photo was for is no longer there, and the photo could not be kept in the Gallery. ${result.errors[0] ?? ''}`.trim(),
        'danger'
      ));
  return 'gallery';
}

/**
 * The Cast's saved story holds a cut-out that was finished for it off the page. Story puts the
 * Cast's plate in when it opens for another Cast, which would replace it.
 */
export function savedStoryHasLatePhoto(characterId: string): boolean {
  const sessionId = roleplayLibraryIdForCharacter(characterId);
  const mediaId = sessionId && storyPlateMediaId(sessionId);
  if (!mediaId) return false;
  return ownedPlateUrlIs(getRoleplayLibrarySession(sessionId)?.snapshot.referenceImageUrl, mediaId);
}
