import {
  galleryEntryThumbUrls,
  updateComfyGalleryEntryById,
  type ComfyGalleryEntry,
} from './comfyui-gallery';
import { loadComfyUiSettings } from '../comfyui/settings';
import { galleryUploadPromptLooksGeneric } from './local-import';
import { sharedLlmRequestBody } from '../llm/request-options';
import { loadSettingsCache } from '../settings/cache';

/**
 * Why tagging is off for this page (no vision model), or null. Every landed still asked again and
 * the route answered 500 each time — a console error per still on a fresh install.
 */
let visionUnavailable: string | null = null;

/** Tests only. */
export function resetGalleryAutoTagStateForTests(): void {
  visionUnavailable = null;
  endedRuns.clear();
}

/** The route's answer when no vision model is set up: `{ unavailable }` (asked with `optional`). */
export function galleryVisionUnavailableReason(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const reason = (data as { unavailable?: unknown }).unavailable;
  return typeof reason === 'string' && reason.trim() ? reason : null;
}

type VisionReviewResult = {
  suggestedRating: 1 | 2 | 3 | 4 | 5;
  tags: string[];
  critique: string;
};

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read image.'));
    reader.readAsDataURL(blob);
  });
}

export async function autoTagGalleryEntry(entry: ComfyGalleryEntry): Promise<void> {
  if (entry.visionTags?.length || entry.status !== 'completed') {
    return;
  }
  if (loadComfyUiSettings().autoVisionTags === false || visionUnavailable) {
    return;
  }
  const llm = sharedLlmRequestBody(loadSettingsCache().shared);

  // Prefer thumbnails to cut bandwidth/CPU vs full-resolution outputs.
  const imageUrl = galleryEntryThumbUrls(entry)[0];
  if (!imageUrl) {
    return;
  }

  try {
    const response = await fetch(imageUrl);
    if (!response.ok) {
      return;
    }
    const blob = await response.blob();
    // A clip's first "thumbnail" can be the clip itself: the vision model reads stills only (it
    // was sent and refused, a 500 per animated take — real run, 2026-11-09).
    if (blob.type && !blob.type.startsWith('image/')) {
      return;
    }
    const dataUrl = await blobToDataUrl(blob);
    let prompt = entry.prompt.trim() || 'Uploaded still';

    if (galleryUploadPromptLooksGeneric(entry)) {
      const captionResponse = await fetch('/api/gallery/caption', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: dataUrl, optional: true, ...llm }),
      });
      if (captionResponse.ok) {
        const captioned = (await captionResponse.json()) as { caption?: string };
        visionUnavailable = galleryVisionUnavailableReason(captioned);
        if (visionUnavailable) return;
        const caption = captioned.caption?.trim();
        if (caption) {
          prompt = caption;
          updateComfyGalleryEntryById(entry.id, { prompt });
        }
      }
    }

    const reviewResponse = await fetch('/api/gallery/vision-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageDataUrl: dataUrl,
        prompt,
        optional: true,
        ...llm,
      }),
    });
    if (!reviewResponse.ok) {
      return;
    }
    const review = (await reviewResponse.json()) as Partial<VisionReviewResult>;
    visionUnavailable = galleryVisionUnavailableReason(review);
    if (visionUnavailable) return;
    if (Array.isArray(review.tags) && review.tags.length > 0) {
      updateComfyGalleryEntryById(entry.id, { visionTags: review.tags });
    }
  } catch {
    // optional enrichment
  }
}

/** Runs this page saw end (RunEndWatcher): its stored copy can still say "running". */
const endedRuns = new Set<string>();

export function noteSceneRunEnded(runId: string): void {
  endedRuns.add(runId);
}

/** A Scene run renders now, as this page knows it (the run kept in the Scene tool's settings). */
export function sceneRunGoing(): boolean {
  const run = (loadSettingsCache().tools as { scene?: { run?: { id?: unknown; state?: unknown } } })
    ?.scene?.run;
  return run?.state === 'running' && !(typeof run.id === 'string' && endedRuns.has(run.id));
}

/** Landed while a run renders: tagged when it ends (ids, oldest first). */
export const AUTO_TAG_AFTER_RUN_KEY = 'castcut-autotag-after-run-v1';
const AFTER_RUN_MAX = 2000;

function readAfterRun(): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(AUTO_TAG_AFTER_RUN_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeAfterRun(ids: readonly string[]): void {
  try {
    if (ids.length)
      window.localStorage.setItem(
        AUTO_TAG_AFTER_RUN_KEY,
        JSON.stringify(ids.slice(-AFTER_RUN_MAX))
      );
    else window.localStorage.removeItem(AUTO_TAG_AFTER_RUN_KEY);
  } catch {
    // no storage: tagged now instead (see autoTagLandedEntry)
  }
}

/**
 * A take (any job) that just landed: tagged now, or — while a Scene run renders — when it ends
 * (2026-12-06). Mid-run, every tag asked the vision LLM to load beside ComfyUI's models; when that
 * failed for room the still went untagged. `runGoing` is the run's state as this page knows it.
 */
export function autoTagLandedEntry(entry: ComfyGalleryEntry, runGoing: boolean): void {
  if (runGoing && typeof window !== 'undefined' && window.localStorage) {
    const ids = readAfterRun();
    if (!ids.includes(entry.id)) writeAfterRun([...ids, entry.id]);
    return;
  }
  void autoTagGalleryEntry(entry);
}

/** The run ended: the takes it held back are tagged, one at a time. How many were queued. */
export function tagHeldBackAfterRun(entries: readonly ComfyGalleryEntry[]): number {
  if (typeof window === 'undefined') return 0;
  const ids = readAfterRun();
  if (!ids.length) return 0;
  writeAfterRun([]);
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const held = ids
    .map(id => byId.get(id))
    .filter((entry): entry is ComfyGalleryEntry => Boolean(entry));
  queueGalleryVisionScans(held);
  return held.length;
}

/** Sequential so a batch of uploads does not stampede the vision LLM. */
export function queueGalleryVisionScans(entries: ComfyGalleryEntry[]): void {
  if (entries.length === 0) {
    return;
  }
  void (async () => {
    for (const entry of entries) {
      await autoTagGalleryEntry(entry);
    }
  })();
}
