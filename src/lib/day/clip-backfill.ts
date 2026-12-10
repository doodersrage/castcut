/**
 * The back-fill of server clips (the user's decision, 2026-12-08): clips a server run made before
 * runs filed their own clips in the page's Gallery (run-patches-client.ts applyServerClipTake,
 * since 2026-12-08) have no Gallery entry — so they don't follow their still's adult mark, the
 * storage page can't see them, and their checks were never kept. "Run it automatically, once,
 * with a notice saying how many were filed. Record the ids; give the way back in the notes. Add a
 * 'not checked' marker for hearing, and put those clips in the re-check queue." And: "file all
 * 38 … The 9 replaced clips get entries too, with their still as parent, marked as replaced."
 *
 * - Which clips (serverClipCandidates): a clip job in a run's saved state or its patches that is
 *   not in the run's starting snapshot (its bundle) — the run made it — and has no Gallery entry
 *   by its job id. Read on the server per owner (clip-backfill-server.ts).
 * - Filed (clip-backfill-client.ts): through applyServerClipTake, as a run's clip is — its still's
 *   entry as parent (its adult mark comes from there: addComfyGalleryEntry), no words (they were
 *   not kept), no workflow, finished with its file. The run's kept checks on it; every check that
 *   wasn't kept marked not checked (drift, hearing), and queued to run again on the server.
 * - Recorded (kv `server-clip-backfill`, per owner): the job ids and entry ids filed. An id there
 *   is never filed again, even if its entry was deleted later. The way back removes exactly the
 *   entry ids (scripts/clip-backfill-undo.mts; docs/clip-backfill.md).
 *
 * Pure; client and server.
 */
import type { GalleryPlayChecks, TakeCheckKind } from '../gallery/comfyui-gallery-entry';
import {
  adultFilmLink,
  adultMediaKeys,
  nextAdultHeldRegister,
  normalizeAdultDerivedLinks,
  pictureCheckHold,
  withAdultDerivedLinks,
  type AdultDerivedLink,
  type AdultDerivedLinks,
  type AdultHeldRegister,
  type GalleryAdultCheck,
} from '../gallery/adult-check';
import { normalizeTakeUnchecked, uncheckedEntry } from '../gallery/play-checks';
import { normalizeSpokenLine } from '../video/ltx25-renderer';
import type { RunPatchTake } from './run-loop-server';

/** The kv row the back-fill keeps per owner. */
export const CLIP_BACKFILL_KV_KEY = 'server-clip-backfill';

/** Said on a check that wasn't kept (the unchecked marker's detail). */
export const CLIP_BACKFILL_UNCHECKED_DETAIL =
  'filed later from a server run — its checks were not kept';

/** The back-fill's record (kv `server-clip-backfill`). */
export type ClipBackfillRecord = {
  v: 1;
  /** When it was first written. */
  at: number;
  /** The clips' job ids filed (or found filed by an earlier, interrupted pass): never again. */
  ids: string[];
  /** Their Gallery entries: what the way back removes. */
  entryIds: string[];
  /** Of `ids`, those whose take holds another clip now (made again). */
  replaced?: string[];
  /** Of `ids`, those queued for their checks on the server (never queued twice). */
  rechecked?: string[];
  /** Runs whose re-check results the page applies (run id → the last patch it read). */
  watch?: Record<string, number>;
  /** Every clip found was filed (nothing left waiting): the pass doesn't run again. */
  done?: number;
  /** The notice was said. */
  notified?: number;
  /**
   * How many clips were waiting for their still when that was last said (clipBackfillWaitingNotice):
   * said again only when the count changes.
   */
  waitingSaid?: number;
  /** The way back removed its entries (scripts/clip-backfill-undo.mts): the ids stay, never refiled. */
  undone?: number;
  /**
   * The links it wrote on the server's adult list (kv `adult-derived-links`, id `file:<key>`):
   * whose clip (`job`), when (`t`), and — a link that was there already — `before`, as it was. The
   * way back removes (or puts back) exactly these, and only while `t` is still theirs (2026-12-10).
   */
  links?: Record<string, ClipBackfillLinkWrite>;
};

export type ClipBackfillLinkWrite = { job: string; t: number; before?: AdultDerivedLink };

