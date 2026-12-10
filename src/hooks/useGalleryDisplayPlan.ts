'use client';

import { useMemo } from 'react';
import {
  useGalleryBrowsePageClamp,
  type GalleryBrowsePageClampContext,
} from '@/hooks/useGalleryBrowseState';
import { previewGalleryCapEviction } from '@/lib/gallery/cap';
import { loadCharacters } from '@/lib/character/os';
import { collectGalleryProtectedEntryIds } from '@/lib/gallery/protected-ids';
import { clusterGalleryDuplicates } from '@/lib/gallery/duplicate-clusters';
import {
  buildGalleryLineageGroups,
  galleryLineageGroupingEnabled,
} from '@/lib/gallery/lineage-groups';
import { groupGalleryExperiments } from '@/lib/experiment/groups';
import { groupGalleryFilmRuns, groupGalleryQueueRuns } from '@/lib/gallery/queue-runs';
import {
  normalizeExperimentGroupAnchors,
  paginateGalleryEntriesWithGroups,
} from '@/lib/gallery/display-rows';
import { MAX_GALLERY_ENTRIES } from '@/lib/gallery/comfyui-gallery-storage-meta';
import {
  GALLERY_PAGE_SIZE_ALL,
  resolveGalleryPageSize,
  sortGalleryEntries,
  type ComfyGalleryEntry,
  type ComfyGalleryFilter,
  type ComfyGallerySort,
  type GalleryLayoutMode,
  type GalleryPageSize,
} from '@/lib/gallery/comfyui-gallery';
import type { GalleryDensity } from '@/lib/gallery/density';
import type { ExperimentGroup } from '@/lib/experiment/groups';

/**
 * Compact embeds (Settings Data) set showFilters=false so URL/filter chrome stays
 * off — but cap actions like atRiskOnly must still reshape the grid.
 */
export function resolveGalleryDisplaySource(input: {
  showFilters: boolean;
  filter: Pick<ComfyGalleryFilter, 'atRiskOnly'>;
  filteredEntries: ComfyGalleryEntry[];
  entries: ComfyGalleryEntry[];
}): ComfyGalleryEntry[] {
  if (input.showFilters || input.filter.atRiskOnly) {
    return input.filteredEntries;
  }
  return input.entries;
}

export type UseGalleryDisplayPlanOptions = {
  showFilters: boolean;
  filteredEntries: ComfyGalleryEntry[];
  entries: ComfyGalleryEntry[];
  filter: ComfyGalleryFilter;
  paginationEnabled: boolean;
  sort: ComfyGallerySort;
  page: number;
  pageSize: GalleryPageSize;
  limit?: number;
  pageClamp: GalleryBrowsePageClampContext;
  layout: GalleryLayoutMode;
  density: GalleryDensity;
  compact: boolean;
  capWizardOpen: boolean;
  visionInboxOpen: boolean;
  visionInboxSkipIds: Set<string>;
  /**
   * Group same-prompt experiments and queue runs (default). Off at Film level with experiment
   * tools hidden (Gallery item 7): their pictures show as loose cards; film runs stay grouped.
   */
  experimentGroups?: boolean;
};

export type UseGalleryDisplayPlanResult = {
  sortedSource: ComfyGalleryEntry[];
  experimentGroups: ExperimentGroup[];
  visibleEntries: ComfyGalleryEntry[];
  totalPages: number;
  currentPage: number;
  totalFiltered: number;
  pageRangeStart: number;
  pageRangeEnd: number;
  effectivePageSize: number;
  showPagination: boolean;
  lineageGroups: ReturnType<typeof buildGalleryLineageGroups> | null;
  duplicateClusters: ReturnType<typeof clusterGalleryDuplicates>;
  duplicateEntriesById: Map<string, ComfyGalleryEntry> | null;
  capEvictionPreview: ComfyGalleryEntry[];
  showVisionInbox: boolean;
  visionInboxQueue: ComfyGalleryEntry[];
  galleryCardGridClass: string;
  galleryVirtualGridClass: string;
};

/** Cast lead name for a run header — read at render; the roster is small. */
function castNameFor(characterId: string): string | undefined {
  return loadCharacters().find(character => character.id === characterId)?.name;
}

