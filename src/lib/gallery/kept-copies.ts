import { postGalleryMediaCopy } from './media-client';
import { loadComfyGallery, updateComfyGalleryEntryById } from './comfyui-gallery';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import { isGalleryEntryAwaitingRecheck, isGalleryEntryHidden } from './adult-check';
import { loadSettingsCache } from '../settings/cache';
import {
  dismissSystemTrayMessage,
  getSystemTrayMessages,
  pushSystemTrayMessage,
} from '../app/system-tray-messages';

/**
 * The kept copies of finished takes, made a few at a time (#635). Many takes landing together used
 * to be sent at once; past the server's limit it refused some, and those copies were never made.
 *
 * Each picture waits its turn here, a refusal pauses them all for as long as the server asks, and
 * a take still waiting is listed in localStorage so a closed or reloaded page picks it up again.
 * What can't be made is said in one notice, with Try again.
 */

const AT_ONCE = 3;
/** Under the server's 120 a minute (api-rate-limit.ts): saves made by hand use the same route. */
const PER_MINUTE = 80;
const MINUTE_MS = 60_000;
const MAX_PAUSE_MS = 60 * MINUTE_MS;
const MAX_REFUSALS = 5;
/** Waits before the second and third try of one that failed (ComfyUI busy, the server restarting). */
const FAILED_WAITS_MS = [5_000, 20_000];

export const WAITING_COPIES_KEY = 'castcut-gallery-copies-waiting-v1';
/** The page that has a take renews its time; older than this, that page is gone. */
const FRESH_MS = 3 * MINUTE_MS;
const RENEW_MS = 30_000;
/** Page loads that try a failing take again before it is left alone. */
const MAX_ROUNDS = 3;
const LISTED_FOR_MS = 7 * 24 * 60 * MINUTE_MS;

type Waiting = {
  /** When the page that has it last said so; 0 = no page has it. */
  at: number;
  since: number;
  /** Page loads (or Try again) that couldn't make it. */
  rounds: number;
};

const timeOf = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * The list as stored, without what can't be read. A take older than a week is kept for one final
 * try (rounds raised to MAX_ROUNDS - 1) so it either gets its copy or is reported once before
 * leaving the list (#1030).
 */
export function normalizeWaitingCopies(raw: unknown, now: number): Record<string, Waiting> {
  const out: Record<string, Waiting> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, value] of Object.entries(raw)) {
    if (!id || !value || typeof value !== 'object') continue;
    const item = value as Partial<Waiting>;
    const since = timeOf(item.since);
    if (!since) continue;
    const expired = now - since > LISTED_FOR_MS;
    const rounds = expired ? Math.max(timeOf(item.rounds), MAX_ROUNDS - 1) : timeOf(item.rounds);
    out[id] = { at: timeOf(item.at), since, rounds };
  }
  return out;
}

function changeWaiting(change: (list: Record<string, Waiting>) => void): void {
  try {
    const list = readWaiting();
    change(list);
    if (Object.keys(list).length === 0) window.localStorage.removeItem(WAITING_COPIES_KEY);
    else window.localStorage.setItem(WAITING_COPIES_KEY, JSON.stringify(list));
  } catch {
    // Storage blocked or full: the copies are still made while this page is open.
  }
}

function readWaiting(): Record<string, Waiting> {
  try {
    const raw = window.localStorage.getItem(WAITING_COPIES_KEY);
    return normalizeWaitingCopies(raw ? JSON.parse(raw) : null, Date.now());
  } catch {
    return {};
  }
}

type KeptPaths = { thumbPath: string | null; originalPath: string };
type Take = {
  entry: ComfyGalleryEntry;
  left: number;
  kept: Map<number, KeptPaths>;
  /**
   * Set when a picture couldn't be copied; `again` = a later page load may manage it, `notYet` =
   * the copy it has is of an older file.
   */
  failed?: { again: boolean; notYet: boolean };
};
type Task = { take: Take; index: number; refusals: number; failures: number; notBefore: number };

const storedEntry = (id: string) => loadComfyGallery().find(entry => entry.id === id);

/** Withheld, with no re-check to come that could let it go. */
const withheldForGood = (entry: ComfyGalleryEntry): boolean =>
  entry.adultCheck?.state === 'withheld' && !isGalleryEntryAwaitingRecheck(entry);

