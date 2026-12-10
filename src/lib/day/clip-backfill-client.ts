'use client';

/**
 * The server-clip back-fill on the page (clip-backfill.ts): run once, on the app's next open — each
 * clip a server run made that has no Gallery entry filed there as a run's clip is
 * (applyServerClipTake), recorded on the server after each one (so an interrupted pass resumes
 * without filing one twice), its checks queued on the server; then one notice. While the runs
 * check them again, their results are applied to the clips' entries (as RunEndWatcher does for the
 * run on the page).
 */
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { normalizeSceneRun } from './scene-run';
import {
  backfillClipTake,
  clipBackfillNotice,
  clipBackfillWaitingNotice,
  normalizeClipBackfillRecord,
  type ClipBackfillRecord,
  type ClipBackfillRecordPatch,
  type ServerClipCandidate,
} from './clip-backfill';
import type { RunPatchTake } from './run-loop-server';
import type { ServerClipGalleryIo } from './run-patches-client';

/** What the pass reads and writes (the page's Gallery and the server; stand-ins in tests). */
export type ClipBackfillDeps = {
  fetchCandidates: () => Promise<{
    record: unknown;
    candidates: ServerClipCandidate[];
  } | null>;
  /** Merged on the server; the record as it is now (null: not saved). */
  saveRecord: (patch: ClipBackfillRecordPatch) => Promise<ClipBackfillRecord | null>;
  queueRechecks: (jobIds: string[]) => Promise<{ record: unknown } | null>;
  /** The Gallery as this browser has it now. */
  gallery: () => readonly ComfyGalleryEntry[];
  /** Where a clip is filed (applyServerClipTake's io, less `known`, built from `gallery`). */
  io: Omit<ServerClipGalleryIo, 'known'>;
  /** The page's own saved Scenes, when the server had none to read. */
  savedScenes: () => unknown;
  notify: (text: string) => void;
  now?: () => number;
};

export type ClipBackfillOutcome = {
  /** Filed in this pass. */
  filed: number;
  /** Left for a later pass (the still's entry not in this browser yet, or not saved). */
  waiting: number;
  /** Of `waiting`, those whose still's entry isn't in this browser yet (said in a notice). */
  waitingForStill?: number;
  record: ClipBackfillRecord | null;
};

const fileKey = (image: { filename?: string; subfolder?: string; type?: string }) =>
  `${image.type || 'output'}/${image.subfolder ?? ''}/${image.filename ?? ''}`;