function normalizeLinkWrites(value: unknown): Record<string, ClipBackfillLinkWrite> {
  const out: Record<string, ClipBackfillLinkWrite> = {};
  if (!value || typeof value !== 'object') return out;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const write = raw as Partial<ClipBackfillLinkWrite> | null;
    if (!id.startsWith('file:') || !write || typeof write !== 'object') continue;
    const job = typeof write.job === 'string' ? write.job.trim() : '';
    const t = time(write.t);
    if (!job || t === undefined) continue;
    const before = write.before
      ? normalizeAdultDerivedLinks({ links: { [id]: write.before } }).links[id]
      : undefined;
    out[id] = { job, t, ...(before ? { before } : {}) };
  }
  return out;
}

/** The record with links written now added: one listed already keeps its `before`. */
export function withClipBackfillLinks(
  record: ClipBackfillRecord,
  written: Record<string, ClipBackfillLinkWrite>
): ClipBackfillRecord {
  const links = { ...(record.links ?? {}) };
  for (const [id, write] of Object.entries(normalizeLinkWrites(written))) {
    // Listed by an earlier pass: what it was before that pass stays the way back.
    const first = links[id];
    links[id] = first
      ? { job: write.job, t: write.t, ...(first.before ? { before: first.before } : {}) }
      : write;
  }
  return { ...record, ...(Object.keys(links).length ? { links } : {}) };
}

const ids = (value: unknown): string[] =>
  Array.isArray(value)
    ? [
        ...new Set(
          value
            .filter((id): id is string => typeof id === 'string')
            .map(id => id.trim())
            .filter(Boolean)
        ),
      ]
    : [];

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000
    ? value
    : undefined;

const time = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

/** The record as stored; an empty one when none (or unreadable). */
export function normalizeClipBackfillRecord(raw: unknown, now = Date.now()): ClipBackfillRecord {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const watch: Record<string, number> = {};
  if (value.watch && typeof value.watch === 'object') {
    for (const [runId, seq] of Object.entries(value.watch as Record<string, unknown>)) {
      if (runId.trim() && typeof seq === 'number' && Number.isFinite(seq) && seq >= 0) {
        watch[runId.trim()] = Math.floor(seq);
      }
    }
  }
  const replaced = ids(value.replaced);
  const rechecked = ids(value.rechecked);
  const done = time(value.done);
  const notified = time(value.notified);
  const undone = time(value.undone);
  const waitingSaid = count(value.waitingSaid);
  const links = normalizeLinkWrites(value.links);
  return {
    v: 1,
    at: time(value.at) ?? now,
    ids: ids(value.ids),
    entryIds: ids(value.entryIds),
    ...(replaced.length ? { replaced } : {}),
    ...(rechecked.length ? { rechecked } : {}),
    ...(Object.keys(watch).length ? { watch } : {}),
    ...(done ? { done } : {}),
    ...(notified ? { notified } : {}),
    ...(undone ? { undone } : {}),
    ...(waitingSaid !== undefined ? { waitingSaid } : {}),
    ...(Object.keys(links).length ? { links } : {}),
  };
}

/** A change to the record, merged on the server (never takes an id out). */
export type ClipBackfillRecordPatch = {
  filed?: { jobId: string; entryId?: string; replaced?: boolean }[];
  rechecked?: string[];
  /** Run id → last patch read; null: not watched any more. */
  watch?: Record<string, number | null>;
  done?: boolean;
  notified?: boolean;
  /** The waiting count just said (clipBackfillWaitingNotice). */
  waitingSaid?: number;
};

