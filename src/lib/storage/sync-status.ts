/**
 * What this browser last managed with the server copy: when it last pushed and pulled, which
 * namespaces failed to push, and whether changes are waiting. Shown in Settings → Server storage;
 * before, a failed push was silent until another device came up without the change.
 */
import { APP_HAS_PLAY } from '../app/profile';
import type { StorageNamespace } from './namespaces';
import { saveLimits, saveMegabytes } from './save-size';

/**
 * Why a save didn't go for its size (#771): over the server's own limit (never sent), refused by a
 * proxy (413), or a big one that got no answer, so nobody knows.
 */
export type SaveRefusal = 'too-big' | 'proxy' | 'unclear';

/** A record's last measured save, kept while it is close to the limit or refused. */
export type SaveSizeNote = {
  bytes: number;
  at: number;
  refused?: SaveRefusal;
  /** The "getting close" notice was shown; forgotten once the record is below the mark. */
  nearSaid?: boolean;
};

export type SyncStatus = {
  lastPushAt?: number;
  lastPullAt?: number;
  /** Namespaces whose last push failed, and when the first of those failures happened. */
  failed?: {
    at: number;
    namespaces: StorageNamespace[];
    /** Namespaces the server refused because its adult check record can't be read. */
    unreadable?: StorageNamespace[];
  };
  /** Records whose save is close to the size limit, or was refused for its size (#771). */
  size?: Partial<Record<StorageNamespace, SaveSizeNote>>;
  /** A push is scheduled (changes not on the server yet). */
  pending?: boolean;
  /**
   * When this page's startup pull from the server failed: it pushes nothing until a pull succeeds
   * (#402), so changes stay in this browser. Per page, like `pending`.
   */
  pullFailedAt?: number;
  /**
   * This page's start took the server's copy first and replaced changes this browser hadn't sent
   * (#411): their names (held-edits.ts), or `unknown` when it couldn't tell which (no list of held
   * edits) but something differed. Per page, like `pullFailedAt`.
   */
  replacedOnLoad?: { names: string[] } | { unknown: true };
};

const STORAGE_KEY = 'comfy-prompt-sync-status-v1';
let status: SyncStatus | null = null;
const listeners = new Set<() => void>();

function readSizes(stored: unknown): SyncStatus['size'] {
  if (!stored || typeof stored !== 'object') return undefined;
  const notes = Object.entries(stored as Record<string, SaveSizeNote | null>);
  return Object.fromEntries(
    notes.filter(([, note]) => Number.isFinite(note?.bytes) && Number.isFinite(note?.at))
  );
}

/** The stored note as last read or written here; another one is another tab's. */
let seen: string | null = null;

function storedNote(): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function parseNote(raw: string | null): SyncStatus | null {
  try {
    const parsed = raw ? (JSON.parse(raw) as SyncStatus) : null;
    return parsed && typeof parsed === 'object'
      ? { ...parsed, size: readSizes(parsed.size) }
      : null;
  } catch {
    return null;
  }
}

function load(): SyncStatus {
  if (status) return status;
  seen = storedNote();
  const stored = parseNote(seen);
  // A push scheduled by a page that has since closed is not waiting any more, and that page's
  // failed pull is not this page's.
  status = stored
    ? { ...stored, pending: false, pullFailedAt: undefined, replacedOnLoad: undefined }
    : {};
  return status;
}

/**
 * Take what another tab noted since: which saves failed, and the sizes. This tab's older memory
 * would write a cleared refusal back, or say "getting close" again. The rest is per page.
 */
function takeOtherTabs(): boolean {
  const current = load();
  const raw = storedNote();
  if (raw === null || raw === seen) return false;
  seen = raw;
  const other = parseNote(raw);
  if (!other) return false;
  status = { ...current, failed: other.failed, size: other.size };
  return true;
}

