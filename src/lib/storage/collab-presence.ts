/**
 * Shared-project live presence + draft broadcast (collab-lite), through /api/collab (SSE + POST).
 * A server setting, off by default (COLLAB_ENABLED); rooms, presence names and ids come from the
 * server (collab-access-server.ts). No BroadcastChannel since 2026-12-10: a page-sent identity
 * between tabs could not be checked.
 */

export type CollabPresencePeer = {
  peerId: string;
  displayName: string;
  projectId: string;
  tool?: string;
  lastSeenAt: number;
};

/** Structured fields for field-level collab sync (v2). */
export type CollabDraftFields = {
  hints?: string;
  model?: string;
  detail?: string;
  instruction?: string;
  positive?: string;
  negative?: string;
};

export type CollabDraftPayload = {
  projectId: string;
  peerId: string;
  tool?: string;
  /** Legacy whole-text draft — still used when fields are absent. */
  draft: string;
  /** Structured field patches (preferred when present). */
  fields?: CollabDraftFields;
  changedFields?: (keyof CollabDraftFields)[];
  updatedAt: number;
};

export type CollabRoomEvent =
  | { type: 'presence'; peers: CollabPresencePeer[] }
  | { type: 'draft'; payload: CollabDraftPayload }
  | { type: 'ping'; at: number };

export function normalizeCollabProjectId(projectId: string | null | undefined): string {
  return projectId?.trim() || 'default';
}

/** Room id from `?project=` (same param gallery uses for project filter). */
export function readCollabProjectIdFromSearch(search: string, fallback?: string | null): string {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const fromUrl = new URLSearchParams(raw).get('project')?.trim();
  return normalizeCollabProjectId(fromUrl || fallback);
}

export function buildCollabShareUrl(
  href: string,
  projectId: string,
  origin = 'http://localhost'
): string {
  const url = new URL(href, origin);
  const room = normalizeCollabProjectId(projectId);
  if (room === 'default') {
    url.searchParams.delete('project');
  } else {
    url.searchParams.set('project', room);
  }
  return url.toString();
}

/** A picture a draft's text came from, named so the server can check it (collab-draft-server.ts). */
export type CollabDraftSource = { url?: string; entryId?: string; promptId?: string };

/** The Gallery picture a handoff came from, as a draft source; null when it names none. */
export function collabDraftSourceFromHandoff(payload: {
  galleryEntryId?: string;
  promptId?: string;
  imageUrl?: string;
}): CollabDraftSource | null {
  const source: CollabDraftSource = {};
  if (payload.galleryEntryId?.trim()) source.entryId = payload.galleryEntryId.trim();
  if (payload.promptId?.trim()) source.promptId = payload.promptId.trim();
  const url = payload.imageUrl?.trim();
  if (url && !url.startsWith('data:') && !url.startsWith('blob:')) source.url = url;
  return Object.keys(source).length ? source : null;
}

/** What GET /api/collab/status answers: off, or the account's name and the rooms open to it. */
export type CollabStatus =
  | { enabled: false }
  | {
      enabled: true;
      ok: boolean;
      error?: string;
      signInOn?: boolean;
      displayName?: string;
      projects?: Array<{ id: string; name: string }>;
    };

export function pruneStalePeers(
  peers: CollabPresencePeer[],
  now = Date.now(),
  ttlMs = 15_000
): CollabPresencePeer[] {
  return peers.filter(peer => now - peer.lastSeenAt <= ttlMs);
}

export function upsertPresencePeer(
  peers: CollabPresencePeer[],
  next: CollabPresencePeer
): CollabPresencePeer[] {
  const without = peers.filter(peer => peer.peerId !== next.peerId);
  return pruneStalePeers([...without, next]);
}

/**
 * A page's own draft as one comparable value. The page's last draft change is when this changed,
 * not when it re-rendered: a re-render with the same text is no edit, and a remote draft arriving
 * then is still offered (#350).
 */
export function collabDraftSignature(
  draft: string | undefined,
  fields: CollabDraftFields | undefined
): string {
  return JSON.stringify([draft ?? null, fields ?? null]);
}

export function shouldWarnRemoteDraft(
  localUpdatedAt: number | undefined,
  remote: CollabDraftPayload,
  selfPeerId: string
): boolean {
  if (remote.peerId === selfPeerId) {
    return false;
  }
  if (!localUpdatedAt) {
    return true;
  }
  return remote.updatedAt > localUpdatedAt + 250;
}

/** Resolve a collab field, falling back to the legacy draft string when appropriate. */
export function resolveCollabFieldValue(
  payload: CollabDraftPayload,
  field: keyof CollabDraftFields
): string | undefined {
  const fromFields = payload.fields?.[field]?.trim();
  if (fromFields) {
    return fromFields;
  }
  if (field === 'hints' || field === 'instruction' || field === 'positive') {
    return payload.draft?.trim() || undefined;
  }
  return undefined;
}

export function mergeCollabDraftFields(
  base: CollabDraftFields | undefined,
  patch: CollabDraftFields
): CollabDraftFields {
  return { ...base, ...patch };
}

/**
 * Asks GET /api/collab/status once and keeps the answer for the page's life — `{ enabled: false }`
 * included. A request that got no answer (the browser's network changed, the server restarting)
 * or whose body wasn't JSON (a proxy's error page) is not an answer: it is forgotten, the promise
 * rejects, and the next call asks again. A JSON answer that isn't an object counts as collab off.
 */
export function createCollabStatusLoader(
  fetchStatus: () => Promise<Response> = () => fetch('/api/collab/status', { cache: 'no-store' })
): () => Promise<CollabStatus> {
  let request: Promise<CollabStatus> | null = null;
  return () => {
    if (!request) {
      const asked: Promise<CollabStatus> = fetchStatus()
        .then(response => response.json() as Promise<CollabStatus>)
        .then(status =>
          status && typeof status === 'object' ? status : { enabled: false as const }
        )
        .catch(error => {
          if (request === asked) request = null;
          throw error;
        });
      request = asked;
    }
    return request;
  };
}

/** Wait before asking for the collab status again: 1 s, doubling, at most 30 s. */
export function collabStatusRetryDelay(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** attempt);
}

type CollabStatusTimers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

/**
 * Loads the collab status and hands it to `onStatus`, asking again with backoff
 * (collabStatusRetryDelay) while no answer comes. Returns a stop function: after it, nothing more
 * is asked and `onStatus` is not called.
 */
export function watchCollabStatus(
  load: () => Promise<CollabStatus>,
  onStatus: (status: CollabStatus) => void,
  timers: CollabStatusTimers = {
    setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
    clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  }
): () => void {
  let live = true;
  let retry: unknown;
  const ask = (attempt: number) => {
    retry = undefined;
    load().then(
      status => {
        if (live) onStatus(status);
      },
      () => {
        if (live)
          retry = timers.setTimeout(() => ask(attempt + 1), collabStatusRetryDelay(attempt));
      }
    );
  };
  ask(0);
  return () => {
    live = false;
    if (retry !== undefined) timers.clearTimeout(retry);
  };
}