/** The record with a patch merged in: ids only added, watch seqs only moved on. */
export function mergeClipBackfillRecord(
  record: ClipBackfillRecord,
  patch: ClipBackfillRecordPatch,
  now = Date.now()
): ClipBackfillRecord {
  const filed = (patch.filed ?? []).filter(item => item && typeof item.jobId === 'string');
  const next = normalizeClipBackfillRecord(
    {
      ...record,
      ids: [...record.ids, ...filed.map(item => item.jobId)],
      entryIds: [
        ...record.entryIds,
        ...filed.map(item => (typeof item.entryId === 'string' ? item.entryId : '')),
      ],
      replaced: [
        ...(record.replaced ?? []),
        ...filed.filter(item => item.replaced === true).map(item => item.jobId),
      ],
      rechecked: [...(record.rechecked ?? []), ...ids(patch.rechecked)],
    },
    now
  );
  const watch = { ...(record.watch ?? {}) };
  for (const [runId, seq] of Object.entries(patch.watch ?? {})) {
    if (!runId.trim()) continue;
    if (seq === null) delete watch[runId];
    else if (typeof seq === 'number' && Number.isFinite(seq) && seq >= 0) {
      watch[runId] = Math.max(watch[runId] ?? 0, Math.floor(seq));
    }
  }
  if (Object.keys(watch).length) next.watch = watch;
  else delete next.watch;
  if (patch.done && !next.done) next.done = now;
  if (patch.notified && !next.notified) next.notified = now;
  const waitingSaid = count(patch.waitingSaid);
  if (waitingSaid !== undefined) next.waitingSaid = waitingSaid;
  return next;
}

/** A clip a server run made that has no Gallery entry: what the page files. */
export type ServerClipCandidate = {
  /** The clip's job id (ComfyUI prompt id): its entry's promptId. */
  jobId: string;
  runId: string;
  castId?: string;
  sceneId: string;
  takeId: string;
  /** The take's still (its job id): the clip's parent entry. */
  stillPromptId: string;
  stillImageUrl?: string;
  clipUrl: string;
  /** Its file, read from its address (what the Gallery shows). */
  images: { filename: string; subfolder: string; type: string }[];
  comfyUrl?: string;
  /** When it landed (the run's patch that first held it; else the run's last save). */
  at: number;
  /** The line its shot had then ('' none): what its hearing listens for. */
  line: string;
  /** The checks the run kept on it (by its job id), if any. */
  checks?: Partial<GalleryPlayChecks>;
  /**
   * Still a take's clip in the owner's saved Scenes (the server's copy): true; its take holds
   * another clip now (made again), or the take is gone: false; no saved Scenes to read: null.
   */
  onTake: boolean | null;
  /** The still's Gallery entry on the server (its id), when there is one. */
  stillEntryId?: string;
};

type TakeLike = {
  id?: unknown;
  promptId?: unknown;
  imageUrl?: unknown;
  clipUrl?: unknown;
  clipPromptId?: unknown;
  rejectedClip?: { clipUrl?: unknown; clipPromptId?: unknown } | null;
};
type SceneLike = {
  id?: unknown;
  takes?: unknown;
  slot?: { line?: unknown; partnerLine?: unknown } | null;
};

