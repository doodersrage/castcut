/**
 * The owner rule for ComfyUI files (2026-12-08, the user): "A file with no record is never served
 * to a signed-in user it can't be traced to; that's a privacy rule as much as a gate rule." — with
 * the adult gate on or off.
 *
 * | who asks                                   | the file's record (comfy_owned_files)   | answer   |
 * |--------------------------------------------|-----------------------------------------|----------|
 * | sign-in off (the local user)               | anything                                | served   |
 * | the operator's token (PROMPT_API_TOKEN)    | anything                                | served   |
 * | a signed-in user                           | theirs, or shared ('': sign-in off work) | served   |
 * | the install's administrator                | '@admin' (untraced)                     | served   |
 * | any other signed-in user                   | someone else's, or untraced             | 404      |
 *
 * "served" is still subject to the adult verdict (adult-seal-server.ts adultFileVerdict). A 404,
 * never a 403: a refusal must not say the file exists.
 *
 * A file with no record is first looked up among the asker's own jobs whose outputs the app hasn't
 * read yet (a preview opened before its job's status was read) — ComfyUI's history of those jobs,
 * not its folders. Still nothing: it is untraced. It is recorded as the administrator's, and the
 * reader starts its picture check (untraced-file-check-server.ts). Folders are never listed.
 */

