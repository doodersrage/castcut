'use client';

/**
 * A server-rendered run, on the page (FINISHING_PLAN Phase 3, step 8): it is started there
 * (POST /api/scene-runs/server) and what the server does comes back as patches, applied in order
 * — the Scene (useScenePage.applyServerPatch), the run's record, and here its takes: each in the
 * Gallery as the page's own queue would register it (polled from ComfyUI for its picture), with
 * its checks; the dressed plates it made, in this browser's store.
 */
import type { DayDressPlateEntry } from './dress-plate-cache';
import { describeOversizedQueueSettings, describeOversizedRunBundle } from './run-bundle-size';
import type { RunBundle } from './run-bundle';
import type { RunPatch, RunPatchTake } from './run-loop-server';
import type { GalleryAdultCheck } from '../gallery/adult-check';
import type { ComfyGalleryEntry, GalleryPlayChecks } from '../gallery/comfyui-gallery-entry';

export type ServerRunPatchRow = {
  seq: number;
  at: number;
  patch: RunPatch & { dressPlates?: DayDressPlateEntry[] };
};

/** Send the run's bundle and wait for the server to keep it. Null when OK; why not otherwise. */
export async function sendRunBundleWithReason(bundle: RunBundle): Promise<string | null> {
  try {
    const response = await fetch('/api/scene-runs/bundle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bundle }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      if (response.status === 413) {
        return body?.error || describeOversizedRunBundle(bundle);
      }
      return body?.error || 'its inputs did not reach the server';
    }
    const body = (await response.json().catch(() => null)) as { queueSettings?: string } | null;
    // Kept without its queue settings (too large): the server cannot render it.
    return body?.queueSettings === 'too large' ? describeOversizedQueueSettings(bundle) : null;
  } catch {
    return 'its inputs did not reach the server';
  }
}

/** Send the run's bundle and wait for the server to keep it. */
export async function sendRunBundle(bundle: RunBundle): Promise<boolean> {
  return (await sendRunBundleWithReason(bundle)) === null;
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

/**
 * One patch, applied: its takes in the Gallery first, then its Scene and run. A Scene that lists a
 * take at the adult check loses it when the Gallery doesn't have it yet. `stopped`: the page was
 * left meanwhile — false, and the patch is applied when it is opened again.
 */
export async function applyServerRunPatch<P extends { takes?: readonly RunPatchTake[] }>(
  patch: P,
  io: { file: (patch: P) => Promise<void>; page: (patch: P) => void; stopped: () => boolean }
): Promise<boolean> {
  await io.file(patch);
  if (io.stopped()) return false;
  io.page(patch);
  return true;
}

/** Said where the run's status shows, while a patch can't be applied (the Gallery won't take it). */
export const SERVER_RUN_NOT_SHOWN =
  'What the run did since couldn’t be added to this page yet. Trying again every few seconds.';

/**
 * What the server did since, applied in order. One that throws isn't marked as applied, so the
 * next pull tries it again; `failed` hears whether this pull stopped at one.
 */
export async function pullServerRunPatches(
  runId: string,
  io: {
    file: (patch: ServerRunPatchRow['patch']) => Promise<void>;
    page: (patch: ServerRunPatchRow['patch']) => void;
    stopped: () => boolean;
    failed: (failed: boolean) => void;
  }
): Promise<void> {
  const answer = await fetchServerRunPatches(runId, appliedServerSeq(runId));
  if (!answer || io.stopped()) return;
  try {
    for (const row of answer.patches ?? []) {
      if (!(await applyServerRunPatch(row.patch, io))) return;
      markServerSeq(runId, row.seq);
    }
    io.failed(false);
  } catch (error) {
    console.error('A step of a server run could not be applied:', error);
    if (!io.stopped()) io.failed(true);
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
    const { getCharacter } = await import('@/lib/character/os');
    const { recordCastOutfitWorn } = await import('@/lib/cast/wardrobe');
    const { notePoseTakeQueued } = await import('@/lib/pose/outcome-stats');
    const { pushAppToast } = await import('@/lib/app/toast');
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
      applyServerStillTake(take, owner, {
        known,
        register: job => void registerComfyGalleryJob(job as never),
        update: (promptId, patch) => void updateComfyGalleryByPromptId(promptId, patch),
        record: (promptId, checks) => void recordGalleryPlayChecks(promptId, checks),
        poll: (promptId, comfyUrl) => void scheduleComfyGalleryPoll(promptId, { comfyUrl }),
        adult: (promptId, check) => void setGalleryAdultCheck(promptId, check),
        adultNow: promptId =>
          loadComfyGallery().find(entry => entry.promptId === promptId)?.adultCheck,
        recordOutfit: (castId, input) => {
          if (!getCharacter(castId)) return false;
          recordCastOutfitWorn(castId, input);
          return true;
        },
        notePose: input => notePoseTakeQueued(input),
        toast: text => void pushAppToast({ text, tone: 'warning', ttlMs: 12_000 }),
      });
    }
  }
  if (plates?.length) {
    const { findDressPlate, saveDressPlate } = await import('./dress-plate-store');
    for (const plate of plates) if (!findDressPlate(plate.key)) saveDressPlate(plate);
  }
}

