'use client';

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  COMFYUI_GALLERY_UPDATED_EVENT,
  loadComfyGallery,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { comfyUiJobProgressPercent } from '@/lib/comfyui/job-status';
import { activeTrayGalleryJobs } from '@/lib/app/system-tray-jobs';
import type { ListedGalleryJob } from '@/lib/gallery/adult-check';
import {
  HELD_MAX_UPDATED_EVENT,
  listHeldMaxJobs,
  type HeldMaxJob,
} from '@/lib/queue/held-max-queue';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { summarizePoolQueueDepth } from '@/lib/comfyui/host-ready';
import { COMFY_ASSET_JOBS_UPDATED_EVENT } from '@/lib/comfyui/comfy-asset-events';
import {
  getSystemTrayMessagesServerSnapshot,
  getSystemTrayMessagesSnapshot,
  subscribeSystemTrayMessages,
  type SystemTrayMessage,
} from '@/lib/app/system-tray-messages';
import {
  CLIP_JOBS_UPDATED_EVENT,
  loadTrackedClipJobs,
  resumeClipJobs,
  type TrackedClipJob,
} from '@/lib/clip/clip-jobs-tracker';
import {
  refreshSharedHealth,
  subscribeSharedHealth,
  type RawHealthResponse,
} from '@/lib/storage/shared-health-poll';
import { serverJobsNotCountedHere, type ServerJobsSnapshot } from '@/lib/app/server-jobs-poll';
import { useServerJobsCounts } from '@/hooks/useServerJobsCounts';

export type SystemTrayAssetJob = {
  id: string;
  label: string;
  status: 'queued' | 'downloading' | 'verifying' | 'complete' | 'error';
  progress: number;
};

export type SystemTrayQueueHealth = {
  queuePending: number;
  queueRunning: number;
  ok: boolean;
};

export type SystemTrayPrimary =
  | { kind: 'gallery'; entry: ListedGalleryJob; percent: number | null }
  | { kind: 'asset'; job: SystemTrayAssetJob }
  | { kind: 'held'; count: number; label: string }
  | { kind: 'clip'; job: TrackedClipJob }
  | { kind: 'queue'; pending: number; running: number }
  /** Only the server's own jobs (a writer, a Scene run, a render…), however this page started. */
  | { kind: 'server'; live: number; active: number; waiting: number };

export type SystemTrayState = {
  activeGalleryJobs: ListedGalleryJob[];
  heldJobs: HeldMaxJob[];
  assetJobs: SystemTrayAssetJob[];
  /** Clip finishing jobs this browser started: running, or failed (with Retry). */
  clipJobs: TrackedClipJob[];
  queueHealth: SystemTrayQueueHealth | null;
  primary: SystemTrayPrimary | null;
  totalActiveCount: number;
  /** The server's long jobs (GET /api/jobs), as last asked: unknown, or counts. */
  serverJobs: ServerJobsSnapshot;
  /** Of those, the live ones this page doesn't count already (in totalActiveCount). */
  serverActiveCount: number;
  hasActivity: boolean;
  trayMessages: readonly SystemTrayMessage[];
  refresh: () => void;
};

const ACTIVE_ASSET_STATUSES = new Set(['queued', 'downloading', 'verifying']);

function resolvePrimary(
  activeGalleryJobs: ListedGalleryJob[],
  assetJobs: SystemTrayAssetJob[],
  heldJobs: HeldMaxJob[],
  queueHealth: SystemTrayQueueHealth | null,
  clipJobs: TrackedClipJob[] = []
): SystemTrayPrimary | null {
  const running = activeGalleryJobs.find(entry => entry.status === 'running');
  if (running) {
    return { kind: 'gallery', entry: running, percent: comfyUiJobProgressPercent(running) };
  }

  const clip = clipJobs.find(job => job.state === 'running');
  if (clip) {
    return { kind: 'clip', job: clip };
  }

  const downloading = assetJobs.find(
    job => job.status === 'downloading' || job.status === 'verifying'
  );
  if (downloading) {
    return { kind: 'asset', job: downloading };
  }

  const queuedAsset = assetJobs.find(job => job.status === 'queued');
  if (queuedAsset) {
    return { kind: 'asset', job: queuedAsset };
  }

  const pending = activeGalleryJobs.find(entry => entry.status === 'pending');
  if (pending) {
    return { kind: 'gallery', entry: pending, percent: null };
  }

  if (heldJobs.length > 0) {
    return {
      kind: 'held',
      count: heldJobs.length,
      label: heldJobs[0]?.label ?? 'Held Best job',
    };
  }

  if (queueHealth && (queueHealth.queueRunning > 0 || queueHealth.queuePending > 0)) {
    return {
      kind: 'queue',
      pending: queueHealth.queuePending,
      running: queueHealth.queueRunning,
    };
  }

  // A failed clip job stays up (with Retry) until it is dismissed.
  if (clipJobs[0]) {
    return { kind: 'clip', job: clipJobs[0] };
  }

  return null;
}

