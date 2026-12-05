/**
 * The server's notices on this device (sqlite/server-notices.ts): which it has shown, and from
 * where to ask next. A page that says a job's end itself, in place (with its Retry), marks the
 * notice said, so it is said once here. Both are this device's own (raw localStorage keys).
 */
import type { ServerNotice } from '../sqlite/server-notices';

const SEQ_KEY = 'castcut-server-notice-seq-v1';
const SAID_KEY = 'castcut-server-notice-said-v1';
const MAX_SAID = 200;
/** On a device that never asked: say what ended in the last day. */
export const FIRST_ASK_WINDOW_MS = 24 * 60 * 60 * 1000;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function saidKeys(): string[] {
  try {
    const raw = JSON.parse(storage()?.getItem(SAID_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? raw.filter((key): key is string => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

/** This device said it (here, or the page that ran the job). */
export function wasServerNoticeSaid(key: string): boolean {
  return saidKeys().includes(key);
}

/** Mark a job's end said on this device: its server notice isn't said again here. */
export function markServerNoticeSaid(key: string): void {
  const keys = saidKeys().filter(said => said !== key);
  try {
    storage()?.setItem(SAID_KEY, JSON.stringify([key, ...keys].slice(0, MAX_SAID)));
  } catch {
    // no storage: it may be said twice
  }
}

export function readNoticeCursor(): number | null {
  const value = Number(storage()?.getItem(SEQ_KEY));
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function writeNoticeCursor(seq: number): void {
  try {
    if (seq > 0) storage()?.setItem(SEQ_KEY, String(seq));
  } catch {
    // no storage: asked again from the last day
  }
}

/** The notices after the last this device saw (none yet: the last day's). Null: not reachable. */
export async function fetchServerNotices(
  fetchImpl: typeof fetch = fetch,
  now = Date.now()
): Promise<{ notices: ServerNotice[]; seq: number } | null> {
  const cursor = readNoticeCursor();
  const query = cursor ? `after=${cursor}` : `since=${now - FIRST_ASK_WINDOW_MS}`;
  try {
    const response = await fetchImpl(`/api/notices?${query}`, { credentials: 'same-origin' });
    if (!response.ok) return null;
    const body = (await response.json()) as { notices?: ServerNotice[]; seq?: number };
    return { notices: Array.isArray(body.notices) ? body.notices : [], seq: Number(body.seq) || 0 };
  } catch {
    return null;
  }
}

/**
 * The notices to say here: not said on this device, and not a clip job this device is still
 * keeping (its tracker says it, with the clip in the Gallery).
 */
export function noticesToSay(
  notices: readonly ServerNotice[],
  isSaid: (key: string) => boolean,
  trackedClipJobIds: ReadonlySet<string>
): ServerNotice[] {
  return notices.filter(notice => {
    if (isSaid(notice.key)) return false;
    const clip = /^clip:(.+)$/.exec(notice.key)?.[1];
    return !(clip && trackedClipJobIds.has(clip));
  });
}