/** A clip job on a take of a Scene list: its take, scene, still and address. */
type ClipOnTake = {
  jobId: string;
  sceneId: string;
  takeId: string;
  stillPromptId: string;
  stillImageUrl?: string;
  clipUrl: string;
  line: string;
};

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Every clip on the takes of a Scene list (a take's clip, and one set aside on it). */
export function clipsOnTakes(scenes: unknown): ClipOnTake[] {
  if (!Array.isArray(scenes)) return [];
  const out: ClipOnTake[] = [];
  for (const scene of scenes as SceneLike[]) {
    const sceneId = str(scene?.id);
    if (!sceneId || !Array.isArray(scene.takes)) continue;
    const line =
      normalizeSpokenLine(scene.slot?.line) || normalizeSpokenLine(scene.slot?.partnerLine);
    for (const take of scene.takes as TakeLike[]) {
      const takeId = str(take?.id);
      if (!takeId) continue;
      const still = str(take.promptId) || takeId;
      const stillImageUrl = str(take.imageUrl) || undefined;
      const add = (jobId: string, clipUrl: string) => {
        if (jobId && clipUrl) {
          out.push({
            jobId,
            sceneId,
            takeId,
            stillPromptId: still,
            ...(stillImageUrl ? { stillImageUrl } : {}),
            clipUrl,
            line,
          });
        }
      };
      add(str(take.clipPromptId), str(take.clipUrl));
      add(str(take.rejectedClip?.clipPromptId), str(take.rejectedClip?.clipUrl));
    }
  }
  return out;
}

/** A clip's file from its address (`…?filename=…&subfolder=…&type=…`), or null. */
export function clipOutputFromUrl(
  url: string
): { image: { filename: string; subfolder: string; type: string }; comfyUrl?: string } | null {
  try {
    const parsed = new URL(url, 'http://local.invalid');
    const filename = parsed.searchParams.get('filename')?.trim() ?? '';
    if (!filename || filename.includes('/') || filename.includes('\\')) return null;
    const comfyUrl = parsed.searchParams.get('comfyUrl')?.trim() || undefined;
    return {
      image: {
        filename,
        subfolder: parsed.searchParams.get('subfolder')?.trim() ?? '',
        type: parsed.searchParams.get('type')?.trim() || 'output',
      },
      ...(comfyUrl ? { comfyUrl } : {}),
    };
  } catch {
    return null;
  }
}

/** One run as stored, for {@link serverClipCandidates}. */
export type BackfillRunSource = {
  runId: string;
  /** Its saved state (scene_run_state). */
  state: unknown;
  /** Its starting snapshot (scene_run_bundles), or null. */
  bundle: unknown;
  /** Its patches in order (scene_run_patches). */
  patches: readonly { at: number; patch: unknown }[];
  /** When its state was last saved. */
  updatedAt?: number;
};

type StateLike = {
  sceneTool?: { scenes?: unknown; run?: { castId?: unknown; updatedAt?: unknown } };
  checks?: Record<string, unknown>;
};

/** The clip's kept checks as the run kept them (its own id's), without `at`. */
function keptChecksOf(raw: unknown): Partial<GalleryPlayChecks> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { at: _at, ran: _ran, ...rest } = raw as GalleryPlayChecks;
  return Object.keys(rest).length ? rest : undefined;
}

/**
 * The clips the runs made that have no Gallery entry (by job id), oldest first — one per job id.
 * A clip in the run's starting snapshot was there before it (the page made it): not the run's.
 * `savedScenes`: the owner's Scenes as saved (null: unknown) — whether each is still a take's clip.
 */
export function serverClipCandidates(input: {
  runs: readonly BackfillRunSource[];
  /** Job ids with a Gallery entry (the owner's, and the shared ones). */
  filedJobIds: ReadonlySet<string>;
  /** The Gallery entry id of a still's job id, on the server. */
  stillEntryIdOf?: (stillPromptId: string) => string | undefined;
  savedScenes: unknown;
}): ServerClipCandidate[] {
  const saved = Array.isArray(input.savedScenes) ? clipsOnTakes(input.savedScenes) : null;
  const savedJobs = saved ? new Set(saved.map(clip => clip.jobId)) : null;
  const savedUrls = saved ? new Set(saved.map(clip => clip.clipUrl)) : null;
  const out = new Map<string, ServerClipCandidate>();
  for (const run of input.runs) {
    const state = (run.state && typeof run.state === 'object' ? run.state : {}) as StateLike;
    const bundle = (run.bundle && typeof run.bundle === 'object' ? run.bundle : {}) as {
      scenes?: unknown;
      page?: { sceneTool?: { scenes?: unknown } };
    };
    const before = new Set(
      [...clipsOnTakes(bundle.page?.sceneTool?.scenes), ...clipsOnTakes(bundle.scenes)].map(
        clip => clip.jobId
      )
    );
    const runRecord = state.sceneTool?.run;
    const castId = str(runRecord?.castId) || undefined;
    const lastSaved = time(runRecord?.updatedAt) ?? time(run.updatedAt) ?? 0;
    // First seen: in a patch (when it landed), else in the saved state.
    const found = new Map<string, { clip: ClipOnTake; at: number }>();
    for (const row of run.patches) {
      const scene = (row.patch as { scene?: unknown } | null)?.scene;
      if (!scene) continue;
      for (const clip of clipsOnTakes([scene])) {
        if (!found.has(clip.jobId)) found.set(clip.jobId, { clip, at: time(row.at) ?? lastSaved });
      }
    }
    for (const clip of clipsOnTakes(state.sceneTool?.scenes)) {
      if (!found.has(clip.jobId)) found.set(clip.jobId, { clip, at: lastSaved });
    }
    for (const [jobId, { clip, at }] of found) {
      if (before.has(jobId) || input.filedJobIds.has(jobId) || out.has(jobId)) continue;
      const output = clipOutputFromUrl(clip.clipUrl);
      if (!output) continue;
      const checks = keptChecksOf(state.checks?.[jobId]);
      const stillEntryId = input.stillEntryIdOf?.(clip.stillPromptId);
      out.set(jobId, {
        jobId,
        runId: run.runId,
        ...(castId ? { castId } : {}),
        sceneId: clip.sceneId,
        takeId: clip.takeId,
        stillPromptId: clip.stillPromptId,
        ...(clip.stillImageUrl ? { stillImageUrl: clip.stillImageUrl } : {}),
        clipUrl: clip.clipUrl,
        images: [output.image],
        ...(output.comfyUrl ? { comfyUrl: output.comfyUrl } : {}),
        at,
        line: clip.line,
        ...(checks ? { checks } : {}),
        onTake: savedJobs && savedUrls ? savedJobs.has(jobId) || savedUrls.has(clip.clipUrl) : null,
        ...(stillEntryId ? { stillEntryId } : {}),
      });
    }
  }
  return [...out.values()].sort((a, b) => a.at - b.at || a.jobId.localeCompare(b.jobId));
}

