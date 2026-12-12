'use client';

import { useEffect } from 'react';

/** Wait after the app opens before the pass (the Gallery's sync and first paint go first). */
const START_AFTER_MS = 8_000;
/** How often the watched runs are asked for their re-check results. */
const WATCH_EVERY_MS = 60_000;
/** One tab at a time runs the pass (a lock in this browser; a crashed tab's lapses). */
const LOCK_KEY = 'castcut-clip-backfill-lock';
const LOCK_MS = 120_000;

function takeLock(): boolean {
  try {
    const held = Number(window.localStorage.getItem(LOCK_KEY) ?? 0);
    if (held && Date.now() - held < LOCK_MS) return false;
    window.localStorage.setItem(LOCK_KEY, String(Date.now()));
    return true;
  } catch {
    return true;
  }
}

function dropLock() {
  try {
    window.localStorage.removeItem(LOCK_KEY);
  } catch {
    // no storage
  }
}

async function postBackfill(body: unknown): Promise<unknown> {
  const response = await fetch('/api/scene-runs/clip-backfill', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  });
  return response.ok ? response.json() : null;
}

/**
 * The server-clip back-fill (day/clip-backfill.ts), run once on the app's next open: the clips
 * older server runs made, filed in the Gallery with one notice; then, while their runs check them
 * again on the server, the results put on their entries. Nothing shows when there is nothing to
 * file.
 */
export default function ServerClipBackfillWatcher() {
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    let locked = false;
    // Leaving the page mid-pass: the lock goes with it (the next open carries on from the record).
    const release = () => {
      if (locked) dropLock();
      locked = false;
    };
    window.addEventListener('pagehide', release);
    const start = window.setTimeout(() => {
      void (async () => {
        if (stopped || !takeLock()) return;
        locked = true;
        try {
          const [
            client,
            gallery,
            galleryClient,
            poller,
            patches,
            tray,
            { loadSettingsCache },
            { normalizeClipBackfillRecord },
          ] = await Promise.all([
            import('@/lib/day/clip-backfill-client'),
            import('@/lib/gallery/comfyui-gallery'),
            import('@/lib/gallery/comfyui-gallery-client'),
            import('@/lib/gallery/comfyui-gallery-poller'),
            import('@/lib/day/run-patches-client'),
            import('@/lib/app/system-tray-messages'),
            import('@/lib/settings/cache'),
            import('@/lib/day/clip-backfill'),
          ]);
          // The whole Gallery here (a clip filed already is found). One only on the server is
          // known by its job id there; a still only there makes its clip wait for it.
          await gallery.loadComfyGalleryAsync();
          if (stopped) return;
          const saveRecord = async (patch: unknown) => {
            const body = (await postBackfill({ action: 'record', patch }).catch(() => null)) as {
              record?: unknown;
            } | null;
            return body?.record ? normalizeClipBackfillRecord(body.record) : null;
          };
          const outcome = await client.runClipBackfill({
            fetchCandidates: async () => {
              const response = await fetch('/api/scene-runs/clip-backfill', {
                credentials: 'same-origin',
              });
              return response.ok ? response.json() : null;
            },
            saveRecord,
            queueRechecks: async jobIds =>
              (await postBackfill({ action: 'recheck', jobIds }).catch(() => null)) as {
                record: unknown;
              } | null,
            gallery: () => gallery.loadComfyGallery(),
            io: {
              find: promptId =>
                gallery.loadComfyGallery().find(entry => entry.promptId === promptId),
              register: job => void galleryClient.registerComfyGalleryJob(job),
              update: (promptId, patch) =>
                void gallery.updateComfyGalleryByPromptId(promptId, patch),
              record: (promptId, checks) => void gallery.recordGalleryPlayChecks(promptId, checks),
              poll: (promptId, comfyUrl) =>
                void poller.scheduleComfyGalleryPoll(promptId, { comfyUrl }),
              adult: (promptId, check) => void gallery.setGalleryAdultCheck(promptId, check),
            },
            savedScenes: () =>
              (loadSettingsCache().tools as { scene?: { scenes?: unknown } } | undefined)?.scene
                ?.scenes,
            notify: text =>
              void tray.pushSystemTrayMessage({
                text,
                tone: 'success',
                href: '/gallery',
                actionLabel: 'Open the Gallery',
                ttlMs: 0,
              }),
          });
          let record = outcome.record;
          const watch = async () => {
            if (stopped || !record?.watch || !Object.keys(record.watch).length) return;
            record = await client.applyClipBackfillChecks(record, {
              fetchPatches: (runId, after) => patches.fetchServerRunPatches(runId, after),
              applyTakes: (takes, castId) =>
                patches.applyServerRunTakes(takes, undefined, { characterId: castId }),
              saveRecord,
            });
            if (!stopped && record?.watch && Object.keys(record.watch).length) {
              timer = window.setTimeout(() => void watch(), WATCH_EVERY_MS);
            }
          };
          await watch();
        } finally {
          release();
        }
      })();
    }, START_AFTER_MS);
    return () => {
      stopped = true;
      release();
      window.removeEventListener('pagehide', release);
      window.clearTimeout(start);
      if (timer) window.clearTimeout(timer);
    };
  }, []);
  return null;
}
