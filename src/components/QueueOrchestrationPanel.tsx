'use client';

import { ADULT_GENERATOR_TOOL } from '@/lib/adult/adult-check-needed';
import { queueRatingOf } from '@/lib/adult/queue-rating';
import { isCancelledJob } from '@/lib/comfyui/queue-cancel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { DangerAction, StepButton } from '@/components/ui/clickables';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { countOf } from '@/lib/app/loss-question';
import { pushAppToast } from '@/lib/app/toast';
import { ChipButton } from '@/components/ui/Field';
import { StatCard, ToolActionRow } from '@/components/ui/ToolPageShell';
import {
  loadComfyGallery,
  COMFYUI_GALLERY_UPDATED_EVENT,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { scheduleComfyGalleryPoll } from '@/lib/gallery/comfyui-gallery-poller';
import { postComfyUiPrompt } from '@/lib/comfyui/queue-request';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  clearHeldMaxJobs,
  heldJobRegistration,
  heldMaxFlushStatus,
  isComfyQueueIdle,
  notifyHeldMaxDropped,
  removeHeldMaxJob,
  HELD_MAX_JOBS_LIMIT,
  restoreClearedHeldMaxJobs,
  type HeldMaxJob,
} from '@/lib/queue/held-max-queue';
import { useHeldMaxJobs } from '@/hooks/useHeldMaxJobs';
import {
  requeueMoireCleanFromGalleryEntry,
  requeueRefineFromGalleryEntry,
  requeueUpscaleFromGalleryEntry,
} from '@/lib/comfyui/requeue';
import { loadSettingsCache, saveSharedSettings } from '@/lib/settings/cache';
import { formatPoolQueueStrip, summarizePoolQueueDepth } from '@/lib/comfyui/host-ready';
import {
  refreshSharedHealth,
  subscribeSharedHealth,
  type RawHealthResponse,
} from '@/lib/storage/shared-health-poll';
import { appHasRoute } from '@/lib/app/profile';

type ComfyHealth = {
  ok: boolean;
  url?: string;
  queuePending?: number;
  queueRunning?: number;
  vram?: { free?: number; total?: number };
  error?: string;
};

type PoolHealthEndpoint = {
  url?: string;
  ok?: boolean;
  queueRunning?: number;
  queuePending?: number;
};

