'use client';

/**
 * Story stills beside their shot (story-stills.ts) — the page's half: what the server knows of
 * each picture, and Check and keep. Keeping one makes a **new** Gallery entry held for the adult
 * check (never the old entry restored, never marked passed); the shot waits on it, and takes it
 * only when the check passes (settleStoryStills).
 */

import { addComfyGalleryEntry } from '../gallery/comfyui-gallery';
import { importedEntryAdultMark } from '../gallery/picture-check';
import { loadComfyUiSettings } from '../comfyui/settings';
import {
  STORY_STILL_PROMPT_PREFIX,
  storyStillKeepMark,
  storyStillSource,
  type StoryStill,
  type StoryStillStatus,
} from './story-stills';

export type StoryStillLookup = { status: StoryStillStatus; promptId?: string };

const ROUTE = '/api/gallery/story-stills';

/**
 * The mark a kept Story still's new entry starts with: a picture brought in from outside, by the
 * import rule (importedEntryAdultMark — held, `imported`, its picture read to order the queue),
 * started from a pending hold so it is always pending. Never a restored entry's, never passed.
 */
export function storyStillEntryMark(now: number): ReturnType<typeof storyStillKeepMark> {
  const hold = storyStillKeepMark(now);
  const mark = importedEntryAdultMark({ prompt: '', tool: 'roleplay', adultCheck: hold }, now);
  return mark?.state === 'pending' ? { ...mark, sweep: true, imported: true } : hold;
}

/**
 * What the server knows of each still's picture, by its address. Null when it couldn't say (the
 * page says so, and offers to look again).
 */
export async function fetchStoryStillStatuses(
  stills: ReadonlyArray<Pick<StoryStill, 'url' | 'promptId'>>
): Promise<Record<string, StoryStillLookup> | null> {
  if (!stills.length) return {};
  try {
    const response = await fetch(ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'status',
        stills: stills.map(still => ({ url: still.url, promptId: still.promptId })),
      }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { statuses?: Record<string, StoryStillLookup> };
    return body.statuses ?? null;
  } catch {
    return null;
  }
}

/** What Check and keep did: the id the shot now waits on, or why it couldn't. */
export type StoryStillKeep = { checkingId: string } | { outcome: 'missing' } | { error: string };

type KeepAnswer =
  | { status: 'in-gallery'; promptId: string }
  | {
      status: 'copied';
      id: string;
      originalUrl: string;
      originalPath: string;
      filename?: string;
    }
  | { status: 'comfy' }
  | { status: 'missing' };

/**
 * Check and keep one Story still: the server holds and copies a removed kept copy under a new
 * entry id; the page adds that entry held for the adult check (or, for a ComfyUI file, an entry
 * on the file). An entry already there is waited on as it is.
 */
export async function keepStoryStill(input: {
  still: Pick<StoryStill, 'url' | 'promptId'>;
  castId: string;
  now?: number;
}): Promise<StoryStillKeep> {
  const source = storyStillSource(input.still.url);
  if (!source) return { error: "This picture's address isn't one the app can keep." };
  let answer: KeepAnswer;
  try {
    const response = await fetch(ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'keep',
        url: input.still.url,
        promptId: input.still.promptId,
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      return { error: body?.error || 'The picture could not be kept just now. Try again.' };
    }
    answer = (await response.json()) as KeepAnswer;
  } catch {
    return { error: 'The picture could not be kept just now. Try again.' };
  }
  if (answer.status === 'missing') return { outcome: 'missing' };
  if (answer.status === 'in-gallery') return { checkingId: answer.promptId };
  const now = input.now ?? Date.now();
  const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || 'http://127.0.0.1:8188';
  // Held for the full adult check whatever its rating: never a restored entry's mark.
  const adultCheck = storyStillEntryMark(now);
  if (answer.status === 'copied') {
    const entry = addComfyGalleryEntry({
      id: answer.id,
      promptId: `${STORY_STILL_PROMPT_PREFIX}${answer.id}`,
      prompt: '',
      tool: 'roleplay',
      comfyUrl,
      status: 'completed',
      completedAt: now,
      images: [{ filename: answer.filename || 'story-still.png', subfolder: '', type: 'output' }],
      durableOriginalPath: answer.originalPath,
      sourceImageUrl: answer.originalUrl,
      characterId: input.castId,
      userTags: ['story still'],
      adultCheck,
    });
    return { checkingId: entry.promptId };
  }
  if (source.kind !== 'comfy') return { outcome: 'missing' };
  const entry = addComfyGalleryEntry({
    promptId: `${STORY_STILL_PROMPT_PREFIX}${crypto.randomUUID()}`,
    prompt: '',
    tool: 'roleplay',
    comfyUrl: source.comfyUrl || comfyUrl,
    status: 'completed',
    completedAt: now,
    images: [{ filename: source.filename, subfolder: source.subfolder, type: source.type }],
    characterId: input.castId,
    userTags: ['story still'],
    adultCheck,
  });
  return { checkingId: entry.promptId };
}