function hasCopy(entry: ComfyGalleryEntry | undefined, index: number): boolean {
  return Boolean(
    entry?.durableOriginalPaths?.[index] || (index === 0 && entry?.durableOriginalPath)
  );
}

export function keptCopiesNotice(count: number): string {
  return count === 1
    ? "The Gallery couldn't keep its own copy of 1 take. If ComfyUI deletes its file, the take is gone."
    : `The Gallery couldn't keep its own copy of ${count} takes. If ComfyUI deletes their files, the takes are gone.`;
}

/** A film whose file's name another one took (the server's answer): what became of its copy. */
export function filmCopyNotice(name: string, stays: boolean): string {
  return stays
    ? `“${name}” in ComfyUI is a different file now. The Gallery didn't save it, and keeps the copy it had.`
    : `“${name}” in ComfyUI now belongs to another film, so the Gallery couldn't keep a copy of this one. If you downloaded this film, keep that file.`;
}

/** Takes whose files' names ComfyUI used again: often many at once, so they are counted. */
export function takeCopiesStayNotice(count: number): string {
  return count === 1
    ? "ComfyUI has a different file under the name of 1 take now. The Gallery didn't save it, and keeps the copy it had."
    : `ComfyUI has different files under the names of ${count} takes now. The Gallery didn't save them, and keeps the copies it had.`;
}

