'use client';

import { Button } from '@/components/ui/Button';
import { useId, useState } from 'react';

/**
 * Short's setup, folded once the short has moments (owner brief 2026-12-11, "the moments come
 * first"): the idea box, the plan bar, the "Held across the short" chips and the Look & clothing
 * row hide behind one line above the cards, opened on click (or Enter / Space). A short without
 * moments shows its setup as before, with no line.
 *
 * Not remembered: each visit to a short with moments starts folded. The regions stay mounted
 * (hidden), so what is typed or picked inside keeps its state while folded. A player who starts
 * in the open setup (types an idea on a new short) keeps it open when the moments arrive.
 */
export function useShortSetupDisclosure(hasMoments: boolean) {
  const baseId = useId();
  // null: follow the short (folded with moments); true / false: the player's own choice.
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = !hasMoments || (choice ?? false);
  // The setup's parts sit apart on the page (the undo and set-aside notices stay in view between
  // them): the idea and plan bar, the chips and clothing row, and Advanced's drawer.
  const ids = [`${baseId}-plan`, `${baseId}-held`, `${baseId}-advanced`] as const;
  // Open, each part's blocks keep the page's own spacing: `contents` in a flex gap (desk's
  // board), a plain block in a space-y stack.
  const regionProps = (part: 'plan' | 'held' | 'advanced', className = 'contents') => ({
    id: ids[part === 'plan' ? 0 : part === 'held' ? 1 : 2],
    hidden: !open,
    className: className || undefined,
    onFocus: () => {
      if (!hasMoments && choice === null) setChoice(true);
    },
  });
  return {
    open,
    /** The line shows only once there are moments. */
    folds: hasMoments,
    controls: ids.join(' '),
    toggle: () => setChoice(!open),
    /** Open the setup (a note's link to the Advanced drawer inside it). */
    show: () => setChoice(true),
    regionProps,
  };
}

export default function ShortSetupLine({
  disclosure,
  parts,
  className = '',
}: {
  disclosure: ReturnType<typeof useShortSetupDisclosure>;
  /** "Idea", "4 moments", "Mixed time"… (short-setup.ts). */
  parts: string[];
  className?: string;
}) {
  if (!disclosure.folds) return null;
  const text = parts.join(' · ');
  return (
    <Button
      variant="plain"

      className={`flex w-full min-w-0 items-center gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-left transition hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] ${className}`.trim()}
      aria-expanded={disclosure.open}
      aria-controls={disclosure.controls}
      title={disclosure.open ? 'Fold the setup away' : `${text} — click to change`}
      data-testid="short-setup-line"
      data-open={disclosure.open ? 'true' : 'false'}
      onClick={disclosure.toggle}
    >
      <span className="type-caption min-w-0 flex-1 truncate text-[var(--text-secondary)]">
        {text}
      </span>
      <span className="type-caption shrink-0 font-medium text-[var(--accent-text)]" aria-hidden>
        {disclosure.open ? '▾ Hide' : '▸ Edit'}
      </span>
      <span className="sr-only">{disclosure.open ? 'Hide the setup' : 'Edit the setup'}</span>
    </Button>
  );
}