/**
 * The checks of a clip filed later that weren't kept, so are not checked: its drift unless the
 * run kept a drift verdict, its hearing unless the run kept what it heard (clipTalks, where Cut
 * ends it, what it said wrong). A kind the run already left unchecked stays as the run said it.
 */
export function backfillUncheckedKinds(
  checks: Partial<GalleryPlayChecks> | undefined
): TakeCheckKind[] {
  const has = (field: keyof GalleryPlayChecks) => Boolean(checks && field in checks);
  const already = new Set((normalizeTakeUnchecked(checks?.unchecked) ?? []).map(e => e.check));
  const out: TakeCheckKind[] = [];
  if (!has('clipDrift') && !already.has('drift')) out.push('drift');
  if (!has('clipTalks') && !has('clipLineEnd') && !has('clipSpeechMiss') && !already.has('hearing'))
    out.push('hearing');
  return out;
}

/** The kinds a filed clip is queued to check again: those not checked now (drift, hearing). */
export function backfillRecheckKinds(
  checks: Partial<GalleryPlayChecks> | undefined
): TakeCheckKind[] {
  const marked = new Set([
    ...backfillUncheckedKinds(checks),
    ...(normalizeTakeUnchecked(checks?.unchecked) ?? []).map(entry => entry.check),
  ]);
  return (['drift', 'hearing'] as const).filter(kind => marked.has(kind));
}

/** The clip's checks as filed: what the run kept, and the rest marked not checked. */
export function backfillPlayChecks(
  checks: Partial<GalleryPlayChecks> | undefined,
  now = Date.now()
): GalleryPlayChecks {
  const kept = (normalizeTakeUnchecked(checks?.unchecked) ?? []).filter(
    entry => entry.check === 'drift' || entry.check === 'hearing'
  );
  const marked = backfillUncheckedKinds(checks).map(kind =>
    uncheckedEntry(kind, 'other', CLIP_BACKFILL_UNCHECKED_DETAIL, now)
  );
  const { unchecked: _old, ...rest } = checks ?? {};
  const unchecked = [...kept, ...marked];
  return { ...rest, ...(unchecked.length ? { unchecked } : {}), at: now };
}

/**
 * The candidate as a run's clip take (RunPatchTake, kind 'clip'): what applyServerClipTake files.
 * No words (prompt '': they were not kept), no workflow; finished with its file; held for its own
 * picture read.
 */
export function backfillClipTake(candidate: ServerClipCandidate, now = Date.now()): RunPatchTake {
  return {
    promptId: candidate.jobId,
    sceneId: candidate.sceneId,
    status: 'completed',
    kind: 'clip',
    prompt: '',
    stillPromptId: candidate.stillPromptId,
    ...(candidate.comfyUrl ? { comfyUrl: candidate.comfyUrl } : {}),
    images: candidate.images,
    playChecks: backfillPlayChecks(candidate.checks, now),
    // Its own picture read before it can leave (2026-12-08, the reviewer): a clip filed under a
    // passed still would otherwise only inherit the pass (adultCheckForNewEntry wins over the
    // picture-check hold in newEntryAdultMark) and never be read. Its still's stricter mark still
    // wins; a clean read takes this hold off (withPictureHoldReleased), a flag sends it to the gate.
    adultCheck: pictureCheckHold(now),
  };
}

