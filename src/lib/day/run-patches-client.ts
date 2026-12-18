'use client';

/**
 * A server-rendered run, on the page (FINISHING_PLAN Phase 3, step 8): it is started there
 * (POST /api/scene-runs/server) and what the server does comes back as patches, applied in order
 * — the Scene (useScenePage.applyServerPatch), the run's record, and here its takes: each in the
 * Gallery as the page's own queue would register it (polled from ComfyUI for its picture), with
 * its checks; the dressed plates it made, in this browser's store.
 */
import type { DayDressPlateEntry } from './dress-plate-cache';
import type { RunBundle } from './run-bundle';
import type { RunPatch, RunPatchTake } from './run-loop-server';
import type { GalleryAdultCheck } from '../gallery/adult-check';
import type {
  ComfyGalleryEntry,
  GalleryFiledFromRun,
  GalleryPlayChecks,
} from '../gallery/comfyui-gallery-entry';

export type ServerRunPatchRow = {
  seq: number;
  at: number;
  patch: RunPatch & { dressPlates?: DayDressPlateEntry[] };
};

/** Send the run's bundle and wait for the server to keep it. */
export async function sendRunBundle(bundle: RunBundle): Promise<boolean> {
  try {
    const response = await fetch('/api/scene-runs/bundle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bundle }),
    });
    if (!response.ok) return false;
    const body = (await response.json().catch(() => null)) as { queueSettings?: string } | null;
    // Kept without its queue settings (too large): the server cannot render it.
    return body?.queueSettings !== 'too large';
  } catch {
    return false;
  }
}

/** Ask the server to render (or pause) the run. Null when it did; why not otherwise. */
export async function askServerRun(
  runId: string,
  action: 'start' | 'pause' | 'cancel'
): Promise<string | null> {
  try {
    const response = await fetch('/api/scene-runs/server', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runId, action }),
    });
    if (response.ok) return null;
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    return body?.error?.trim() || `The server said no (${response.status}).`;
  } catch {
    return 'The server could not be reached.';
  }
}

/** What the server did after `after` (its patches in order), and whether it is still rendering. */
export async function fetchServerRunPatches(
  runId: string,
  after: number
): Promise<{ active: boolean; patches: ServerRunPatchRow[] } | null> {
  try {
    const params = new URLSearchParams({ runId, after: String(after) });
    const response = await fetch(`/api/scene-runs/server?${params.toString()}`);
    if (!response.ok) return null;
    return (await response.json()) as { active: boolean; patches: ServerRunPatchRow[] };
  } catch {
    return null;
  }
}

const SEQ_KEY = (runId: string) => `castcut-server-run-seq:${runId}`;

/** The last patch this browser applied for a run. */
export function appliedServerSeq(runId: string): number {
  try {
    return Math.max(0, Number(window.localStorage.getItem(SEQ_KEY(runId)) ?? 0) || 0);
  } catch {
    return 0;
  }
}

export function markServerSeq(runId: string, seq: number): void {
  try {
    window.localStorage.setItem(SEQ_KEY(runId), String(seq));
  } catch {
    // Private window: the page applies from the start next time (idempotent).
  }
}

/** The run's takes in the Gallery, with their checks; its dressed plates in this browser. */
export async function applyServerRunTakes(
  takes: readonly RunPatchTake[] | undefined,
  plates: readonly DayDressPlateEntry[] | undefined,
  owner: { characterId?: string }
): Promise<void> {
  if (takes?.length) {
    const {
      loadComfyGallery,
      recordGalleryPlayChecks,
      setGalleryAdultCheck,
      updateComfyGalleryByPromptId,
    } = await import('@/lib/gallery/comfyui-gallery');
    const { registerComfyGalleryJob } = await import('@/lib/gallery/comfyui-gallery-client');
    const { scheduleComfyGalleryPoll } = await import('@/lib/gallery/comfyui-gallery-poller');
    const known = new Set(loadComfyGallery().map(entry => entry.promptId));
    for (const take of takes) {
      // A clip the run made: filed as a page run's clip is (2026-12-08).
      if (take.kind === 'clip') {
        applyServerClipTake(take, owner, {
          known,
          find: promptId => loadComfyGallery().find(entry => entry.promptId === promptId),
          register: job => void registerComfyGalleryJob(job),
          update: (promptId, patch) => void updateComfyGalleryByPromptId(promptId, patch),
          record: (promptId, checks) => void recordGalleryPlayChecks(promptId, checks),
          poll: (promptId, comfyUrl) => void scheduleComfyGalleryPoll(promptId, { comfyUrl }),
          adult: (promptId, check) => void setGalleryAdultCheck(promptId, check),
        });
        continue;
      }
      // The server's adult-appearance gate (run-loop-server.ts): withheld is hidden for good —
      // set before the entry is polled, so it never shows.
      const adult = take.adultCheck;
      if (!known.has(take.promptId)) {
        registerComfyGalleryJob({
          promptId: take.promptId,
          prompt: take.prompt ?? '',
          tool: 'day',
          ...(take.model ? { model: take.model } : {}),
          ...(owner.characterId ? { characterId: owner.characterId } : {}),
          comfyUrl: take.comfyUrl ?? 'http://127.0.0.1:8188',
          ...(take.queueNotes?.length ? { queueNotes: take.queueNotes } : {}),
        } as Parameters<typeof registerComfyGalleryJob>[0]);
        known.add(take.promptId);
        // The server run retries its own takes (an out-of-memory take once, the LLM unloaded:
        // run-oom.ts): this page's gallery doesn't queue a second copy of a failed one.
        updateComfyGalleryByPromptId(take.promptId, { oomRetryAttempted: true });
        if (adult) setGalleryAdultCheck(take.promptId, adult);
        // Its picture and status, from ComfyUI (the page's own poll).
        void scheduleComfyGalleryPoll(take.promptId, { comfyUrl: take.comfyUrl });
      } else if (adult) {
        setGalleryAdultCheck(take.promptId, adult);
      }
      if (take.playChecks) {
        const { at: _at, ...checks } = take.playChecks;
        recordGalleryPlayChecks(take.promptId, checks);
      }
    }
  }
  if (plates?.length) {
    const { findDressPlate, saveDressPlate } = await import('./dress-plate-store');
    for (const plate of plates) if (!findDressPlate(plate.key)) saveDressPlate(plate);
  }
}

