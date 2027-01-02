'use client';

import { isCancelledJob } from '@/lib/comfyui/queue-cancel';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { StepButton } from '@/components/ui/clickables';
import { StatCard, ToolActionRow } from '@/components/ui/ToolPageShell';
import HeldBestJobsControls from '@/components/queue/HeldBestJobsControls';
import { useHeldBestJobsActions } from '@/hooks/useHeldBestJobsActions';
import { getLastHeldBestFlushError } from '@/lib/queue/flush-held-best';
import {
  loadComfyGallery,
  COMFYUI_GALLERY_UPDATED_EVENT,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { scheduleComfyGalleryPoll } from '@/lib/gallery/comfyui-gallery-poller';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { useHeldMaxJobs } from '@/hooks/useHeldMaxJobs';
import { loadSettingsCache } from '@/lib/settings/cache';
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
  const [statusError, setStatusError] = useState(false);
  const [galleryRevision, setGalleryRevision] = useState(0);
  const heldJobs = useHeldMaxJobs();
  const reportStatus = useCallback((message: string | null, isError = false) => {
    setStatus(message);
    setStatusError(isError);
  }, []);
  // Stable SSR/client first paint — hydrate hold flag + gallery after mount.
  const { holdMaxUntilIdle, setHoldMaxUntilIdle, flushing, toggleHoldMax, flushHeldJobs } =
    useHeldBestJobsActions({
      onStatus: reportStatus,
      onFlushed: () => setGalleryRevision(value => value + 1),
    });
  const [localJobs, setLocalJobs] = useState<ComfyGalleryEntry[]>([]);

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
  }, [refreshHealth, applyHealthData, setHoldMaxUntilIdle]);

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

      <HeldBestJobsControls
        heldJobs={heldJobs}
        holdMaxUntilIdle={holdMaxUntilIdle}
        flushing={flushing}
        onToggleHold={toggleHoldMax}
        onFlush={jobs => void flushHeldJobs(jobs)}
        onStatus={reportStatus}
        lastError={getLastHeldBestFlushError()}
      />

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

      {status ? (
        <p className={`mt-3 text-xs ${statusError ? 'ui-status-danger' : 'ui-status-success'}`}>
          {status}
        </p>
      ) : null}
    </section>
  );
}