function update(patch: (current: SyncStatus) => SyncStatus): void {
  takeOtherTabs();
  const next = patch(load());
  status = next;
  try {
    if (typeof window !== 'undefined') {
      const raw = JSON.stringify(next);
      window.localStorage.setItem(STORAGE_KEY, raw);
      seen = raw;
    }
  } catch {
    // The line in Settings is a convenience; it may not survive a reload.
  }
  for (const listener of listeners) listener();
}

/** The size notes after a save; `bytes` undefined: not measured, they stay as they are. */
function sizesAfter(
  { size }: SyncStatus,
  namespace: StorageNamespace,
  bytes: number | undefined,
  at: number,
  refused?: SaveRefusal
): SyncStatus['size'] {
  if (bytes === undefined) return size;
  const { [namespace]: before, ...others } = size ?? {};
  const near = bytes >= saveLimits.near;
  if (!near && !refused) return others;
  const nearSaid = near && before?.nearSaid;
  const note = { bytes, at, ...(refused && { refused }), ...(nearSaid && { nearSaid }) };
  return { ...others, [namespace]: note };
}

/** `bytes`: the save's size, 0 when it is surely below the mark, undefined when not measured. */
export function noteSyncPush(
  namespace: StorageNamespace,
  ok: boolean,
  now = Date.now(),
  why?: 'adult-register-unreadable' | SaveRefusal,
  bytes?: number
): void {
  update(before => {
    const refused = why === 'adult-register-unreadable' ? undefined : why;
    const current = { ...before, size: sizesAfter(before, namespace, bytes, now, refused) };
    const failedNamespaces = (current.failed?.namespaces ?? []).filter(name => name !== namespace);
    const unreadable = (current.failed?.unreadable ?? []).filter(name => name !== namespace);
    if (ok) {
      return {
        ...current,
        lastPushAt: now,
        failed: failedNamespaces.length
          ? {
              at: current.failed!.at,
              namespaces: failedNamespaces,
              ...(unreadable.length ? { unreadable } : {}),
            }
          : undefined,
      };
    }
    const nextUnreadable =
      why === 'adult-register-unreadable' ? [...unreadable, namespace] : unreadable;
    return {
      ...current,
      failed: {
        at: current.failed?.at ?? now,
        namespaces: [...failedNamespaces, namespace],
        ...(nextUnreadable.length ? { unreadable: nextUnreadable } : {}),
      },
    };
  });
}

/** The "getting close" notice for this record was shown: once per crossing, reloads included. */
export function noteNearSaid(namespace: StorageNamespace): void {
  update(current => {
    const note = current.size?.[namespace];
    if (!note) return current;
    return { ...current, size: { ...current.size, [namespace]: { ...note, nearSaid: true } } };
  });
}

export function noteSyncPull(ok: boolean, now = Date.now()): void {
  if (!ok) return;
  update(current => ({ ...current, lastPullAt: now }));
}

/** This page's startup pull from the server: done, or failed (nothing is pushed then). */
export function noteStartupPull(ok: boolean, now = Date.now()): void {
  if (ok ? load().pullFailedAt === undefined : load().pullFailedAt !== undefined) return;
  update(current => ({ ...current, pullFailedAt: ok ? undefined : now }));
}

/** What this page's start replaced (#411); null: nothing. */
export function noteReplacedOnLoad(replaced: SyncStatus['replacedOnLoad'] | null): void {
  if (!replaced && load().replacedOnLoad === undefined) return;
  update(current => ({ ...current, replacedOnLoad: replaced ?? undefined }));
}

export function noteSyncPending(pending: boolean): void {
  if (Boolean(load().pending) === pending) return;
  update(current => ({ ...current, pending }));
}

export function getSyncStatus(): SyncStatus {
  return load();
}

const SERVER_SNAPSHOT: SyncStatus = {};
export function getServerSyncStatus(): SyncStatus {
  return SERVER_SNAPSHOT;
}

function onStorage(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY || !takeOtherTabs()) return;
  for (const listener of listeners) listener();
}

