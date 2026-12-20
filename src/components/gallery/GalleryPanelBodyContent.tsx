'use client';

import GalleryPanelBulkSection from '@/components/gallery/GalleryPanelBulkSection';
import GalleryPanelFiltersSection from '@/components/gallery/GalleryPanelFiltersSection';
import GalleryPanelGridSection from '@/components/gallery/GalleryPanelGridSection';
import GalleryPanelReviewSlot from '@/components/gallery/GalleryPanelReviewSlot';
import GalleryPanelCapSection from '@/components/gallery/GalleryPanelCapSection';
import GalleryPanelModalsSlot from '@/components/gallery/GalleryPanelModalsSlot';
import GalleryPanelLightboxSlot from '@/components/gallery/GalleryPanelLightboxSlot';
import GalleryPanelStatusSection from '@/components/gallery/GalleryPanelStatusSection';
import GalleryPanelAuxiliarySection from '@/components/gallery/GalleryPanelAuxiliarySection';
import GalleryDerivedKindChips from '@/components/gallery/GalleryDerivedKindChips';
import GalleryByFilmSection from '@/components/gallery/GalleryByFilmSection';
import GalleryViewSwitch from '@/components/gallery/GalleryViewSwitch';
import { useGalleryLoraExportConfirm } from '@/hooks/useGalleryLoraExportConfirm';
import type { GalleryPanelBodyProps } from '@/components/gallery/gallery-panel-body-types';
import { useGalleryManageMode } from '@/lib/gallery/manage-mode';
import { useSearchParams } from 'next/navigation';
import { GalleryExperimentToolsProvider } from '@/components/gallery/GalleryExperimentToolsContext';
import { GalleryExperimentToolsSwitch } from '@/components/gallery/GalleryExperimentToolsSwitch';