import { resolveRequestUser } from '@/lib/auth/access';
import { hasOperatorToken } from '@/lib/auth/server-admin-server';
import { isConfiguredEngineAddress } from '@/lib/server/engine-addresses';
import { canonicalServiceAddress } from '@/lib/server/url-safety';
import { isAuthEnabled, listUsers } from '@/lib/auth/store';
import {
  COMFY_OWNER_ADMIN,
  COMFY_OWNER_SHARED,
  comfyFileOwners,
  comfyJobOwners,
  comfyOwnerBackfillReport,
  recordComfyFileOwner,
  comfyJobsInFlight,
  settleComfyJob,
  unlandedComfyJobs,
  type ComfyFileOwnerRow,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { extractImagesFromOutputs } from './outputs';
import {
  ownedFileNeedsPictureCheck,
  queuedOutputNeedsLeaveCheck,
} from '@/lib/adult/tool-output-check';
import { noteComfyJobOutputs } from './file-owner-server';
import { addServerNotice } from '@/lib/sqlite/server-notices';

export type ComfyRequester =
  /** Sign-in off: the one local user. */
  | { kind: 'local' }
  /** The operator's token with no user (scripts, the server's own calls). */
  | { kind: 'operator' }
  | { kind: 'user'; id: string };

/** Who is asking. Null: no one the rule can serve (sign-in on, no user, no token). */
export function comfyRequester(request: Request): ComfyRequester | null {
  if (!isAuthEnabled()) return { kind: 'local' };
  const user = resolveRequestUser(request);
  if (user?.enabled) return { kind: 'user', id: user.id };
  if (!user) {
    // Past the proxy with no user: the service token (authorizeAppRequest was skipped for it),
    // compared in constant time (server-admin-server.ts).
    if (hasOperatorToken(request)) return { kind: 'operator' };
  }
  return null;
}

/**
 * The install's administrator, who owns what no one could be traced to: on a one-account install,
 * that account; else the first enabled admin made. Null with sign-in off (then: the local user).
 */
export function installAdministratorId(): string | null {
  const users = listUsers().filter(user => user.enabled);
  if (users.length === 1) return users[0]!.id;
  const admins = users
    .filter(user => user.role === 'admin')
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return admins[0]?.id ?? null;
}

/** May this requester have a file with these records? (The table above; pure.) */
export function comfyFileAllowed(
  requester: ComfyRequester | null,
  rows: readonly Pick<ComfyFileOwnerRow, 'owner'>[],
  adminId: string | null
): boolean {
  if (!requester) return false;
  if (requester.kind !== 'user') return true;
  return rows.some(
    row =>
      row.owner === requester.id ||
      row.owner === COMFY_OWNER_SHARED ||
      (row.owner === COMFY_OWNER_ADMIN && adminId !== null && requester.id === adminId)
  );
}

/** A file in ComfyUI's input folder itself: no `[output]` suffix or `..` that leads elsewhere. */
function plainInputFile(file: ComfyFileRef): boolean {
  return file.type === 'input' && !/\[|\.\./.test(`${file.subfolder ?? ''}/${file.filename ?? ''}`);
}

/** The asker's own recent jobs, looked up when one of their outputs has no record yet. */
const lastLookup = new Map<string, number>();
const LOOKUP_EVERY_MS = 10_000;

async function traceRecentJobs(
  owner: string,
  comfyUrl: string,
  fetchImpl: typeof fetch,
  now: number
): Promise<void> {
  const last = lastLookup.get(owner) ?? 0;
  if (now - last < LOOKUP_EVERY_MS) return;
  lastLookup.set(owner, now);
  if (lastLookup.size > 1000) lastLookup.clear();
  await lookUpJobOutputs(unlandedComfyJobs(owner, { now }), comfyUrl, fetchImpl, now, {
    settleGone: true,
  });
}

/** Each job's history read once more: its outputs recorded under its owners (if it has any). */
const lastJobLookup = new Map<string, number>();
const JOB_LOOKUP_EVERY_MS = 1_000;

async function lookUpJobOutputs(
  jobs: ReadonlyArray<{ promptId: string; comfyUrl: string | null }>,
  comfyUrl: string,
  fetchImpl: typeof fetch,
  now = Date.now(),
  /** Jobs ComfyUI neither finished nor has queued (lost, cancelled before they ran): settled. */
  options: { settleGone?: boolean } = {}
): Promise<void> {
  if (lastJobLookup.size > 1000) lastJobLookup.clear();
  const unanswered = new Map<string, string[]>();
  const due = jobs.filter(
    job => now - (lastJobLookup.get(job.promptId) ?? 0) >= JOB_LOOKUP_EVERY_MS
  );
  for (const job of due) lastJobLookup.set(job.promptId, now);
  await Promise.all(
    due.map(async job => {
      // Only an engine this server is set up with is asked (a stored address is never trusted).
      if (
        job.comfyUrl &&
        !isConfiguredEngineAddress('comfyui', job.comfyUrl) &&
        !isConfiguredEngineAddress('diffusers', job.comfyUrl)
      ) {
        return;
      }
      const base = (job.comfyUrl || comfyUrl).replace(/\/+$/, '');
      try {
        const response = await fetchImpl(`${base}/history/${encodeURIComponent(job.promptId)}`, {
          signal: AbortSignal.timeout(4000),
          redirect: 'manual',
        });
        if (!response.ok) return;
        const payload = (await response.json()) as Record<
          string,
          {
            outputs?: Record<string, unknown>;
            status?: { completed?: boolean; status_str?: string };
          }
        >;
        const entry = payload?.[job.promptId];
        if (!entry) {
          // Only a job recorded on this ComfyUI can be called gone from it (one with no address
          // may be on a pool member or another engine: it stays in flight).
          const recorded = job.comfyUrl ? canonicalServiceAddress(job.comfyUrl) : null;
          if (recorded && recorded === canonicalServiceAddress(base)) {
            unanswered.set(base, [...(unanswered.get(base) ?? []), job.promptId]);
          }
          return;
        }
        const files = extractImagesFromOutputs(entry?.outputs);
        if (files.length) noteComfyJobOutputs(job.promptId, files);
        // Finished with nothing to show, failed or cancelled: no longer in flight.
        else if (
          entry?.status?.completed === true ||
          entry?.status?.status_str === 'error' ||
          entry?.status?.status_str === 'success'
        ) {
          settleComfyJob(job.promptId);
        }
      } catch {
        // ComfyUI busy or gone: untraced for now
      }
    })
  );
  if (!options.settleGone || unanswered.size === 0) return;
  // No history for them: still queued or running — or gone. Each ComfyUI's queue, asked once.
  await Promise.all(
    [...unanswered].map(async ([base, ids]) => {
      try {
        const response = await fetchImpl(`${base}/queue`, {
          signal: AbortSignal.timeout(4000),
          redirect: 'manual',
        });
        if (!response.ok) return;
        const queue = (await response.json()) as {
          queue_running?: unknown[];
          queue_pending?: unknown[];
        };
        // Each queue item is [number, prompt id, …]: matched on its id, exactly. A queue that
        // doesn't read that way settles nothing (a job it hides is never called gone).
        const items = [...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])];
        const queuedIds = items.map(item => (Array.isArray(item) ? item[1] : undefined));
        if (queuedIds.some(id => typeof id !== 'string')) return;
        const live = new Set(queuedIds as string[]);
        // Not queued any more: finished since the history was read, or gone. Read once more
        // before it is settled, so one that just finished is traced, never called gone.
        await Promise.all(
          ids
            .filter(id => !live.has(id))
            .map(async id => {
              const again = await fetchImpl(`${base}/history/${encodeURIComponent(id)}`, {
                signal: AbortSignal.timeout(4000),
                redirect: 'manual',
              }).catch(() => null);
              if (!again?.ok) return;
              const payload = (await again.json().catch(() => null)) as Record<
                string,
                { outputs?: Record<string, unknown> }
              > | null;
              const files = extractImagesFromOutputs(payload?.[id]?.outputs);
              if (files.length) noteComfyJobOutputs(id, files);
              else settleComfyJob(id);
            })
        );
      } catch {
        // ComfyUI busy or gone: still counted as in flight
      }
    })
  );
}

