'use client';

import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import {
  changeGalleryTake,
  galleryTakeChangeMessage,
  type GalleryTakeChange,
  type GalleryTakeMarks,
} from '@/lib/gallery/take-marks';
import { pushAppToast } from '@/lib/app/toast';
import { refreshGalleryTakeMarks, useGalleryTakeMarks } from '@/hooks/gallery/useGalleryTakeMarks';

/**
 * One change to a film take from the Gallery, through its Shot (Gallery item 5, PR 1 remainder).
 * Said when nothing was written (the kept take can't be rejected; a note a run wrote is never
 * written over). True when it wrote.
 */
export function applyGalleryTakeChange(
  entry: Pick<ComfyGalleryEntry, 'id' | 'promptId'>,
  change: GalleryTakeChange
): boolean {
  const result = changeGalleryTake(entry, change);
  refreshGalleryTakeMarks();
  const said = galleryTakeChangeMessage(result);
  // Your note isn't lost when it wasn't written: it's in the notice.
  const message =
    said && change.kind === 'note' && change.note.trim()
      ? `${said} Your note: “${change.note.trim()}”`
      : said;
  if (message) pushAppToast({ text: message, tone: 'warning', ttlMs: 8000 });
  return message === null;
}

/** Which take buttons a take shows: Keep unless kept; Reject unless kept or rejected; Restore. */
export function galleryTakeButtons(take: GalleryTakeMarks | undefined): {
  keep: boolean;
  reject: boolean;
  restore: boolean;
} {
  if (!take) return { keep: false, reject: false, restore: false };
  return {
    keep: !take.kept,
    reject: !take.kept && take.review !== 'rejected',
    restore: take.review === 'rejected',
  };
}

/** Keep / Reject / Restore on a film take's card. Nothing for an entry that is no take. */
export function GalleryTakeActions({ entry }: { entry: ComfyGalleryEntry }) {
  const take = useGalleryTakeMarks(entry);
  if (!take || entry.status !== 'completed') return null;
  const buttons = galleryTakeButtons(take);
  return (
    <>
      {buttons.keep ? (
        <button
          type="button"
          className="ui-btn-ghost ui-btn-sm text-xs"
          title="Keep this take on its Shot"
          data-testid="gallery-card-take-keep"
          onClick={() => applyGalleryTakeChange(entry, { kind: 'keep' })}
        >
          Keep
        </button>
      ) : null}
      {buttons.reject ? (
        <button
          type="button"
          className="ui-btn-ghost ui-btn-sm text-xs"
          title="Reject this take on its Shot — Cut never plays it"
          data-testid="gallery-card-take-reject"
          onClick={() => applyGalleryTakeChange(entry, { kind: 'review', review: 'rejected' })}
        >
          Reject
        </button>
      ) : null}
      {buttons.restore ? (
        <button
          type="button"
          className="ui-btn-ghost ui-btn-sm text-xs"
          title="Put this take back as a candidate on its Shot"
          data-testid="gallery-card-take-restore"
          onClick={() => applyGalleryTakeChange(entry, { kind: 'review', review: null })}
        >
          Restore
        </button>
      ) : null}
    </>
  );
}
