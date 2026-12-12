/**
 * The server-clip back-fill (day/clip-backfill.ts): clips the signed-in owner's server runs made
 * that have no Gallery entry, and the owner's record of those filed.
 *
 *   GET                                   → { record, candidates }  (read only; none once done)
 *   POST { action: 'record', patch }      → { record }  (ids only added: mergeClipBackfillRecord)
 *   POST { action: 'recheck', jobIds: [...] } → { record, queued }
 *     (filed clips put in their runs' re-check queues — each once — and the runs watched)
 *
 * Per signed-in user with sign-in on, as the other run routes; 503 without server storage.
 */
import { apiError, apiJson } from '@/lib/api/response';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  linkBackfillClipsToStills,
  listServerClipCandidates,
  queueBackfillRechecks,
  readClipBackfillRecord,
  writeClipBackfillPatch,
} from '@/lib/day/clip-backfill-server';
import type { ClipBackfillRecordPatch } from '@/lib/day/clip-backfill';
import { recheckRunNow, serverRunActive } from '@/lib/day/run-service-server';
import { assertAdultRecordReadable, isAdultRegisterUnreadable } from '@/lib/sqlite/adult-held';
import { kvScopeForUser } from '@/lib/sqlite/kv';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { resolveStorageUser } from '@/lib/storage/storage-user';

export const runtime = 'nodejs';

/** At most this many ids in one record or recheck call. */
const MAX_IDS = 2000;

function ownerOf(request: Request): { scope: string; owner: string } | Response {
  if (!isServerStorageEnabled()) {
    return apiError('Server storage disabled. Set PROMPT_DATA_DIR.', 503);
  }
  const userId = resolveStorageUser(request);
  if (isAuthEnabled() && !userId) return apiError('Sign in required for user storage sync.', 401);
  return { scope: kvScopeForUser(userId), owner: userId?.trim() || '' };
}

/**
 * The owner's adult record (register and links) can be read: null. Can't: a 503 saying so (logged
 * and noticed by assertAdultRecordReadable) — the pass files and records nothing, and is tried
 * again on the next open. Never a write after a failed read.
 */
function adultRecordRefusal(owner: string): Response | null {
  try {
    assertAdultRecordReadable(owner || null);
    return null;
  } catch (error) {
    if (!isAdultRegisterUnreadable(error)) throw error;
    return apiError(`${error.message} — no clips were filed; tried again on the next open.`, 503, {
      adultRegisterUnreadable: true,
    });
  }
}

export async function GET(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  const refused = adultRecordRefusal(who.owner);
  if (refused) return refused;
  const record = readClipBackfillRecord(who.scope);
  // Done once: the runs aren't read again (only the record, for its watched runs).
  return apiJson({
    record,
    candidates: record?.done ? [] : listServerClipCandidates(who.scope, who.owner),
  });
}

const idOf = (value: unknown) =>
  typeof value === 'string' && value.trim() && value.length <= 200 ? value.trim() : '';

/** The patch as sent, with only what can be read. */
function readPatch(raw: unknown): ClipBackfillRecordPatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const patch: ClipBackfillRecordPatch = {};
  if (Array.isArray(value.filed)) {
    if (value.filed.length > MAX_IDS) return null;
    patch.filed = value.filed.flatMap(item => {
      const entry = (item ?? {}) as Record<string, unknown>;
      const jobId = idOf(entry.jobId);
      if (!jobId) return [];
      const entryId = idOf(entry.entryId);
      return [{ jobId, ...(entryId ? { entryId } : {}), replaced: entry.replaced === true }];
    });
  }
  if (value.watch && typeof value.watch === 'object') {
    const watch: Record<string, number | null> = {};
    for (const [runId, seq] of Object.entries(value.watch as Record<string, unknown>)) {
      if (!idOf(runId)) continue;
      if (seq === null) watch[runId] = null;
      else if (typeof seq === 'number' && Number.isFinite(seq) && seq >= 0) watch[runId] = seq;
    }
    patch.watch = watch;
  }
  if (value.done === true) patch.done = true;
  if (value.notified === true) patch.notified = true;
  if (
    typeof value.waitingSaid === 'number' &&
    Number.isInteger(value.waitingSaid) &&
    value.waitingSaid >= 0
  ) {
    patch.waitingSaid = value.waitingSaid;
  }
  return patch;
}

export async function POST(request: Request) {
  const who = ownerOf(request);
  if (who instanceof Response) return who;
  let body: { action?: unknown; patch?: unknown; jobIds?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('A JSON body is required.', 400);
  }
  if (body.action === 'record') {
    const patch = readPatch(body.patch);
    if (!patch) return apiError('patch is required.', 400);
    if (patch.filed?.length) {
      const refused = adultRecordRefusal(who.owner);
      if (refused) return refused;
    }
    const record = writeClipBackfillPatch(who.scope, patch);
    // Each clip filed now follows its still on the server's adult register (held while it is).
    if (patch.filed?.length) {
      linkBackfillClipsToStills(
        who.scope,
        who.owner,
        patch.filed.map(item => item.jobId)
      );
    }
    return apiJson({ record });
  }
  if (body.action === 'recheck') {
    if (!Array.isArray(body.jobIds) || body.jobIds.length > MAX_IDS) {
      return apiError('jobIds is required.', 400);
    }
    const jobIds = body.jobIds.map(idOf).filter(Boolean);
    const origin = new URL(request.url).origin;
    const result = queueBackfillRechecks({
      scope: who.scope,
      jobIds,
      isActive: runId => serverRunActive(who.scope, runId),
      schedule: runId => recheckRunNow(who.scope, runId, origin),
    });
    return apiJson(result);
  }
  return apiError("action must be 'record' or 'recheck'.", 400);
}