/** The notice, once every clip is filed: N=0 says nothing. */
export function clipBackfillNotice(record: ClipBackfillRecord): string | null {
  const filed = record.ids.length;
  if (!filed) return null;
  const replaced = record.replaced?.length ?? 0;
  const onTake = filed - replaced;
  const split = replaced ? ` (${onTake} on a take, ${replaced} replaced by a newer clip)` : '';
  return `Filed ${filed} ${filed === 1 ? 'clip' : 'clips'} from server runs in the Gallery${split}; their checks will run when the model is free.`;
}

/**
 * While clips wait for their still's Gallery entry to reach this browser (not filed yet, the pass
 * not done, so clipBackfillNotice is not said): how many, and how many were filed so far.
 * N=0 says nothing.
 */
export function clipBackfillWaitingNotice(
  record: ClipBackfillRecord,
  waiting: number
): string | null {
  if (!(waiting > 0)) return null;
  const filed = record.ids.length;
  const one = waiting === 1;
  const waits = one
    ? 'waits for its still to reach this browser'
    : 'wait for their still to reach this browser';
  if (!filed) {
    return `${waiting} ${one ? 'clip' : 'clips'} from server runs ${waits}; ${one ? 'it is' : 'they are'} filed in the Gallery on a later open.`;
  }
  return `Filed ${filed} ${filed === 1 ? 'clip' : 'clips'} from server runs in the Gallery; ${waiting} more ${waits} and ${one ? 'is' : 'are'} filed on a later open.`;
}

/**
 * The way back (scripts/clip-backfill-undo.mts): of an owner's Gallery rows, the entries the
 * back-fill filed — an entry id in the record whose row is that filing (its job id in the record,
 * or marked filed from a run). Any other row with the same id is never touched.
 */
export function clipBackfillUndoPlan(
  record: ClipBackfillRecord,
  rows: readonly {
    id: string;
    promptId?: string | null;
    filedFromRun?: unknown;
    adultCheck?: GalleryAdultCheck;
  }[]
): { remove: string[]; missing: string[]; kept: string[] } {
  const jobs = new Set(record.ids);
  const byId = new Map(rows.map(row => [row.id, row] as const));
  const remove: string[] = [];
  const missing: string[] = [];
  const kept: string[] = [];
  for (const id of record.entryIds) {
    const row = byId.get(id);
    if (!row) missing.push(id);
    else if ((row.promptId && jobs.has(row.promptId)) || row.filedFromRun) {
      // Read since it was filed, with a result of its own — clean (no mark left), passed,
      // withheld, or flagged as adult by the picture read — left as it is, with the clip
      // (2026-12-10). Still waiting (its read not yet run, or one that couldn't run, a mark it
      // only follows from its still): removed, as nothing was decided about it.
      if (clipBackfillReadSince(row.adultCheck)) kept.push(id);
      else remove.push(id);
    }
  }
  return { remove, missing, kept };
}

/** A filed clip's mark says it was read since, with a result of its own (clipBackfillUndoPlan). */
export function clipBackfillReadSince(check: GalleryAdultCheck | undefined): boolean {
  if (!check) return true;
  if (check.inherited) return false;
  if (check.state === 'passed' || check.state === 'withheld') return true;
  return check.state === 'pending' && check.picture?.flag === 'adult';
}

/** A Gallery row as the way back reads it (a held entry's row is a stub: no cut recipe). */
export type ClipBackfillUndoRow = Parameters<typeof adultMediaKeys>[0] & {
  id: string;
  promptId?: string | null;
  cutRecipe?: { shots?: readonly unknown[] } | null;
  adultCheck?: GalleryAdultCheck;
};