export function createKeptCopies() {
  const takes = new Map<string, Take>();
  const failed = new Set<string>();
  /** Of those, the ones no later page tries: listed only until the notice has said so. */
  const givenUp = new Set<string>();
  /** Takes that kept the copy they had: the ones to say, and those in the notice that shows. */
  let stayed = new Set<string>();
  let stayedSaid = new Set<string>();
  let stayedNoticeId: string | null = null;
  let tasks: Task[] = [];
  let active = 0;
  let pausedUntil = 0;
  let sentAt: number[] = [];
  let wake: ReturnType<typeof setTimeout> | null = null;
  let renew: ReturnType<typeof setInterval> | null = null;
  let noticeId: string | null = null;
  let watchingPage = false;

  /** The page that has these takes: here now, or (`at` 0) leaving. */
  const claim = (at: number) =>
    changeWaiting(list => {
      for (const id of takes.keys()) {
        list[id] = { ...(list[id] ?? { since: Date.now(), rounds: 0 }), at };
      }
    });

  const forget = (take: Take) => {
    takes.delete(take.entry.id);
    tasks = tasks.filter(task => task.take !== take);
  };
  const unlist = (id: string) => changeWaiting(list => void delete list[id]);

  /** Looked at just before each copy and before it is recorded: the take may have changed since. */
  const mayCopy = (take: Take): boolean => {
    const { id } = take.entry;
    if (takes.get(id) !== take) return false;
    const stored = storedEntry(id);
    // Not in this Gallery (deleted, or another account's): it stays listed for its own.
    if (!stored) {
      forget(take);
      return false;
    }
    const off = loadSettingsCache().shared.galleryBackupCopies === false;
    if (off || isGalleryEntryHidden(stored)) {
      forget(take);
      // Held: still listed, with no page making it. Not every pass asks for the copy again, so the
      // next page load looks at it once more.
      if (off || withheldForGood(stored)) unlist(id);
      else
        changeWaiting(list => {
          if (list[id]) list[id] = { ...list[id], at: 0 };
        });
      return false;
    }
    return true;
  };

  const finish = (take: Take) => {
    const { id, images } = take.entry;
    if (!mayCopy(take)) return;
    if (take.kept.size > 0) {
      const stored = storedEntry(id);
      const thumbs = images.map(
        (_, i) => take.kept.get(i)?.thumbPath ?? stored?.durableThumbPaths?.[i] ?? null
      );
      const originals = images.map(
        (_, i) => take.kept.get(i)?.originalPath ?? stored?.durableOriginalPaths?.[i] ?? null
      );
      const patch: Partial<ComfyGalleryEntry> = {
        durableThumbPaths: thumbs,
        durableOriginalPaths: originals,
        // Legacy single-value fields always mirror index 0 — several single-image call sites
        // (uploads, film assembly, requeue-from) still read these directly instead of the arrays.
        ...(thumbs[0] ? { durableThumbPath: thumbs[0] } : {}),
        ...(originals[0] ? { durableOriginalPath: originals[0] } : {}),
      };
      updateComfyGalleryEntryById(id, patch);
    }
    forget(take);
    if (!take.failed) {
      failed.delete(id);
      unlist(id);
      return;
    }
    failed.add(id);
    const { again, notYet } = take.failed;
    changeWaiting(list => {
      const item = list[id];
      if (!item) return;
      const rounds = item.rounds + 1;
      list[id] = { ...item, at: 0, rounds };
      // With an older file's copy it stays listed: nothing else shows that the new one isn't kept.
      const lastTry = Date.now() - item.since > LISTED_FOR_MS;
      if (lastTry || (!notYet && (!again || rounds >= MAX_ROUNDS))) givenUp.add(id);
    });
  };

  const settle = (task: Task) => {
    task.take.left -= 1;
    if (task.take.left === 0 && takes.get(task.take.entry.id) === task.take) finish(task.take);
  };

  const send = async (task: Task) => {
    const { take, index } = task;
    const image = take.entry.images[index]!;
    const result = await postGalleryMediaCopy(take.entry, image, index);
    if (takes.get(take.entry.id) !== take) return;
    const now = Date.now();
    if (result.status === 'refused') {
      const pause = Math.min(result.retryAfterMs ?? MINUTE_MS, MAX_PAUSE_MS);
      pausedUntil = Math.max(pausedUntil, now + pause);
      task.refusals += 1;
      if (task.refusals < MAX_REFUSALS) {
        tasks.unshift(task);
        return;
      }
      take.failed = { again: true, notYet: Boolean(take.failed?.notYet) };
    } else if (result.status === 'failed') {
      const wait = result.again ? FAILED_WAITS_MS[task.failures] : undefined;
      task.failures += 1;
      if (wait !== undefined) {
        tasks.push({ ...task, notBefore: now + wait });
        return;
      }
      // One that already has its copy loses nothing, unless that is of an older file.
      if (result.notYet || !hasCopy(storedEntry(take.entry.id), index)) {
        take.failed = {
          again: result.again && take.failed?.again !== false,
          notYet: Boolean(result.notYet || take.failed?.notYet),
        };
      }
    } else if (result.status === 'copy-stays' || result.status === 'film-taken') {
      // Trying again asks for the same file: said once, not with the ones to try again.
      const stays = result.status === 'copy-stays';
      if (stays) take.kept.set(index, result);
      const stored = storedEntry(take.entry.id);
      if (stays && !result.film) stayed.add(take.entry.id);
      else if (stored && !isGalleryEntryHidden(stored)) {
        pushSystemTrayMessage({
          text: filmCopyNotice(image.filename, stays),
          tone: 'warning',
          ttlMs: 0,
          always: true,
          href: `/gallery?focus=${encodeURIComponent(take.entry.id)}`,
          actionLabel: 'Show in Gallery',
        });
      }
    } else if (result.status === 'kept') {
      take.kept.set(index, result);
    }
    settle(task);
  };

  const say = () => {
    const count = [...failed].filter(id => {
      const entry = storedEntry(id);
      return entry && !isGalleryEntryHidden(entry);
    }).length;
    if (noticeId) dismissSystemTrayMessage(noticeId);
    noticeId = count
      ? pushSystemTrayMessage({
          text: keptCopiesNotice(count),
          tone: 'warning',
          ttlMs: 0,
          always: true,
          action: { label: 'Try again', onClick: tryAgain },
        })
      : null;
    changeWaiting(list => {
      for (const id of givenUp) {
        const entry = storedEntry(id);
        // Held now, so the notice didn't count it: it stays listed.
        if (!entry || !isGalleryEntryHidden(entry) || withheldForGood(entry)) delete list[id];
      }
    });
    givenUp.clear();
  };

  /** One notice for them all; more of them later are added to it while it shows. */
  const sayStayed = () => {
    const shown = stayedNoticeId;
    const showing = getSystemTrayMessages().some(message => message.id === shown);
    const ids = [...new Set([...(showing ? stayedSaid : []), ...stayed])].filter(id => {
      const entry = storedEntry(id);
      return entry && !isGalleryEntryHidden(entry);
    });
    stayed = new Set();
    if (ids.length === 0) return;
    if (showing) dismissSystemTrayMessage(shown!);
    stayedSaid = new Set(ids);
    stayedNoticeId = pushSystemTrayMessage({
      text: takeCopiesStayNotice(ids.length),
      tone: 'warning',
      ttlMs: 0,
      always: true,
      ...(ids.length === 1
        ? { href: `/gallery?focus=${encodeURIComponent(ids[0]!)}`, actionLabel: 'Show in Gallery' }
        : {}),
    });
  };

  /** The failed takes last looked at for the notice: by id, so one mended as another fails shows. */
  let failedSaid = '';
  const pump = () => {
    if (wake) clearTimeout(wake);
    wake = null;
    const sleep = (ms: number) => {
      wake = setTimeout(pump, Math.max(1, ms));
    };
    while (active < AT_ONCE && tasks.length > 0) {
      const now = Date.now();
      if (now < pausedUntil) return sleep(pausedUntil - now);
      sentAt = sentAt.filter(at => now - at < MINUTE_MS);
      if (sentAt.length >= PER_MINUTE) return sleep(sentAt[0]! + MINUTE_MS - now);
      const next = tasks.findIndex(task => task.notBefore <= now);
      if (next < 0) return sleep(Math.min(...tasks.map(task => task.notBefore)) - now);
      const [task] = tasks.splice(next, 1);
      if (!mayCopy(task!.take)) continue;
      sentAt.push(now);
      active += 1;
      void send(task!).finally(() => {
        active -= 1;
        pump();
      });
    }
    if (active > 0 || tasks.length > 0) return;
    if (renew) clearInterval(renew);
    renew = null;
    // Once everything has had its turn: one notice for all of them.
    if (stayed.size > 0) sayStayed();
    const failing = [...failed].sort().join('\n');
    if (failing !== failedSaid) {
      failedSaid = failing;
      say();
    }
  };

  /**
   * Every picture is asked for, also when it has a copy: that may be of an older file, and only the
   * server can tell. The same content again changes nothing.
   */
  const add = (entry: ComfyGalleryEntry) => {
    if (typeof window === 'undefined' || takes.has(entry.id)) return;
    if (!entry.images?.[0]?.filename?.trim()) return;
    const take: Take = { entry, left: 0, kept: new Map() };
    const own: Task[] = [];
    entry.images.forEach((image, index) => {
      if (!image?.filename?.trim()) return;
      own.push({ take, index, refusals: 0, failures: 0, notBefore: 0 });
    });
    take.left = own.length;
    takes.set(entry.id, take);
    tasks.push(...own);
    claim(Date.now());
    renew ??= setInterval(() => claim(Date.now()), RENEW_MS);
    if (!watchingPage) {
      watchingPage = true;
      // Leaving: the next page may take them at once.
      window.addEventListener('pagehide', () => claim(0));
    }
    pump();
  };

  function tryAgain(): void {
    const ids = [...failed];
    failed.clear();
    failedSaid = '';
    noticeId = null;
    for (const id of ids) {
      const entry = storedEntry(id);
      if (entry) add(entry);
    }
  }

  /** Takes a closed page left waiting. Ones another open page has are looked at again later. */
  const resume = () => {
    const now = Date.now();
    let taken = false;
    for (const [id, item] of Object.entries(readWaiting())) {
      if (takes.has(id)) continue;
      if (now - item.at < FRESH_MS) {
        taken = true;
        continue;
      }
      const entry = storedEntry(id);
      if (entry?.status === 'completed') add(entry);
      else if (!entry && now - item.since > LISTED_FOR_MS) unlist(id);
    }
    if (taken) setTimeout(resume, FRESH_MS);
  };

  return { add, resume };
}

const keptCopies = createKeptCopies();

/** Make the kept copies of a finished take that may be shown. */
export const keepGalleryCopies = (entry: ComfyGalleryEntry): void => keptCopies.add(entry);

/** Once per page load: the copies an earlier page didn't get to. */
export async function resumeWaitingGalleryCopies(): Promise<void> {
  if (Object.keys(readWaiting()).length === 0) return;
  const { awaitFullGalleryHydration } = await import('./db-store');
  await awaitFullGalleryHydration();
  keptCopies.resume();
}
