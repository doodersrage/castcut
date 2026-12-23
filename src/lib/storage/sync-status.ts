/**
 * What this browser last managed with the server copy: when it last pushed and pulled, which
 * namespaces failed to push, and whether changes are waiting. Shown in Settings → Server storage;
 * before, a failed push was silent until another device came up without the change.
 */
import type { StorageNamespace } from './namespaces';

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

function load(): SyncStatus {
  if (status) return status;
  status = {};
  try {
    const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as SyncStatus) : null;
    if (parsed && typeof parsed === 'object') {
      // A push scheduled by a page that has since closed is not waiting any more, and that
      // page's failed pull is not this page's.
      status = { ...parsed, pending: false, pullFailedAt: undefined, replacedOnLoad: undefined };
    }
  } catch {
    // Unreadable storage: start empty.
  }
  return status;
}

function update(patch: (current: SyncStatus) => SyncStatus): void {
  const next = patch(load());
  status = next;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // The line in Settings is a convenience; it may not survive a reload.
  }
  for (const listener of listeners) listener();
}

export function noteSyncPush(
  namespace: StorageNamespace,
  ok: boolean,
  now = Date.now(),
  why?: 'adult-register-unreadable'
): void {
  update(current => {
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
    const nextUnreadable = why ? [...unreadable, namespace] : unreadable;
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

export function noteSyncPull(ok: boolean, now = Date.now()): void {
  if (!ok) return;
  update(current => ({ ...current, lastPullAt: now }));
}

/** This page's startup pull: not over yet, over with the server's copy merged in, or failed. */
export type StartupPullState = 'waiting' | 'done' | 'failed';
let startupPull: StartupPullState = 'waiting';

/**
 * 'done' once the pulled copy is merged into this browser's — later than
 * isSettingsSyncedWithServer, which says that it has arrived.
 */
export function startupPullState(): StartupPullState {
  return startupPull;
}

/** This page's startup pull from the server: done, or failed (nothing is pushed then). */
export function noteStartupPull(ok: boolean, now = Date.now()): void {
  const state = ok ? 'done' : 'failed';
  if (startupPull !== state) {
    startupPull = state;
    for (const listener of listeners) listener();
  }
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

export function subscribeSyncStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test hook. */
export function resetSyncStatus(): void {
  status = {};
  startupPull = 'waiting';
}

const NAMESPACE_LABELS: Partial<Record<StorageNamespace, string>> = {
  'settings-cache': 'settings',
  'prompt-history': 'history',
  'comfy-gallery': 'gallery',
  'gallery-deleted-ids': 'gallery',
  'studio-extras': 'Cast, stories and libraries',
};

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
): { text: string; tone: 'ok' | 'waiting' | 'error' | 'none' } {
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
    const what = [
      ...new Set(current.failed.namespaces.map(name => NAMESPACE_LABELS[name] ?? name)),
    ];
    return {
      tone: 'error',
      text: `Couldn't reach the server ${ago(current.failed.at, now)} (${what.join(', ')}) — retrying every minute. Changes stay in this browser until then.`,
    };
  }
  const plain = describeQuietSyncStatus(current, now);
  const replaced = replacedOnLoadLine(current.replacedOnLoad);
  return replaced
    ? { tone: 'waiting', text: plain.tone === 'none' ? replaced : `${replaced} ${plain.text}` }
    : plain;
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