/** Test hook. */
export function resetComfyFileAccessMemo(): void {
  lastLookup.clear();
  lastJobLookup.clear();
  backfillTold = false;
}

let backfillTold = false;

/**
 * The one-time back-fill (sqlite/comfy-file-owners.ts) failed, or couldn't read some saved data:
 * the administrator is told once — a notice on their pages — what that means for older pictures.
 * Never throws.
 */
export function tellAdministratorOfBackfill(): void {
  if (backfillTold) return;
  try {
    const report = comfyOwnerBackfillReport();
    if (!report) return;
    backfillTold = true;
    if (report.state === 'done') return;
    const owner = isAuthEnabled() ? safeAdminId() : '';
    if (owner === null) return;
    addServerNotice({
      key: `comfy-owner-backfill:${report.state}:${report.at}`,
      owner,
      tone: 'danger',
      href: '/gallery',
      ...(report.state === 'failed'
        ? {
            title: "Older ComfyUI pictures couldn't be matched to their owners",
            body: `The one-time pass over saved data failed${report.reason ? ` (${report.reason})` : ''}. Until it works, pictures made before this version open for the administrator only, each checked on first open. It is tried again when the app restarts.`,
          }
        : {
            title: "Some saved data couldn't be read when matching ComfyUI pictures to owners",
            body: `${report.unreadable} saved item${report.unreadable === 1 ? '' : 's'} couldn't be read. The ComfyUI pictures ${report.unreadable === 1 ? 'it names' : 'they name'} open for the administrator only, each checked on first open.`,
          }),
    });
  } catch {
    // a notice is a courtesy: the rule itself stands
  }
}

export type ComfyFileAccess = {
  allowed: boolean;
  /** No one could be traced to it: the administrator's, and its picture check applies. */
  untraced: boolean;
  /**
   * An output of a job the app queued: it gets the server's picture check before it first leaves
   * the app (P3 ruling 5), cached by content; read in the app as before. Asked with the content it
   * was read as: a Gallery row the server confirmed speaks for the bytes confirmed then only.
   */
  leaveCheck?: (sha256: string) => boolean;
  requester: ComfyRequester | null;
};

/** The owner rule for one file and one request (see the file's comment). Never throws. */
export async function resolveComfyFileAccess(
  request: Request,
  file: ComfyFileRef,
  options: { comfyUrl: string; fetchImpl?: typeof fetch; now?: number }
): Promise<ComfyFileAccess> {
  let requester: ComfyRequester | null = null;
  try {
    requester = comfyRequester(request);
  } catch {
    requester = null;
  }
  return resolveComfyFileAccessFor(requester, file, options);
}

