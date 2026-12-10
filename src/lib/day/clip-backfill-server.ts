/**
 * The server's side of the server-clip back-fill (clip-backfill.ts): what a signed-in owner's runs
 * made that has no Gallery entry, read from the runs' saved state, patches and starting snapshot
 * (read only); the owner's record (kv `server-clip-backfill`); and the filed clips put in their
 * run's re-check queue (run-recheck-server.ts), so they are heard and drift-checked when the LLM
 * and ComfyUI are free.
 */
import 'server-only';

import { linkAdultDerivedFiles } from '@/lib/sqlite/adult-held';
import { readKv, writeKv } from '@/lib/sqlite/kv';
import { readGalleryJobIds } from '@/lib/sqlite/gallery';
import { readRunBundle } from '@/lib/sqlite/scene-run-bundles';
import {
  appendRunPatch,
  lastRunPatchSeq,
  readRunPatches,
  readRunState,
  readRunStates,
  writeRunState,
} from '@/lib/sqlite/scene-run-patches';
import { writeSceneRun } from '@/lib/sqlite/scene-runs';
import {
  CLIP_BACKFILL_KV_KEY,
  backfillPlayChecks,
  backfillRecheckKinds,
  mergeClipBackfillRecord,
  normalizeClipBackfillRecord,
  serverClipCandidates,
  withClipBackfillLinks,
  type ClipBackfillRecord,
  type ClipBackfillRecordPatch,
  type ServerClipCandidate,
} from './clip-backfill';
import { queueBackfillClipRecheck, type BackfillClipRecheck } from './run-recheck-server';
import type { RunPatch } from './run-loop-server';

export function readClipBackfillRecord(scope: string): ClipBackfillRecord | null {
  const raw = readKv<unknown>(scope, CLIP_BACKFILL_KV_KEY);
  return raw ? normalizeClipBackfillRecord(raw) : null;
}

/** The record with a patch merged in, written. */
export function writeClipBackfillPatch(
  scope: string,
  patch: ClipBackfillRecordPatch,
  now = Date.now()
): ClipBackfillRecord {
  const record = mergeClipBackfillRecord(
    normalizeClipBackfillRecord(readKv<unknown>(scope, CLIP_BACKFILL_KV_KEY), now),
    patch,
    now
  );
  writeKv(scope, CLIP_BACKFILL_KV_KEY, record);
  return record;
}

/**
 * The owner's server clips with no Gallery entry (theirs or shared) and not in their record —
 * every one, on a take or replaced. `owner`: the Gallery's owner ('' with sign-in off);
 * `scope`: the runs' and kv's (kvScopeForUser).
 */
export function listServerClipCandidates(scope: string, owner: string): ServerClipCandidate[] {
  const record = readClipBackfillRecord(scope);
  const done = new Set(record?.ids ?? []);
  const gallery = readGalleryJobIds(owner);
  const runs = readRunStates(scope).map(row => ({
    runId: row.runId,
    state: row.state,
    bundle: readRunBundle(scope, row.runId),
    patches: readRunPatches(scope, row.runId, 0).map(patch => ({
      at: patch.at,
      patch: patch.patch,
    })),
    updatedAt: row.updatedAt,
  }));
  const saved = readKv<{ tools?: { scene?: { scenes?: unknown } } }>(scope, 'settings-cache');
  return serverClipCandidates({
    runs,
    filedJobIds: new Set([...gallery.keys(), ...done]),
    stillEntryIdOf: promptId => gallery.get(promptId),
    savedScenes: saved?.tools?.scene?.scenes ?? null,
  });
}

/** The candidates of every run in a scope, filed or not (which run made each clip). */
function allRunClips(scope: string): ServerClipCandidate[] {
  return serverClipCandidates({
    runs: readRunStates(scope).map(row => ({
      runId: row.runId,
      state: row.state,
      bundle: readRunBundle(scope, row.runId),
      patches: readRunPatches(scope, row.runId, 0).map(patch => ({
        at: patch.at,
        patch: patch.patch,
      })),
      updatedAt: row.updatedAt,
    })),
    filedJobIds: new Set(),
    savedScenes: null,
  });
}

/**
 * Filed clips (the record's job ids) put in the re-check queue of the run that made each — each
 * once (the record's `rechecked`); a run rendering now is left for later (asked again on the
 * page's next pass). Each run then watched from its newest patch (the page applies the results
 * to the clips' entries). `schedule` starts a run's re-check (run-service-server.ts
 * recheckRunNow); `isActive`: the run renders now.
 */