export function useSystemTrayState(options?: {
  pollAssets?: boolean;
  /** The jobs panel is open: the server's jobs are asked for more often (every 4 s). */
  serverJobsOpen?: boolean;
}): SystemTrayState {
  const pollAssets = options?.pollAssets ?? true;
  const serverJobs = useServerJobsCounts({ open: options?.serverJobsOpen === true });
  const [galleryEntries, setGalleryEntries] = useState<ComfyGalleryEntry[]>([]);
  const [heldJobs, setHeldJobs] = useState<HeldMaxJob[]>([]);
  const [assetJobs, setAssetJobs] = useState<SystemTrayAssetJob[]>([]);
  const [clipJobs, setClipJobs] = useState<TrackedClipJob[]>([]);
  const [queueHealth, setQueueHealth] = useState<SystemTrayQueueHealth | null>(null);
  const trayMessages = useSyncExternalStore(
    subscribeSystemTrayMessages,
    getSystemTrayMessagesSnapshot,
    getSystemTrayMessagesServerSnapshot
  );

  const refreshGallery = useCallback(() => {
    setGalleryEntries(loadComfyGallery());
  }, []);

  const refreshHeld = useCallback(() => {
    setHeldJobs(listHeldMaxJobs());
  }, []);

  const deriveQueueHealth = useCallback((data: RawHealthResponse): SystemTrayQueueHealth | null => {
    const typed = data as {
      comfyui?: { queuePending?: number; queueRunning?: number; ok?: boolean };
      comfyuiPool?: {
        enabled?: boolean;
        endpoints?: Array<{
          url?: string;
          ok?: boolean;
          queuePending?: number;
          queueRunning?: number;
        }>;
      };
    } | null;
    const comfy = typed?.comfyui;
    if (!comfy) {
      return null;
    }
    const pool =
      typed?.comfyuiPool?.enabled && typed.comfyuiPool.endpoints?.length
        ? summarizePoolQueueDepth(typed.comfyuiPool.endpoints)
        : null;
    return {
      queuePending: pool?.totalPending ?? comfy.queuePending ?? 0,
      queueRunning: pool?.totalRunning ?? comfy.queueRunning ?? 0,
      ok: pool ? pool.anyOk : (comfy.ok ?? false),
    };
  }, []);

  // Shared with ConnectionHealthChip/QueueTool/QueueOrchestrationPanel/MobileQueueTool — see
  // shared-health-poll.ts. `refreshHealth` force-refreshes (for the manual `refresh()` bundle
  // below); the passive 20s tick is a subscription set up in the effect further down instead of
  // this hook owning its own interval.
  const refreshHealth = useCallback(async () => {
    const data = await refreshSharedHealth({ force: true });
    setQueueHealth(deriveQueueHealth(data));
  }, [deriveQueueHealth]);

  const refreshAssets = useCallback(async () => {
    if (!pollAssets) {
      return;
    }
    try {
      const response = await fetch('/api/comfyui/assets');
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as {
        jobs?: Array<{
          id: string;
          label: string;
          status: SystemTrayAssetJob['status'];
          progress: number;
        }>;
      };
      const jobs = (data.jobs ?? [])
        .filter(job => ACTIVE_ASSET_STATUSES.has(job.status))
        .map(job => ({
          id: job.id,
          label: job.label,
          status: job.status,
          progress: job.progress,
        }));
      setAssetJobs(jobs);
    } catch {
      // ignore — asset downloads are optional tray content
    }
  }, [pollAssets]);

  const downloading = assetJobs.length > 0;

  const refresh = useCallback(() => {
    refreshGallery();
    refreshHeld();
    void refreshHealth();
    void refreshAssets();
  }, [refreshAssets, refreshGallery, refreshHeld, refreshHealth]);

  // Event-driven: every gallery write fires COMFYUI_GALLERY_UPDATED_EVENT (live progress lands
  // there from the ComfyUI stream every ~250ms), and every in-app download start fires the asset
  // event. The 4s gallery re-read and the always-on 8s asset poll ran on every page while idle.
  useEffect(() => {
    scheduleAfterCommit(refresh);

    const onGallery = () => refreshGallery();
    const onHeld = () => refreshHeld();
    const onAssets = () => void refreshAssets();
    // Downloads started outside this tab show up when you come back to it.
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshAssets();
      }
    };

    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onGallery);
    window.addEventListener(HELD_MAX_UPDATED_EVENT, onHeld);
    window.addEventListener(COMFY_ASSET_JOBS_UPDATED_EVENT, onAssets);
    window.addEventListener('storage', onHeld);
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onGallery);
      window.removeEventListener(HELD_MAX_UPDATED_EVENT, onHeld);
      window.removeEventListener(COMFY_ASSET_JOBS_UPDATED_EVENT, onAssets);
      window.removeEventListener('storage', onHeld);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh, refreshAssets, refreshGallery, refreshHeld]);

  // Clip jobs: carry on watching the ones a reload left running; the list follows the tracker.
  useEffect(() => {
    const sync = () =>
      setClipJobs(
        loadTrackedClipJobs().filter(job => job.state === 'running' || job.state === 'failed')
      );
    sync();
    resumeClipJobs();
    window.addEventListener(CLIP_JOBS_UPDATED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CLIP_JOBS_UPDATED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  // Download progress has no push channel — poll only while one is running.
  useEffect(() => {
    if (!downloading) {
      return;
    }
    const interval = window.setInterval(() => {
      void refreshAssets();
    }, 2000);
    return () => window.clearInterval(interval);
  }, [downloading, refreshAssets]);

  // Passive 20s health tick, shared with the other pollers (see shared-health-poll.ts) — this
  // used to be its own window.setInterval inside the effect above.
  useEffect(() => {
    return subscribeSharedHealth(data => {
      scheduleAfterCommit(() => setQueueHealth(deriveQueueHealth(data)));
    }, 20000);
  }, [deriveQueueHealth]);

  const activeGalleryJobs = useMemo(() => activeTrayGalleryJobs(galleryEntries), [galleryEntries]);

  const runningClipJobs = clipJobs.filter(job => job.state === 'running').length;
  const serverActiveCount = serverJobsNotCountedHere(serverJobs, { runningClipJobs });

  const primary = useMemo(
    () =>
      resolvePrimary(activeGalleryJobs, assetJobs, heldJobs, queueHealth, clipJobs) ??
      (serverActiveCount > 0 && serverJobs.state === 'known'
        ? {
            kind: 'server' as const,
            live: serverActiveCount,
            active: Math.min(serverActiveCount, serverJobs.counts.active),
            waiting: Math.min(serverActiveCount, serverJobs.counts.waiting),
          }
        : null),
    [activeGalleryJobs, assetJobs, heldJobs, queueHealth, clipJobs, serverActiveCount, serverJobs]
  );

  const totalActiveCount =
    activeGalleryJobs.length +
    heldJobs.length +
    assetJobs.length +
    runningClipJobs +
    serverActiveCount;

  const hasActivity =
    totalActiveCount > 0 ||
    clipJobs.length > 0 ||
    (queueHealth != null && (queueHealth.queuePending > 0 || queueHealth.queueRunning > 0));

  return {
    activeGalleryJobs,
    heldJobs,
    assetJobs,
    clipJobs,
    queueHealth,
    primary,
    totalActiveCount,
    serverJobs,
    serverActiveCount,
    hasActivity,
    trayMessages,
    refresh,
  };
}