/**
 * The owner rule for one file and a requester already told (a server job reading as its recorded
 * owner, a reader given the request's requester: file-read-server.ts). Never throws.
 */
export async function resolveComfyFileAccessFor(
  requester: ComfyRequester | null,
  file: ComfyFileRef,
  options: { comfyUrl: string; fetchImpl?: typeof fetch; now?: number }
): Promise<ComfyFileAccess> {
  try {
    let rows = comfyFileOwners(file);
    tellAdministratorOfBackfill();
    if (rows.length === 0 && requester && requester.kind !== 'operator') {
      const owner = requester.kind === 'user' ? requester.id : COMFY_OWNER_SHARED;
      await traceRecentJobs(
        owner,
        options.comfyUrl,
        options.fetchImpl ?? fetch,
        options.now ?? Date.now()
      );
      rows = comfyFileOwners(file);
    }
    if (rows.length === 0 && requester?.kind === 'user') {
      // Someone's job still in flight may have written it before its outputs were recorded (a
      // server run reads its job's status about once a second): looked up, and while any is in
      // flight a file no one can be traced to is no one's to open yet — never the
      // administrator's by default. A job writes no inputs: an old one (a voice kept before
      // owners were recorded) would otherwise be refused for as long as anything renders, which
      // a Scene run always does.
      const inFlight = plainInputFile(file)
        ? []
        : comfyJobsInFlight({
            now: options.now ?? Date.now(),
            comfyUrl: options.comfyUrl,
          });
      if (inFlight.length) {
        await lookUpJobOutputs(
          inFlight,
          options.comfyUrl,
          options.fetchImpl ?? fetch,
          options.now ?? Date.now(),
          { settleGone: true }
        );
        rows = comfyFileOwners(file);
        const stillInFlight =
          comfyJobsInFlight({ now: options.now ?? Date.now(), comfyUrl: options.comfyUrl }).length >
          0;
        if (rows.length === 0 && stillInFlight) {
          return { allowed: false, untraced: false, requester };
        }
      }
    }
    let untraced = rows.length > 0 && rows.every(row => row.origin === 'untraced');
    if (rows.length === 0) {
      recordComfyFileOwner(file, COMFY_OWNER_ADMIN, 'untraced');
      rows = [{ owner: COMFY_OWNER_ADMIN, origin: 'untraced' }];
      untraced = true;
    }
    // An own upload, a tool's result with no link to what it was made from, or a Phantom shot:
    // owned, but checked as an untraced file is (adult/tool-output-check.ts).
    if (!untraced && ownedFileNeedsPictureCheck(file, rows)) {
      untraced = true;
    }
    const adminId = requester?.kind === 'user' ? installAdministratorId() : null;
    return {
      allowed: comfyFileAllowed(requester, rows, adminId),
      untraced,
      ...(!untraced && queuedOutputNeedsLeaveCheck(file, rows)
        ? { leaveCheck: (sha256: string) => queuedOutputNeedsLeaveCheck(file, rows, sha256) }
        : {}),
      requester,
    };
  } catch (error) {
    // No store to ask: sign-in off has one user; with sign-in on, only the administrator. Whose
    // it is can't be told, so it is treated as untraced: held and checked before it is shown.
    console.warn('[file-owner] owner lookup failed:', error);
    const allowed =
      requester?.kind === 'local' ||
      requester?.kind === 'operator' ||
      (requester?.kind === 'user' && safeAdminId() === requester.id);
    return { allowed, untraced: true, requester };
  }
}

function safeAdminId(): string | null {
  try {
    return installAdministratorId();
  } catch {
    return null;
  }
}

/**
 * The same rule for a job (its history, workflow and import item — what it was asked and what it
 * made): its owners' (shared: everyone's); a job the app never queued is the administrator's.
 */
export function comfyJobAllowed(
  requester: ComfyRequester | null,
  owners: readonly string[],
  adminId: string | null
): boolean {
  if (!requester) return false;
  if (requester.kind !== 'user') return true;
  if (owners.length === 0) return adminId !== null && requester.id === adminId;
  return comfyFileAllowed(
    requester,
    owners.map(owner => ({ owner })),
    adminId
  );
}

