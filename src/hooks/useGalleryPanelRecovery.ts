'use client';

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { GALLERY_CAP_KEEPER_MIN_RATING } from '@/lib/gallery/cap';
import {
  downloadGalleryImagesSequential,
  downloadGallerySidecarBundle,
} from '@/lib/gallery/comfyui-gallery-export';
import { toastBulkQueueSummary } from '@/lib/app/toast';
import { loadOwnerGalleryView, type ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import type { ZipSavedQuestion } from '@/lib/gallery/archive-purge';
import { loadCharacters } from '@/lib/character/os';
import { partitionGalleryForArchivePurge } from '@/lib/gallery/protected-ids';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { confirmLoss } from '@/components/ui/confirm-loss';
import { galleryFinishPurgeQuestion, withGalleryTrashCapNote } from '@/lib/gallery/gallery-loss';
import { loadTrash } from '@/lib/gallery/trash';
import { hasLocalStoredWorkflow } from '@/lib/gallery/comfyui-gallery';

export type UseGalleryPanelRecoveryOptions = {
  entries: ComfyGalleryEntry[];
  setRequeueStatus: Dispatch<SetStateAction<string | null>>;
  removeEntries: (ids: string[]) => void;
};

export type UseGalleryPanelRecoveryResult = {
  retryFailedEntries: (targets: ComfyGalleryEntry[], mode?: 'same' | 'new' | 'exact') => void;
  exportCapKeepers: () => void;
  archiveThenPurgeRest: () => void;
  /** Purge non-keepers without building a ZIP (after archive is already saved). */
  purgeRestOnly: () => void;
  /** Finish a server archive that already completed (optional re-download). */
  finishPendingArchivePurge: () => void;
};

/** What Archive & purge asks and reads again once the ZIP has downloaded. */
const purgeChecks = {
  readCurrent: () => ({ entries: loadOwnerGalleryView(), characters: loadCharacters() }),
  confirmSaved: (question: ZipSavedQuestion) => confirmAction({ ...question, tone: 'danger' }),
};

export function useGalleryPanelRecovery({
  entries,
  setRequeueStatus,
  removeEntries,
}: UseGalleryPanelRecoveryOptions): UseGalleryPanelRecoveryResult {
  const archiveBusyRef = useRef(false);
  const resumeAttemptedRef = useRef(false);

  const runArchiveFlow = useCallback(
    (work: () => Promise<{ message: string }>) => {
      if (archiveBusyRef.current) {
        return;
      }
      archiveBusyRef.current = true;
      void work()
        .then(result => {
          setRequeueStatus(result.message);
        })
        .catch(error => {
          const message =
            error instanceof Error
              ? error.message
              : 'Archive & purge failed — nothing was deleted.';
          if (/abort/i.test(message)) {
            setRequeueStatus(
              'Archive interrupted (page navigation). Stay on Gallery — use Finish purge or Purge rest.'
            );
          } else {
            setRequeueStatus(
              error instanceof Error
                ? `Archive & purge failed — ${error.message}`
                : 'Archive & purge failed — nothing was deleted.'
            );
          }
        })
        .finally(() => {
          archiveBusyRef.current = false;
        });
    },
    [setRequeueStatus]
  );

  // After refresh: resume only when sessionStorage has a mid-flight pending job.
  useEffect(() => {
    if (archiveBusyRef.current) {
      return;
    }
    void import('@/lib/gallery/archive-purge').then(
      ({ readPendingArchivePurge, resumePendingArchivePurge }) => {
        const pending = readPendingArchivePurge();
        if (!pending || entries.length === 0 || resumeAttemptedRef.current) {
          return;
        }
        resumeAttemptedRef.current = true;
        setRequeueStatus('Resuming Archive & purge after reload…');
        runArchiveFlow(() =>
          resumePendingArchivePurge({
            removeEntries,
            ...purgeChecks,
            remainingEntryIds: entries.map(entry => entry.id),
            onProgress: progress => {
              setRequeueStatus(progress.message);
            },
          }).then(result => {
            if (!result) {
              return { message: 'No pending archive to resume.' };
            }
            return result;
          })
        );
      }
    );
  }, [entries, removeEntries, runArchiveFlow, setRequeueStatus]);

  const retryFailedEntries = useCallback(
    (targets: ComfyGalleryEntry[], mode: 'same' | 'new' | 'exact' = 'same') => {
      const failed = targets.filter(entry => entry.status === 'error');
      if (failed.length === 0) {
        return;
      }
      setRequeueStatus(`Retrying ${failed.length} failed job(s)…`);
      void import('@/lib/comfyui/requeue')
        .then(({ requeueComfyJobs }) =>
          requeueComfyJobs(
            failed.map(entry => {
              const canExact = hasLocalStoredWorkflow(entry);
              const exactGraph = mode === 'exact' && canExact;
              return {
                prompt: entry.prompt,
                negativePrompt: entry.negativePrompt,
                tool: entry.tool,
                model: entry.model,
                queueParams: entry.queueParams,
                workflowJson: entry.workflowJson,
                newSeed: mode === 'new',
                exactGraph,
                parentGalleryEntryId: entry.id,
                derivedKind: 'variation' as const,
                repeatOf: entry.promptId,
              };
            }),
            setRequeueStatus
          )
        )
        .then(({ queued, failed: failCount }) => {
          toastBulkQueueSummary({
            label: 'Failed retry finished',
            queued,
            failed: failCount,
          });
        });
    },
    [setRequeueStatus]
  );

  const exportCapKeepers = useCallback(() => {
    const keepers = entries.filter(
      entry => Boolean(entry.favorite) || (entry.reviewRating ?? 0) >= GALLERY_CAP_KEEPER_MIN_RATING
    );
    if (keepers.length === 0) {
      setRequeueStatus('No keepers yet — favorite or rate ≥4★ first.');
      return;
    }
    downloadGallerySidecarBundle(keepers);
    setRequeueStatus(`Exporting ${keepers.length} keeper image(s)…`);
    void downloadGalleryImagesSequential(keepers, { onProgress: setRequeueStatus })
      .then(result => {
        setRequeueStatus(
          [`Exported ${result.downloaded} keeper image(s) + sidecars.`, result.message]
            .filter(Boolean)
            .join(' ')
        );
      })
      .catch(error => {
        setRequeueStatus(
          error instanceof Error ? error.message : 'Could not download the keeper images.'
        );
      });
  }, [entries, setRequeueStatus]);

  const archiveThenPurgeRest = useCallback(async () => {
    if (archiveBusyRef.current) {
      setRequeueStatus('Archive & purge already running — wait for the ZIP download.');
      return;
    }
    const characters = loadCharacters();
    const { protected: kept, purgeable } = partitionGalleryForArchivePurge(entries, characters);
    if (purgeable.length === 0) {
      setRequeueStatus(
        kept.length > 0
          ? `Nothing to purge — ${kept.length} keeper(s), plate(s) and renders in use stay.`
          : 'Gallery is empty.'
      );
      return;
    }
    if (
      !(await confirmAction({
        title: `Archive ${purgeable.length} entr${purgeable.length === 1 ? 'y' : 'ies'}, then remove them?`,
        body: withGalleryTrashCapNote(
          `They go into one ZIP on the server, which then downloads. You’ll be asked again once it has downloaded, before anything is removed. Favorites, 4–5★, plates, look keepers and renders still in use stay (${kept.length} kept).\n\nIf you already saved the ZIP, use “Purge rest” or “Finish purge” instead.`,
          loadTrash().length,
          purgeable.length
        ),
        confirmLabel: 'Archive and remove',
        tone: 'danger',
      }))
    ) {
      return;
    }
    setRequeueStatus(`Starting archive of ${purgeable.length}…`);
    runArchiveFlow(() =>
      import('@/lib/gallery/archive-purge').then(({ archiveThenPurgeGalleryEntries }) =>
        archiveThenPurgeGalleryEntries(entries, {
          removeEntries,
          ...purgeChecks,
          characters,
          onProgress: progress => {
            setRequeueStatus(progress.message);
          },
        })
      )
    );
  }, [entries, removeEntries, runArchiveFlow, setRequeueStatus]);

  const purgeRestOnly = useCallback(async () => {
    if (archiveBusyRef.current) {
      setRequeueStatus('Archive still running — wait, or stay on this tab.');
      return;
    }
    const characters = loadCharacters();
    const { protected: kept, purgeable } = partitionGalleryForArchivePurge(entries, characters);
    if (purgeable.length === 0) {
      setRequeueStatus(
        kept.length > 0
          ? `Nothing to purge — ${kept.length} keeper(s), plate(s) and renders in use stay.`
          : 'Gallery is empty.'
      );
      return;
    }
    if (
      !(await confirmAction({
        title: `Remove ${purgeable.length} entr${purgeable.length === 1 ? 'y' : 'ies'} without a new archive?`,
        body: withGalleryTrashCapNote(
          `Only do this if you already have the ZIP, or are fine losing those files.\n\nFavorites, 4–5★, plates, look keepers and renders still in use stay (${kept.length} kept).`,
          loadTrash().length,
          purgeable.length
        ),
        confirmLabel: 'Remove without archive',
        tone: 'danger',
      }))
    ) {
      return;
    }
    void import('@/lib/gallery/archive-purge').then(({ purgeGalleryRestOnly }) => {
      const result = purgeGalleryRestOnly(entries, { removeEntries, characters });
      setRequeueStatus(result.message);
    });
  }, [entries, removeEntries, setRequeueStatus]);

  const finishPendingArchivePurge = useCallback(async () => {
    if (archiveBusyRef.current) {
      setRequeueStatus('Archive still running — wait for it to finish.');
      return;
    }
    const { readPendingArchivePurge } = await import('@/lib/gallery/archive-purge');
    const pending = readPendingArchivePurge();
    const entryIds = new Set(entries.map(entry => entry.id));
    const pendingCount = pending ? pending.purgeIds.filter(id => entryIds.has(id)).length : null;
    if (!(await confirmLoss(galleryFinishPurgeQuestion(pendingCount, loadTrash().length)))) {
      return;
    }
    const skipDownload = await confirmAction({
      title: 'Download the ZIP again?',
      body: 'Skip it if you already saved the ZIP. Otherwise it downloads once more, then the purge finishes.',
      confirmLabel: 'Skip download',
      cancelLabel: 'Download again',
    });
    setRequeueStatus(
      skipDownload
        ? 'Finishing purge (ZIP download skipped)…'
        : 'Finishing purge — downloading ZIP…'
    );
    runArchiveFlow(() =>
      import('@/lib/gallery/archive-purge').then(({ resumePendingArchivePurge }) =>
        resumePendingArchivePurge({
          removeEntries,
          ...purgeChecks,
          remainingEntryIds: entries.map(entry => entry.id),
          skipDownload,
          onProgress: progress => {
            setRequeueStatus(progress.message);
          },
        }).then(result => {
          if (!result) {
            return {
              message:
                'No completed archive job to finish. Use Archive & purge first, or Purge rest if you already have a ZIP.',
            };
          }
          return result;
        })
      )
    );
  }, [entries, removeEntries, runArchiveFlow, setRequeueStatus]);

  return {
    retryFailedEntries,
    exportCapKeepers,
    archiveThenPurgeRest,
    purgeRestOnly,
    finishPendingArchivePurge,
  };
}
