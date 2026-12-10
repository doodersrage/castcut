'use client';

import { Button } from '@/components/ui/Button';
/**
 * "Not used anywhere" (Gallery brief item 3, 2026-12-10): the files no Shot, Cut version, film,
 * plate, room or reference uses. The answer is the server's (usage-client.ts); while it is
 * being asked, or when it can't be had, the note says so and nothing is shown as unused.
 */
import { FilterChip } from '@/components/gallery/GalleryFilterChip';
import { useGalleryUsageState } from '@/hooks/gallery/useGalleryUsage';
import type { ComfyGalleryFilter } from '@/lib/gallery/comfyui-gallery';
import { GALLERY_USAGE_UNTRACED_NOTE, refreshGalleryUsage } from '@/lib/gallery/usage-client';

export default function GalleryUnusedFilter({
  filter,
  setFilter,
  shown,
}: {
  filter: ComfyGalleryFilter;
  setFilter: (patch: (previous: ComfyGalleryFilter) => ComfyGalleryFilter) => void;
  /** Files the filter shows now. */
  shown: number;
}) {
  const on = Boolean(filter.unusedOnly);
  const state = useGalleryUsageState(on);
  // This app has no such check (Prompt Studio): no filter.
  if (state.status === 'unavailable' && state.absent) return null;
  return (
    <div className="space-y-1.5" data-testid="gallery-unused-filter">
      <FilterChip
        active={on}
        label="Not used anywhere"
        testId="gallery-filter-unused"
        onClick={() =>
          setFilter(previous => ({
            ...previous,
            unusedOnly: previous.unusedOnly ? undefined : true,
          }))
        }
      />
      {on ? (
        <div
          className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 type-caption text-[var(--text-secondary)]"
          data-testid="gallery-unused-note"
          role="status"
        >
          {state.status === 'ready' ? (
            <p>
              {shown === 1 ? '1 file' : `${shown} files`} not used by any Shot, Cut version, film,
              plate or reference.
              {!state.complete || state.maybeBehind
                ? ' This may be missing places: your latest changes may not have reached the server yet.'
                : ''}
            </p>
          ) : state.status === 'unavailable' ? (
            <p data-testid="gallery-unused-unavailable">
              Couldn’t check where files are used: {state.reason} Nothing is shown as unused.
            </p>
          ) : (
            <p>Checking where files are used…</p>
          )}
          <p>{GALLERY_USAGE_UNTRACED_NOTE}</p>
          {state.status === 'ready' || state.status === 'unavailable' ? (
            <Button
              variant="link"
              type="button"
              onClick={() => void refreshGalleryUsage()}
              data-testid="gallery-unused-recheck"
            >
              Check again
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