export function queueBackfillRechecks(input: {
  scope: string;
  jobIds: readonly string[];
  isActive: (runId: string) => boolean;
  schedule: (runId: string) => void;
  now?: number;
}): { record: ClipBackfillRecord; queued: string[] } {
  const now = input.now ?? Date.now();
  const record = readClipBackfillRecord(input.scope);
  const filed = new Set(record?.ids ?? []);
  const already = new Set(record?.rechecked ?? []);
  const asked = new Set(input.jobIds.filter(id => filed.has(id) && !already.has(id)));
  const byRun = new Map<string, ServerClipCandidate[]>();
  if (asked.size) {
    for (const candidate of allRunClips(input.scope)) {
      if (!asked.has(candidate.jobId)) continue;
      byRun.set(candidate.runId, [...(byRun.get(candidate.runId) ?? []), candidate]);
    }
  }
  const queued: string[] = [];
  const watch: Record<string, number> = {};
  for (const [runId, candidates] of byRun) {
    if (input.isActive(runId)) continue;
    const clips: BackfillClipRecheck[] = candidates.flatMap(candidate => {
      const kinds = backfillRecheckKinds(candidate.checks);
      return kinds.length
        ? [
            {
              jobId: candidate.jobId,
              sceneId: candidate.sceneId,
              imageUrl: candidate.stillImageUrl ?? '',
              clipUrl: candidate.clipUrl,
              line: candidate.line,
              checks: backfillPlayChecks(candidate.checks, now),
              kinds,
            },
          ]
        : [];
    });
    const seq = lastRunPatchSeq(input.scope, runId);
    const added = queueBackfillClipRecheck(
      {
        readState: () => readRunState(input.scope, runId),
        writeState: next => writeRunState(input.scope, runId, next),
        appendPatch: (patch: RunPatch) => {
          appendRunPatch(input.scope, runId, patch);
          writeSceneRun(input.scope, patch.run);
        },
        now: () => now,
      },
      clips
    );
    // Each asked once, queued or not (nothing to check again, or already in the queue).
    queued.push(...candidates.map(candidate => candidate.jobId));
    if (added) {
      watch[runId] = seq;
      input.schedule(runId);
    }
  }
  const next = queued.length
    ? writeClipBackfillPatch(input.scope, { rechecked: queued, watch }, now)
    : (record ?? normalizeClipBackfillRecord(null, now));
  return { record: next, queued };
}

/**
 * Filed clips (job ids in the owner's record) linked to their stills on the server's adult
 * register (sqlite/adult-held.ts linkAdultDerivedFiles, listed in the record for the way back), as a server run links a clip it makes
 * now: each is held exactly while its still is — now, and whenever the still is held, passed or
 * withheld later — on every route that asks the register, whether or not a page that holds the
 * still is open. When the page pushes the clip's entry, the link takes its entry id too
 * (adult-check.ts withAdultDerivedEntryKeys). Returns how many were linked. `owner`: the Gallery's
 * owner ('' with sign-in off).
 */
export function linkBackfillClipsToStills(
  scope: string,
  owner: string,
  jobIds: readonly string[]
): number {
  const record = readClipBackfillRecord(scope);
  const filed = new Set(record?.ids ?? []);
  const asked = new Set(jobIds.filter(id => filed.has(id)));
  if (!asked.size) return 0;
  let linked = 0;
  const written: NonNullable<ClipBackfillRecord['links']> = {};
  for (const candidate of allRunClips(scope)) {
    if (!asked.has(candidate.jobId)) continue;
    const still = {
      promptId: candidate.stillPromptId,
      ...(candidate.stillImageUrl ? { url: candidate.stillImageUrl } : {}),
    };
    const links = linkAdultDerivedFiles(owner || null, still, candidate.images);
    for (const [id, link] of Object.entries(links)) {
      written[id] = { job: candidate.jobId, ...link };
    }
    linked += 1;
  }
  // The links written, in the record: the way back removes exactly these (2026-12-10).
  if (Object.keys(written).length) {
    const current = normalizeClipBackfillRecord(readKv<unknown>(scope, CLIP_BACKFILL_KV_KEY));
    writeKv(scope, CLIP_BACKFILL_KV_KEY, withClipBackfillLinks(current, written));
  }
  return linked;
}
