/**
 * Shared behaviour of the clickable looks (docs/ui-clickables.md).
 *
 * Line 9: a control that can't apply right now keeps its look, greyed, and says why. It is marked
 * `aria-disabled` (not `disabled`), so it stays in the Tab order and its reason can be read on
 * keyboard focus. Because no real `disabled` attribute stops it, every activation is swallowed
 * here: a click, Enter and Space, and a form submit from `type="submit"`.
 */

/** Something that can be cancelled: a React or DOM click / key event. */
type Cancellable = { preventDefault: () => void; stopPropagation: () => void };

/** True when the control must do nothing: a reason is set. */
export function isInert(disabledReason: string | null | undefined): boolean {
  return typeof disabledReason === 'string' && disabledReason.trim().length > 0;
}

/**
 * Swallows a click on an inert control (no handler, no navigation, no submit). Returns true when
 * it was swallowed, so the caller skips its own handler.
 */
export function swallowInertClick(event: Cancellable, inert: boolean): boolean {
  if (!inert) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/** Swallows Enter and Space on an inert control (a native button would click on them). */
export function swallowInertKey(event: Cancellable & { key: string }, inert: boolean): boolean {
  if (!inert) return false;
  if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/**
 * Line 8: where a key moves the selection in a tab row (←/→ wrap, Home/End go to the ends).
 * Tabs marked unavailable are skipped. Returns null for any other key, or when nothing can be
 * picked.
 */
export function nextTabIndex(
  key: string,
  current: number,
  count: number,
  isUnavailable: (index: number) => boolean = () => false
): number | null {
  if (count <= 0) return null;
  const available = (index: number) => !isUnavailable(index);
  const step = (from: number, delta: 1 | -1) => {
    for (let n = 1; n <= count; n += 1) {
      const index = (((from + delta * n) % count) + count) % count;
      if (available(index)) return index;
    }
    return null;
  };
  switch (key) {
    case 'ArrowRight':
      return step(current, 1);
    case 'ArrowLeft':
      return step(current, -1);
    case 'Home':
      return step(-1, 1);
    case 'End':
      return step(count, -1);
    default:
      return null;
  }
}

/** Joins the ids a control is described by, leaving out empty ones. */
export function describedBy(...ids: Array<string | null | undefined | false>): string | undefined {
  const joined = ids.filter(Boolean).join(' ');
  return joined || undefined;
}