export function subscribeSyncStatus(listener: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

/** Test hook; with `stored`, reads that note as a page load does. */
export function resetSyncStatus(stored?: string): void {
  status = stored === undefined ? {} : null;
  if (stored !== undefined) window.localStorage.setItem(STORAGE_KEY, stored);
  seen = storedNote();
}

const NAMESPACE_LABELS: Partial<Record<StorageNamespace, string>> = {
  'settings-cache': 'settings',
  'prompt-history': 'history',
  'comfy-gallery': 'gallery',
  'gallery-deleted-ids': 'gallery',
  'studio-extras': 'Cast, stories and libraries',
};

/**
 * The size note of a record whose last save was refused for its size. Only while the record is
 * still among the failed ones: an older Castcut keeps the note but doesn't clear it.
 */
export function refusedSave(
  current: SyncStatus,
  namespace: StorageNamespace
): SaveSizeNote | undefined {
  const note = current.size?.[namespace];
  return note?.refused && current.failed?.namespaces.includes(namespace) ? note : undefined;
}

/** Which size notice a record needs in the corner; a save nobody answered gets only the line. */
export function saveSizeStage(
  current: SyncStatus,
  namespace: StorageNamespace
): 'too-big' | 'proxy' | 'near' | null {
  const refused = refusedSave(current, namespace)?.refused;
  if (refused === 'too-big' || refused === 'proxy') return refused;
  const note = current.size?.[namespace];
  // A refusal an older Castcut has since saved over: its size is out of date.
  if (!note || (note.refused && !refused)) return null;
  return note.bytes >= saveLimits.near ? 'near' : null;
}

/** Whether {@link makeRoomText} names a way to free space in the record. */
export function hasRoomAdvice(namespace: StorageNamespace): boolean {
  return namespace === 'comfy-gallery' || (namespace === 'settings-cache' && APP_HAS_PLAY);
}

/** Export a backup, then what frees space in the record, where that is known. */
function makeRoomText(namespace: StorageNamespace, refused: boolean): string {
  if (!hasRoomAdvice(namespace)) return ' Export a backup.';
  if (namespace === 'comfy-gallery') {
    return ' Export a backup first, and the pictures backup too: the first holds the Gallery’s list, not the pictures. Then you can make room by deleting Gallery entries you no longer need. That deletes their kept pictures as well. An entry frees only about 12 KB here, so it takes many.';
  }
  // The merge remembers 500 deletions a list (tool-record-merge.ts, MAX_REMOVED).
  const comeBack = refused
    ? ' If you delete more than 500 Shots before a save works, some can come back.'
    : '';
  return ` Export a backup first. Then you can make room by deleting Shots or saved Cut versions you no longer need. A Shot frees only about 7 KB, so it takes many.${comeBack}`;
}

/** A record as a size text names it: "Your settings are", "Your gallery is". */
export function recordName(namespace: StorageNamespace): { name: string; are: 'is' | 'are' } {
  const name = NAMESPACE_LABELS[namespace] ?? namespace;
  return { name, are: name === 'history' || name === 'gallery' ? 'is' : 'are' };
}

/** The words for a record's size in Settings; the corner has shorter ones (save-size-notice.ts). */
export function saveSizeText(
  namespace: StorageNamespace,
  { bytes }: SaveSizeNote,
  stage: 'too-big' | 'proxy' | 'near'
): string {
  const { name, are } = recordName(namespace);
  const max = saveMegabytes(saveLimits.max);
  const kept = `The server keeps its older copy; your latest changes aren’t on the server yet.`;
  if (stage === 'proxy') {
    return `A proxy in front of the server refused to pass on your ${name}: this save is too big for it (${saveMegabytes(bytes)} MB). ${kept} Export a backup. Whoever runs the proxy can raise its limit to 200 MB. A save of this size is tried again after 10 minutes, a smaller one at once.`;
  }
  const size = (round: (value: number) => number) =>
    `${saveMegabytes(bytes, round)} of ${max} MB. That is the size of this save, not of your disk.`;
  if (stage === 'too-big') {
    return `Your ${name} ${are} too big to save to the server: ${size(Math.ceil)} ${kept}${makeRoomText(namespace, true)} Saving starts again by itself once the save fits.`;
  }
  return `Your ${name} ${are} getting close to the most the server takes in one save: ${size(Math.floor)}${makeRoomText(namespace, false)}`;
}

function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** One line for Settings, and whether it is a problem. */
export function describeSyncStatus(
  current: SyncStatus,
  now = Date.now()
): { text: string; tone: 'ok' | 'waiting' | 'error' | 'none'; backup?: boolean } {
  if (current.pullFailedAt !== undefined) {
    return {
      tone: 'error',
      text: `Couldn't load the server's copy ${ago(current.pullFailedAt, now)}, so nothing from this browser is sent to it yet. Changes stay in this browser. It tries again by itself, a little less often each time; reload the page to try now.`,
    };
  }
  if (current.failed?.unreadable?.length) {
    const what = [
      ...new Set(current.failed.unreadable.map(name => NAMESPACE_LABELS[name] ?? name)),
    ];
    return {
      tone: 'error',
      text: `The server couldn't save the ${what.join(', ')} ${ago(current.failed.at, now)}: the adult check record could not be read — retrying about once a minute. Changes stay in this browser until then.`,
    };
  }
  if (current.failed?.namespaces.length) {
    const since = ago(current.failed.at, now);
    const lines: string[] = [];
    const others: StorageNamespace[] = [];
    let backup = false;
    for (const name of current.failed.namespaces) {
      const note = refusedSave(current, name);
      const stage = note && saveSizeStage(current, name);
      if (note?.refused === 'unclear') {
        lines.push(
          `No answer from the server ${since} to a save of your ${NAMESPACE_LABELS[name] ?? name} (${saveMegabytes(note.bytes)} MB), so it isn’t known whether it arrived — trying again every minute. A proxy may be refusing saves that big.`
        );
      } else if (note && stage) {
        backup = true;
        lines.push(saveSizeText(name, note, stage));
      } else {
        others.push(name);
      }
    }
    if (others.length) {
      const what = [...new Set(others.map(name => NAMESPACE_LABELS[name] ?? name))];
      lines.push(
        `Couldn't reach the server ${since} (${what.join(', ')}) — retrying every minute. Changes stay in this browser until then.`
      );
    }
    return { tone: 'error', text: lines.join(' '), ...(backup && { backup }) };
  }
  const plain = describeQuietSyncStatus(current, now);
  const near = Object.entries(current.size ?? {})
    .filter(([name]) => saveSizeStage(current, name as StorageNamespace) === 'near')
    .map(([name, note]) => saveSizeText(name as StorageNamespace, note, 'near'));
  const replaced = replacedOnLoadLine(current.replacedOnLoad);
  const first = [...near, ...(replaced ? [replaced] : [])];
  if (!first.length) return plain;
  return {
    tone: 'waiting',
    text: [...first, ...(plain.tone === 'none' ? [] : [plain.text])].join(' '),
    ...(near.length && { backup: true }),
  };
}

function replacedOnLoadLine(replaced: SyncStatus['replacedOnLoad']): string | null {
  if (!replaced) return null;
  if ('unknown' in replaced) {
    return "On loading, this browser took the server's copy of its settings and libraries. Changes an earlier page here hadn't sent may have been replaced.";
  }
  const count = replaced.names.length;
  if (count === 0) return null;
  return `On loading, the server's copy replaced ${count} ${count === 1 ? 'change' : 'changes'} this browser hadn't sent: ${replaced.names.join(', ')}.`;
}

function describeQuietSyncStatus(
  current: SyncStatus,
  now: number
): { text: string; tone: 'ok' | 'waiting' | 'error' | 'none' } {
  const last = Math.max(current.lastPushAt ?? 0, current.lastPullAt ?? 0);
  if (current.pending) {
    return {
      tone: 'waiting',
      text: last
        ? `Changes waiting to sync (last synced ${ago(last, now)}).`
        : 'Changes waiting to sync.',
    };
  }
  if (!last) return { tone: 'none', text: 'Not synced from this browser yet.' };
  return { tone: 'ok', text: `Synced ${ago(last, now)}.` };
}
