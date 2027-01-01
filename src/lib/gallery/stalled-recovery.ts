/**
 * Jobs Castcut gave up on that ComfyUI may still have (R8, M0 audit G6). A render whose poll ran
 * out ("Timed out waiting for ComfyUI") or whose prompt id the engine didn't know for a moment
 * ("Job not found (engine restarted)") is marked failed, and nothing looked at it again — even
 * when ComfyUI finished it a minute later, its picture sat in ComfyUI's history and the take
 * never landed.
 *
 * Now each app start asks the engine once about the recent ones: still running or finished →
 * the entry goes back to running and the normal poll takes it from there (the completed path:
 * the durable copy, the take landing on its card). Still unknown → left as it is.
 *
 * One left on "Job not found" whose Shot has its take landed under the same job id is asked about
 * however old it is (#750): a run queued that take again after ComfyUI restarted, and the Gallery
 * was told the old job was gone. The server answers with the job it became. A finished job leaves
 * its entry as it is unless its picture can be shown and is still the one it made: ComfyUI gives a
 * file's name out again once its folder is cleaned (comfyui/job-files-server.ts).
 */
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';

/** What became of a job, for the Queue: a cancel is not a failure, and lost ≠ broken. */
export type GalleryJobOutcome =
  | 'pending'
  | 'running'
  | 'completed'
  | 'cancelled'
  /** The engine didn't know the job (restarted, or it went to another host). */
  | 'lost'
  /** Castcut stopped waiting; the job may have finished since. */
  | 'timed-out'
  | 'failed';

const LOST_RE = /not found|unknown prompt|engine restarted|id lost/i;
/** The app's own "Job not found", and nothing else that wasn't found (a model, a node). */
const JOB_LOST_RE = /^job not found/i;
const TIMED_OUT_RE = /^timed out waiting for/i;

export function galleryJobOutcome(
  entry: Pick<ComfyGalleryEntry, 'status' | 'statusMessage'>
): GalleryJobOutcome {
  if (entry.status !== 'error') return entry.status;
  const message = entry.statusMessage?.trim() ?? '';
  if (message.toLowerCase() === 'cancelled') return 'cancelled';
  if (TIMED_OUT_RE.test(message)) return 'timed-out';
  if (LOST_RE.test(message)) return 'lost';
  return 'failed';
}

/** A Queue row's word for it. */
export const GALLERY_JOB_OUTCOME_LABELS: Record<GalleryJobOutcome, string> = {
  pending: 'Waiting',
  running: 'Running',
  completed: 'Done',
  cancelled: 'Cancelled',
  lost: 'Lost',
  'timed-out': 'Timed out',
  failed: 'Failed',
};

/** How far back an app start looks, and how many it asks about. */
export const STALLED_RECOVERY_WINDOW_MS = 48 * 60 * 60 * 1000;
export const STALLED_RECOVERY_MAX = 20;
/** Older ones, whose take landed: as many again, so they never keep a recent one waiting. */
export const LANDED_RECOVERY_MAX = 20;

/** What an entry found again says until its job is asked about by the poll. */
export const FOUND_AGAIN_MESSAGE = 'Found again — ComfyUI still had it';

/**
 * An entry more than two days old that was just found again: its job, finished long ago, is not
 * one that has just finished. Nobody is told, and nothing that follows a job is started.
 */
export function oldEntryFoundAgain(
  entry: Pick<ComfyGalleryEntry, 'statusMessage' | 'queuedAt'> | null | undefined,
  now = Date.now()
): boolean {
  return (
    entry?.statusMessage === FOUND_AGAIN_MESSAGE &&
    now - (entry.queuedAt ?? 0) >= STALLED_RECOVERY_WINDOW_MS
  );
}

/**
 * The jobs worth asking the engine about again: recent ones, timed out or lost, newest first; then
 * lost ones whose take landed (`landed`: the job ids of the Shots' takes), however old. Those can
 * stay lost for good, so each visit starts at another of them (`start`, 0 to 1) and goes round:
 * none is always behind the same ones.
 */
export function stalledRecoveryCandidates<
  E extends Pick<ComfyGalleryEntry, 'promptId' | 'status' | 'statusMessage' | 'queuedAt'> & {
    images?: readonly unknown[];
  },
