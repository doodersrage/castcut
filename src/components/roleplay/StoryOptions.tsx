'use client';

import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import StoryClearButton from '@/components/roleplay/StoryClearButton';
import { Button } from '@/components/ui/Button';

/**
 * "Story options": the one control in Story's pinned panel for what is set once or used rarely
 * (Each scene makes, Story settings, Download, Save poster, Start the story over — lib/play/
 * story-panel.ts). A disclosure: a button with aria-expanded / aria-controls. Escape closes it
 * and puts focus back on the button. It never opens by itself (owner, 2026-12-12: the end of a
 * story shows StoryEndLine under the picture instead).
 *
 * Controlled (`open` / `onOpenChange`). On a desk (`menu`) the options are a compact menu sized
 * to its rows and anchored to the button, so they can't cover the picture; on a phone the panel
 * isn't pinned and they open in place under the button.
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

const MENU_GAP = 8;

/** Place the menu by its button: above it when there is more room above (the pinned panel). */
function placeMenu(menu: HTMLElement, toggle: HTMLElement): void {
  const box = toggle.getBoundingClientRect();
  const viewWidth = document.documentElement.clientWidth;
  const viewHeight = window.innerHeight;
  const roomAbove = box.top - MENU_GAP * 2;
  const roomBelow = viewHeight - box.bottom - MENU_GAP * 2;
  const up = roomAbove >= roomBelow;
  menu.style.maxHeight = `${Math.max(120, up ? roomAbove : roomBelow)}px`;
  const width = Math.min(menu.offsetWidth, viewWidth - MENU_GAP * 2);
  const left = Math.max(MENU_GAP, Math.min(box.right - width, viewWidth - width - MENU_GAP));
  menu.style.left = `${Math.round(left)}px`;
  if (up) {
    menu.style.top = 'auto';
    menu.style.bottom = `${Math.round(viewHeight - box.top + MENU_GAP)}px`;
  } else {
    menu.style.bottom = 'auto';
    menu.style.top = `${Math.round(box.bottom + MENU_GAP)}px`;
  }
}

export function StoryOptionsPanel({
  id,
  open,
  onOpenChange,
  menu = false,
  children,
}: {
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Desk: a compact menu anchored to the button (a popover, over the page), not a full row. */
  menu?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!menu || !open || !node) return;
    const toggle = document.querySelector<HTMLElement>(`[aria-controls="${id}"]`);
    // The top layer: the pinned panel scrolls (overflow) and would clip a menu inside it.
    if (typeof node.showPopover === 'function' && !node.matches(':popover-open')) {
      node.showPopover();
    }
    const place = () => {
      if (toggle) placeMenu(node, toggle);
    };
    place();
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    resize?.observe(node);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    // A click elsewhere closes it, as a menu does; not one in a dialog it opened (Start over).
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || node.contains(target) || toggle?.contains(target)) return;
      if (target.closest('[role="dialog"], [role="alertdialog"]')) return;
      onOpenChange(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    // Escape closes it from anywhere, the button included, and focus goes back to the button.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onOpenChange(false);
      toggle?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      resize?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [menu, open, id, onOpenChange]);

  if (!open) return null;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    onOpenChange(false);
    document.querySelector<HTMLElement>(`[aria-controls="${id}"]`)?.focus();
  };
  const surface =
    'space-y-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3';
  return (
    <div
      ref={ref}
      id={id}
      role="region"
      aria-label="Story options"
      data-testid="story-options"
      popover={menu ? 'manual' : undefined}
      className={
        menu
          ? `${surface} ui-sticky-surface fixed inset-auto z-50 m-0 w-max max-w-[min(24rem,calc(100vw-1rem))] overflow-y-auto text-[var(--text-primary)] shadow-lg`
          : surface
      }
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

/**
 * Under the picture once the ending is picked (owner, 2026-12-12): "Story finished · Download ·
 * Start over", the two things left to do, without opening Story options. Download is the same
 * action as the one in Story options; Start over is the same question (it asks first), in the
 * destructive style and away from Undo. Phone Story has no Download (it never had one).
 */
export function StoryEndLine({
  download,
  onStartOver,
  busy = false,
  touch = false,
}: {
  download?: { onClick: () => void; loading?: boolean; disabled?: boolean } | null;
  onStartOver: () => void;
  busy?: boolean;
  /** Phone: 44 px targets. */
  touch?: boolean;
}) {
  // Download and Start over look alike (same size, weight and padding), Start over in red.
  const action = `inline-flex items-center justify-center rounded-[var(--radius-sm)] px-1.5 text-[0.8125rem] font-medium ${
    touch ? 'min-h-11 min-w-11' : 'min-h-9'
  }`;
  return (
    // One row on a desk, even past the picture's width (into the room under the strip): the
    // picture leaves exactly one row for it above the pinned panel (--story-end-line).
    <p
      className="mx-auto flex max-w-[30rem] flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.8125rem] text-[var(--text-muted)] lg:mx-0 lg:w-max lg:max-w-none lg:flex-nowrap lg:whitespace-nowrap"
      data-testid="story-end-line"
    >
      <span className="font-medium text-[var(--text-primary)]">Story finished</span>
      {download ? (
        <>
          <span aria-hidden="true">·</span>
          <Button
            variant="plain"
            className={`${action} text-[var(--accent-text)]`}
            loading={download.loading}
            loadingLabel="Packing story"
            disabled={download.disabled}
            data-testid="story-end-download"
            onClick={download.onClick}
          >
            Download
          </Button>
        </>
      ) : null}
      <span aria-hidden="true">·</span>
      <StoryClearButton
        variant="danger-text"
        className={action}
        disabled={busy}
        data-testid="story-end-start-over"
        onClick={onStartOver}
      >
        Start over…
      </StoryClearButton>
    </p>
  );
}
