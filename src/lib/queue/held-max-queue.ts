import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery';
import type { ComfyUiRuntimeConfig, WorkflowParamValues } from '../comfyui/config';
import type { QueueQualityProfile } from './quality-profile';
import { normalizeQueueQualityProfile } from './quality-profile';
import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';
import { pushSystemTrayMessage } from '../app/system-tray-messages';

export const HELD_MAX_JOBS_STORAGE_KEY = 'prompt-studio.held-max-jobs.v1';
const STORAGE_KEY = HELD_MAX_JOBS_STORAGE_KEY;

export const HELD_MAX_UPDATED_EVENT = 'prompt-studio-held-max-updated';

/** At most this many held jobs are kept (the newest). */
export const HELD_MAX_JOBS_LIMIT = 40;

export type HeldMaxGalleryJob = {
  id: string;
  createdAt: number;
  kind: 'upscale' | 'moire' | 'refine';
  entryId: string;
  qualityProfile: Extract<QueueQualityProfile, 'final' | 'max'>;
  label: string;
};

export type HeldMaxGenerateJob = {
  id: string;
  createdAt: number;
  kind: 'generate';
  qualityProfile: Extract<QueueQualityProfile, 'final' | 'max'>;
  label: string;
  prompt: string;
  negativePrompt?: string;
  model: string;
  tool?: string;
  params?: WorkflowParamValues;
  comfy?: ComfyUiRuntimeConfig;
  /**
   * The rating (Story) or mood (Short) of its scene, as it was when the job was held; '' for none.
   * Always written: a job without it was held by a version that didn't keep it.
   */
  rating?: string;
  /**
   * The page asked for the full adult check of it: for its scene's words, or the Adult generator.
   */
  fullCheck?: boolean;
  /** Made for the Adult generator: only a scheduled batch says so, never worked out from others. */
  adultGenerator?: boolean;
  /** The Gallery take it is made from, whose adult mark it takes over. */
  parentGalleryEntryId?: string;
  derivedKind?: ComfyGalleryEntry['derivedKind'];
  /** The job it repeats: the server looks that one up itself when this is sent. */
  repeatOf?: string;
};

/** What a held job keeps for the adult check, beside what it is sent with. */
type HeldJobSource = Pick<
  HeldMaxGenerateJob,
  'rating' | 'fullCheck' | 'adultGenerator' | 'parentGalleryEntryId' | 'derivedKind' | 'repeatOf'
>;

export type HeldMaxJob = HeldMaxGalleryJob | HeldMaxGenerateJob;

function emitHeldMaxUpdated(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(new CustomEvent(HELD_MAX_UPDATED_EVENT));
}

function readJobs(): HeldMaxJob[] {
  if (typeof window === 'undefined') {
    return [];
  }
  const parsed = readBrowserValue<HeldMaxJob[]>(STORAGE_KEY);
  return Array.isArray(parsed) ? parsed : [];
}

/** Message shown when the waiting-for-idle list is full and a job isn't added. */
export function heldMaxFullMessage(skippedCount = 1): string {
  const which =
    skippedCount === 1 ? 'This job wasn’t added.' : `${skippedCount} job(s) weren’t added.`;
  return `All ${HELD_MAX_JOBS_LIMIT} waiting-for-idle slots are full. ${which} Open Queue → Orchestration to run or clear waiting jobs.`;
}

/** "held 2, 2 not added (the waiting list is full)" for a status line; null when neither. */
export function heldMaxCounts(held: number, notAdded: number, unit = ''): string | null {
  return (
    [
      held > 0 ? `held ${held}${unit}` : null,
      notAdded > 0 ? `${notAdded} not added (the waiting list is full)` : null,
    ]
      .filter(Boolean)
      .join(', ') || null
  );
}