export function useGalleryDisplayPlan({
  showFilters,
  filteredEntries,
  entries,
  filter,
  paginationEnabled,
  sort,
  page,
  pageSize,
  limit,
  pageClamp,
  layout,
  density,
  compact,
  capWizardOpen,
  visionInboxOpen,
  visionInboxSkipIds,
  experimentGroups: groupExperiments = true,
}: UseGalleryDisplayPlanOptions): UseGalleryDisplayPlanResult {
  const filteredSource = resolveGalleryDisplaySource({
    showFilters,
    filter,
    filteredEntries,
    entries,
  });
  const sortedSource = useMemo(
    () => (paginationEnabled ? sortGalleryEntries(filteredSource, sort) : filteredSource),
    [filteredSource, paginationEnabled, sort]
  );

  const experimentGroups = useMemo(() => {
    // Film runs first (a Cast lead's Day / Story session reads as one block), then same-prompt
    // experiments and queue batches among what's left.
    const filmRuns = groupGalleryFilmRuns(sortedSource, { nameFor: castNameFor });
    if (!groupExperiments) return normalizeExperimentGroupAnchors(filmRuns, sortedSource);
    const inRun = new Set(filmRuns.flatMap(group => group.entries.map(entry => entry.id)));
    const rest = sortedSource.filter(entry => !inRun.has(entry.id));
    const experiments = groupGalleryExperiments(rest);
    const claimed = new Set(experiments.flatMap(group => group.entries.map(entry => entry.id)));
    const runs = groupGalleryQueueRuns(rest).filter(
      group => !group.entries.some(entry => claimed.has(entry.id))
    );
    return normalizeExperimentGroupAnchors([...filmRuns, ...experiments, ...runs], sortedSource);
  }, [groupExperiments, sortedSource]);

  const pagination = useMemo(() => {
    if (!paginationEnabled) {
      const items = limit ? sortedSource.slice(0, limit) : sortedSource;
      const count = items.length;
      return {
        items,
        page: 1,
        totalPages: 1,
        totalItems: sortedSource.length,
        rangeStart: count === 0 ? 0 : 1,
        rangeEnd: count,
      };
    }

    if (pageSize === GALLERY_PAGE_SIZE_ALL) {
      const count = sortedSource.length;
      return {
        items: sortedSource,
        page: 1,
        totalPages: 1,
        totalItems: count,
        rangeStart: count === 0 ? 0 : 1,
        rangeEnd: count,
      };
    }

    const effectivePageSize = resolveGalleryPageSize(pageSize, sortedSource.length);
    return paginateGalleryEntriesWithGroups(
      sortedSource,
      experimentGroups,
      page,
      effectivePageSize
    );
  }, [sortedSource, experimentGroups, limit, page, pageSize, paginationEnabled]);

  const visibleEntries = pagination.items;
  const totalPages = pagination.totalPages;
  const currentPage = pagination.page;
  const pageRangeStart = pagination.rangeStart;
  const pageRangeEnd = pagination.rangeEnd;

  useGalleryBrowsePageClamp(pageClamp, totalPages, sortedSource.length);

  const totalFiltered = pagination.totalItems;
  const effectivePageSize = resolveGalleryPageSize(pageSize, totalFiltered);
  // Entry count alone is not enough: one oversized experiment can fill a single page while
  // still exceeding pageSize, which used to leave a dead Previous/Next dock on "Page 1 of 1".
  const showPagination = paginationEnabled && pageSize !== GALLERY_PAGE_SIZE_ALL && totalPages > 1;
  const lineageGrouping = galleryLineageGroupingEnabled(filter);
  const lineageGroups = useMemo(
    () => (lineageGrouping ? buildGalleryLineageGroups(visibleEntries) : null),
    [lineageGrouping, visibleEntries]
  );
  const duplicateClusters = useMemo(
    () => (showFilters && filter.duplicatesOnly ? clusterGalleryDuplicates(entries) : []),
    [entries, filter.duplicatesOnly, showFilters]
  );
  const duplicateEntriesById = useMemo(
    () =>
      showFilters && filter.duplicatesOnly && duplicateClusters.length > 0
        ? new Map(entries.map(entry => [entry.id, entry]))
        : null,
    [entries, filter.duplicatesOnly, showFilters, duplicateClusters.length]
  );
  const capEvictionPreview = useMemo(() => {
    if (!capWizardOpen) {
      return [];
    }
    const protectedIds = collectGalleryProtectedEntryIds(entries, loadCharacters());
    return previewGalleryCapEviction(entries, MAX_GALLERY_ENTRIES, protectedIds);
  }, [capWizardOpen, entries]);
  const showVisionInbox = showFilters && (filter.needsVisionReview || visionInboxOpen);
  const visionInboxQueue = useMemo(
    () =>
      showVisionInbox
        ? entries.filter(
            entry =>
              entry.status === 'completed' &&
              entry.images.length > 0 &&
              !(entry.visionTags?.length ?? 0) &&
              !visionInboxSkipIds.has(entry.id)
          )
        : [],
    [showVisionInbox, entries, visionInboxSkipIds]
  );
  const galleryCardGridClass =
    layout === 'dense' || density === 'compact'
      ? 'grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7'
      : compact
        ? 'grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4'
        : 'grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4';
  const galleryVirtualGridClass =
    layout === 'dense' || density === 'compact'
      ? 'grid gap-2'
      : compact
        ? 'grid gap-4'
        : 'grid gap-6';

  return {
    sortedSource,
    experimentGroups,
    visibleEntries,
    totalPages,
    currentPage,
    totalFiltered,
    pageRangeStart,
    pageRangeEnd,
    effectivePageSize,
    showPagination,
    lineageGroups,
    duplicateClusters,
    duplicateEntriesById,
    capEvictionPreview,
    showVisionInbox,
    visionInboxQueue,
    galleryCardGridClass,
    galleryVirtualGridClass,
  };
}
