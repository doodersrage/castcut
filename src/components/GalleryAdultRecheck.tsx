'use client';

import { useEffect } from 'react';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';

/** How often the Gallery's adult re-check looks for a held picture. */
const RECHECK_INTERVAL_MS = 60_000;
/** How often the picture check looks for a landed take it hasn't read (besides gallery updates). */
const PICTURE_CHECK_INTERVAL_MS = 20_000;
/** At most this many takes read in one go (the next go follows on the next update). */
const PICTURE_CHECK_BATCH = 25;

type PictureCheckReply =
  | { retry: true }
  | {
      flag: 'adult' | 'clean' | 'unknown';
      score?: number;
      top?: number[];
      why?: string;
      sha256?: string;
      off?: boolean;
    };

/**
 * The server's word on the LLM and runs: `llmFree` (nothing on the LLM now) and `runGoing` (a
 * Scene run renders anywhere — a fresh lease). Null when it didn't answer.
 */
async function adultCheckServerState(): Promise<{ llmFree: boolean; runGoing: boolean } | null> {
  try {
    const response = await fetch('/api/adult-check', { credentials: 'same-origin' });
    if (!response.ok) return null;
    const data = (await response.json()) as { llmFree?: boolean; runGoing?: boolean };
    return { llmFree: data.llmFree === true, runGoing: data.runGoing === true };
  } catch {
    return null;
  }
}

/**
 * A run renders now (this page's, or any the server knows of): imported pictures' checks wait.
 * No answer from the server: treated as a run (they wait for the next look).
 */
async function runGoingNow(): Promise<boolean> {
  const { sceneRunGoing } = await import('@/lib/gallery/auto-vision-tags');
  if (sceneRunGoing()) return true;
  const state = await adultCheckServerState();
  return state ? state.runGoing : true;
}