/** Shown with Activity notifications off too: the jobs that weren't added are gone. */
export function notifyHeldMaxFull(skippedCount = 1): void {
  if (typeof window === 'undefined') return;
  pushSystemTrayMessage({
    text: heldMaxFullMessage(skippedCount),
    tone: 'danger',
    href: '/queue',
    ttlMs: 0,
    always: true,
  });
}

/** Plain words when waiting upscale/clean/refine jobs are removed because their Gallery entry is gone (#959). */
export function heldMaxDroppedMessage(dropped: number): string {
  const what = dropped === 1 ? '1 waiting job was' : `${dropped} waiting jobs were`;
  return `${what} removed because the Gallery entry is no longer there.`;
}

/** Status line after flushing the waiting list (#959). */
export function heldMaxFlushStatus(flushed: number, dropped: number): string {
  const droppedNote = dropped > 0 ? heldMaxDroppedMessage(dropped) : '';
  if (flushed > 0) {
    return `Flushed ${flushed} held Best job(s).${droppedNote ? ` ${droppedNote}` : ''}`;
  }
  return droppedNote || 'No held Best jobs could be flushed yet.';
}

/** Always shown (even with Activity notifications off) when waiting jobs are dropped (#959). */
export function notifyHeldMaxDropped(dropped: number): void {
  if (dropped <= 0 || typeof window === 'undefined') return;
  pushSystemTrayMessage({
    text: heldMaxDroppedMessage(dropped),
    tone: 'warning',
    href: '/queue',
    ttlMs: 0,
    always: true,
  });
}

function writeJobs(jobs: HeldMaxJob[]): void {
  if (typeof window === 'undefined') {
    return;
  }
  // Never slice off the oldest entry: callers refuse new jobs when at HELD_MAX_JOBS_LIMIT,
  // and synced lists longer than the limit stay whole (#959).
  writeBrowserValue(STORAGE_KEY, jobs);
  emitHeldMaxUpdated();
}

export function listHeldMaxJobs(): HeldMaxJob[] {
  return readJobs();
}

/** Replace the held-max queue (used by studio-extras sync). */
export function replaceHeldMaxJobs(jobs: HeldMaxJob[]): void {
  writeJobs(Array.isArray(jobs) ? jobs : []);
}

export function holdMaxGalleryEnhance(input: {
  entry: Pick<ComfyGalleryEntry, 'id' | 'model' | 'tool'>;
  kind: 'upscale' | 'moire' | 'refine';
  qualityProfile: Extract<QueueQualityProfile, 'final' | 'max'>;
}): HeldMaxGalleryJob | null {
  const existing = readJobs();
  if (existing.length >= HELD_MAX_JOBS_LIMIT) {
    notifyHeldMaxFull(1);
    return null;
  }
  const job: HeldMaxGalleryJob = {
    id: `held-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    kind: input.kind,
    entryId: input.entry.id,
    qualityProfile: input.qualityProfile,
    label: input.entry.model ?? input.entry.tool ?? input.entry.id.slice(0, 8),
  };
  writeJobs([...existing, job]);
  return job;
}

function appendHeldMaxGenerateJob(
  input: {
    prompt: string;
    negativePrompt?: string;
    model: string;
    tool?: string;
    params?: WorkflowParamValues;
    comfy?: ComfyUiRuntimeConfig;
    qualityProfile?: Extract<QueueQualityProfile, 'final' | 'max'>;
  } & HeldJobSource,
  notify: boolean
): HeldMaxGenerateJob | null {
  const existing = readJobs();
  if (existing.length >= HELD_MAX_JOBS_LIMIT) {
    if (notify) notifyHeldMaxFull(1);
    return null;
  }
  const job: HeldMaxGenerateJob = {
    id: `held-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    kind: 'generate',
    qualityProfile: input.qualityProfile ?? 'max',
    label: input.model || input.tool || 'generate',
    prompt: input.prompt,
    negativePrompt: input.negativePrompt,
    model: input.model,
    tool: input.tool,
    params: input.params,
    comfy: input.comfy,
    rating: input.rating?.trim() ?? '',
    ...(input.fullCheck ? { fullCheck: true } : {}),
    ...(input.adultGenerator ? { adultGenerator: true } : {}),
    ...(input.parentGalleryEntryId ? { parentGalleryEntryId: input.parentGalleryEntryId } : {}),
    ...(input.derivedKind ? { derivedKind: input.derivedKind } : {}),
    ...(input.repeatOf?.trim() ? { repeatOf: input.repeatOf.trim() } : {}),
  };
  writeJobs([...existing, job]);
  return job;
}