/** Where {@link applyServerStillTake} files a still, and records what its take recorded. */
export type ServerStillGalleryIo = {
  /** Prompt ids already in the Gallery (added to as it files). */
  known: Set<string>;
  register: (job: Record<string, unknown>) => void;
  update: (promptId: string, patch: Partial<ComfyGalleryEntry>) => void;
  record: (promptId: string, checks: Omit<GalleryPlayChecks, 'at'>) => void;
  poll: (promptId: string, comfyUrl: string | undefined) => void;
  adult: (promptId: string, check: NonNullable<RunPatchTake['adultCheck']>) => void;
  /** The adult mark an entry has now. */
  adultNow: (promptId: string) => GalleryAdultCheck | null | undefined;
  /** Cast home's wardrobe (recordCastOutfitWorn); false when the Cast is gone. */
  recordOutfit: (
    castId: string,
    input: Omit<NonNullable<RunPatchTake['outfitWorn']>, 'castId' | 'castName'>
  ) => boolean;
  /** The pose × engine stats (notePoseTakeQueued). */
  notePose: (input: NonNullable<RunPatchTake['poseQueued']>[number]) => void;
  toast: (text: string) => void;
};

/** Said on the take and as a toast when a run's outfit can't be recorded: its Cast is gone. */
export function outfitNotRecordedNote(castName: string | undefined): string {
  const who = castName?.trim() ? `${castName.trim()}’s` : 'This Cast’s';
  return `${who} outfit from this run wasn’t recorded: the Cast was removed.`;
}

/**
 * A server run's still in the page's Gallery, registered as the page's own queue would (polled
 * from ComfyUI for its picture), with its checks and its adult mark. The first time it is filed
 * (a patch applied again changes nothing) it records what the take's own steps record on a page
 * run (settings-parity C9): the outfit worn, for Cast home's wardrobe, and the pose × engine
 * takes. A Cast removed since: not recorded — said on the take (its notes) and as a toast. What
 * it did isn't used: the server's run record replaces the page's with every patch.
 */
export function applyServerStillTake(
  take: RunPatchTake,
  owner: { characterId?: string },
  io: ServerStillGalleryIo
): void {
  // The server's adult-appearance gate (run-loop-server.ts): withheld is hidden for good —
  // set before the entry is polled, so it never shows.
  const adult = take.adultCheck;
  if (!io.known.has(take.promptId)) {
    const notes = [...(take.queueNotes ?? [])];
    const worn = take.outfitWorn;
    if (worn) {
      const { castId, castName, ...input } = worn;
      if (!io.recordOutfit(castId, input)) {
        const note = outfitNotRecordedNote(castName);
        notes.push(note);
        io.toast(note);
      }
    }
    for (const queued of take.poseQueued ?? []) io.notePose(queued);
    io.register({
      promptId: take.promptId,
      prompt: take.prompt ?? '',
      tool: 'day',
      ...(take.model ? { model: take.model } : {}),
      ...(owner.characterId ? { characterId: owner.characterId } : {}),
      comfyUrl: take.comfyUrl ?? 'http://127.0.0.1:8188',
      ...(notes.length ? { queueNotes: notes } : {}),
    });
    io.known.add(take.promptId);
    // The server run retries its own takes (an out-of-memory take once, the LLM unloaded:
    // run-oom.ts): this page's gallery doesn't queue a second copy of a failed one.
    io.update(take.promptId, { oomRetryAttempted: true });
    if (adult) io.adult(take.promptId, adult);
    // Its picture and status, from ComfyUI (the page's own poll).
    io.poll(take.promptId, take.comfyUrl);
  } else if (adult) {
    // One that waited may have its answer by now: a patch applied again doesn't undo it.
    const own = adult.state === 'pending' ? io.adultNow(take.promptId) : null;
    if (own?.state !== 'passed' && own?.state !== 'withheld') io.adult(take.promptId, adult);
  }
  if (take.playChecks) {
    const { at: _at, ...checks } = take.playChecks;
    io.record(take.promptId, checks);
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
  io: ServerClipGalleryIo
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
        ? { status: 'completed', images: take.images, queuePosition: null, completedAt: Date.now() }
        : take.status === 'error'
          ? { status: 'error', queuePosition: null }
          : {}),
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
