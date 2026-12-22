'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import {
  galleryStackBadgeLabel,
  galleryStackBadgeText,
  type GalleryStackInfo,
} from '@/lib/gallery/stacks';

/**
 * A card in a stack (Gallery item 4): a closed stack's top shows "Stack · 5" (a press opens it),
 * an open stack's members "Stack · 2 of 5" (a press closes it), and a closed top sits on a
 * second sheet so it reads as a pile. The badge names the Shot, never a member's picture.
 */
export default function GalleryStackFrame({
  info,
  onToggle,
  children,
}: {
  info: GalleryStackInfo;
  onToggle: (key: string) => void;
  children?: ReactNode;
}) {
  const pile = !info.open;
  return (
    <div
      className="relative"
      data-testid="gallery-stack"
      data-stack-key={info.key}
      data-stack-open={info.open ? 'true' : 'false'}
    >
      {pile ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-2 -bottom-1.5 top-1.5 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-elevated)]"
        />
      ) : null}
      <div
        className={`relative${info.open ? ' rounded-2xl ring-1 ring-[var(--accent-border)]' : ''}`}
      >
        {children}
      </div>
      <Button
        variant="plain"
        type="button"
        onClick={() => onToggle(info.key)}
        aria-label={galleryStackBadgeLabel(info)}
        aria-expanded={info.open}
        title={info.kind === 'shot' ? `Shot: ${info.label}` : 'Versions of one picture'}
        data-testid={info.isTop ? 'gallery-stack-badge' : 'gallery-stack-member-badge'}
        className="absolute left-1/2 top-2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full border border-white/15 bg-black/65 px-2 py-0.5 text-3xs font-medium text-white/95 backdrop-blur-sm transition hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
      >
        {galleryStackBadgeText(info)}
      </Button>
    </div>
  );
}