export function holdMaxGenerateJob(
  input: {
    prompt: string;
    negativePrompt?: string;
    model: string;
    tool?: string;
    params?: WorkflowParamValues;
    comfy?: ComfyUiRuntimeConfig;
    qualityProfile?: Extract<QueueQualityProfile, 'final' | 'max'>;
  } & HeldJobSource
): HeldMaxGenerateJob | null {
  return appendHeldMaxGenerateJob(input, true);
}

/**
 * When Hold Max is on and the Comfy queue is busy, park Max generate jobs.
 * Returns held count (0 = proceed to queue normally, unless `skipped > 0` because the list is full).
 * The caller says what was skipped, once for all its jobs: notifyHeldMaxFull, or its own error.
 */
export async function maybeHoldMaxGenerateJobs(input: {
  profile?: QueueQualityProfile;
  jobs: Array<
    {
      prompt: string;
      negativePrompt?: string;
      model: string;
      tool?: string;
      params?: WorkflowParamValues;
      comfy?: ComfyUiRuntimeConfig;
    } & HeldJobSource
  >;
}): Promise<{ held: boolean; count: number; skipped?: number }> {
  if (normalizeQueueQualityProfile(input.profile) !== 'max') {
    return { held: false, count: 0 };
  }
  if (input.jobs.length === 0) {
    return { held: false, count: 0 };
  }
  if (!(await shouldHoldMaxUntilIdle())) {
    return { held: false, count: 0 };
  }
  let added = 0;
  let skipped = 0;
  for (const job of input.jobs) {
    const kept = appendHeldMaxGenerateJob(
      {
        ...job,
        qualityProfile: 'max',
      },
      false
    );
    if (kept) added += 1;
    else skipped += 1;
  }
  return skipped > 0 ? { held: true, count: added, skipped } : { held: true, count: added };
}

export function removeHeldMaxJob(id: string): void {
  writeJobs(readJobs().filter(job => job.id !== id));
}

export function clearHeldMaxJobs(): void {
  writeJobs([]);
}

/**
 * The held list with the jobs Clear held took out put back (review 2026-12-18): the cleared jobs
 * first (they were held earlier), then any job held since, each id once. The list as it is now
 * is kept, not replaced by the copy from when Clear was clicked. Pure.
 */
export function mergeHeldMaxJobs(
  cleared: readonly HeldMaxJob[],
  current: readonly HeldMaxJob[]
): HeldMaxJob[] {
  const seen = new Set<string>();
  const out: HeldMaxJob[] = [];
  for (const job of [...cleared, ...current]) {
    if (!job?.id || seen.has(job.id)) continue;
    seen.add(job.id);
    out.push(job);
  }
  return out;
}

/**
 * Undo for Clear held: puts the cleared jobs back into the held list as it is now. 'full' when
 * that would go over HELD_MAX_JOBS_LIMIT: nothing is written (the write would drop the oldest
 * jobs without a word), and the caller says so.
 */
export function restoreClearedHeldMaxJobs(cleared: readonly HeldMaxJob[]): 'restored' | 'full' {
  const merged = mergeHeldMaxJobs(cleared, readJobs());
  if (merged.length > HELD_MAX_JOBS_LIMIT) return 'full';
  writeJobs(merged);
  return 'restored';
}

