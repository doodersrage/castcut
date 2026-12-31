'use client';

import { isCancelledJob } from '@/lib/comfyui/queue-cancel';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadComfyGallery, type ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import { jobsWaitingPart, toastBulkQueueSummary, toastQueueOutcome } from '@/lib/app/toast';
import { useStudioEmptyCta } from '@/hooks/useEmptyCta';
import { requeueComfyJobFromEntry, requeueComfyJobs } from '@/lib/comfyui/requeue';
import { resolveRequeueImageUrlsFromEntry } from '@/lib/queue/requeue-images';
import { markOnboardingFirstQueue } from '@/lib/app/onboarding-hooks';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import {
  cancelComfyUiJob,
  freeComfyUiMemory,
  interruptComfyUiQueue,
  restartComfyUi,
  stopRunningComfyJob,
} from '@/lib/comfyui/queue-control';
import { claimOrphanComfyJob, claimOrphanComfyJobs } from '@/lib/gallery/comfyui-gallery-client';
import { mergeHostJobLists, type ComfyJobListItem, type HostOrphanJob } from '@/lib/comfyui/jobs';
import { listHealComfyUrls } from '@/lib/comfyui/manager-install-client';
import { summarizePoolQueueDepth } from '@/lib/comfyui/host-ready';
import { cancelComfyGalleryJob, cancelOutcomeText } from '@/lib/comfyui/queue-cancel';
import { refreshSharedHealth } from '@/lib/storage/shared-health-poll';
import { useWorkspaceMode } from '@/hooks/useWorkspaceMode';
import { removeComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import { cancelComfyGalleryPoll } from '@/lib/gallery/comfyui-gallery-poller';
import { queueJobLists } from '@/lib/queue/queue-lists';
import { loadCharacters } from '@/lib/character/os';
import { whenBrowserStorageReady } from '@/lib/storage/browser-storage';
import { estimateQueueEta } from '@/lib/queue/eta';
import { interruptQuestion, readInterruptPool } from '@/lib/comfyui/interrupt-confirm';
import { pickInterruptJob } from '@/components/queue/InterruptPickDialog';
import { comfyUiJobProgressPercent } from '@/lib/comfyui/job-status';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import {
  describeQueueJob,
  groupQueueJobs,
  queueJobLabeller,
  repointQueueJob,
} from '@/lib/queue/job-context';

type ComfyQueueHealth = {
  queueRunning?: number;
  queuePending?: number;
  ok?: boolean;
  url?: string;
};

type PoolHealthEndpoint = {
  url?: string;
  ok?: boolean;
  queueRunning?: number;
  queuePending?: number;
};

export function useQueueToolOrchestration() {
  const workspaceMode = useWorkspaceMode();
  const isSimple = workspaceMode === 'simple';
  const [entries, setEntries] = useState<ComfyGalleryEntry[]>([]);
  const [queueHealth, setQueueHealth] = useState<ComfyQueueHealth | null>(null);
  const [poolEndpoints, setPoolEndpoints] = useState<PoolHealthEndpoint[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [hostJobs, setHostJobs] = useState<HostOrphanJob[]>([]);

  const refreshEntries = useCallback(() => {
    setEntries(loadComfyGallery());
  }, []);

  const refreshHealth = useCallback(async () => {
    let healthUrl: string | undefined;
    try {
      const data = (await refreshSharedHealth({ force: true })) as {
        comfyui?: ComfyQueueHealth;
        comfyuiPool?: { enabled?: boolean; endpoints?: PoolHealthEndpoint[] };
      } | null;
      setQueueHealth(data?.comfyui ?? null);
      setPoolEndpoints(
        data?.comfyuiPool?.enabled && Array.isArray(data.comfyuiPool.endpoints)
          ? data.comfyuiPool.endpoints
          : []
      );
      healthUrl = data?.comfyui?.url?.trim() || undefined;
    } catch {
      setQueueHealth(null);
      setPoolEndpoints([]);
    }
    try {
      const urls = await listHealComfyUrls(healthUrl);
      const targets = urls.length > 0 ? urls : healthUrl ? [healthUrl] : [''];
      const batches = await Promise.all(
        targets.map(async url => {
          const params = new URLSearchParams({ status: 'pending,in_progress', limit: '40' });
          if (url) {
            params.set('comfyUrl', url);
          }
          const response = await fetch(`/api/comfyui/jobs?${params.toString()}`);
          if (!response.ok) {
            return { url, jobs: [] as ComfyJobListItem[] };
          }
          const payload = (await response.json()) as { jobs?: ComfyJobListItem[] };
          return { url, jobs: Array.isArray(payload.jobs) ? payload.jobs : [] };
        })
      );
      setHostJobs(mergeHostJobLists(batches));
    } catch {
      setHostJobs([]);
    }
  }, []);

  useEffect(() => {
    scheduleAfterCommit(() => {
      refreshEntries();
      void refreshHealth();
    });
    const interval = window.setInterval(() => {
      refreshEntries();
      void refreshHealth();
    }, 4000);
    return () => window.clearInterval(interval);
  }, [refreshEntries, refreshHealth]);

  // Jobs given up on (timed out, lost) that ComfyUI may have finished (R8): asked when the Queue
  // opens too — once a session each — not only by the background poller.
  useEffect(() => {
    let cancelled = false;
    void import('@/lib/gallery/stalled-recovery')
      .then(({ recoverStalledGalleryJobs }) => recoverStalledGalleryJobs())
      .then(({ found }) => {
        if (cancelled || found === 0) return;
        setStatus(
          `ComfyUI still had ${found} job${found === 1 ? '' : 's'} Castcut had given up on — picking ${found === 1 ? 'it' : 'them'} up.`
        );
        refreshEntries();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshEntries]);

  // A take the Gallery hides (adult-check.ts) shows its place and progress only — no prompt,
  // no picture — and isn't listed under Recent; buttons act on the take as stored (`sourceEntry`).
  const lists = useMemo(() => queueJobLists(entries), [entries]);
  const { pending, failed, recent } = lists;
  const sourceEntry = useCallback(
    (entry: ComfyGalleryEntry): ComfyGalleryEntry => lists.source(entry) ?? entry,
    [lists]
  );
  const galleryPromptIds = useMemo(
    () => new Set(entries.map(entry => entry.promptId).filter(Boolean)),
    [entries]
  );
  const orphanHostJobs = useMemo(
    () => hostJobs.filter(job => !galleryPromptIds.has(job.id)),
    [galleryPromptIds, hostJobs]
  );
  const orphanHostCount = useMemo(
    () => new Set(orphanHostJobs.map(job => job.comfyUrl).filter(Boolean)).size,
    [orphanHostJobs]
  );

  const freeComfyVram = useCallback(async () => {
    setStatus('Freeing ComfyUI VRAM…');
    const result = await freeComfyUiMemory(queueHealth?.url);
    if (!result.ok) {
      setStatus(result.error ?? 'Free VRAM failed.');
      return;
    }
    setStatus('ComfyUI VRAM freed.');
    void refreshHealth();
  }, [queueHealth?.url, refreshHealth]);

  const restartComfy = useCallback(async () => {
    setStatus('Sending ComfyUI restart…');
    const result = await restartComfyUi(queueHealth?.url);
    if (!result.ok) {
      setStatus(result.error ?? 'Restart failed.');
      return;
    }
    setStatus('Waiting for ComfyUI to come back…');
    const { waitForComfyUiHostAfterRestart } = await import('@/lib/comfyui/host-ready');
    const ready = await waitForComfyUiHostAfterRestart(queueHealth?.url);
    if (ready.ok) {
      setStatus(`ComfyUI ready after ${Math.round(ready.waitedMs / 1000)}s.`);
      void import('@/lib/gallery/comfyui-gallery-poller').then(({ resumePendingGalleryPolls }) => {
        resumePendingGalleryPolls();
      });
    } else {
      setStatus(
        'ComfyUI restart requested; host did not answer in time. Try Heal & ready on Overview.'
      );
    }
    void refreshHealth();
  }, [queueHealth?.url, refreshHealth]);

  const cancelJob = useCallback(
    async (listed: ComfyGalleryEntry) => {
      const entry = sourceEntry(listed);
      setStatus(`Cancelling ${entry.promptId || 'job'}…`);
      const result = await cancelComfyGalleryJob(entry);
      setStatus(cancelOutcomeText(result));
      refreshEntries();
      void refreshHealth();
    },
    [refreshEntries, refreshHealth, sourceEntry]
  );

  // Day / Story settings live in browser storage that hydrates after mount — relabel then.
  const [storageReady, setStorageReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void whenBrowserStorageReady().then(() => {
      if (!cancelled) setStorageReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // What each job is (Day slot / Story beat / tool, on which Cast), for labels and batches.
  const jobLabels = useMemo(() => {
    const labeller = queueJobLabeller();
    const names = new Map(loadCharacters().map(character => [character.id, character.name]));
    return new Map(
      entries.map(entry => [
        entry.id,
        describeQueueJob(entry, labeller, entry.characterId ? names.get(entry.characterId) : null),
      ])
    );
    // Re-read the Play context whenever the gallery entries refresh or storage hydrates.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- storageReady gates the reads
  }, [entries, storageReady]);

  // Stops the job on whichever ComfyUI is rendering it (#369; before, whatever the main ComfyUI
  // ran, whoever queued it): every ComfyUI is read first and the question names what runs (by the
  // app's own label, when it is one of this Gallery's) and where, that its progress is lost, what
  // a going run does next, what carries on, and any machine that couldn't be reached
  // (lib/comfyui/interrupt-confirm.ts). Two or more rendering: you pick, never guessed. The stop
  // goes to that ComfyUI only, for that job only.
  const [interruptAsking, setInterruptAsking] = useState(false);
  const interruptComfyQueue = useCallback(async () => {
    setInterruptAsking(true);
    let target: { url: string; promptId: string } | { url?: string } | null = null;
    try {
      const read = await readInterruptPool(queueHealth?.url);
      const byPrompt = new Map(
        entries.filter(entry => entry.promptId).map(entry => [entry.promptId!, entry])
      );
      const question = interruptQuestion(
        read,
        promptId => {
          const entry = byPrompt.get(promptId);
          if (!entry) return undefined;
          return {
            label: jobLabels.get(entry.id)?.label,
            percent: comfyUiJobProgressPercent(entry),
          };
        },
        {
          several: poolEndpoints.filter(host => host.url?.trim()).length > 1,
          url: queueHealth?.url,
        }
      );
      const { stop, ...text } = question;
      if (stop.kind === 'pick') {
        const choice = await pickInterruptJob(question, stop.choices);
        if (choice) target = { url: choice.url, promptId: choice.promptId };
      } else {
        // Nothing to stop: said, with only Close. Otherwise Keep running has the focus.
        const confirmed = await confirmAction({
          ...text,
          hideConfirm: stop.kind === 'none',
          tone: 'danger',
          testId: 'queue-interrupt-confirm',
        });
        if (confirmed && stop.kind === 'job') target = { url: stop.url, promptId: stop.promptId };
        if (confirmed && stop.kind === 'whatever-runs')
          target = { url: stop.url ?? queueHealth?.url };
      }
    } finally {
      setInterruptAsking(false);
    }
    if (!target) return;
    setStatus('Sending interrupt to ComfyUI…');
    const result =
      'promptId' in target
        ? await stopRunningComfyJob(target.url, target.promptId)
        : await interruptComfyUiQueue(target.url);
    if (!result.ok) {
      setStatus(result.error ?? 'Interrupt failed.');
      return;
    }
    if (result.leftRunning) {
      // Not stopped: this ComfyUI can't stop one job by its id, and you may not stop whatever runs.
      setStatus('Couldn’t stop it safely on this ComfyUI version; it keeps running.');
      return;
    }
    setStatus('ComfyUI interrupt sent.');
    void refreshHealth();
  }, [entries, jobLabels, poolEndpoints, queueHealth?.url, refreshHealth]);

  // Batches are told apart by Cast too: a row without its details is grouped as its take is.
  const pendingGroups = useMemo(
    () =>
      groupQueueJobs(
        pending.map(entry => ({ ...entry, characterId: sourceEntry(entry).characterId })),
        entry => jobLabels.get(entry.id)?.source ?? 'generate'
      ),
    [jobLabels, pending, sourceEntry]
  );
  const eta = useMemo(
    () =>
      estimateQueueEta(
        pending,
        entries,
        poolEndpoints.filter(host => host.ok !== false).length || 1
      ),
    [entries, pending, poolEndpoints]
  );

  /**
   * Run next: resubmit a waiting job at the front of ComfyUI's queue, then drop the original.
   * A Day slot / Story beat waiting on it is re-pointed at the new job.
   */
  const runJobNext = useCallback(
    async (listed: ComfyGalleryEntry) => {
      const entry = sourceEntry(listed);
      const oldId = entry.promptId?.trim();
      if (entry.status !== 'pending' || !oldId) {
        setStatus('Only a waiting job can be moved to the front.');
        return;
      }
      setStatus('Moving the job to the front…');
      const queued = await requeueComfyJobFromEntry(entry);
      if (!queued.ok || !queued.promptId) {
        setStatus(queued.error ?? 'Could not move the job — it is still where it was.');
        return;
      }
      await cancelComfyUiJob({ promptId: oldId, comfyUrl: entry.comfyUrl, deleteHistory: true });
      cancelComfyGalleryPoll(oldId);
      removeComfyGalleryEntry(entry.id);
      // A Day slot / Story beat waiting on it follows it (registered describers).
      repointQueueJob(oldId, queued.promptId);
      setStatus('Moved to the front of the queue.');
      refreshEntries();
      void refreshHealth();
    },
    [refreshEntries, refreshHealth, sourceEntry]
  );

  /** Cancel every job in a batch, one at a time. */
  const cancelBatch = useCallback(
    async (batch: ComfyGalleryEntry[]) => {
      setStatus(`Cancelling ${batch.length} jobs…`);
      let cancelled = 0;
      let leftRunning = 0;
      for (const listed of batch) {
        const result = await cancelComfyGalleryJob(sourceEntry(listed));
        if (result.ok) cancelled += 1;
        if (result.ok && result.leftRunning) leftRunning += 1;
      }
      setStatus(
        `Cancelled ${cancelled} of ${batch.length} jobs.` +
          (leftRunning
            ? ` ${leftRunning} couldn’t be stopped safely on this ComfyUI version; ${
                leftRunning === 1 ? 'it' : 'they'
              } will finish and be discarded.`
            : '')
      );
      refreshEntries();
      void refreshHealth();
    },
    [refreshEntries, refreshHealth, sourceEntry]
  );

  const cancelHostJob = useCallback(
    async (job: HostOrphanJob) => {
      setStatus(`Cancelling ${job.id}…`);
      const result = await cancelComfyUiJob({
        promptId: job.id,
        comfyUrl: job.comfyUrl || queueHealth?.url,
        deleteHistory: true,
      });
      setStatus(cancelOutcomeText(result));
      refreshEntries();
      void refreshHealth();
    },
    [queueHealth?.url, refreshEntries, refreshHealth]
  );

  const claimHostJob = useCallback(
    async (job: HostOrphanJob) => {
      setStatus(`Importing ${job.id}…`);
      const result = await claimOrphanComfyJob({
        promptId: job.id,
        status: job.status,
        comfyUrl: job.comfyUrl || queueHealth?.url,
      });
      setStatus(result.message);
      refreshEntries();
      void refreshHealth();
    },
    [queueHealth?.url, refreshEntries, refreshHealth]
  );

  const claimAllHostJobs = useCallback(async () => {
    if (orphanHostJobs.length === 0) {
      return;
    }
    setStatus(`Importing ${orphanHostJobs.length} host job(s)…`);
    const result = await claimOrphanComfyJobs(
      orphanHostJobs.map(job => ({
        promptId: job.id,
        status: job.status,
        comfyUrl: job.comfyUrl || queueHealth?.url,
      }))
    );
    setStatus(result.message);
    refreshEntries();
    void refreshHealth();
  }, [orphanHostJobs, queueHealth?.url, refreshEntries, refreshHealth]);

  const retryFailed = useCallback(async () => {
    // Not the ones the player cancelled — "Retry all failed" used to queue those again.
    const retryable = failed.filter(entry => !isCancelledJob(entry)).map(sourceEntry);
    if (retryable.length === 0) {
      return;
    }
    setStatus(`Retrying ${retryable.length} failed job(s)…`);
    const results = await requeueComfyJobs(
      retryable.map(entry => {
        const urls = resolveRequeueImageUrlsFromEntry(entry);
        return {
          prompt: entry.prompt,
          negativePrompt: entry.negativePrompt,
          tool: entry.tool,
          model: entry.model,
          queueParams: entry.queueParams,
          sourceImageUrl: urls.sourceImageUrl,
          maskImageUrl: urls.maskImageUrl,
          repeatOf: entry.promptId,
        };
      })
    );
    markOnboardingFirstQueue();
    setStatus(`Retried ${results.queued}/${retryable.length}${jobsWaitingPart(results.waiting)}.`);
    toastBulkQueueSummary({
      label: 'Retry failed finished',
      queued: results.queued,
      waiting: results.waiting,
      failed: results.failed,
    });
    refreshEntries();
  }, [failed, refreshEntries, sourceEntry]);

  const retryEntry = useCallback(
    (listed: ComfyGalleryEntry) => {
      void requeueComfyJobFromEntry(sourceEntry(listed)).then(result => {
        if (result.ok) {
          markOnboardingFirstQueue();
          toastQueueOutcome({
            ok: true,
            text: result.promptId ? `Retry queued · ${result.promptId}` : 'Retry queued',
          });
        } else {
          toastQueueOutcome({
            ok: false,
            text: result.error ?? 'Retry failed.',
          });
        }
        refreshEntries();
      });
    },
    [refreshEntries, sourceEntry]
  );

  const generateCta = useStudioEmptyCta();
  const poolQueue = useMemo(
    () =>
      summarizePoolQueueDepth(poolEndpoints, {
        url: queueHealth?.url,
        ok: queueHealth?.ok,
        queueRunning: queueHealth?.queueRunning,
        queuePending: queueHealth?.queuePending,
      }),
    [poolEndpoints, queueHealth]
  );

  return {
    isSimple,
    entries,
    queueHealth,
    status,
    setStatus,
    pending,
    failed,
    recent,
    orphanHostJobs,
    orphanHostCount,
    generateCta,
    poolQueue,
    refreshEntries,
    refreshHealth,
    interruptComfyQueue,
    interruptAsking,
    freeComfyVram,
    restartComfy,
    cancelJob,
    cancelBatch,
    runJobNext,
    jobLabels,
    pendingGroups,
    eta,
    cancelHostJob,
    claimHostJob,
    claimAllHostJobs,
    retryFailed,
    retryEntry,
    sourceEntry,
  };
}
