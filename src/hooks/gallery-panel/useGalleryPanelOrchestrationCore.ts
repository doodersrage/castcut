'use client';

import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useGalleryBrowseState } from '@/hooks/useGalleryBrowseState';
import { useGalleryCardRenderer } from '@/hooks/useGalleryCardRenderer';
import { useGalleryCompareHandlers } from '@/hooks/useGalleryCompareHandlers';
import { useGalleryDisplayPlan } from '@/hooks/useGalleryDisplayPlan';
import { useGalleryExperimentGridHandlers } from '@/hooks/useGalleryExperimentGridHandlers';
import { useGalleryLightboxBindings } from '@/hooks/useGalleryLightboxBindings';
import { useGalleryPanelActions } from '@/hooks/useGalleryPanelActions';
import { useGalleryPanelLightbox } from '@/hooks/useGalleryPanelLightbox';
import { useGalleryPanelRecovery } from '@/hooks/useGalleryPanelRecovery';
import { useGalleryPanelUiState } from '@/hooks/useGalleryPanelUiState';
import { useGalleryReview } from '@/hooks/useGalleryReview';
import { useGallerySelection } from '@/hooks/useGallerySelection';
import { useComfyUiGallery } from '@/hooks/useComfyUiGallery';
import { useHeldMaxCount } from '@/hooks/useHeldMaxJobs';
import { useWorkspaceMode } from '@/hooks/useWorkspaceMode';
import { assessGalleryCapWarning } from '@/lib/gallery/cap';
import {
  isGalleryStoreReady,
  resolveGalleryPageSize,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { parseGalleryPickTarget } from '@/lib/gallery/handoff';
import { MAX_GALLERY_ENTRIES } from '@/lib/gallery/comfyui-gallery-storage-meta';
import { computeGalleryStats } from '@/lib/gallery/stats';
import { loadActiveProjectId, loadPromptProjects } from '@/lib/prompt/projects';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { isLeanWorkspaceMode } from '@/lib/app/workspace-mode';
import { useGalleryStacksMode, useGalleryTakeShots } from '@/hooks/gallery/useGalleryStacks';
import { setGalleryStacksSummary } from '@/lib/gallery/stack-view';
import { withoutHiddenStackMembers } from '@/lib/gallery/stacks';
import { pageForGalleryEntryWithGroups } from '@/lib/gallery/display-rows';
import GalleryStackFrame from '@/components/gallery/GalleryStackFrame';
import {
  galleryExperimentToolsHidden,
  loadShowGalleryExperimentTools,
  saveShowGalleryExperimentTools,
} from '@/lib/gallery/experiment-tools';

export type UseGalleryPanelOrchestrationOptions = {
  limit?: number;
  showHeader?: boolean;
  compact?: boolean;
  showFilters?: boolean;
};

export function useGalleryPanelOrchestrationCore({
  limit,
  showHeader = true,
  compact = false,
  showFilters = false,
}: UseGalleryPanelOrchestrationOptions) {
  const pathname = usePathname();
  const browsePaginationEnabled = showFilters && !compact && !limit;
  const workspaceMode = useWorkspaceMode();
  const leanGallery = isLeanWorkspaceMode(workspaceMode) && showFilters && !compact;
  // "Show experiment tools" (Gallery item 7): a device view preference, read after mount.
  const [showExperimentTools, setShowExperimentToolsState] = useState(false);
  useEffect(() => {
    scheduleAfterCommit(() => setShowExperimentToolsState(loadShowGalleryExperimentTools()));
  }, []);
  const setShowExperimentTools = useCallback((show: boolean) => {
    saveShowGalleryExperimentTools(show);
    setShowExperimentToolsState(show);
  }, []);
  const experimentToolsHidden = galleryExperimentToolsHidden(leanGallery, showExperimentTools);

  const gallery = useComfyUiGallery();
  const {
    storeReady,
    entries,
    filteredEntries,
    filter,
    setFilter,
    tools,
    models,
    castIds,
    hasPlayChecks,
    userTags,
    customGroups,
    removeEntry,
    removeEntries,
    toggleFavorite,
    setFavorites,
    setReviewRatings,
    setUserTags,
    setCustomGroups,
    renameCustomGroup,
    deleteCustomGroup,
    setProjectIds,
    clearAll,
    refreshPending,
    setReviewRating,
    embeddingSearchActive,
    similarSearchActive,
    embeddingSearchLoading,
    similarSearchLoading,
    embeddingSearchUnavailable,
  } = gallery;

  useEffect(() => {
    if (!leanGallery) {
      return;
    }
    setFilter(previous => ({
      ...previous,
      semanticSearch: undefined,
      similarToEntryId: undefined,
      similarMode: undefined,
      visionTagsOnly: undefined,
    }));
  }, [leanGallery, setFilter]);

  const searchParams = useSearchParams();
  const pickFor = useMemo(
    () => parseGalleryPickTarget(searchParams.get('pickFor')),
    [searchParams]
  );

  const router = useRouter();
  const heldMaxCount = useHeldMaxCount();
  const [projects] = useState(() => loadPromptProjects());

  const { galleryEntriesSettled, setGalleryEntriesSettled, ...ui } =
    useGalleryPanelUiState(searchParams);

  const bulkEnabled = showFilters && !compact;
  const leanBulkEnabled = bulkEnabled;
  const paginationEnabled = browsePaginationEnabled;

  const browse = useGalleryBrowseState({
    browsePaginationEnabled,
    pathname,
    showFilters,
    filter,
    setFilter,
    paginationEnabled,
    storeReady,
    galleryEntriesSettled,
  });

  const galleryStats = useMemo(() => computeGalleryStats(entries), [entries]);
  const galleryCapWarning = useMemo(
    () => assessGalleryCapWarning(entries.length, MAX_GALLERY_ENTRIES),
    [entries.length]
  );
  const activeJobs = galleryStats.pending + galleryStats.running;

  // Stacks (Gallery item 4): every stack starts closed; open ones are remembered for this visit.
  const stacksMode = useGalleryStacksMode();
  const stacksWanted = stacksMode === 'stacked' && showFilters && paginationEnabled;
  const takeShots = useGalleryTakeShots(stacksWanted);
  const [openStackKeys, setOpenStackKeys] = useState<ReadonlySet<string>>(() => new Set());
  const stacking = useMemo(
    () => ({ enabled: stacksWanted, openKeys: openStackKeys, takeShots }),
    [stacksWanted, openStackKeys, takeShots]
  );

  const displayPlan = useGalleryDisplayPlan({
    stacking,
    showFilters,
    filteredEntries,
    entries,
    filter,
    paginationEnabled,
    sort: browse.sort,
    page: browse.page,
    pageSize: browse.pageSize,
    limit,
    pageClamp: browse.pageClamp,
    layout: browse.layout,
    density: browse.density,
    compact,
    capWizardOpen: ui.capWizardOpen,
    visionInboxOpen: ui.visionInboxOpen,
    visionInboxSkipIds: ui.visionInboxSkipIds,
    experimentGroups: !experimentToolsHidden,
  });

  const visibleEntryIds = useMemo(
    () => new Set(displayPlan.visibleEntries.map(entry => entry.id)),
    [displayPlan.visibleEntries]
  );

  const lightboxState = useGalleryPanelLightbox({
    sortedSource: displayPlan.sortedSource,
    storeReady,
    entries,
    searchParams,
    pagination: paginationEnabled
      ? {
          enabled: true,
          page: displayPlan.currentPage,
          pageSize: browse.pageSize,
          experimentGroups: displayPlan.pagingGroups,
          visibleEntryIds,
          setPage: browse.setPage,
        }
      : undefined,
  });

  useEffect(() => {
    if (!storeReady) {
      return;
    }
    if (entries.length > 0) {
      scheduleAfterCommit(() => {
        setGalleryEntriesSettled(true);
      });
      return;
    }
    if (!isGalleryStoreReady()) {
      return;
    }
    let cancelled = false;
    const frameId = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!cancelled) {
          setGalleryEntriesSettled(true);
        }
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
    };
  }, [storeReady, entries.length, setGalleryEntriesSettled]);

  const {
    retryFailedEntries,
    exportCapKeepers,
    archiveThenPurgeRest,
    purgeRestOnly,
    finishPendingArchivePurge,
  } = useGalleryPanelRecovery({
    entries,
    setRequeueStatus: ui.setRequeueStatus,
    removeEntries,
  });

  const selection = useGallerySelection(displayPlan.visibleEntries);

  // The stacks toggle's caption: how many files closed stacks hide, and whether Shots read.
  useEffect(() => {
    if (!showFilters) return;
    setGalleryStacksSummary({
      active: displayPlan.stackingActive,
      hidden: displayPlan.hiddenInStacks,
      stacks: displayPlan.stackCount,
      shotsUnreadable: displayPlan.stackingActive && takeShots === null,
    });
  }, [
    showFilters,
    displayPlan.stackingActive,
    displayPlan.hiddenInStacks,
    displayPlan.stackCount,
    takeShots,
  ]);

  // An opened stack's top stays in view: opening can move the stack to the next page (it pages
  // as one unit), so follow its top there.
  const followStackTopRef = useRef<string | null>(null);
  const { setPage } = browse;
  useEffect(() => {
    const topId = followStackTopRef.current;
    if (!topId || !paginationEnabled) return;
    followStackTopRef.current = null;
    if (displayPlan.visibleEntries.some(entry => entry.id === topId)) return;
    const target = pageForGalleryEntryWithGroups(
      displayPlan.sortedSource,
      displayPlan.pagingGroups,
      topId,
      resolveGalleryPageSize(browse.pageSize, displayPlan.sortedSource.length)
    );
    if (target !== displayPlan.currentPage) setPage(target);
  }, [
    displayPlan.visibleEntries,
    displayPlan.sortedSource,
    displayPlan.pagingGroups,
    displayPlan.currentPage,
    browse.pageSize,
    paginationEnabled,
    setPage,
  ]);

  const { setSelectedIds } = selection;
  const stackInfoById = displayPlan.stackInfoById;
  const toggleStack = useCallback(
    (key: string) => {
      const open = openStackKeys.has(key);
      if (!open) {
        for (const [id, info] of stackInfoById) {
          if (info.key === key && info.isTop) followStackTopRef.current = id;
        }
      }
      setOpenStackKeys(previous => {
        const next = new Set(previous);
        if (open) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [openStackKeys, stackInfoById]
  );

  // Files hidden in a closed stack leave the selection, whatever hid them (closing the stack,
  // Flat → Stacks, a new kept take, a filter forming a stack), so bulk actions reach only what is
  // shown. Adjusted during render (not in an effect) like the deep-link open below.
  const prunedSelection = withoutHiddenStackMembers(
    selection.selectedIds,
    displayPlan.hiddenStackOf
  );
  if (prunedSelection !== selection.selectedIds) setSelectedIds([...prunedSelection]);

  // A link to a file hidden in a closed stack (?lightbox=…) opens that stack, once per link.
  const lightboxLinkId = searchParams.get('lightbox')?.trim() || '';
  const linkStackKey = lightboxLinkId ? displayPlan.hiddenStackOf.get(lightboxLinkId) : undefined;
  const [linkOpenedFor, setLinkOpenedFor] = useState('');
  if (linkStackKey && linkOpenedFor !== lightboxLinkId) {
    setLinkOpenedFor(lightboxLinkId);
    setOpenStackKeys(previous => new Set(previous).add(linkStackKey));
  }

  const { compareHandlers, resetCompare } = useGalleryCompareHandlers({
    selectedEntries: selection.selectedEntries,
    setFavorites,
    setReviewRating,
    toggleFavorite,
    winnerOnlyMarked: experimentToolsHidden,
  });

  const review = useGalleryReview({
    filter,
    visibleEntries: displayPlan.visibleEntries,
    selectedIds: selection.selectedIds,
    setSelectedIds: selection.setSelectedIds,
    selectedIdSet: selection.selectedIdSet,
    setReviewRating,
    toggleFavorite,
    onStatusMessage: ui.setRequeueStatus,
    keyboardEnabled: !lightboxState.lightbox,
  });

  const activeProjectId = useMemo(() => loadActiveProjectId(), []);

  const entriesRef = useRef(entries);
  const entryIdsWithDerivatives = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of entries) {
      if (entry.parentGalleryEntryId) {
        ids.add(entry.parentGalleryEntryId);
      }
    }
    return ids;
  }, [entries]);

  const { onDownloadImage, lightboxSlideChrome } = useGalleryLightboxBindings({
    resolvedLightbox: lightboxState.resolvedLightbox,
    lightboxEntries: lightboxState.lightboxEntries,
    lightboxEntriesRef: lightboxState.lightboxEntriesRef,
    entries,
    entryIdsWithDerivatives,
    selectedIdSet: selection.selectedIdSet,
    selectedIds: selection.selectedIds,
    router,
    handleReviewRating: review.handleReviewRating,
    toggleFavorite,
    toggleSelected: selection.toggleSelected,
    removeEntry,
    setRequeueStatus: ui.setRequeueStatus,
    setCompareOpen: ui.setCompareOpen,
    setFilter,
    applyPlaylistState: lightboxState.applyPlaylistState,
    noteOwnAction: lightboxState.noteOwnAction,
  });

  const { galleryCardActionsRef, bulkExperimentHandlers } = useGalleryPanelActions({
    entriesRef,
    toggleSelected: selection.toggleSelected,
    removeEntry,
    toggleFavorite,
    setRequeueStatus: ui.setRequeueStatus,
    setDownloadError: ui.setDownloadError,
    setFilter,
    setWorkflowEntry: ui.setWorkflowEntry,
    openLightboxForEntryId: lightboxState.openLightboxForEntryId,
    prefetchLightboxForEntryId: lightboxState.prefetchLightboxForEntryId,
    handleReviewRating: review.handleReviewRating,
    pickFor,
    router,
    selectedIds: selection.selectedIds,
    selectedEntries: selection.selectedEntries,
    setSelectedIds: selection.setSelectedIds,
    setProjectIds,
    removeEntries,
    setFavorites,
    setReviewRatings,
    setUserTags,
    setCustomGroups,
    renameCustomGroup,
    deleteCustomGroup,
    customGroups,
    paramAxis: ui.paramAxis,
    filter,
    setLoraExportScope: ui.setLoraExportScope,
    setLoraExportOpen: ui.setLoraExportOpen,
  });

  useLayoutEffect(() => {
    entriesRef.current = entries;
  }, [entries]);

  const renderPlainGalleryCard = useGalleryCardRenderer({
    galleryCardActionsRef,
    compact,
    layout: browse.layout,
    bulkEnabled,
    pickFor,
    selectedIdSet: selection.selectedIdSet,
    filter,
    reviewFocusEntry: review.reviewFocusEntry,
    entryIdsWithDerivatives,
    leanGallery,
  });
  const renderGalleryCard = useCallback(
    (entry: ComfyGalleryEntry) => {
      const card = renderPlainGalleryCard(entry);
      const info = stackInfoById.get(entry.id);
      return info ? createElement(GalleryStackFrame, { info, onToggle: toggleStack }, card) : card;
    },
    [renderPlainGalleryCard, stackInfoById, toggleStack]
  );

  const experimentGridHandlers = useGalleryExperimentGridHandlers({
    experimentWinners: browse.experimentWinners,
    setExperimentWinners: browse.setExperimentWinners,
    setReviewRatings,
    setSelectedIds: selection.setSelectedIds,
    setCompareOpen: ui.setCompareOpen,
    setRequeueStatus: ui.setRequeueStatus,
    galleryCardActionsRef,
    setReviewMode: on =>
      setFilter(previous => ({ ...previous, reviewMode: on ? true : undefined })),
  });

  const showSkeleton = entries.length === 0 && !storeReady;

  return {
    showHeader,
    showFilters,
    compact,
    limit,
    leanGallery,
    leanBulkEnabled,
    experimentToolsHidden,
    showExperimentTools,
    setShowExperimentTools,
    bulkEnabled,
    paginationEnabled,
    pickFor,
    storeReady,
    entries,
    filter,
    setFilter,
    tools,
    models,
    castIds,
    hasPlayChecks,
    userTags,
    customGroups,
    renameCustomGroup,
    deleteCustomGroup,
    removeEntry,
    removeEntries,
    toggleFavorite,
    setFavorites,
    setReviewRatings,
    refreshPending,
    clearAll,
    activeJobs,
    galleryCapWarning,
    galleryStats,
    heldMaxCount,
    activeProjectId,
    projects,
    browse,
    displayPlan,
    lightboxState,
    ui,
    selection,
    compareHandlers,
    resetCompare,
    review,
    onDownloadImage,
    lightboxSlideChrome,
    bulkExperimentHandlers,
    experimentGridHandlers,
    renderGalleryCard,
    retryFailedEntries,
    exportCapKeepers,
    archiveThenPurgeRest,
    purgeRestOnly,
    finishPendingArchivePurge,
    showSkeleton,
    embeddingSearchActive,
    similarSearchActive,
    embeddingSearchLoading,
    similarSearchLoading,
    embeddingSearchUnavailable,
    setReviewRating,
  };
}

export type GalleryPanelOrchestrationCore = ReturnType<typeof useGalleryPanelOrchestrationCore>;
