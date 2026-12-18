'use client';

import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import { useGalleryTakeMarks } from '@/hooks/gallery/useGalleryTakeMarks';

/**
 * A film take's own marks on its Gallery card (Gallery item 5, PR 1 remainder): its Shot's
 * stars (when the entry has none of its own), Kept, Rejected, its note, and "Looks wrong" (the
 * Short board's verdict, kept on the entry as the check-quality panel's labelled set).
 */
export function GalleryTakeBadges({
  entry,
  onMedia = false,
}: {
  entry: ComfyGalleryEntry;
  onMedia?: boolean;
}) {
  const take = useGalleryTakeMarks(entry);
  const looksWrong = entry.playerVerdict?.verdict === 'looks-wrong';
  if (!take && !looksWrong) return null;
  const media = onMedia ? { 'data-on-media': 'true' } : {};
  const note = take?.note?.trim();
  return (
    <>
      {take?.stars && !entry.reviewRating ? (
        <span
          className="ui-badge"
          data-tone="accent"
          data-size="xs"
          {...media}
          title="Rated on its Shot"
          data-testid="gallery-card-take-stars"
        >
          {take.stars}★
        </span>
      ) : null}
      {take?.kept ? (
        <span
          className="ui-badge"
          data-tone="success"
          data-size="xs"
          {...media}
          title="The kept take on its Shot"
          data-testid="gallery-card-take-kept"
        >
          Kept
        </span>
      ) : null}
      {take?.review === 'rejected' ? (
        <span
          className="ui-badge"
          data-tone="danger"
          data-size="xs"
          {...media}
          title="Rejected on its Shot — Cut never plays it"
          data-testid="gallery-card-take-rejected"
        >
          Rejected
        </span>
      ) : null}
      {looksWrong ? (
        <span
          className="ui-badge"
          data-tone="warning"
          data-size="xs"
          {...media}
          title="Marked “Looks wrong” on the Short board"
          data-testid="gallery-card-looks-wrong"
        >
          Looks wrong
        </span>
      ) : null}
      {note ? (
        <span
          className="ui-badge !inline-block max-w-[9rem] truncate"
          data-size="xs"
          {...media}
          title={note}
          data-testid="gallery-card-take-note"
        >
          Note · {note}
        </span>
      ) : null}
    </>
  );
}