/** A filter for a request: may it see this job? Never throws (no store: as for a file). */
export function comfyJobFilterFor(request: Request): (promptId: string) => boolean {
  let requester: ComfyRequester | null = null;
  try {
    requester = comfyRequester(request);
  } catch {
    requester = null;
  }
  if (requester && requester.kind !== 'user') return () => true;
  const adminId = safeAdminId();
  return promptId => {
    try {
      return comfyJobAllowed(requester, comfyJobOwners(promptId), adminId);
    } catch {
      return requester?.kind === 'user' && requester.id === adminId;
    }
  };
}

/**
 * May this request act on ComfyUI's whole queue (clear every pending job, interrupt whatever runs,
 * whoever's it is)? With sign-in off, the one local user; the operator's token; an enabled
 * administrator. Never throws (no answer: no).
 */
export function comfyQueueWideAllowed(request: Request): boolean {
  try {
    const requester = comfyRequester(request);
    if (!requester) return false;
    if (requester.kind !== 'user') return true;
    const user = resolveRequestUser(request);
    return Boolean(user && user.id === requester.id && accountActsOnWholeQueue(user));
  } catch {
    return false;
  }
}

/** The whole-queue rule for a signed-in account: an enabled administrator. */
function accountActsOnWholeQueue(
  user: { enabled?: boolean; role?: string } | null | undefined
): boolean {
  return Boolean(user?.enabled && user.role === 'admin');
}

/**
 * {@link comfyQueueWideAllowed} for work with no request: a server run, by its scope ("user:<id>",
 * or "global" with sign-in off). Sign-in off: yes. Sign-in on: only an enabled administrator's
 * run; "global" (no account) is no. Never throws (no answer: no).
 */
export function comfyQueueWideAllowedForScope(scope: string): boolean {
  try {
    if (!isAuthEnabled()) return true;
    if (!scope.startsWith('user:')) return false;
    const id = scope.slice('user:'.length);
    return accountActsOnWholeQueue(listUsers().find(user => user.id === id));
  } catch {
    return false;
  }
}

/** Who a read is for. Null: no one the rule can serve (refused with sign-in on). */
export type ComfyReader = ComfyRequester | null;

/** The request's requester (as /api/comfyui/view reads it). Never throws. */
export function comfyReaderOf(request: Request): ComfyReader {
  try {
    return comfyRequester(request);
  } catch {
    return null;
  }
}

/**
 * A server job's reader: the owner it recorded. With sign-in off, the one local user. The
 * operator's work ('@admin', queued with the service token) reads as the operator. No owner
 * recorded (work from before owners were kept, or begun with sign-in off) is the administrators'
 * (job-owner-server.ts): it reads as the install's administrator.
 */
export function comfyReaderForOwner(owner: string | null | undefined): ComfyReader {
  if (!isAuthEnabled()) return { kind: 'local' };
  const id = owner?.trim() ?? '';
  if (id === COMFY_OWNER_ADMIN) return { kind: 'operator' };
  if (id && id !== '_global') return { kind: 'user', id };
  try {
    const admin = installAdministratorId();
    return admin ? { kind: 'user', id: admin } : null;
  } catch {
    return null;
  }
}

/**
 * May this reader have this ComfyUI file by name (the owner rule only; nothing is fetched)? For
 * work that hands a name straight to ComfyUI (a graph's LoadImage, an existence probe) rather
 * than reading the bytes. Never throws: an answer that can't be had is no.
 */
export async function comfyFileReadableBy(
  reader: ComfyReader,
  file: ComfyFileRef,
  options: { comfyUrl: string; fetchImpl?: typeof fetch }
): Promise<boolean> {
  try {
    const access = await resolveComfyFileAccessFor(
      reader,
      {
        filename: file.filename ?? '',
        subfolder: file.subfolder ?? '',
        type: file.type || 'output',
      },
      { comfyUrl: options.comfyUrl, ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) }
    );
    return access.allowed;
  } catch {
    return false;
  }
}
