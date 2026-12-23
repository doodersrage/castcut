/**
 * Whether Castcut is open in more than one tab or window of this browser (#723): each tab keeps
 * the lists it read when it opened, so a save in one can undo a change made in the other.
 *
 * Pages ask each other over a channel of their own and count the answers. Not Web Locks: a browser
 * only has those on https and localhost, and Castcut is also opened by its network address. A page
 * says when it goes; one that crashed stops answering. The messages hold a random id, nothing else.
 */

const CHANNEL = 'castcut-open-tabs-v1';
/** How often a tab on screen asks again. A hidden tab only answers. */
export const ASK_EVERY_MS = 5_000;
/** Questions a page may leave unanswered (it can be busy) before it counts as gone. */
export const UNANSWERED_MAX = 2;
/** A page opened this soon after one closed is that tab reloading: a notice put away stays so. */
export const RELOAD_MS = 15_000;
/** How long a tab that said it was going may take to be back, before it counts as closed. */
export const CLOSED_AFTER_MS = 5_000;

/** `open`: another tab is open. `closed`: one was, so this tab's lists may be old until a reload. */
export type OtherTabState = 'open' | 'closed' | null;

type OpenTabMessage = { type: 'ask' | 'here' | 'bye'; id: string };

let channel: BroadcastChannel | null = null;
let id = '';
let timer: ReturnType<typeof setInterval> | undefined;
/** The other pages, each with the questions it hasn't answered. */
const others = new Map<string, number>();
/** Pages seen so far: one that answers again after a silence is not another tab opening. */
const seen = new Set<string>();
/** When pages said they were going. */
let left: number[] = [];
let putAway = false;
/** Another tab was open since this page loaded: it may have saved what this one hasn't read. */
let metAnother = false;
let closedPutAway = false;
/** Set while the last other tab, which said it was going, may only be reloading. */
let going: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const changed = () => listeners.forEach(listener => listener());
const say = (type: OpenTabMessage['type']) =>
  channel?.postMessage({ type, id } satisfies OpenTabMessage);

function hear({ data }: MessageEvent<OpenTabMessage>): void {
  if (!data?.id || data.id === id) return;
  if (data.type === 'bye') {
    if (others.delete(data.id)) {
      left.push(Date.now());
      clearTimeout(going);
      going = setTimeout(() => {
        going = undefined;
        changed();
      }, CLOSED_AFTER_MS);
    }
    changed();
    return;
  }
  if (!seen.has(data.id)) {
    seen.add(data.id);
    left = left.filter(at => Date.now() - at < RELOAD_MS);
    if (left.length) left.shift();
    else putAway = false;
    closedPutAway = false;
  }
  metAnother = true;
  others.set(data.id, 0);
  if (data.type === 'ask') say('here');
  changed();
}

function ask(): void {
  for (const [other, unanswered] of others) {
    if (unanswered >= UNANSWERED_MAX) others.delete(other);
    else others.set(other, unanswered + 1);
  }
  changed();
  say('ask');
}

function askWhileOnScreen(): void {
  clearInterval(timer);
  if (document.visibilityState !== 'visible') return;
  ask();
  timer = setInterval(ask, ASK_EVERY_MS);
}

function start(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  // Not crypto.randomUUID: like Web Locks, missing on a plain http network address.
  id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  channel = new BroadcastChannel(CHANNEL);
  channel.addEventListener('message', hear);
  document.addEventListener('visibilitychange', askWhileOnScreen);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    say('bye');
  });
  // Back from the browser's back/forward cache.
  window.addEventListener('pageshow', event => {
    if (event.persisted) say('ask');
    askWhileOnScreen();
  });
  say('ask');
  askWhileOnScreen();
}

/** For useSyncExternalStore. The page counts from its first listener until it closes. */
export function subscribeOpenTabs(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => void listeners.delete(listener);
}

export function otherTabState(): OtherTabState {
  if (others.size > 0 || going) return putAway ? null : 'open';
  return metAnother && !closedPutAway ? 'closed' : null;
}

/** Until another tab opens. Put away as `open`, it still says once that the other tab closed. */
export function putOtherTabNoticeAway(): void {
  if (otherTabState() === 'closed') closedPutAway = true;
  else putAway = true;
  changed();
}