>(
  entries: readonly E[],
  options: {
    now?: number;
    asked?: ReadonlySet<string>;
    landed?: ReadonlySet<string>;
    start?: number;
  } = {}
): E[] {
  const now = options.now ?? Date.now();
  const recent = (entry: E) => now - (entry.queuedAt ?? 0) < STALLED_RECOVERY_WINDOW_MS;
  const landed = (entry: E) =>
    Boolean(options.landed?.has(entry.promptId.trim())) &&
    JOB_LOST_RE.test(entry.statusMessage?.trim() ?? '') &&
    !entry.images?.length;
  const lost = entries
    .filter(entry => {
      const outcome = galleryJobOutcome(entry);
      return (outcome === 'timed-out' || outcome === 'lost') && Boolean(entry.promptId?.trim());
    })
    .sort((a, b) => (b.queuedAt ?? 0) - (a.queuedAt ?? 0));
  const older = lost.filter(entry => !recent(entry) && landed(entry));
  const from = Math.floor((options.start ?? 0) * older.length);
  const notAsked = (entry: E) => !options.asked?.has(entry.promptId.trim());
  return [
    ...lost.filter(entry => recent(entry) && notAsked(entry)).slice(0, STALLED_RECOVERY_MAX),
    ...[...older.slice(from), ...older.slice(0, from)]
      .filter(notAsked)
      .slice(0, LANDED_RECOVERY_MAX),
  ];
}

/** Prompt ids asked about in this session (one ask each). */
const asked = new Set<string>();
/** Where this visit starts among the older ones. */
const visitStart = Math.random();

/** What recovery needs from the Gallery, the engine and the poll (the real ones by default). */
export type StalledRecoveryDeps = {
  /** Resolves once the whole Gallery is loaded (not its first page, nor an empty one). */
  ready: () => Promise<void>;
  gallery: () => readonly ComfyGalleryEntry[];
  /** The job ids of the takes landed on a Shot (with their picture); none by default. */
  landed?: () => ReadonlySet<string>;
  fetchStatus: (
    entry: ComfyGalleryEntry
  ) => Promise<{ status: string; images?: unknown[]; engineUrl?: string } | null>;
  /** Where to start among the older ones (0 to 1); this visit's own place by default. */
  start?: number;
  /** Whether a finished job's pictures are still the ones it made, and can all be shown. */
  canShow?: (
    entry: ComfyGalleryEntry,
    status: { images?: unknown[]; engineUrl?: string }
  ) => Promise<boolean>;
  markRunning: (promptId: string) => void;
  poll: (promptId: string, comfyUrl: string | undefined) => void;
};

/** The takes on the saved Shots that have a picture, by the job id each was landed under. */
export function landedTakeIds(scenes: unknown): Set<string> {
  const ids = new Set<string>();
  for (const scene of Array.isArray(scenes) ? scenes : []) {
    const takes = (scene as { takes?: unknown } | null)?.takes;
    for (const take of Array.isArray(takes) ? takes : []) {
      const { promptId, imageUrl } = (take ?? {}) as { promptId?: unknown; imageUrl?: unknown };
      if (
        typeof promptId === 'string' &&
        promptId.trim() &&
        typeof imageUrl === 'string' &&
        imageUrl
      )
        ids.add(promptId.trim());
    }
  }
  return ids;
}

/** Whether the server can tell a ComfyUI job's files are still the ones it made. */
export async function jobFilesUnchanged(promptId: string, comfyUrl?: string): Promise<boolean> {
  const params = new URLSearchParams({ promptId, files: '1' });
  if (comfyUrl?.trim()) params.set('comfyUrl', comfyUrl.trim());
  const response = await fetch(`/api/comfyui/jobs?${params.toString()}`);
  if (!response.ok) return false;
  return ((await response.json()) as { filesAreItsOwn?: unknown }).filesAreItsOwn === true;
}

/** Whether the app's picture route gives each of these. */
export async function picturesShown(paths: readonly string[]): Promise<boolean> {
  for (const path of paths) {
    const response = await fetch(path);
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) return false;
  }
  return paths.length > 0;
}