export type ClipBackfillAdultUndoCounts = {
  /** The removed clips' own records on the adult list. */
  clipRecords: number;
  /** Films cut from them, held by them, whose own records go. */
  filmRecords: number;
  /** Links the back-fill added, removed. */
  linksRemoved: number;
  /** Links that were there already, put back as they were. */
  linksRestored: number;
  /** Links written again since (another `t`): left. */
  linksChangedSince: number;
  /** Linked records (`link:` — films, clips) no longer held, by kind (`link:film`, `link:file`). */
  linkRecords: Record<string, number>;
};

/**
 * The way back on the server's adult list (2026-12-10: removing the entries alone left the
 * clips held for a read that will never come, and the films cut from them held with them): for
 * the clips whose entries are removed (`removed` rows, as stored before), their own records, the
 * links this back-fill wrote (by its record: only while `t` is still the one it wrote; one that
 * was there already put back as it was), the records of films cut from them that would go now,
 * and the linked records worked out again (withAdultDerivedLinks) — nothing else. A record a
 * later read or push wrote for something else is not touched. Returns the inputs themselves when
 * nothing changes.
 */
export function clipBackfillAdultUndo(input: {
  record: ClipBackfillRecord;
  removed: readonly ClipBackfillUndoRow[];
  gallery: readonly ClipBackfillUndoRow[];
  register: AdultHeldRegister;
  links: AdultDerivedLinks;
}): { register: AdultHeldRegister; links: AdultDerivedLinks; counts: ClipBackfillAdultUndoCounts } {
  const counts: ClipBackfillAdultUndoCounts = {
    clipRecords: 0,
    filmRecords: 0,
    linksRemoved: 0,
    linksRestored: 0,
    linksChangedSince: 0,
    linkRecords: {},
  };
  const removedIds = new Set(input.removed.map(row => row.id));
  const removedJobs = new Set(
    input.removed
      .map(row => row.promptId?.trim() ?? '')
      .filter(job => job && input.record.ids.includes(job))
  );
  const entries = { ...input.register.entries };
  for (const id of removedIds) {
    if (entries[id]) {
      delete entries[id];
      counts.clipRecords += 1;
    }
  }
  const links = { ...input.links.links };
  for (const [id, write] of Object.entries(input.record.links ?? {})) {
    if (!removedJobs.has(write.job)) continue;
    const current = links[id];
    if (!current) continue;
    if (current.t !== write.t) {
      counts.linksChangedSince += 1;
      continue;
    }
    if (write.before) {
      links[id] = write.before;
      counts.linksRestored += 1;
    } else {
      delete links[id];
      counts.linksRemoved += 1;
    }
  }
  // Films cut from a removed clip, held on the list by their own record: worked out again as a
  // push of the film would, against the list without the clips — kept unless that drops it.
  const removedKeys = new Set<string>();
  for (const row of input.removed) {
    removedKeys.add(`e:${row.id}`);
    if (row.promptId?.trim()) removedKeys.add(`p:${row.promptId.trim()}`);
    for (const key of adultMediaKeys(row)) removedKeys.add(key);
  }
  const nextLinks: AdultDerivedLinks = { v: 1, links };
  let register: AdultHeldRegister = withAdultDerivedLinks({ v: 1, entries }, nextLinks);
  for (const row of input.gallery) {
    if (removedIds.has(row.id) || !register.entries[row.id]) continue;
    const film = adultFilmLink(row as Parameters<typeof adultFilmLink>[0]);
    if (!film || !film.src.some(key => removedKeys.has(key))) continue;
    const pushed = nextAdultHeldRegister(register, [
      row as Parameters<typeof nextAdultHeldRegister>[1][number],
    ]);
    if (pushed.entries[row.id]) continue;
    const without = { ...register.entries };
    delete without[row.id];
    register = withAdultDerivedLinks({ v: 1, entries: without }, nextLinks);
    counts.filmRecords += 1;
  }
  for (const id of Object.keys(input.register.entries)) {
    if (!id.startsWith('link:') || register.entries[id]) continue;
    const kind = id.split(':').slice(0, 2).join(':');
    counts.linkRecords[kind] = (counts.linkRecords[kind] ?? 0) + 1;
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  return {
    register: same(register.entries, input.register.entries) ? input.register : register,
    links: same(links, input.links.links) ? input.links : nextLinks,
    counts,
  };
}
