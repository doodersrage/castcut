'use client';

/**
 * Keep a finished clip the server made (Make it 30 s, Add voice) in the Gallery: until now it
 * lived only as a ComfyUI input file, linked from the slot — not in the Gallery, and lost when
 * ComfyUI's input folder is cleaned. The MP4 is stored like any gallery original and the slot
 * points at the durable copy. Falls back to the original URL when storage is unavailable.
 */

import { addComfyGalleryEntry, loadComfyGallery } from '../gallery/comfyui-gallery';
import type { ComfyGalleryEntry, GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';
import { loadComfyUiSettings } from '../comfyui/settings';
import { persistGalleryOriginal } from '../gallery/media-client';
import { adultSourceEntryForUrl, isGalleryEntryHidden } from '../gallery/adult-check';
import { newEntryAdultMark } from '../gallery/picture-check';
import { ownSavePromptId, type ClipToolKind, type StillToolKind } from '../gallery/own-saves';

/**
 * Will the kept result be held when it is added (its still's pending or withheld mark, or the
 * picture-check hold every new clip gets until its own frames are read)? Then its copy is marked
 * held on the server before it is written (as an upload's is), never served before the entry's
 * own push says so.
 */
function keptCopyHeld(
  source: ComfyGalleryEntry | undefined,
  derivedKind: ComfyGalleryEntry['derivedKind']
): boolean {
  const adultCheck = newEntryAdultMark(
    { parentGalleryEntryId: source?.id, derivedKind, status: 'completed' },
    loadComfyGallery()
  );
  return isGalleryEntryHidden({ status: 'completed', adultCheck });
}

/**
 * The take a kept result was made from: by entry id, by job id, or — when neither is known (a
 * slot's clip that was never a gallery entry of its own) — by the address it was made from, so
 * the new entry inherits its mark (adult-check.ts).
 */
function findSource(input: {
  sourceEntryId?: string;
  sourcePromptId?: string;
  sourceUrl?: string;
}): ComfyGalleryEntry | undefined {
  const gallery = loadComfyGallery();
  const byId =
    input.sourceEntryId || input.sourcePromptId
      ? gallery.find(entry =>
          input.sourceEntryId
            ? entry.id === input.sourceEntryId
            : entry.promptId === input.sourcePromptId
        )
      : undefined;
  return byId ?? (input.sourceUrl ? adultSourceEntryForUrl(gallery, input.sourceUrl) : undefined);
}

const CLIP_KEEP_NAME = {
  extend: 'extended',
  voice: 'voiced',
  finish: 'finished',
  realism: 'realistic',
  restyle: 'restyled',
  remove: 'removed',
  background: 'background',
  motion: 'motion',
  moves: 'moves',
  dance: 'dance',
  'lip-sync': 'lipsync',
} as const satisfies Record<ClipToolKind, string>;

const CLIP_KEEP_TAG = {
  extend: '30s',
  voice: 'voice',
  finish: 'finished',
  realism: 'realistic',
  restyle: 'restyled',
  remove: 'removed',
  background: 'new-background',
  motion: 'motion',
  moves: 'moves',
  dance: 'dance',
  'lip-sync': 'lip-sync',
} as const;

export async function keepClipInGallery(input: {
  url: string;
  kind: ClipToolKind;
  prompt: string;
  /** The tool the new entry is filed under (Day, Story, or the source entry's own tool). */
  tool: string;
  /** The clip it came from: its gallery entry is found by job id for the parent link and Cast. */
  sourcePromptId?: string;
  /** …or by its gallery entry id (a clip finished from the Gallery itself). */
  sourceEntryId?: string;
  /** Checks the clip already carries (a longer clip's failed keyframe, M12 T3). */
  checks?: Omit<GalleryPlayChecks, 'at'>;
  /** What it did that its maker should know (the entry's queueNotes: a fallback engine, #389). */
  queueNotes?: string[];
  /** The address it was made from, when the source has no id here (its mark is inherited). */
  sourceUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ url: string; entryId?: string; promptId?: string }> {
  try {
    const response = await (input.fetchImpl ?? fetch)(input.url, { credentials: 'same-origin' });
    if (!response.ok) return { url: input.url };
    const blob = await response.blob();
    const id = crypto.randomUUID();
    const filename = `castcut-${CLIP_KEEP_NAME[input.kind]}-${id.slice(0, 8)}.mp4`;
    const source = findSource(input);
    const persisted = await persistGalleryOriginal(
      id,
      new File([blob], filename, { type: 'video/mp4' }),
      {
        adultHold: keptCopyHeld(source, input.kind),
        madeFrom: { url: input.url, entryId: source?.id },
      }
    );
    if (!persisted || persisted.skipped || !persisted.originalPath || !persisted.originalUrl) {
      return { url: input.url };
    }
    addComfyGalleryEntry({
      id,
      promptId: ownSavePromptId(input.kind, id),
      prompt: input.prompt,
      tool: input.tool,
      derivedKind: input.kind,
      characterId: source?.characterId,
      lookId: source?.lookId,
      parentGalleryEntryId: source?.id,
      projectId: source?.projectId,
      comfyUrl: loadComfyUiSettings().apiUrl?.trim() || 'http://127.0.0.1:8188',
      status: 'completed',
      completedAt: Date.now(),
      images: [{ filename, subfolder: '', type: 'output', format: 'video/mp4' }],
      durableOriginalPath: persisted.originalPath,
      durableThumbPath: persisted.thumbPath,
      sourceImageUrl: persisted.originalUrl,
      userTags: [CLIP_KEEP_TAG[input.kind]],
      ...(input.checks ? { playChecks: { ...input.checks, at: Date.now() } } : {}),
      ...(input.queueNotes?.length ? { queueNotes: [...input.queueNotes] } : {}),
    });
    return { url: persisted.originalUrl, entryId: id, promptId: ownSavePromptId(input.kind, id) };
  } catch {
    return { url: input.url };
  }
}

const STILL_KEEP_NAME: Record<StillToolKind, string> = {
  relight: 'relit',
  sketch: 'sketch',
  upscale: 'upscaled',
};

/**
 * A derived still (Relight) kept in the Gallery as a child of the still it came from — the same
 * durable copy as a kept clip, so the result outlives ComfyUI's output folder.
 */
export async function keepStillInGallery(input: {
  url: string;
  kind: StillToolKind;
  prompt: string;
  tool: 'day' | 'roleplay';
  sourcePromptId?: string;
  sourceUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ url: string; entryId?: string; promptId?: string }> {
  try {
    const response = await (input.fetchImpl ?? fetch)(input.url, { credentials: 'same-origin' });
    if (!response.ok) return { url: input.url };
    const blob = await response.blob();
    const id = crypto.randomUUID();
    const filename = `castcut-${STILL_KEEP_NAME[input.kind]}-${id.slice(0, 8)}.png`;
    const source = findSource(input);
    const persisted = await persistGalleryOriginal(
      id,
      new File([blob], filename, { type: blob.type || 'image/png' }),
      {
        adultHold: keptCopyHeld(source, input.kind),
        madeFrom: { url: input.url, entryId: source?.id },
      }
    );
    if (!persisted || persisted.skipped || !persisted.originalPath || !persisted.originalUrl) {
      return { url: input.url };
    }
    addComfyGalleryEntry({
      id,
      promptId: ownSavePromptId(input.kind, id),
      prompt: input.prompt,
      tool: input.tool,
      derivedKind: input.kind,
      characterId: source?.characterId,
      lookId: source?.lookId,
      parentGalleryEntryId: source?.id,
      projectId: source?.projectId,
      comfyUrl: loadComfyUiSettings().apiUrl?.trim() || 'http://127.0.0.1:8188',
      status: 'completed',
      completedAt: Date.now(),
      images: [{ filename, subfolder: '', type: 'output' }],
      durableOriginalPath: persisted.originalPath,
      durableThumbPath: persisted.thumbPath,
      sourceImageUrl: persisted.originalUrl,
      userTags: [STILL_KEEP_NAME[input.kind]],
    });
    return { url: persisted.originalUrl, entryId: id, promptId: ownSavePromptId(input.kind, id) };
  } catch {
    return { url: input.url };
  }
}