/** The app's own Gallery, engines and poll. */
export async function realDeps(): Promise<StalledRecoveryDeps> {
  const [gallery, engine, store, settings, pictures] = await Promise.all([
    import('./comfyui-gallery'),
    import('../engine'),
    import('./db-store'),
    import('../settings/cache'),
    import('./picture-check'),
  ]);
  return {
    ready: () => store.awaitFullGalleryHydration(),
    gallery: () => gallery.loadComfyGallery(),
    landed: () =>
      landedTakeIds(
        (settings.loadSettingsCache().tools as { scene?: { scenes?: unknown } }).scene?.scenes
      ),
    fetchStatus: entry =>
      engine
        .getEngineAdapterById(entry.engineId)
        .fetchJobStatus(entry.promptId.trim(), entry.comfyUrl),
    canShow: async (entry, status) => {
      const adapter = engine.getEngineAdapterById(entry.engineId);
      const url = status.engineUrl || entry.comfyUrl;
      // ComfyUI's own jobs: another engine's names aren't numbered from what is in a folder.
      if (
        adapter.id === engine.comfyEngineAdapter.id &&
        !(await jobFilesUnchanged(entry.promptId.trim(), url))
      )
        return false;
      return picturesShown(
        ((status.images ?? []) as Parameters<typeof adapter.buildViewPath>[1][]).map(image =>
          adapter.buildViewPath(url, image)
        )
      );
    },
    markRunning: promptId => {
      // Its picture is still to come: marked as a new take's is, in the same step. A mark of its own stays.
      const entries = gallery.loadComfyGallery();
      const entry = entries.find(item => item.promptId === promptId);
      const mark = entry && pictures.newEntryAdultMark({ ...entry, status: 'running' }, entries);
      if (mark && mark !== entry?.adultCheck) gallery.setGalleryAdultCheck(promptId, mark);
      gallery.updateComfyGalleryByPromptId(promptId, {
        status: 'running',
        statusMessage: FOUND_AGAIN_MESSAGE,
      });
    },
    poll: (promptId, comfyUrl) => {
      void import('./comfyui-gallery-poller').then(({ scheduleComfyGalleryPoll }) =>
        scheduleComfyGalleryPoll(promptId, { comfyUrl })
      );
    },
  };
}

/**
 * Ask the engine about each candidate; a job it still has (running, or finished) is handed back
 * to the normal poll. Returns how many were found again.
 */
export async function recoverStalledGalleryJobs(
  deps?: StalledRecoveryDeps
): Promise<{ asked: number; found: number }> {
  if (!deps && typeof window === 'undefined') return { asked: 0, found: 0 };
  const use = deps ?? (await realDeps());
  await use.ready();
  const candidates = stalledRecoveryCandidates(use.gallery(), {
    asked,
    landed: use.landed?.(),
    start: use.start ?? visitStart,
  });
  // What was asked about may have changed while it was looked at: landed another way, cancelled,
  // deleted, or found by a second look at the same time. Then it is left alone.
  const unchanged = (entry: ComfyGalleryEntry) => {
    const at = use.gallery().find(item => item.id === entry.id);
    return (
      at?.promptId === entry.promptId &&
      at.status === entry.status &&
      at.statusMessage === entry.statusMessage &&
      (at.images?.length ?? 0) === (entry.images?.length ?? 0)
    );
  };
  let found = 0;
  for (const entry of candidates) {
    const promptId = entry.promptId.trim();
    if (asked.has(promptId) || !unchanged(entry)) continue;
    asked.add(promptId);
    try {
      const status = await use.fetchStatus(entry);
      const back =
        status &&
        (status.status === 'running' ||
          status.status === 'pending' ||
          (status.status === 'completed' && (status.images?.length ?? 0) > 0));
      if (!back) continue;
      if (status.status === 'completed' && use.canShow && !(await use.canShow(entry, status)))
        continue;
      if (!unchanged(entry)) continue;
      use.markRunning(promptId);
      use.poll(promptId, status.engineUrl || entry.comfyUrl);
      found += 1;
    } catch {
      // The engine unreachable: the next app start asks again.
      asked.delete(promptId);
    }
  }
  return { asked: candidates.length, found };
}
