'use client';

import type { RefObject } from 'react';
import { GalleryPanelHeader, GalleryPickDock } from '@/components/gallery/GalleryPanelChrome';
import StatusToastStrip from '@/components/ui/StatusToastStrip';
import type { GalleryHandoffPayload } from '@/lib/gallery/handoff';
import { toneForStatusText } from '@/lib/app/status-progress';
import { useImportCheckProgressLine } from '@/hooks/gallery/useImportCheckProgress';
import GalleryExplicitHeldSection from '@/components/gallery/GalleryExplicitHeldSection';

type GalleryPanelStatusSectionProps = {
  showHeader: boolean;
  compact: boolean;
  limit?: number;
  uploadInputRef: RefObject<HTMLInputElement | null>;
  header: {
    activeJobs: number;
    entriesLength: number;
    uploadingImages: boolean;
    onRefreshPending: () => void;
    onArchiveThenPurge: () => void;
    onFinishPendingPurge: () => void;
    onPurgeRestOnly: () => void;
  };
  requeueStatus: string | null;
  pickFor: GalleryHandoffPayload['target'] | null;
};

export default function GalleryPanelStatusSection({
  showHeader,
  compact,
  limit,
  uploadInputRef,
  header,
  requeueStatus,
  pickFor,
}: GalleryPanelStatusSectionProps) {
  // Imported pictures checked in the background: shown here (Checking… on each card) meanwhile.
  const importChecks = useImportCheckProgressLine();
  return (
    <>
      {showHeader ? (
        <GalleryPanelHeader
          activeJobs={header.activeJobs}
          entriesLength={header.entriesLength}
          compact={compact}
          limit={limit}
          onRefreshPending={header.onRefreshPending}
          onArchiveThenPurge={header.onArchiveThenPurge}
          onFinishPendingPurge={header.onFinishPendingPurge}
          onPurgeRestOnly={header.onPurgeRestOnly}
          onUpload={() => uploadInputRef.current?.click()}
          uploading={header.uploadingImages}
        />
      ) : null}

      {requeueStatus ? (
        <div data-testid="gallery-requeue-status">
          <StatusToastStrip
            notes={[
              {
                id: 'gallery-requeue',
                text: requeueStatus,
                tone: toneForStatusText(requeueStatus),
              },
            ]}
          />
        </div>
      ) : null}

      {importChecks ? (
        <div data-testid="gallery-import-check-progress" role="status">
          <StatusToastStrip
            notes={[{ id: 'gallery-import-checks', text: importChecks, tone: 'info' }]}
          />
        </div>
      ) : null}

      {/* The administrator's explicit holds (adult content off): nothing for anyone else. */}
      {showHeader && !compact ? <GalleryExplicitHeldSection /> : null}

      {pickFor ? <GalleryPickDock pickFor={pickFor} /> : null}
    </>
  );
}