export default function QueueOrchestrationPanel(props: { compact?: boolean }) {
  const [health, setHealth] = useState<ComfyHealth | null>(null);
  const [poolEndpoints, setPoolEndpoints] = useState<PoolHealthEndpoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [galleryRevision, setGalleryRevision] = useState(0);
  const heldJobs = useHeldMaxJobs();
  // Stable SSR/client first paint — hydrate hold flag + gallery after mount.
  const [holdMaxUntilIdle, setHoldMaxUntilIdle] = useState(false);
  const [localJobs, setLocalJobs] = useState<ComfyGalleryEntry[]>([]);
  const [flushing, setFlushing] = useState(false);
  const flushingRef = useRef(false);

  const applyHealthData = useCallback((data: RawHealthResponse) => {
    const typed = data as {
      comfyui?: ComfyHealth;
      comfyuiPool?: { enabled?: boolean; endpoints?: PoolHealthEndpoint[] };
    } | null;
    setHealth(typed?.comfyui ?? null);
    setPoolEndpoints(
      typed?.comfyuiPool?.enabled && Array.isArray(typed.comfyuiPool.endpoints)
        ? typed.comfyuiPool.endpoints
        : []
    );
  }, []);

  // Shared with ConnectionHealthChip/SystemTray/QueueTool/MobileQueueTool — see
  // shared-health-poll.ts. This force-refreshes for the manual "Refresh" button and on mount;
  // the passive 30s tick is a subscription in the effect below instead of its own interval.
  const refreshHealth = useCallback(async () => {
    setLoading(true);
    try {
      const data = await refreshSharedHealth({ force: true });
      applyHealthData(data);
    } finally {
      setLoading(false);
    }
  }, [applyHealthData]);

  useEffect(() => {
    scheduleAfterCommit(() => {
      setHoldMaxUntilIdle(loadSettingsCache().shared.holdMaxUntilIdle === true);
      setLocalJobs(loadComfyGallery());
      void refreshHealth();
    });
    const onGalleryUpdate = () => setGalleryRevision(value => value + 1);
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onGalleryUpdate);
    const unsubscribeHealth = subscribeSharedHealth(data => {
      scheduleAfterCommit(() => applyHealthData(data));
    }, 30_000);
    return () => {
      window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, onGalleryUpdate);
      unsubscribeHealth();
    };
  }, [refreshHealth, applyHealthData]);

  useEffect(() => {
    if (galleryRevision === 0) {
      return;
    }
    scheduleAfterCommit(() => {
      setLocalJobs(loadComfyGallery());
    });
  }, [galleryRevision]);

  const pendingLocal = useMemo(
    () => localJobs.filter(entry => entry.status === 'pending' || entry.status === 'running'),
    [localJobs]
  );
  const runningLocal = useMemo(
    () => localJobs.filter(entry => entry.status === 'running'),
    [localJobs]
  );

  const flushHeldJobs = useCallback(async (jobs: HeldMaxJob[]) => {
    if (jobs.length === 0 || flushingRef.current) {
      return;
    }
    flushingRef.current = true;
    setFlushing(true);
    setStatus(`Flushing ${jobs.length} held Best job(s)…`);
    const gallery = loadComfyGallery();
    let flushed = 0;
    let dropped = 0;
    try {
      for (const job of jobs) {
        if (job.kind === 'generate') {
          const { guardQueueQualityForVram } = await import('@/lib/queue/vram-queue-guard');
          const vramGuard = await guardQueueQualityForVram({
            profile: job.qualityProfile,
            runtime: job.comfy,
          });
          const rating = queueRatingOf({
            rating: job.rating,
            tool: job.adultGenerator === true ? ADULT_GENERATOR_TOOL : job.tool,
          });
          const queued = await postComfyUiPrompt({
            prompt: job.prompt,
            negativePrompt: job.negativePrompt,
            model: job.model,
            params: job.params,
            ...(rating ? { rating } : {}),
            ...(job.repeatOf ? { repeatOf: job.repeatOf } : {}),
            ...(vramGuard.runtime
              ? { comfy: vramGuard.runtime }
              : job.comfy
                ? { comfy: job.comfy }
                : {}),
          });
          if (!queued.ok || !queued.promptId) {
            queued.releaseLiveSocket();
            setStatus(queued.error ?? 'Held generate flush failed.');
            continue;
          }
          const { registerComfyGalleryJob } = await import('@/lib/gallery/comfyui-gallery-client');
          registerComfyGalleryJob({
            promptId: queued.promptId,
            ...heldJobRegistration(job, id => gallery.some(item => item.id === id)),
            negativePrompt: job.negativePrompt,
            model: job.model,
            comfyUrl: queued.comfyUrl ?? 'http://127.0.0.1:8188',
            clientId: queued.clientId,
            queueParams: job.params,
            queueQualityProfile: job.qualityProfile,
          });
          void scheduleComfyGalleryPoll(queued.promptId, {
            comfyUrl: queued.comfyUrl ?? 'http://127.0.0.1:8188',
            clientId: queued.clientId,
          });
          queued.releaseLiveSocket();
          removeHeldMaxJob(job.id);
          flushed += 1;
          continue;
        }

        const entry = gallery.find(item => item.id === job.entryId);
        if (!entry) {
          removeHeldMaxJob(job.id);
          dropped += 1;
          continue;
        }
        const result =
          job.kind === 'moire'
            ? await requeueMoireCleanFromGalleryEntry(entry, {
                qualityProfile: job.qualityProfile,
                force: true,
                onStatus: setStatus,
              })
            : job.kind === 'refine'
              ? await requeueRefineFromGalleryEntry(entry, {
                  qualityProfile: job.qualityProfile,
                  force: true,
                  onStatus: setStatus,
                })
              : await requeueUpscaleFromGalleryEntry(entry, {
                  qualityProfile: job.qualityProfile,
                  force: true,
                  onStatus: setStatus,
                });
        if (result.ok && !result.held) {
          removeHeldMaxJob(job.id);
          flushed += 1;
        }
      }
      if (dropped > 0) notifyHeldMaxDropped(dropped);
      setStatus(heldMaxFlushStatus(flushed, dropped));
    } finally {
      flushingRef.current = false;
      setFlushing(false);
      setGalleryRevision(value => value + 1);
    }
  }, []);

  useEffect(() => {
    if (!health?.ok || !isComfyQueueIdle(health) || heldJobs.length === 0) {
      return;
    }
    void flushHeldJobs(heldJobs);
  }, [health, heldJobs, flushHeldJobs]);

  async function refreshPendingJobs() {
    setStatus(null);
    await Promise.all(
      pendingLocal.map(entry =>
        scheduleComfyGalleryPoll(entry.promptId, { comfyUrl: entry.comfyUrl })
      )
    );
    setStatus(`Refreshed ${pendingLocal.length} tracked job(s).`);
    setGalleryRevision(value => value + 1);
  }

  function toggleHoldMax(next: boolean) {
    setHoldMaxUntilIdle(next);
    const shared = loadSettingsCache().shared;
    saveSharedSettings({ ...shared, holdMaxUntilIdle: next });
  }

  const vramLabel =
    health?.vram?.total != null
      ? `${Math.round((health.vram.free ?? 0) / 1e9)} / ${Math.round(health.vram.total / 1e9)} GB free`
      : null;
  const poolQueue = useMemo(
    () =>
      summarizePoolQueueDepth(poolEndpoints, {
        url: health?.url,
        ok: health?.ok,
        queueRunning: health?.queueRunning,
        queuePending: health?.queuePending,
      }),
    [poolEndpoints, health]
  );

  return (
    <section className={`ui-meta-panel ${props.compact ? 'p-4' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="type-heading">Queue orchestration</h3>
          <p className="type-caption">
            ComfyUI server queue plus locally tracked jobs from this app.
          </p>
        </div>
        <Button variant="ghost" size="sm" loading={loading} onClick={() => void refreshHealth()}>
          Refresh
        </Button>
      </div>

      <div
        className={`mt-4 grid gap-3 ${props.compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-4'}`}
      >
        <StatCard
          label="ComfyUI server"
          value={health?.ok || poolQueue.anyOk ? 'Online' : 'Offline'}
          detail={
            health?.ok || poolQueue.anyOk
              ? [formatPoolQueueStrip(poolQueue), vramLabel].filter(Boolean).join(' · ') ||
                health?.url
              : (health?.error ?? 'Unreachable')
          }
          valueClassName={health?.ok === false && !poolQueue.anyOk ? 'ui-status-danger' : ''}
        />
        <StatCard
          label="Local tracked"
          value={String(pendingLocal.length)}
          detail={`${runningLocal.length} running · ${pendingLocal.length - runningLocal.length} pending`}
        />
        <StatCard
          label="Held Best jobs"
          value={String(heldJobs.length)}
          detail={holdMaxUntilIdle ? 'Hold Best until idle is on' : 'Hold Best until idle is off'}
        />
        <StatCard
          label="Failed locally"
          value={String(
            localJobs.filter(entry => entry.status === 'error' && !isCancelledJob(entry)).length
          )}
          detail={
            localJobs.filter(entry => entry.status === 'error' && !isCancelledJob(entry)).length
              ? 'Check Gallery for details'
              : undefined
          }
        />
      </div>

      <div className="mt-4 space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <ChipButton active={holdMaxUntilIdle} onClick={() => toggleHoldMax(!holdMaxUntilIdle)}>
            Hold Best until idle
          </ChipButton>
          <StepButton
            size="sm"
            loading={flushing}
            disabledReason={heldJobs.length === 0 ? 'No held Best jobs.' : null}
            onClick={() => void flushHeldJobs(heldJobs)}
          >
            Flush held Best
          </StepButton>
          <DangerAction
            // Acts with Undo via loseWithUndo.
            confirm={null}
            disabledReason={heldJobs.length === 0 ? 'No held Best jobs' : null}
            onClick={() => {
              const snapshot = structuredClone(heldJobs);
              if (snapshot.length === 0) return;
              const label = countOf(snapshot.length, 'held Best job');
              void loseWithUndo({
                act: () => {
                  clearHeldMaxJobs();
                  setStatus('Cleared held Best jobs.');
                },
                undo: () => {
                  if (restoreClearedHeldMaxJobs(snapshot) === 'full') {
                    const text = `Couldn’t put the ${label} back: the held list would go over ${HELD_MAX_JOBS_LIMIT} jobs.`;
                    setStatus(text);
                    pushAppToast({ text, tone: 'danger' });
                    return;
                  }
                  setStatus(`Restored ${label}.`);
                },
                text: `Cleared ${label}`,
                ask: {
                  what: 'Clear',
                  lost: [label],
                  confirmLabel: 'Clear held',
                  testId: 'queue-clear-held-question',
                },
              });
            }}
          >
            Clear held
          </DangerAction>
        </div>
        {heldJobs.length > 0 ? (
          <p className="type-caption text-[var(--text-muted)]">
            Waiting:{' '}
            {heldJobs
              .slice(0, 4)
              .map(job => `${job.kind} · ${job.label}`)
              .join(' · ')}
            {heldJobs.length > 4 ? ` · +${heldJobs.length - 4} more` : ''}
          </p>
        ) : (
          <p className="type-caption text-[var(--text-muted)]">
            When on, Best-quality Generate / re-queue / gallery Upscale / Moiré / Refine wait until
            the ComfyUI queue is empty, then flush automatically (VRAM is re-checked on flush).
          </p>
        )}
      </div>

      <ToolActionRow className="mt-4">
        <StepButton
          size="sm"
          disabledReason={pendingLocal.length === 0 ? 'No pending jobs to poll.' : null}
          onClick={() => void refreshPendingJobs()}
        >
          Poll pending jobs
        </StepButton>
        <ButtonLink href="/gallery" size="sm">
          Open gallery
        </ButtonLink>
        {appHasRoute('/studio') ? (
          <ButtonLink href="/studio?tab=experiments" size="sm">
            Experiments
          </ButtonLink>
        ) : null}
      </ToolActionRow>

      {status ? <p className="mt-3 text-xs ui-status-success">{status}</p> : null}
    </section>
  );
}
