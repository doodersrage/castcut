'use client';

import type { Dispatch, SetStateAction } from 'react';
import GalleryDuplicateClustersPanel from '@/components/gallery/GalleryDuplicateClustersPanel';
import GalleryTrash from '@/components/gallery/GalleryTrash';
import GalleryVisionInbox from '@/components/gallery/GalleryVisionInbox';
import type { ComfyGalleryEntry, ComfyGalleryFilter } from '@/lib/gallery/comfyui-gallery';
import { galleryEntryPrimaryViewUrl, loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import type { GalleryDuplicateCluster } from '@/lib/gallery/duplicate-clusters';
import { duplicateDropIds } from '@/lib/gallery/duplicate-clusters';

type GalleryPanelAuxiliarySectionProps = {
  showFilters: boolean;
  filter: ComfyGalleryFilter;
  duplicateClusters: GalleryDuplicateCluster[];
  duplicateEntriesById: Map<string, ComfyGalleryEntry> | undefined;
  setSelectedIds: (ids: string[]) => void;
  setFilter: (
    patch: Partial<ComfyGalleryFilter> | ((previous: ComfyGalleryFilter) => ComfyGalleryFilter)
  ) => void;
  removeEntries: (ids: string[]) => void;
  setCompareOpen: (open: boolean) => void;
  showVisionInbox: boolean;
  visionInboxQueue: ComfyGalleryEntry[];
  setReviewRating: (entryId: string, rating: 1 | 2 | 3 | 4 | 5) => void;
  setVisionInboxSkipIds: Dispatch<SetStateAction<Set<string>>>;
  setVisionInboxOpen: (open: boolean) => void;
};

export default function GalleryPanelAuxiliarySection({
  showFilters,
  filter,
  duplicateClusters,
  duplicateEntriesById,
  setSelectedIds,
  setFilter,
  removeEntries,
  setCompareOpen,
  showVisionInbox,
  visionInboxQueue,
  setReviewRating,
  setVisionInboxSkipIds,
  setVisionInboxOpen,
}: GalleryPanelAuxiliarySectionProps) {
  return (
    <>
      {showFilters && filter.duplicatesOnly && duplicateClusters.length > 0 ? (
        <GalleryDuplicateClustersPanel
          clusters={duplicateClusters}
          entriesById={duplicateEntriesById ?? new Map()}
          onShowCluster={ids => {
            setSelectedIds(ids);
            setFilter(previous => ({ ...previous, duplicatesOnly: true }));
          }}
          onKeepHighest={async cluster => {
            if (cluster.dropIds.length === 0) {
              return;
            }
            // A used still is named with every place it's used in (Gallery item 3).
            const { confirmGalleryRemove } =
              await import('@/components/gallery/galleryRemoveCheck');
            const dropping = cluster.dropIds.flatMap(id => {
              // Not in the panel's map: the Gallery's own list, so none goes unchecked.
              const entry =
                duplicateEntriesById?.get(id) ?? loadComfyGallery().find(item => item.id === id);
              return entry ? [entry] : [];
            });
            if (
              await confirmGalleryRemove(dropping, {
                title: `Delete ${cluster.dropIds.length} duplicate stills?`,
                body: 'The highest-rated still in the group stays.',
                confirmLabel: 'Delete',
              })
            ) {
              removeEntries(cluster.dropIds);
            }
          }}
          onKeepAllHighest={async () => {
            const dropIds = duplicateDropIds(duplicateClusters);
            if (dropIds.length === 0) {
              return;
            }
            // A used still is named with every place it's used in (Gallery item 3).
            const { confirmGalleryRemove } =
              await import('@/components/gallery/galleryRemoveCheck');
            const dropping = dropIds.flatMap(id => {
              // Not in the panel's map: the Gallery's own list, so none goes unchecked.
              const entry =
                duplicateEntriesById?.get(id) ?? loadComfyGallery().find(item => item.id === id);
              return entry ? [entry] : [];
            });
            if (
              await confirmGalleryRemove(dropping, {
                title: `Delete ${dropIds.length} duplicate stills?`,
                body: 'The highest-rated still in each group stays.',
                confirmLabel: 'Delete',
              })
            ) {
              removeEntries(dropIds);
            }
          }}
          onCompare={ids => {
            setSelectedIds(ids);
            setCompareOpen(true);
          }}
        />
      ) : null}

      {showVisionInbox ? (
        <GalleryVisionInbox
          queue={visionInboxQueue}
          previewUrl={galleryEntryPrimaryViewUrl}
          onApplyRating={(entryId, rating) => {
            setReviewRating(entryId, rating);
            setVisionInboxSkipIds(previous => new Set(previous).add(entryId));
          }}
          onSkip={() => {
            const next = visionInboxQueue[0];
            if (next) {
              setVisionInboxSkipIds(previous => new Set(previous).add(next.id));
            }
          }}
          onClose={() => {
            setVisionInboxOpen(false);
            setFilter(previous => ({ ...previous, needsVisionReview: undefined }));
          }}
        />
      ) : null}

      <GalleryTrash />
    </>
  );
}
