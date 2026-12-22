'use client';

import type { ImageLightboxSlideChrome, ImageLightboxState } from '@/components/ui/ImageLightbox';
import {
  startComposeFromGalleryEntry,
  startControlNetFromGalleryEntry,
  startImproveFromGalleryEntry,
  startInpaintFromGalleryEntry,
  startOutpaintFromGalleryEntry,
  startReeditComposeFromGalleryEntry,
  startReeditRefineFromGalleryEntry,
  startVideoFromGalleryEntry,
} from '@/lib/edit/improve-output';
import { comfyUiJobProgressPercent, comfyUiJobStatusLabel } from '@/lib/comfyui/job-status';
import { formatComfyHostLabel } from '@/lib/queue/status-notes';
import { filmsUsingEntry } from '@/lib/gallery/used-in';
import GalleryWhereUsed from '@/components/gallery/GalleryWhereUsed';
import GalleryQueueNotes from '@/components/gallery/GalleryQueueNotes';
import { galleryEntryViewUrls } from '@/lib/gallery/comfyui-gallery';
import { galleryNeedsLookReasons } from '@/lib/gallery/needs-look';
import { galleryDerivedKindLabel } from '@/lib/gallery/derived-kind';
import {
  applyGalleryPromptAndStackToSession,
  applyGalleryStackToSession,
  galleryEntryCanSaveLook,
  galleryEntryHasRestorableStack,
  saveGalleryLookFromEntry,
} from '@/lib/gallery/stack-restore';
import { applyGalleryFaceToSession, galleryEntryCanLockFace } from '@/lib/gallery/identity-lock';
import { galleryToolHrefForEntry, galleryToolLabel } from '@/lib/gallery/tool-href';
import { galleryEntryComfyStillUrl, recordFixAreaInGallery } from '@/lib/edit/fix-area-gallery';
import {
  galleryEntryLightboxUrls,
  galleryEntryPrimaryMediaKind,
  galleryEntryPrimaryThumbUrl,
  resolveGalleryLightboxEntry,
  resolveGalleryLightboxOpenIndex,
  setGalleryReviewNote,
  type ComfyGalleryEntry,
  type ComfyGalleryFilter,
} from '@/lib/gallery/comfyui-gallery';
import type { LightboxOwnAction } from '@/lib/gallery/lightbox-state';
import { hasLocalStoredWorkflow } from '@/lib/gallery/comfyui-gallery';
import { replayOutcomeLabel } from '@/lib/gallery/provenance';
import {
  galleryLightboxNoteTarget,
  galleryTakeMarksOf,
  type GalleryTakeMarks,
} from '@/lib/gallery/take-marks';
import {
  applyGalleryTakeChange,
  galleryTakeButtons,
} from '@/components/gallery/GalleryTakeActions';

export type BuildGalleryLightboxSlideChromeArgs = {
  resolvedLightbox: ImageLightboxState | null;
  lightboxEntries: ComfyGalleryEntry[];
  entries: ComfyGalleryEntry[];
  entryIdsWithDerivatives: Set<string>;
  selectedIdSet: Set<string>;
  selectedIds: string[];
  router: { push: (href: string) => void };
  handleReviewRating: (
    entry: ComfyGalleryEntry,
    rating: NonNullable<ComfyGalleryEntry['reviewRating']>
  ) => void;
  toggleFavorite: (id: string) => void;
  toggleSelected: (id: string) => void;
  removeEntry: (id: string) => void;
  setRequeueStatus: (status: string | null) => void;
  setCompareOpen: (open: boolean) => void;
  setFilter: (updater: (previous: ComfyGalleryFilter) => ComfyGalleryFilter) => void;
  applyPlaylistState: (index: number) => void;
  noteOwnAction: (action: LightboxOwnAction) => void;
  /** Every film take's Shot marks (useGalleryTakeMarksMap); null while they would not read. */
  takeMarks?: ReadonlyMap<string, GalleryTakeMarks> | null;
};

