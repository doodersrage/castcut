'use client';

import { useSyncExternalStore } from 'react';
import { SegmentedControl } from '@/components/ui/ToolPageShell';
import { useGalleryStacksMode } from '@/hooks/gallery/useGalleryStacks';
import { GALLERY_STACKS_SHOTS_UNREADABLE } from '@/lib/gallery/stacks';
import {
  getGalleryStacksSummary,
  getGalleryStacksSummaryServer,
  saveGalleryStacksMode,
  subscribeGalleryStacks,
  type GalleryStacksMode,
} from '@/lib/gallery/stack-view';

/**
 * Stacks or Flat (Gallery item 4): a Shot's takes and a picture's versions in one stack each, or
 * every file on its own. Remembered in this browser. The caption says how many files closed
 * stacks hide, so nothing leaves the grid without a count.
 */
export function GalleryStacksToggle() {
  const mode = useGalleryStacksMode();
  const summary = useSyncExternalStore(
    subscribeGalleryStacks,
    getGalleryStacksSummary,
    getGalleryStacksSummaryServer
  );
  return (
    <>
      <SegmentedControl
        aria-label="Stacks"
        value={mode}
        onChange={value => saveGalleryStacksMode(value as GalleryStacksMode)}
        options={[
          { value: 'stacked', label: 'Stacks', testId: 'gallery-stacks-stacked' },
          { value: 'flat', label: 'Flat', testId: 'gallery-stacks-flat' },
        ]}
      />
      {mode === 'stacked' && summary.active && summary.hidden > 0 ? (
        <p
          className="shrink-0 type-caption text-[var(--text-muted)]"
          data-testid="gallery-stacks-hidden"
        >
          {summary.hidden} more in {summary.stacks} closed{' '}
          {summary.stacks === 1 ? 'stack' : 'stacks'}
        </p>
      ) : null}
      {mode === 'stacked' && summary.shotsUnreadable ? (
        <p
          role="status"
          className="shrink-0 type-caption text-[var(--tint-warning-text)]"
          data-testid="gallery-stacks-unreadable"
        >
          {GALLERY_STACKS_SHOTS_UNREADABLE}
        </p>
      ) : null}
    </>
  );
}