/** Where {@link applyServerClipTake} files a clip: the page's Gallery (a stand-in in tests). */
export type ServerClipGalleryIo = {
  /** Prompt ids already in the Gallery (added to as it files). */
  known: Set<string>;
  find: (promptId: string) => { id: string; adultCheck?: GalleryAdultCheck | null } | undefined;
  register: (job: ReturnType<typeof serverClipGalleryJob>) => void;
  update: (promptId: string, patch: Partial<ComfyGalleryEntry>) => void;
  record: (promptId: string, checks: Omit<GalleryPlayChecks, 'at'>) => void;
  poll: (promptId: string, comfyUrl: string | undefined) => void;
  /** Set the adult mark on an entry already there (setGalleryAdultCheck). */
  adult: (promptId: string, check: NonNullable<RunPatchTake['adultCheck']>) => void;
};

/**
 * A server run's clip in the page's Gallery (2026-12-08): registered as a page run's clip is
 * ({@link serverClipGalleryJob}), filed finished with its output (or failed), never queued again
 * by the page's out-of-memory retry, and its checks recorded on it — what Cut, the Gallery and the
 * clip checks read on a clip's entry. It is filed with its adult mark (the server's verdict and its
 * still's mark — run-clip-adult.ts serverClipAdultMark), combined with what it inherits from its
 * still's entry here: a held or withheld clip is never shown, copied or sent. A clip already there
 * gets its checks, and the server's mark unless it has a verdict of its own by now (passed or
 * withheld by the Gallery's re-check), which a patch applied again never undoes.
 */
export function applyServerClipTake(
  take: RunPatchTake,
  owner: { characterId?: string },
  io: ServerClipGalleryIo,
  /**
   * Filed later (the back-fill, clip-backfill.ts): when it was made, and which run it came from
   * (with `replaced` when its take holds another clip now) — kept on the entry.
   */
  later?: { at: number; filedFromRun: GalleryFiledFromRun }
): void {
  if (io.known.has(take.promptId) && take.adultCheck) {
    const own = io.find(take.promptId)?.adultCheck;
    const settled = own && !own.inherited && (own.state === 'passed' || own.state === 'withheld');
    if (!settled) io.adult(take.promptId, take.adultCheck);
  }
  if (!io.known.has(take.promptId) && take.prompt !== undefined) {
    const parent = take.stillPromptId ? io.find(take.stillPromptId) : undefined;
    io.register(serverClipGalleryJob(take, parent?.id, owner.characterId));
    io.known.add(take.promptId);
    const landed = take.status === 'completed' && Boolean(take.images?.length);
    io.update(take.promptId, {
      oomRetryAttempted: true,
      ...(landed
        ? {
            status: 'completed',
            images: take.images,
            queuePosition: null,
            completedAt: later?.at ?? Date.now(),
          }
        : take.status === 'error'
          ? { status: 'error', queuePosition: null }
          : {}),
      ...(later ? { queuedAt: later.at, filedFromRun: later.filedFromRun } : {}),
    });
    if (take.status === 'completed' && !landed) io.poll(take.promptId, take.comfyUrl);
  }
  if (take.playChecks && io.known.has(take.promptId)) {
    const { at: _at, ...checks } = take.playChecks;
    io.record(take.promptId, checks);
  }
}

/**
 * A server run's clip as a page run's clip is registered (day-animate-run.ts sendComfyUi with
 * queueTool 'video', derivedKind 'i2v', its still's entry as parent — which also carries the
 * still's adult mark to it). Pure.
 */
export function serverClipGalleryJob(
  take: RunPatchTake,
  parentGalleryEntryId: string | undefined,
  characterId: string | undefined,
  now = Date.now()
) {
  return {
    promptId: take.promptId,
    prompt: take.prompt ?? '',
    tool: 'video',
    derivedKind: 'i2v' as const,
    ...(take.model ? { model: take.model } : {}),
    ...(parentGalleryEntryId ? { parentGalleryEntryId } : {}),
    ...(characterId ? { characterId } : {}),
    ...(take.queueParams ? { queueParams: take.queueParams } : {}),
    ...(take.queueNotes?.length ? { queueNotes: [...take.queueNotes] } : {}),
    // Its adult mark from the server; what it inherits from its parent is added on filing.
    ...(take.adultCheck ? { adultCheck: { ...take.adultCheck, at: now } } : {}),
    comfyUrl: take.comfyUrl ?? 'http://127.0.0.1:8188',
  };
}
