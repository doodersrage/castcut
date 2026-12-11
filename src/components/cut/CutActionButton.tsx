'use client';

/**
 * A Cut action that can say why it can't apply. With a `reason` the button stays focusable but
 * is `aria-disabled` (a native `disabled` button leaves the tab order and can't show anything),
 * ignores click, Enter and Space, and shows the reason in a tooltip linked by aria-describedby:
 * on hover (it can be hovered itself), on keyboard focus, and on a tap on touch screens. Escape
 * closes it, and only then is the key kept from Cut's own shortcuts (Esc also ends an audition).
 * Without a reason it is the app's Button as given, `title` included. The tooltip's test id is
 * the button's plus `-reason`.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import { Button } from '@/components/ui/Button';
import ModalPortal from '@/components/ui/ModalPortal';
import { Z_INDEX } from '@/components/ui/z-index';

type CutActionButtonProps = ComponentProps<typeof Button> & {
  /** Why the action can't apply now; null or empty: it can. */
  reason?: string | null;
  'data-testid'?: string;
};

/** A short wait before closing, so the pointer can cross from the button onto the tooltip. */
const CLOSE_DELAY_MS = 120;

export default function CutActionButton({
  reason,
  className = '',
  'data-testid': testId,
  title,
  disabled,
  onClick,
  onKeyDown,
  onFocus,
  onBlur,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  ...props
}: CutActionButtonProps) {
  const blocked = Boolean(reason);
  const tipId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // A reason that went away takes its tooltip with it.
  const shown = blocked && open;
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const closeTimer = useRef<number | null>(null);
  /** The pointer that pressed the button last ('' for the keyboard). */
  const pointerType = useRef('');

  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const show = useCallback(() => {
    cancelClose();
    setOpen(true);
  }, [cancelClose]);
  const hideSoon = useCallback(() => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  }, [cancelClose]);
  useEffect(() => cancelClose, [cancelClose]);

  // Escape closes it first (capture, before Cut's window keys); a press elsewhere closes it too.
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      cancelClose();
      setOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target) || tipRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [cancelClose, shown]);

  // Under the button (above it near the bottom of the screen), kept on screen. Fixed on the
  // body, so the scrolling inspector does not clip it.
  useLayoutEffect(() => {
    if (!shown) return;
    const update = () => {
      const button = buttonRef.current;
      if (!button) return;
      const rect = button.getBoundingClientRect();
      const tipWidth = tipRef.current?.offsetWidth || 240;
      const tipHeight = tipRef.current?.offsetHeight || 40;
      const below = rect.bottom + 4;
      const top =
        below + tipHeight > window.innerHeight - 8 ? Math.max(8, rect.top - 4 - tipHeight) : below;
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - tipWidth - 8));
      setPlace({ top, left });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [shown, reason]);

  // One <button> either way, so focus stays on it when the reason comes or goes.
  return (
    <>
      <Button
        {...props}
        ref={buttonRef}
        data-testid={testId}
        title={blocked ? undefined : title}
        disabled={blocked ? undefined : disabled}
        aria-disabled={blocked ? 'true' : undefined}
        aria-describedby={blocked ? tipId : props['aria-describedby']}
        className={blocked ? `cursor-not-allowed opacity-[0.45] ${className}` : className}
        onPointerDown={event => {
          pointerType.current = event.pointerType;
          onPointerDown?.(event);
        }}
        onPointerEnter={event => {
          if (blocked && event.pointerType !== 'touch') show();
          onPointerEnter?.(event);
        }}
        onPointerLeave={event => {
          if (blocked && event.pointerType !== 'touch') hideSoon();
          onPointerLeave?.(event);
        }}
        onFocus={event => {
          // Keyboard focus shows it; a tap's focus leaves it to the tap (onClick) to toggle.
          if (blocked && !pointerType.current) show();
          onFocus?.(event);
        }}
        onBlur={event => {
          pointerType.current = '';
          if (blocked) hideSoon();
          onBlur?.(event);
        }}
        onClick={event => {
          const touch = pointerType.current === 'touch';
          pointerType.current = '';
          if (!blocked) {
            onClick?.(event);
            return;
          }
          event.preventDefault();
          if (touch) {
            cancelClose();
            setOpen(!shown);
          }
        }}
        onKeyDown={event => {
          if (blocked && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            show();
            return;
          }
          onKeyDown?.(event);
        }}
      />
      {blocked ? (
        <ModalPortal>
          <div
            ref={tipRef}
            id={tipId}
            role="tooltip"
            hidden={!shown}
            data-testid={testId ? `${testId}-reason` : undefined}
            className="fixed max-w-[18rem] rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 type-caption text-[var(--text-primary)] shadow-lg"
            style={{
              zIndex: Z_INDEX.popover,
              top: place?.top ?? 0,
              left: place?.left ?? 0,
              visibility: place ? undefined : 'hidden',
            }}
            onPointerEnter={show}
            onPointerLeave={hideSoon}
          >
            {reason}
          </div>
        </ModalPortal>
      ) : null}
    </>
  );
}
