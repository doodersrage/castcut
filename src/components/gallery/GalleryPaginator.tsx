'use client';

import { StepButton } from '@/components/ui/clickables';

export type GalleryPaginatorProps = {
  page: number;
  totalPages: number;
  totalItems: number;
  /** Inclusive 1-based index of the first item on this page (weighted pagination aware). */
  rangeStart: number;
  /** Inclusive 1-based index of the last item on this page (weighted pagination aware). */
  rangeEnd: number;
  onPageChange: (page: number) => void;
};

export default function GalleryPaginator({
  page,
  totalPages,
  totalItems,
  rangeStart,
  rangeEnd,
  onPageChange,
}: GalleryPaginatorProps) {
  return (
    <div className="ui-gallery-dock flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p className="type-caption leading-wider text-[var(--text-muted)]">
        {rangeStart}–{rangeEnd} of {totalItems}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <StepButton
          size="sm"
          disabledReason={page <= 1 ? 'Already on the first page.' : undefined}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </StepButton>
        <span className="type-caption tabular-nums text-[var(--text-muted)]">
          Page {page} of {totalPages}
        </span>
        <StepButton
          size="sm"
          disabledReason={page >= totalPages ? 'Already on the last page.' : undefined}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </StepButton>
      </div>
    </div>
  );
}
