'use client';

import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';

/**
 * "Story options": the one control in Story's pinned panel for what is set once or used rarely
 * (Each scene makes, Story settings, Download, Save poster, Start the story over — lib/play/
 * story-panel.ts). A disclosure: a button with aria-expanded / aria-controls, and the options
 * shown under it in the panel. Escape closes it and puts focus back on the button.
 *
 * Controlled (`open` / `onOpenChange`): the panel holds the toggle in its row and the options
 * below it, a full row of their own.
 */
export function StoryOptionsToggle({
  open,
  onOpenChange,
  controlsId,
  fullWidth = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  controlsId: string;
  fullWidth?: boolean;
}) {
  return (
    <Button
      // Secondary: Story's one solid button is picked by story-main-action.ts.
      variant="secondary"
      size={fullWidth ? undefined : 'sm'}
      aria-expanded={open}
      aria-controls={controlsId}
      data-story-options-toggle=""
      data-testid="story-options-toggle"
      className={fullWidth ? 'w-full justify-center' : ''}
      onClick={() => onOpenChange(!open)}
    >
      Story options <span aria-hidden="true">{open ? '▴' : '▾'}</span>
    </Button>
  );
}

export function StoryOptionsPanel({
  id,
  open,
  onOpenChange,
  children,
}: {
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  if (!open) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    onOpenChange(false);
    const toggle = ref.current
      ?.closest('[data-testid="story-beat-picker"]')
      ?.querySelector<HTMLButtonElement>(`[aria-controls="${id}"]`);
    toggle?.focus();
  };
  return (
    <div
      ref={ref}
      id={id}
      role="region"
      aria-label="Story options"
      data-testid="story-options"
      className="space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3"
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
}

/** A stable id for the toggle's aria-controls. */
export function useStoryOptionsId(): string {
  return `story-options-${useId().replace(/:/g, '')}`;
}