export function buildGalleryLightboxSlideChrome({
  resolvedLightbox,
  lightboxEntries,
  entries,
  entryIdsWithDerivatives,
  selectedIdSet,
  selectedIds,
  router,
  handleReviewRating,
  toggleFavorite,
  toggleSelected,
  removeEntry,
  setRequeueStatus,
  setCompareOpen,
  setFilter: applyFilter,
  applyPlaylistState,
  noteOwnAction,
  takeMarks,
}: BuildGalleryLightboxSlideChromeArgs): ImageLightboxSlideChrome | null {
  if (!resolvedLightbox) {
    return null;
  }
  const resolved = resolveGalleryLightboxEntry(lightboxEntries, resolvedLightbox.index);
  if (!resolved) {
    return null;
  }
  const { entry } = resolved;
  // These can take the picture out of the list: the viewer then goes on to another one.
  const noteChanged = () => noteOwnAction({ entryId: entry.id, kind: 'changed' });
  const setFilter: typeof applyFilter = updater => {
    noteChanged();
    applyFilter(updater);
  };
  const isVideo = galleryEntryPrimaryMediaKind(entry) === 'video';
  const completed = entry.status === 'completed';
  const qp = entry.queueParams;
  const parentId = entry.parentGalleryEntryId;
  const hasParent = Boolean(parentId);
  const hasDerivatives = entryIdsWithDerivatives.has(entry.id);
  const hasSibling = Boolean(
    parentId && entries.some(item => item.parentGalleryEntryId === parentId && item.id !== entry.id)
  );
  const paramString = (value: unknown) =>
    value === undefined || value === null || value === '' ? undefined : String(value);
  const parentEntry = parentId ? entries.find(item => item.id === parentId) : undefined;
  const beforeAfterUrl = parentEntry
    ? galleryEntryLightboxUrls(parentEntry)[0] ||
      galleryEntryPrimaryThumbUrl(parentEntry) ||
      undefined
    : undefined;
  const jobLive =
    entry.status === 'pending' || entry.status === 'running' || entry.status === 'error'
      ? {
          status: entry.status,
          label:
            entry.statusMessage?.trim() ||
            comfyUiJobStatusLabel({
              status: entry.status,
              progressValue: entry.progressValue,
              progressMax: entry.progressMax,
              progressNode: entry.progressNode,
              queuePosition: entry.queuePosition,
              promptId: entry.promptId,
            }),
          percent: comfyUiJobProgressPercent(entry),
        }
      : null;

  // A film take: its note, Keep and Reject are its Shot's (Gallery item 5, PR 1 remainder).
  const take = galleryTakeMarksOf(entry, takeMarks);
  const noteTarget = galleryLightboxNoteTarget(
    entry,
    takeMarks === undefined ? new Map() : takeMarks
  );
  const takeButtons = galleryTakeButtons(take);
  const takeChange = (change: Parameters<typeof applyGalleryTakeChange>[1]) => {
    noteChanged();
    if (applyGalleryTakeChange(entry, change)) {
      setRequeueStatus(
        change.kind === 'keep'
          ? 'Kept on its Shot'
          : change.kind === 'note'
            ? change.note.trim()
              ? 'Take note saved'
              : 'Take note cleared'
            : change.review
              ? 'Rejected on its Shot'
              : 'Back as a candidate on its Shot'
      );
    }
  };

  const fixComfyUrl = isVideo ? null : galleryEntryComfyStillUrl(entry, resolved.imageIndex);

  return {
    fixArea: fixComfyUrl
      ? {
          displayUrl: resolvedLightbox.images[resolvedLightbox.index] || fixComfyUrl,
          comfyUrl: fixComfyUrl,
          workflowJson: entry.workflowJson ?? null,
          galleryEntryId: entry.id,
          adult: entry.adultCheck ? { clothed: false } : null,
          onUse: async result => {
            await recordFixAreaInGallery(entry, result);
            setRequeueStatus('Fixed area added to the Gallery — the original stays beside it.');
          },
        }
      : null,
    rating: entry.reviewRating ?? null,
    favorite: Boolean(entry.favorite),
    onRate: rating => {
      noteChanged();
      handleReviewRating(entry, rating);
    },
    onToggleFavorite: () => {
      noteChanged();
      toggleFavorite(entry.id);
    },
    showImprove: completed && !isVideo,
    showCompose: completed && !isVideo,
    showInpaint: completed && !isVideo,
    showExact: hasLocalStoredWorkflow(entry),
    showUseStack: galleryEntryHasRestorableStack(entry),
    showUsePromptStack: galleryEntryHasRestorableStack(entry) && Boolean(entry.prompt?.trim()),
    showUseFace: galleryEntryCanLockFace(entry),
    showSaveLook: galleryEntryCanSaveLook(entry),
    showRequeue: true,
    onImprove: () => startImproveFromGalleryEntry(entry),
    onCompose: () => startComposeFromGalleryEntry(entry),
    onInpaint: () => startInpaintFromGalleryEntry(entry),
    onExactRequeue: () => {
      setRequeueStatus('Replaying exact graph…');
      void import('@/lib/comfyui/requeue').then(({ requeueComfyJobFromEntry }) =>
        requeueComfyJobFromEntry(entry, {
          newSeed: false,
          exactGraph: true,
          onStatus: setRequeueStatus,
        }).then(result =>
          setRequeueStatus(
            result.ok
              ? replayOutcomeLabel({ replayedFrom: result.replayedFrom })
              : (result.error ?? 'Re-queue failed.')
          )
        )
      );
    },
    onUseStack: galleryEntryHasRestorableStack(entry)
      ? () => {
          applyGalleryStackToSession(entry);
          router.push(galleryToolHrefForEntry(entry));
        }
      : undefined,
    onUsePromptStack:
      galleryEntryHasRestorableStack(entry) && entry.prompt?.trim()
        ? () => {
            applyGalleryPromptAndStackToSession(entry);
            router.push(galleryToolHrefForEntry(entry));
          }
        : undefined,
    onUseFace: galleryEntryCanLockFace(entry)
      ? () => {
          setRequeueStatus(`Locking face on ${galleryToolLabel(entry.tool)}…`);
          void applyGalleryFaceToSession(entry).then(result => {
            if (result.ok) {
              router.push(galleryToolHrefForEntry(entry));
              return;
            }
            setRequeueStatus(result.error ?? 'Face lock failed.');
          });
        }
      : undefined,
    onSaveLook: galleryEntryCanSaveLook(entry)
      ? () => {
          const saved = saveGalleryLookFromEntry(entry);
          setRequeueStatus(
            saved.ok ? `Saved look · ${saved.label}` : (saved.error ?? 'Save look failed.')
          );
        }
      : undefined,
    onRequeue: () => {
      setRequeueStatus('Re-queueing…');
      void import('@/lib/comfyui/requeue').then(({ requeueComfyJobFromEntry }) =>
        requeueComfyJobFromEntry(entry, {
          newSeed: false,
          onStatus: setRequeueStatus,
        })
      );
    },
    onRetryStickyHost: entry.comfyUrl?.trim()
      ? () => {
          setRequeueStatus(`Re-queueing on ${entry.comfyUrl}…`);
          void import('@/lib/comfyui/requeue').then(({ requeueComfyJobFromEntry }) =>
            requeueComfyJobFromEntry(entry, {
              newSeed: false,
              exactGraph: hasLocalStoredWorkflow(entry),
              comfyUrlOverride: entry.comfyUrl,
              onStatus: setRequeueStatus,
            })
          );
        }
      : undefined,
    showSeedVariation: completed,
    onRequeueNewSeed: completed
      ? () => {
          setRequeueStatus('Re-queueing with new seed…');
          void import('@/lib/comfyui/requeue').then(({ requeueComfyJobFromEntry }) =>
            requeueComfyJobFromEntry(entry, {
              newSeed: true,
              exactGraph: false,
              onStatus: setRequeueStatus,
            })
          );
        }
      : undefined,
    onRequeueSeedPlusOne: completed
      ? () => {
          const currentSeed = Number(entry.queueParams?.seed);
          if (!Number.isFinite(currentSeed)) {
            setRequeueStatus('Re-queueing with new seed…');
            void import('@/lib/comfyui/requeue').then(({ requeueComfyJobFromEntry }) =>
              requeueComfyJobFromEntry(entry, {
                newSeed: true,
                exactGraph: false,
                onStatus: setRequeueStatus,
              })
            );
            return;
          }
          const nextSeed = Math.trunc(currentSeed) + 1;
          setRequeueStatus(`Re-queueing with seed ${nextSeed}…`);
          void import('@/lib/comfyui/requeue').then(({ requeueComfyJobFromEntry }) =>
            requeueComfyJobFromEntry(entry, {
              seedOverride: nextSeed,
              exactGraph: false,
              onStatus: setRequeueStatus,
            })
          );
        }
      : undefined,
    filmTake:
      take || entry.playerVerdict?.verdict === 'looks-wrong'
        ? {
            kept: Boolean(take?.kept),
            rejected: take?.review === 'rejected',
            looksWrong: entry.playerVerdict?.verdict === 'looks-wrong',
            ...(completed && takeButtons.keep
              ? { onKeep: () => takeChange({ kind: 'keep' }) }
              : {}),
            ...(completed && takeButtons.reject
              ? { onReject: () => takeChange({ kind: 'review', review: 'rejected' }) }
              : {}),
            ...(takeButtons.restore
              ? { onRestore: () => takeChange({ kind: 'review', review: null }) }
              : {}),
          }
        : null,
    ...(noteTarget === 'none'
      ? {}
      : take
        ? {
            note: take.note ?? '',
            noteLabel: 'Take note (its Shot’s)',
            onNoteChange: (note: string) =>
              takeChange({ kind: 'note', note, expected: take.note ?? '' }),
          }
        : {
            note: entry.reviewNote ?? '',
            onNoteChange: (note: string) => {
              noteChanged();
              setGalleryReviewNote(entry.id, note);
              setRequeueStatus(note.trim() ? 'Review note saved' : 'Review note cleared');
            },
          }),
    meta: {
      model: entry.model,
      tool: entry.tool,
      seed: paramString(qp?.seed),
      cfg: paramString(qp?.cfg),
      steps: paramString(qp?.steps),
      width: paramString(qp?.width),
      height: paramString(qp?.height),
      prompt: entry.prompt,
      negativePrompt: entry.negativePrompt,
      derivedKind: galleryDerivedKindLabel(entry.derivedKind),
      host: formatComfyHostLabel(entry.comfyUrl) ?? undefined,
      usedIn:
        filmsUsingEntry(entry, entries, galleryEntryViewUrls(entry))
          .map(film => `“${film.title}”`)
          .join(', ') || undefined,
      needsLook: galleryNeedsLookReasons(entry).join('; ') || undefined,
      // Every place it's used, with links (Gallery item 3).
      whereUsed: compact => <GalleryWhereUsed entry={entry} compact={compact} />,
      // What the queue changed in its job's graph (#336); nothing when it changed nothing.
      ...(entry.queueNotes?.length
        ? {
            queueNotes: (compact: boolean) => (
              <GalleryQueueNotes notes={entry.queueNotes} compact={compact} />
            ),
          }
        : {}),
    },
    onCopyPrompt: entry.prompt
      ? () => {
          void navigator.clipboard.writeText(entry.prompt).catch(() => undefined);
        }
      : undefined,
    onCopyNegative: entry.negativePrompt
      ? () => {
          void navigator.clipboard.writeText(entry.negativePrompt ?? '').catch(() => undefined);
        }
      : undefined,
    compareSelected: selectedIdSet.has(entry.id),
    compareCount: selectedIds.length,
    onAddToCompare: () => {
      toggleSelected(entry.id);
      const nextSelected = selectedIdSet.has(entry.id)
        ? selectedIds.length - 1
        : selectedIds.length + 1;
      setRequeueStatus(
        nextSelected === 0
          ? 'Removed from compare selection'
          : `${nextSelected} selected for compare${
              nextSelected >= 2 && nextSelected <= 4
                ? ' · ready'
                : nextSelected > 4
                  ? ' · max 4'
                  : ''
            }`
      );
    },
    onOpenCompare: () => {
      if (selectedIds.length >= 2 && selectedIds.length <= 4) {
        setCompareOpen(true);
      } else if (!selectedIdSet.has(entry.id) && selectedIds.length === 1) {
        toggleSelected(entry.id);
        setCompareOpen(true);
      } else {
        setRequeueStatus('Select 2–4 images to compare');
      }
    },
    onRemove: async () => {
      const { confirmGalleryRemove } = await import('@/components/gallery/galleryRemoveCheck');
      // A used file is named with every place it's used in (Gallery item 3).
      if (
        !(await confirmGalleryRemove([entry], {
          title: 'Remove this from the Gallery?',
          confirmLabel: 'Remove',
        }))
      ) {
        return;
      }
      noteOwnAction({ entryId: entry.id, kind: 'removed' });
      removeEntry(entry.id);
      setRequeueStatus('Removed from gallery');
    },
    hasParent,
    hasDerivatives,
    hasSibling,
    beforeAfterUrl,
    beforeAfterLabel: beforeAfterUrl
      ? galleryDerivedKindLabel(entry.derivedKind) || 'Parent'
      : undefined,
    job: jobLive,
    showOutpaint: completed && !isVideo,
    showControlNet: completed && !isVideo,
    showVideo: completed && !isVideo,
    onOutpaint: completed && !isVideo ? () => startOutpaintFromGalleryEntry(entry) : undefined,
    onControlNet: completed && !isVideo ? () => startControlNetFromGalleryEntry(entry) : undefined,
    onVideo: completed && !isVideo ? () => startVideoFromGalleryEntry(entry) : undefined,
    onReeditRefine: completed ? () => startReeditRefineFromGalleryEntry(entry) : undefined,
    onReeditCompose:
      completed && !isVideo ? () => startReeditComposeFromGalleryEntry(entry) : undefined,
    onShowParent: hasParent
      ? () => {
          if (!parentId) {
            return;
          }
          if (lightboxEntries.some(item => item.id === parentId)) {
            applyPlaylistState(resolveGalleryLightboxOpenIndex(lightboxEntries, parentId, 0));
            setRequeueStatus('Jumped to parent output');
            return;
          }
          setFilter(previous => ({
            ...previous,
            focusEntryId: parentId,
            derivativeOfEntryId: undefined,
            similarToEntryId: undefined,
          }));
          setRequeueStatus('Showing source output…');
        }
      : undefined,
    onShowDerivatives: hasDerivatives
      ? () => {
          setFilter(previous => ({
            ...previous,
            derivativeOfEntryId: entry.id,
            focusEntryId: undefined,
            similarToEntryId: undefined,
          }));
          setRequeueStatus('Showing derived outputs…');
        }
      : undefined,
    onJumpToSibling: hasSibling
      ? () => {
          if (!parentId) {
            return;
          }
          const siblings = lightboxEntries.filter(item => item.parentGalleryEntryId === parentId);
          if (siblings.length >= 2) {
            const current = siblings.findIndex(item => item.id === entry.id);
            const next = siblings[(current + 1) % siblings.length];
            if (next) {
              applyPlaylistState(resolveGalleryLightboxOpenIndex(lightboxEntries, next.id, 0));
              setRequeueStatus('Jumped to sibling output');
            }
            return;
          }
          setFilter(previous => ({
            ...previous,
            derivativeOfEntryId: parentId,
            focusEntryId: undefined,
            similarToEntryId: undefined,
          }));
          setRequeueStatus('Showing sibling outputs…');
        }
      : undefined,
  };
}