export default function GalleryPanelBodyContent({
  chrome,
  upload,
  lightbox,
  header,
  status,
  cap,
  auxiliary,
  browse,
  selection,
  bulk,
  modals,
  grid,
  review,
  removeEntries,
  setFavorites,
  setRequeueStatus,
}: GalleryPanelBodyProps) {
  // Browse hides the admin surfaces; Manage shows them (see gallery-manage-mode.ts).
  const manage = useGalleryManageMode();
  const byFilm = useSearchParams().get('view') === 'film';
  const { onLoraExportCancel, onLoraExportConfirm } = useGalleryLoraExportConfirm({
    loraExportScope: modals.loraExportScope,
    selectedEntries: selection.selectedEntries,
    entries: browse.entries,
    setLoraExportOpen: bulk.setLoraExportOpen,
    setRequeueStatus,
  });

  return (
    <GalleryExperimentToolsProvider value={chrome.experimentToolsHidden}>
      <GalleryPanelLightboxSlot
        uploadInputRef={upload.uploadInputRef}
        importDroppedImages={upload.importDroppedImages}
        lightbox={lightbox}
      />

      <GalleryPanelStatusSection
        showHeader={chrome.showHeader}
        compact={chrome.compact}
        limit={chrome.limit}
        uploadInputRef={upload.uploadInputRef}
        header={header}
        requeueStatus={status.requeueStatus}
        pickFor={chrome.pickFor}
      />

      <GalleryPanelCapSection
        showFilters={chrome.showFilters}
        galleryCapWarning={cap.galleryCapWarning}
        capWizardOpen={cap.capWizardOpen}
        setCapWizardOpen={cap.setCapWizardOpen}
        capEvictionPreview={cap.capEvictionPreview}
        entriesLength={browse.entries.length}
        filter={browse.filter}
        setFilter={browse.setFilter}
        exportCapKeepers={cap.exportCapKeepers}
        archiveThenPurgeRest={cap.archiveThenPurgeRest}
        finishPendingArchivePurge={cap.finishPendingArchivePurge}
        purgeRestOnly={cap.purgeRestOnly}
        removeEntries={removeEntries}
        setFavorites={setFavorites}
      />

      <GalleryPanelAuxiliarySection
        showFilters={chrome.showFilters && manage}
        filter={browse.filter}
        duplicateClusters={auxiliary.duplicateClusters}
        duplicateEntriesById={auxiliary.duplicateEntriesById}
        setSelectedIds={selection.setSelectedIds}
        setFilter={browse.setFilter}
        removeEntries={removeEntries}
        setCompareOpen={selection.setCompareOpen}
        showVisionInbox={auxiliary.showVisionInbox}
        visionInboxQueue={auxiliary.visionInboxQueue}
        setReviewRating={auxiliary.setReviewRating}
        setVisionInboxSkipIds={auxiliary.setVisionInboxSkipIds}
        setVisionInboxOpen={auxiliary.setVisionInboxOpen}
      />

      <GalleryPanelFiltersSection
        // Nothing to filter yet — the empty state below says what to do instead.
        showFilters={chrome.showFilters && browse.entries.length > 0}
        leanGallery={chrome.leanGallery}
        pickFor={chrome.pickFor}
        filter={browse.filter}
        setFilter={browse.setFilter}
        entries={browse.entries}
        galleryStats={browse.galleryStats}
        activeJobs={header.activeJobs}
        heldMaxCount={browse.heldMaxCount}
        activeProjectId={browse.activeProjectId}
        projectFilterId={browse.projectFilterId}
        setProjectFilterId={browse.setProjectFilterId}
        refreshPending={browse.refreshPending}
        tools={browse.tools}
        models={browse.models}
        castIds={browse.castIds}
        hasPlayChecks={browse.hasPlayChecks}
        userTags={browse.userTags}
        customGroups={browse.customGroups}
        renameCustomGroup={browse.renameCustomGroup}
        deleteCustomGroup={browse.deleteCustomGroup}
        setRequeueStatus={setRequeueStatus}
        projects={browse.projects}
        sort={browse.sort}
        setSort={browse.setSort}
        pageSize={browse.pageSize}
        setPageSize={browse.setPageSize}
        paginationEnabled={chrome.paginationEnabled}
        embeddingSearchActive={browse.embeddingSearchActive}
        embeddingSearchLoading={browse.embeddingSearchLoading}
        similarSearchLoading={browse.similarSearchLoading}
        embeddingSearchUnavailable={browse.embeddingSearchUnavailable}
        layout={browse.layout}
        setLayout={browse.setLayout}
        density={browse.density}
        setDensity={browse.setDensity}
        totalFiltered={browse.totalFiltered}
        currentPage={browse.currentPage}
        totalPages={browse.totalPages}
        showPagination={browse.showPagination}
        pageRangeStart={browse.pageRangeStart}
        pageRangeEnd={browse.pageRangeEnd}
        slideshowAvailable={lightbox.playlistLength > 1}
        startSlideshow={browse.startSlideshow}
        startFullscreenSlideshow={browse.startFullscreenSlideshow}
        visibleEntries={browse.visibleEntries}
        selectedEntries={selection.selectedEntries}
        retryFailedEntries={browse.retryFailedEntries}
        setPage={browse.setPage}
      />

      {chrome.leanGallery ? (
        <GalleryExperimentToolsSwitch
          show={chrome.showExperimentTools}
          onChange={chrome.setShowExperimentTools}
        />
      ) : null}

      <GalleryPanelBulkSection
        leanGallery={chrome.leanGallery}
        experimentToolsHidden={chrome.experimentToolsHidden}
        leanBulkEnabled={chrome.leanBulkEnabled && manage}
        // Browse: the selection bar appears once something is selected, not before.
        bulkEnabled={chrome.bulkEnabled && (manage || selection.selectedIds.length > 0)}
        visibleEntries={browse.visibleEntries}
        selectedIds={selection.selectedIds}
        selectedEntries={selection.selectedEntries}
        projects={browse.projects}
        paramAxis={bulk.paramAxis}
        setParamAxis={bulk.setParamAxis}
        similarSearchActive={bulk.similarSearchActive}
        clearSelection={selection.clearSelection}
        openCompare={selection.openCompare}
        bulkExperimentHandlers={bulk.bulkExperimentHandlers}
        downloadError={bulk.downloadError}
        filter={browse.filter}
        setFilter={browse.setFilter}
        setLoraExportScope={bulk.setLoraExportScope}
        setLoraExportOpen={bulk.setLoraExportOpen}
        selectAllVisible={selection.selectAllVisible}
      />

      {browse.entries.length > 0 && manage ? (
        <GalleryDerivedKindChips filter={browse.filter} setFilter={browse.setFilter} />
      ) : null}

      <GalleryPanelModalsSlot
        compareOpen={modals.compareOpen}
        selectedEntries={selection.selectedEntries}
        compareHandlers={modals.compareHandlers}
        onCompareClose={() => {
          selection.setCompareOpen(false);
          modals.resetCompare();
        }}
        onOpenPreviewFromCompare={entry => {
          selection.setCompareOpen(false);
          modals.openEntryLightbox(entry, 0);
        }}
        workflowEntry={modals.workflowEntry}
        onWorkflowClose={() => modals.setWorkflowEntry(null)}
        loraExportOpen={modals.loraExportOpen}
        loraExportScope={modals.loraExportScope}
        selectedEntriesForExport={selection.selectedEntries}
        allEntries={browse.entries}
        onLoraExportCancel={onLoraExportCancel}
        onLoraExportConfirm={onLoraExportConfirm}
      />

      {chrome.showFilters && !chrome.pickFor ? <GalleryViewSwitch byFilm={byFilm} /> : null}

      {byFilm && chrome.showFilters && !chrome.pickFor ? (
        <GalleryByFilmSection
          entries={browse.entries}
          filteredEntries={browse.filteredEntries}
          characterId={browse.filter.characterId}
          setCharacterId={castId =>
            browse.setFilter(previous => ({ ...previous, characterId: castId, lookId: undefined }))
          }
        />
      ) : (
        <GalleryPanelGridSection
          visibleEntries={browse.visibleEntries}
          entriesLength={browse.entries.length}
          clearGalleryFilters={browse.clearGalleryFilters}
          onUpload={() => upload.uploadInputRef.current?.click()}
          lineageGroups={grid.lineageGroups}
          collapsedLineageGroups={grid.collapsedLineageGroups}
          toggleLineageGroup={grid.toggleLineageGroup}
          experimentGroups={grid.experimentGroups}
          collapsedExperimentGroups={grid.collapsedExperimentGroups}
          toggleExperimentGroup={grid.toggleExperimentGroup}
          experimentWinners={grid.experimentWinners}
          experimentGridHandlers={grid.experimentGridHandlers}
          layout={browse.layout}
          density={browse.density}
          // Date headings while sorted by date (newest or oldest first).
          dayHeadings={['queued-desc', 'queued-asc', 'completed-desc'].includes(browse.sort)}
          compact={chrome.compact}
          galleryCardGridClass={grid.galleryCardGridClass}
          galleryVirtualGridClass={grid.galleryVirtualGridClass}
          renderGalleryCard={grid.renderGalleryCard}
          showPagination={browse.showPagination}
          currentPage={browse.currentPage}
          totalPages={browse.totalPages}
          totalFiltered={browse.totalFiltered}
          pageRangeStart={browse.pageRangeStart}
          pageRangeEnd={browse.pageRangeEnd}
          setPage={browse.setPage}
          // reviewFocusEntry falls back to the first card even outside review mode —
          // passing it unconditionally scrolled every Gallery load down to the grid.
          scrollToEntryId={
            (browse.filter.reviewMode ? review.reviewFocusEntry?.id : undefined) ??
            browse.filter.focusEntryId?.trim() ??
            null
          }
          derivedKind={browse.filter.derivedKind}
          characterId={browse.filter.characterId}
        />
      )}

      {browse.filter.reviewMode && review.reviewFocusEntry ? (
        <GalleryPanelReviewSlot
          reviewFocusEntry={review.reviewFocusEntry}
          reviewFocusIndex={review.reviewFocusIndex}
          visibleEntries={browse.visibleEntries}
          onReviewRating={review.handleReviewRating}
          onToggleFavorite={review.toggleFavorite}
          onSelectEntry={entryId => selection.setSelectedIds([entryId])}
        />
      ) : null}
    </GalleryExperimentToolsProvider>
  );
}