/** The picture check's route, on one take's files (or a fetched still's bytes). */
async function postPictureCheck(body: Record<string, unknown>): Promise<PictureCheckReply> {
  const response = await fetch('/api/adult-classify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.status === 503 || data.retry === true) return { retry: true };
  if (!response.ok || typeof data.flag !== 'string') {
    // Refused (withheld meanwhile) or not readable as a picture: it needs the gate.
    return { flag: 'unknown', why: `the picture check answered HTTP ${response.status}` };
  }
  return data as PictureCheckReply;
}

/**
 * The Gallery's own adult checks (gallery/picture-check.ts, gallery/adult-recheck.ts), on every
 * page. The picture check reads each landed take held for it (a small local nudity classifier):
 * clean shows it, a flag or no read holds it for the adult check. The re-check then looks at one
 * held picture at a time — a legacy 'unchecked' mark, one the picture check flagged (a clip on its
 * top frames), or one held with no page gate to check it — only while the LLM is free. Renders
 * nothing.
 */
export default function GalleryAdultRecheck() {
  useEffect(() => {
    let running = false;
    let cancelled = false;
    // Looked at this round (a held picture with no answer waits for the next round).
    let tried = new Set<string>();
    // Marks sent for their content hash this session (adult-seal-client.ts).
    const sealTried = new Set<string>();
    const look = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        // Every mark tied to its picture's content first: a take whose file changed since its
        // mark is held again, and this pass then checks it.
        const { runAdultSealRound } = await import('@/lib/gallery/adult-seal-client');
        await runAdultSealRound(sealTried);
        // The administrator's Release / Delete of this user's pictures held as explicit (adult
        // content off — explicit-check.ts).
        const { applyOwnExplicitDecisions } = await import('@/lib/gallery/explicit-held-client');
        await applyOwnExplicitDecisions();
        const [{ runAdultRecheckOnce }, gallery, client, gate, settings] = await Promise.all([
          import('@/lib/gallery/adult-recheck'),
          import('@/lib/gallery/comfyui-gallery'),
          import('@/lib/gallery/comfyui-gallery-client'),
          import('@/lib/adult/adult-appearance-gate-client'),
          import('@/lib/settings/cache'),
        ]);
        const result = await runAdultRecheckOnce(
          {
            llmFree: async () => (await adultCheckServerState())?.llmFree === true,
            // Imports are checked in the background, never during a run.
            runGoing: runGoingNow,
            entries: () => gallery.loadComfyGallery(),
            imageUrl: entry => gallery.galleryEntryPrimaryViewUrl(entry),
            check: (imageUrl, clip, entry) =>
              gate.checkStillAdultAppearance({
                imageUrl,
                ...(entry?.promptId ? { promptId: entry.promptId } : {}),
                // Adult words in what made it ask the explicit question (adult content off).
                ...(entry ? gate.explicitWordsOfEntry(entry) : {}),
                // One look, no redo: anything but a clear adult read withholds it.
                strongTake: true,
                skipBackdrop: true,
                ...(clip ? { clip } : {}),
                shared: settings.loadSettingsCache().shared,
              }),
            setMark: (promptId, check) => void gallery.setGalleryAdultCheck(promptId, check),
            persist: entry => void client.persistCompletedGalleryMedia(entry),
          },
          tried
        );
        // Everything held was looked at: the next round starts over.
        if (result.status === 'none') tried = new Set();
      } catch {
        // Next round.
      } finally {
        running = false;
      }
    };

    // The picture check: landed takes held for it, read one after another.
    let reading = false;
    let readAgain = false;
    /** A take whose file couldn't be read (ComfyUI down): not asked again before this time. */
    const retryAt = new Map<string, number>();
    /** How many times each take's file could not be read (it goes to the gate after a few). */
    const retryCount = new Map<string, number>();
    const read = async () => {
      if (cancelled) return;
      if (reading) {
        readAgain = true;
        return;
      }
      reading = true;
      try {
        const [pictureCheck, gallery, client, scan] = await Promise.all([
          import('@/lib/gallery/picture-check'),
          import('@/lib/gallery/comfyui-gallery'),
          import('@/lib/gallery/comfyui-gallery-client'),
          import('@/lib/vision/scan-still'),
        ]);
        const now = Date.now();
        const triedNow = new Set<string>(
          [...retryAt.entries()].filter(([, at]) => at > now).map(([id]) => id)
        );
        // Looked at once a go: imports wait while a run renders (the next go looks again).
        const importsPaused = await runGoingNow();
        for (let count = 0; count < PICTURE_CHECK_BATCH && !cancelled; count += 1) {
          const result = await pictureCheck.runPictureCheckOnce(
            {
              entries: () => gallery.loadComfyGallery(),
              refs: entry => pictureCheck.pictureCheckRefs(gallery.galleryEntryViewUrls(entry)),
              classify: urls => postPictureCheck({ urls }),
              // A cloud engine's still: fetched here, its bytes sent.
              classifyFetched: async entry => {
                const url = gallery.galleryEntryPrimaryViewUrl(entry);
                if (!url) return null;
                const file = await scan.resolveStillFileForVisionScan({
                  file: null,
                  urls: [url],
                  fallbackName: 'picture-check.png',
                });
                const payload = await scan.prepareVisionScanImagePayload(file);
                return postPictureCheck({ image: payload.image });
              },
              release: entry => {
                if (!gallery.releaseGalleryPictureHold(entry.id)) return;
                // What its landing held back (tags, kept copies, the webhook), now it may show.
                const released = gallery
                  .loadComfyGallery()
                  .find(galleryEntry => galleryEntry.id === entry.id);
                if (released) client.shareGalleryEntryAfterPictureCheck(released);
              },
              mark: (entry, check) => void gallery.setGalleryAdultCheck(entry.promptId, check),
              importsPaused: () => importsPaused,
              retries: entry => retryCount.get(entry.id) ?? 0,
            },
            triedNow
          );
          if (result.status === 'none') break;
          if (result.status === 'retry') {
            retryAt.set(result.id, Date.now() + 30_000);
            retryCount.set(result.id, (retryCount.get(result.id) ?? 0) + 1);
          } else {
            retryAt.delete(result.id);
            retryCount.delete(result.id);
          }
        }
      } catch {
        // Next update or interval.
      } finally {
        reading = false;
        if (readAgain && !cancelled) {
          readAgain = false;
          window.setTimeout(() => void read(), 500);
        }
      }
    };
    // Is the check switched off on this server (the e2e harness)? Then takes aren't held for it.
    void (async () => {
      try {
        const response = await fetch('/api/adult-classify', { credentials: 'same-origin' });
        if (response.ok) {
          const status = (await response.json()) as { enabled?: boolean };
          const { setPictureCheckOff } = await import('@/lib/gallery/picture-check');
          setPictureCheckOff(status.enabled === false);
        }
      } catch {
        // Held and read as usual.
      }
      void read();
    })();
    const onGalleryUpdate = () => void read();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onGalleryUpdate);
    const readTimer = window.setInterval(() => void read(), PICTURE_CHECK_INTERVAL_MS);

    const timer = window.setInterval(() => void look(), RECHECK_INTERVAL_MS);
    const first = window.setTimeout(() => void look(), 15_000);
    return () => {
      cancelled = true;
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onGalleryUpdate);
      window.clearInterval(readTimer);
      window.clearInterval(timer);
      window.clearTimeout(first);
    };
  }, []);
  return null;
}
