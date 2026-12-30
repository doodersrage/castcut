'use client';

import { Button } from '@/components/ui/Button';
import GalleryPlayChecksBadge from '@/components/gallery/GalleryPlayChecksBadge';
import { GalleryTakeBadges } from '@/components/gallery/GalleryTakeBadges';
import type { AestheticScoreResult } from '@/lib/vision/aesthetic-score';
import type { ComfyGalleryEntry, GalleryLayoutMode } from '@/lib/gallery/comfyui-gallery';
import { CustomGroupBadge, statusLabel, statusTone } from '@/components/gallery/galleryCardStatus';
import { hasLocalStoredWorkflow } from '@/lib/gallery/comfyui-gallery';
import { isGalleryEntryPendingImport } from '@/lib/gallery/adult-check';

type Props = {
  entry: ComfyGalleryEntry;
  layout: GalleryLayoutMode;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelected?: (event?: { shiftKey?: boolean }) => void;
  previewUrl: string | null;
  onToggleFavorite: () => void;
  onCustomGroupClick?: (group: string) => void;
  primaryMediaKind: ReturnType<
    typeof import('@/lib/gallery/comfyui-gallery').galleryEntryPrimaryMediaKind
  >;
  aestheticScore: AestheticScoreResult;
  aestheticBusy: boolean;
  scoreWithVision: () => void;
};

export function GalleryCardTopChrome({
  entry,
  layout,
  selectable,
  selected,
  onToggleSelected,
  previewUrl,
  onToggleFavorite,
  onCustomGroupClick,
  primaryMediaKind,
  aestheticScore,
  aestheticBusy,
  scoreWithVision,
}: Props) {
  if (layout === 'list') {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {/* data-on-media: solid backing — the translucent tint vanished over bright photos.
            Only a state worth a look: "Done" sat on every finished picture (2026-11-05). */}
        {entry.status === 'completed' ? null : (
          <span
            className="ui-badge"
            data-tone={statusTone(entry.status)}
            data-size="xs"
            data-on-media="true"
            data-upper="true"
          >
            {statusLabel(entry.status, entry)}
          </span>
        )}
        {/* An import still being checked (listed for its owner only; it can't leave the app). */}
        {isGalleryEntryPendingImport(entry) ? (
          <span
            className="ui-badge"
            data-tone="warning"
            data-size="xs"
            data-on-media="true"
            data-testid="gallery-card-checking"
            title="Imported — the adult check hasn't looked at it yet. Only you see it, and it can't be exported or shared until it passes."
          >
            Checking…
          </span>
        ) : null}
        {entry.reviewRating ? (
          <span className="ui-badge" data-tone="accent" data-size="xs" data-on-media="true">
            {entry.reviewRating}★
          </span>
        ) : null}
        <GalleryPlayChecksBadge entry={entry} />
        <GalleryTakeBadges entry={entry} onMedia />
        {entry.customGroup?.trim() ? (
          <CustomGroupBadge
            name={entry.customGroup.trim()}
            onClick={onCustomGroupClick}
            pointerEvents
          />
        ) : null}
        {/* Not `contents` — opacity does not apply to a display:contents box, so these
            "hover only" chips showed on every card. Touch screens (no hover) always show them. */}
        <span className="inline-flex flex-wrap items-center gap-1.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100">
          {entry.reviewNote?.trim() ? (
            <span
              className="ui-badge !inline-block max-w-[9rem] truncate"
              data-size="xs"
              data-on-media="true"
              title={entry.reviewNote.trim()}
              data-testid="gallery-card-review-note"
            >
              Note
            </span>
          ) : null}
          {hasLocalStoredWorkflow(entry) ? (
            <span
              className="ui-badge"
              data-size="xs"
              data-on-media="true"
              title="Stored workflow JSON available for exact replay"
            >
              Exact graph
            </span>
          ) : entry.workflowJsonOmitted ? (
            <span
              className="ui-badge"
              data-size="xs"
              data-on-media="true"
              title="Graph was pruned (age/size budget) or too large to store"
            >
              Graph pruned
            </span>
          ) : null}
          {primaryMediaKind === 'video' ? (
            <span className="ui-badge" data-size="xs" data-on-media="true">
              {entry.sourceImageUrl?.trim() ? 'I2V' : 'Video'}
            </span>
          ) : null}
          {entry.status === 'completed' && !entry.reviewRating ? (
            <button
              type="button"
              disabled={!previewUrl || aestheticBusy}
              onClick={() => void scoreWithVision()}
              className="ui-badge pointer-events-auto"
              data-size="xs"
              data-on-media="true"
              title={
                !previewUrl
                  ? 'No preview available to score.'
                  : aestheticScore.notes.join(' · ') ||
                    'Click to score with vision LLM (falls back to heuristic)'
              }
            >
              {aestheticBusy
                ? '…'
                : `${aestheticScore.score}${aestheticScore.method === 'vision' ? '★' : ''}`}
            </button>
          ) : null}
        </span>
      </div>

      <div
        className={`pointer-events-auto flex items-center gap-1 ${
          layout === 'dense' && !entry.favorite
            ? 'opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100'
            : ''
        }`}
      >
        {selectable ? (
          <label
            className={`flex h-8 w-8 items-center justify-center rounded-full border backdrop-blur transition ${
              selected
                ? 'border-[var(--accent-border)] bg-[var(--accent-muted)]'
                : 'border-[var(--border-default)]/70 bg-[var(--bg-base)]/80 hover:border-[var(--border-default)]'
            }`}
            onClick={event => event.stopPropagation()}
          >
            <input
              type="checkbox"
              checked={selected ?? false}
              onChange={event => {
                onToggleSelected?.({
                  shiftKey:
                    'shiftKey' in event.nativeEvent &&
                    Boolean((event.nativeEvent as MouseEvent).shiftKey),
                });
              }}
              aria-label="Select entry"
              data-gallery-select
              className="h-3.5 w-3.5 rounded border-[var(--border-default)] bg-[var(--bg-base)] accent-[var(--accent)]"
            />
          </label>
        ) : null}
        <Button
          variant="plain"
          type="button"
          onClick={onToggleFavorite}
          title={entry.favorite ? 'Remove favorite (F)' : 'Add favorite (F)'}
          data-gallery-fav
          className={`flex h-8 w-8 items-center justify-center rounded-full border text-sm backdrop-blur transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${
            entry.favorite
              ? 'border-[var(--tint-warning-border)] bg-[var(--tint-warning-bg)] text-[var(--tint-warning-text)] hover:bg-[var(--tint-warning-bg)]'
              : 'border-[var(--border-default)]/70 bg-[var(--bg-base)]/80 text-[var(--text-muted)] hover:border-[var(--tint-warning-border)] hover:text-[var(--tint-warning-text)]'
          }`}
        >
          {entry.favorite ? '★' : '☆'}
        </Button>
      </div>
    </div>
  );
}