/** Whether a clip job is still a take's clip in a Scene list (the page's own read). */
function onLocalTake(scenes: unknown, candidate: ServerClipCandidate): boolean {
  if (!Array.isArray(scenes)) return true;
  for (const scene of scenes as { takes?: unknown }[]) {
    if (!Array.isArray(scene?.takes)) continue;
    for (const take of scene.takes as Record<string, unknown>[]) {
      const rejected = take?.rejectedClip as Record<string, unknown> | undefined;
      if (
        take?.clipPromptId === candidate.jobId ||
        take?.clipUrl === candidate.clipUrl ||
        rejected?.clipPromptId === candidate.jobId ||
        rejected?.clipUrl === candidate.clipUrl
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * The pass: every candidate not in the record filed (or, when an interrupted pass filed it but
 * didn't record it, recorded), the record saved after each; its checks queued; the notice said
 * once every one is filed. Never files a job id the record lists, nor one the Gallery has.
 */
export async function runClipBackfill(deps: ClipBackfillDeps): Promise<ClipBackfillOutcome> {
  const now = deps.now ?? (() => Date.now());
  const got = await deps.fetchCandidates().catch(() => null);
  // Not listed (the server refused — its adult record can't be read — or didn't answer): nothing.
  if (!got || !Array.isArray(got.candidates)) return { filed: 0, waiting: 0, record: null };
  let record = normalizeClipBackfillRecord(got.record, now());
  let filed = 0;
  let waiting = 0;
  let waitingForStill = 0;
  const listed = new Set(record.ids);
  if (!record.done) {
    for (const candidate of got.candidates) {
      if (listed.has(candidate.jobId)) continue;
      const gallery = deps.gallery();
      const clipFiles = new Set(candidate.images.map(fileKey));
      const there = gallery.find(
        entry =>
          entry.promptId === candidate.jobId ||
          (entry.images ?? []).some(image => clipFiles.has(fileKey(image)))
      );
      if (there) {
        // Filed by an earlier pass that stopped before recording it: recorded now. Filed some
        // other way: not this pass's, left alone.
        if (!there.filedFromRun) continue;
        const saved = await deps.saveRecord({
          filed: [
            {
              jobId: candidate.jobId,
              entryId: there.id,
              replaced: Boolean(there.filedFromRun.replaced),
            },
          ],
        });
        if (!saved) return { filed, waiting: waiting + 1, record };
        record = saved;
        listed.add(candidate.jobId);
        continue;
      }
      const still = gallery.find(entry => entry.promptId === candidate.stillPromptId);
      // The server has its still's entry and this browser not yet (still syncing): later, so its
      // adult mark is the still's — never filed with no parent while one exists.
      if (!still && candidate.stillEntryId) {
        waiting += 1;
        waitingForStill += 1;
        continue;
      }
      const onTake = candidate.onTake ?? onLocalTake(deps.savedScenes(), candidate);
      const { applyServerClipTake } = await import('./run-patches-client');
      const known = new Set(gallery.map(entry => entry.promptId));
      applyServerClipTake(
        backfillClipTake(candidate, now()),
        { characterId: candidate.castId },
        { ...deps.io, known },
        {
          at: candidate.at,
          filedFromRun: {
            runId: candidate.runId,
            at: now(),
            ...(onTake ? {} : { replaced: true as const }),
          },
        }
      );
      const entry = deps.io.find(candidate.jobId);
      const saved = await deps.saveRecord({
        filed: [
          { jobId: candidate.jobId, ...(entry ? { entryId: entry.id } : {}), replaced: !onTake },
        ],
      });
      if (!saved) return { filed: filed + 1, waiting: waiting + 1, record };
      record = saved;
      listed.add(candidate.jobId);
      filed += 1;
    }
    if (!waiting) record = (await deps.saveRecord({ done: true })) ?? record;
    // Clips waiting for their still: said, so they aren't silent — once per count.
    else if (waitingForStill && record.waitingSaid !== waitingForStill) {
      const text = clipBackfillWaitingNotice(record, waitingForStill);
      if (text) deps.notify(text);
      record = (await deps.saveRecord({ waitingSaid: waitingForStill })) ?? record;
    }
  }
  // Their checks, queued on the server (each once: the server keeps which).
  const rechecked = new Set(record.rechecked ?? []);
  const toCheck = record.ids.filter(id => !rechecked.has(id));
  if (toCheck.length) {
    const queued = await deps.queueRechecks(toCheck).catch(() => null);
    if (queued?.record) record = normalizeClipBackfillRecord(queued.record, now());
  }
  if (record.done && !record.notified) {
    const text = clipBackfillNotice(record);
    if (text) deps.notify(text);
    record = (await deps.saveRecord({ notified: true })) ?? record;
  }
  return { filed, waiting, ...(waitingForStill ? { waitingForStill } : {}), record };
}

/** What applying a watched run's re-check results reads and writes (stand-ins in tests). */
export type ClipBackfillWatchDeps = {
  fetchPatches: (
    runId: string,
    after: number
  ) => Promise<{ patches: { seq: number; patch: unknown }[] } | null>;
  applyTakes: (takes: RunPatchTake[], castId: string | undefined) => Promise<void>;
  saveRecord: (patch: ClipBackfillRecordPatch) => Promise<ClipBackfillRecord | null>;
};

/**
 * The watched runs' new patches read: the filed clips' re-check results applied to their entries
 * (only the record's clips), each run's last read patch saved, and a run whose re-check is done
 * no longer watched. The record as it is now.
 */
export async function applyClipBackfillChecks(
  record: ClipBackfillRecord,
  deps: ClipBackfillWatchDeps
): Promise<ClipBackfillRecord> {
  const mine = new Set(record.ids);
  const watch: Record<string, number | null> = {};
  for (const [runId, after] of Object.entries(record.watch ?? {})) {
    const answer = await deps.fetchPatches(runId, after).catch(() => null);
    if (!answer) continue;
    let seq = after;
    let over = false;
    for (const row of answer.patches) {
      seq = Math.max(seq, row.seq);
      const patch = row.patch as { run?: unknown; takes?: unknown };
      const run = normalizeSceneRun(patch.run);
      const takes = (Array.isArray(patch.takes) ? (patch.takes as RunPatchTake[]) : []).filter(
        take => take?.kind === 'clip' && mine.has(take.promptId)
      );
      if (takes.length) await deps.applyTakes(takes, run?.castId).catch(() => undefined);
      if (run) over = run.recheck?.state === 'done';
    }
    if (over) watch[runId] = null;
    else if (seq !== after) watch[runId] = seq;
  }
  if (!Object.keys(watch).length) return record;
  return (await deps.saveRecord({ watch })) ?? record;
}
