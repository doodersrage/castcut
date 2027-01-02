'use client';

import ActionMenu from '@/components/ui/ActionMenu';
import GalleryModeSwitch from '@/components/gallery/GalleryModeSwitch';
import { useGalleryManageMode } from '@/lib/gallery/manage-mode';

import { Button, ButtonLink } from '@/components/ui/Button';
import { CardAction } from '@/components/ui/clickables';
import {
  galleryHandoffHomePath,
  galleryPickPurposeLabel,
  type GalleryHandoffPayload,
} from '@/lib/gallery/handoff';
import type { GalleryCapWarningLevel } from '@/lib/gallery/cap';

export function GalleryPanelHeader({
  activeJobs,
  entriesLength,
  compact,
  limit,
  onRefreshPending,
  onArchiveThenPurge,
  onFinishPendingPurge,
  onPurgeRestOnly,
  onUpload,
  uploading = false,
}: {
  activeJobs: number;
  entriesLength: number;
  compact: boolean;
  limit?: number;
  onRefreshPending: () => void;
  onArchiveThenPurge: () => void;
  onFinishPendingPurge: () => void;
  onPurgeRestOnly: () => void;
  onUpload?: () => void;
  uploading?: boolean;
}) {
  const manage = useGalleryManageMode();
  return (
    // The page header already names and describes the Gallery — only the actions here.
    <div className="flex flex-wrap items-center justify-between gap-4">
      <GalleryModeSwitch />
      <div className="flex flex-wrap gap-2">
        {onUpload ? (
          <CardAction
            label={uploading ? 'Uploading…' : 'Upload images'}
            loading={uploading}
            loadingLabel="Uploading…"
            disabledReason={uploading ? 'Wait for the upload to finish.' : null}
            onClick={onUpload}
          />
        ) : null}
        <button type="button" onClick={onRefreshPending} className="ui-btn-ghost ui-btn-sm text-xs">
          Refresh jobs
        </button>
        {activeJobs > 0 ? (
          <span className="self-center rounded-full border border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] px-2.5 py-1 text-2xs text-[var(--tint-warning-text)]">
            {activeJobs} active
          </span>
        ) : null}
        {entriesLength > 0 && manage ? (
          // Three purge actions sat beside Upload / Refresh as top-level buttons, "Purge rest"
          // in red — rare, destructive steps belong one click deeper.
          <ActionMenu
            label="Clean up"
            testId="gallery-cleanup-menu"
            summaryClassName="ui-btn-ghost ui-btn-sm text-xs"
          >
            <button
              type="button"
              onClick={onArchiveThenPurge}
              className="ui-btn-ghost ui-btn-sm w-full !justify-start text-xs !text-[var(--text-secondary)] hover:!text-[var(--tint-danger-text)]"
              data-testid="gallery-archive-purge"
            >
              Archive & purge
            </button>
            <button
              type="button"
              onClick={onFinishPendingPurge}
              className="ui-btn-ghost ui-btn-sm w-full !justify-start text-xs !text-[var(--text-secondary)] hover:!text-[var(--tint-danger-text)]"
              data-testid="gallery-finish-purge"
            >
              Finish purge
            </button>
            <button
              type="button"
              onClick={onPurgeRestOnly}
              className="ui-btn-ghost ui-btn-sm w-full !justify-start text-xs text-[var(--tint-danger-text)]"
              data-testid="gallery-purge-rest"
            >
              Purge rest
            </button>
          </ActionMenu>
        ) : null}
        {!compact && limit && entriesLength > limit ? (
          <ButtonLink href="/gallery" size="sm">
            View all
          </ButtonLink>
        ) : null}
      </div>
    </div>
  );
}

export function GalleryPickDock({ pickFor }: { pickFor: GalleryHandoffPayload['target'] }) {
  return (
    <div className="ui-gallery-dock sticky top-[calc(var(--header-offset,0px)+0.5rem)] z-20 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-medium text-[var(--text-primary)]">
          Choosing {galleryPickPurposeLabel(pickFor)}
        </p>
        <p className="type-caption text-[var(--text-secondary)]">
          Click a completed still image to send it back. Video clips are skipped.
        </p>
      </div>
      <ButtonLink href={galleryHandoffHomePath(pickFor)} variant="ghost" size="sm">
        Cancel
      </ButtonLink>
    </div>
  );
}

export function GalleryCapWarningBanner({
  level,
  message,
  onShowAtRisk,
  onExportKeepers,
  onOpenCleanup,
}: {
  level: GalleryCapWarningLevel;
  message: string;
  onShowAtRisk: () => void;
  onExportKeepers: () => void;
  onOpenCleanup?: () => void;
}) {
  return (
    <div
      data-testid="gallery-cap-warning"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
        level === 'urgent'
          ? 'border-[var(--tint-danger-border)] bg-[var(--tint-danger-bg)] text-[var(--tint-danger-text)]'
          : 'border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] text-[var(--tint-warning-text)]'
      }`}
    >
      <p className="min-w-0 flex-1">{message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          type="button"
          onClick={onShowAtRisk}
          className="rounded-xl border-current/30 bg-[var(--bg-hover)] px-2.5 py-1 text-2xs font-medium text-inherit transition hover:bg-[var(--bg-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
        >
          Show at-risk
        </Button>
        <Button
          variant="outline"
          type="button"
          onClick={onExportKeepers}
          className="rounded-xl border-current/30 bg-[var(--bg-hover)] px-2.5 py-1 text-2xs font-medium text-inherit transition hover:bg-[var(--bg-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
        >
          Export keepers
        </Button>
        {onOpenCleanup ? (
          <Button
            variant="outline"
            type="button"
            onClick={onOpenCleanup}
            className="rounded-xl border-current/30 bg-[var(--bg-hover)] px-2.5 py-1 text-2xs font-medium text-inherit transition hover:bg-[var(--bg-active)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
          >
            Cleanup
          </Button>
        ) : null}
      </div>
    </div>
  );
}