/**
 * Idle only when the raw /api/health counts are strictly 0 (missing counts = not idle, #294/#1130).
 * Never pass useSystemTrayState.queueHealth here, which defaults missing counts to 0.
 * When a ComfyUI pool is enabled, every endpoint must also be idle (ok with 0 running, 0 pending).
 */
export function isRawHealthIdle(data: Record<string, unknown> | null | undefined): boolean {
  const typed = data as
    | {
        comfyui?: { ok?: boolean; queuePending?: number; queueRunning?: number };
        comfyuiPool?: {
          enabled?: boolean;
          endpoints?: Array<{ ok?: boolean; queuePending?: number; queueRunning?: number }>;
        };
      }
    | null
    | undefined;
  const comfy = typed?.comfyui;
  if (!comfy || comfy.ok !== true) return false;
  if (comfy.queuePending !== 0 || comfy.queueRunning !== 0) return false;
  const pool = typed?.comfyuiPool;
  if (pool?.enabled && pool.endpoints?.length) {
    let anyOk = false;
    for (const ep of pool.endpoints) {
      if (ep.ok !== true) continue;
      anyOk = true;
      if (ep.queuePending !== 0 || ep.queueRunning !== 0) return false;
    }
    if (!anyOk) return false;
  }
  return true;
}

/** Idle only when both counts were read as zero: missing counts are a queue not checked (#294). */
export function isComfyQueueIdle(health: {
  queuePending?: number;
  queueRunning?: number;
}): boolean {
  return health.queuePending === 0 && health.queueRunning === 0;
}

/**
 * Whether ComfyUI's queue is empty, from the health check; null when it couldn't be checked (no
 * answer in time, or no queue counts in it). Never an empty queue for a slow ComfyUI (#294).
 */
export async function fetchComfyQueueIdle(): Promise<boolean | null> {
  try {
    const response = await fetch('/api/health', {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as {
      comfyui?: { queuePending?: number; queueRunning?: number };
    };
    const comfy = data.comfyui ?? {};
    if (typeof comfy.queuePending !== 'number' || typeof comfy.queueRunning !== 'number') {
      return null;
    }
    return isComfyQueueIdle(comfy);
  } catch {
    return null;
  }
}

/** True when Max should be parked instead of queued (also when the queue couldn't be checked). */
export async function shouldHoldMaxUntilIdle(): Promise<boolean> {
  const { loadSettingsCache } = await import('../settings/cache');
  if (loadSettingsCache().shared.holdMaxUntilIdle !== true) {
    return false;
  }
  return (await fetchComfyQueueIdle()) !== true;
}

/**
 * What the Gallery is told of a held job once it is sent: what the page asked for, its scene's rating, and the take it is made from. The full check
 * when that can't be told: the job was held before these were kept, or the take is gone.
 */
export function heldJobRegistration(
  job: HeldMaxGenerateJob,
  inGallery: (entryId: string) => boolean
): {
  prompt: string;
  tool: string;
  mood?: string;
  adultTarget?: true;
  workflowJson?: string;
  parentGalleryEntryId?: string;
  derivedKind?: ComfyGalleryEntry['derivedKind'];
} {
  const parent = job.parentGalleryEntryId;
  const full =
    job.fullCheck === true ||
    job.adultGenerator === true ||
    typeof job.rating !== 'string' ||
    (parent !== undefined && !inGallery(parent));
  return {
    prompt: job.prompt,
    tool: job.tool ?? 'held-max',
    ...(job.rating ? { mood: job.rating } : {}),
    ...(parent ? { parentGalleryEntryId: parent } : {}),
    ...(job.derivedKind ? { derivedKind: job.derivedKind } : {}),
    // An Adult generator batch is held for the full check either way: the record of one sent at once.
    ...(job.comfy?.workflowJson && !job.adultGenerator
      ? { workflowJson: job.comfy.workflowJson }
      : {}),
    ...(full ? { adultTarget: true as const } : {}),
  };
}
