import { CAST_SETTINGS_FIELDS } from '../settings/cast-fields';

/**
 * The Cast a link opened on this page, with what opening it wrote into the shared settings. A link
 * is a choice, however early it came: before the start has read the server's settings nothing tells
 * it from what was open here before (storage/merge.ts). Never stored: the next page has its own link.
 */
type Shared = Record<string, unknown>;
let linked: Shared | null = null;

export const noteCastFromLink = (patch: object): void => void (linked = { ...patch });
export const castFromLink = (): Shared | null => linked;
export const forgetCastFromLink = (): void => void (linked = null);

let initialOldAddress: string | null | undefined;
let personPickSeq = 0;

/** The page and the Cast in an address. The rest may change while the page tidies its own address. */
function pageAndCast(href: string): string {
  try {
    const url = new URL(href);
    return `${url.pathname}?${url.searchParams.get('character')?.trim() ?? ''}`;
  } catch {
    return href;
  }
}

function readInitialOldAddress(): string | null {
  if (typeof window === 'undefined' || typeof performance === 'undefined') return null;
  const nav = performance.getEntriesByType?.('navigation')[0] as
    PerformanceNavigationTiming | undefined;
  if (nav?.type !== 'reload' && nav?.type !== 'back_forward') return null;
  const href = nav.name || window.location.href;
  return href ? pageAndCast(href) : null;
}

if (typeof window !== 'undefined') {
  initialOldAddress = readInitialOldAddress();
}

/**
 * Called by an always-mounted component on each change of address. Once the page has left the
 * reloaded or Back/Forward address, also for another Cast on the same page, that address is never
 * old again here: a later link to it is a fresh link.
 */
export function noteAddressForOldCheck(href: string): void {
  if (initialOldAddress === undefined) initialOldAddress = readInitialOldAddress();
  if (initialOldAddress && href && pageAndCast(href) !== initialOldAddress) {
    initialOldAddress = null;
  }
}

/** True while the page is still on the address it was reloaded on, or came Back/Forward to. */
export function isOldAddressNavigation(): boolean {
  noteAddressForOldCheck(typeof window !== 'undefined' ? window.location.href : '');
  return Boolean(initialOldAddress);
}

/** Called when the person picks a Cast via the UI switcher (cancels any pending linked-Cast wait). */
export function notePersonPickedCast(): void {
  personPickSeq += 1;
}

/** Wait for a linked Cast record to arrive; stops on cleanup, timeout, or if the person picks a Cast. */
export function waitForLinkedCast(options: {
  subscribe: (onChange: () => void) => () => void;
  tryApply: () => boolean;
  timeoutMs?: number;
}): () => void {
  const startedAtPick = personPickSeq;
  let stopped = false;
  let unsubscribe = () => {};
  const stop = () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    clearTimeout(timer);
  };
  const timer = setTimeout(stop, options.timeoutMs ?? 60_000);
  unsubscribe = options.subscribe(() => {
    if (stopped) return;
    if (personPickSeq !== startedAtPick) {
      stop();
      return;
    }
    if (options.tryApply()) stop();
  });
  return stop;
}

/** Test helper: re-read the initial navigation address on the next call. */
export function resetOldAddressCheckForTests(): void {
  initialOldAddress = undefined;
  personPickSeq = 0;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * The shared fields that stay as they are on this page, when the linked Cast is still open here and
 * the server has another: all that belongs to a Cast (what this one has none of is `undefined`, so
 * it isn't filled in from the other), and the model and LoRAs this Cast brings. `edited`: what was
 * changed here during the wait, whose LoRAs for other models stay.
 */
export function keptForLinkedCast(
  link: Shared | null,
  page: Shared,
  server: Shared,
  edited: Shared = {}
): Shared {
  const id = text(link?.activeCharacterId);
  const there = text(server.activeCharacterId);
  if (!link || !id || text(page.activeCharacterId) !== id || !there || there === id) return {};
  const kept: Shared = { activeCharacterId: id };
  for (const key of CAST_SETTINGS_FIELDS) kept[key] = page[key];
  if (link.model) kept.model = page.model;
  if (link.detail) kept.detail = page.detail;
  if (Array.isArray(link.sessionActiveLoraIds)) {
    kept.sessionActiveLoraIds = page.sessionActiveLoraIds;
    const model = text(kept.model) || text(server.model) || text(page.model);
    if (model) {
      kept.sessionActiveLoraIdsByModel = {
        ...(server.sessionActiveLoraIdsByModel as object | undefined),
        ...(edited.sessionActiveLoraIdsByModel as object | undefined),
        [model]: page.sessionActiveLoraIds,
      };
    }
  }
  return kept;
}
