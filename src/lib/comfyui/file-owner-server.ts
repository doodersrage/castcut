/**
 * Recording who a ComfyUI job or file belongs to, where the app queues, uploads or learns it
 * (sqlite/comfy-file-owners.ts). The owner is the work's: a server job says it outright
 * (runAsComfyOwner — a server run is its user's); otherwise it is the request's user, read from
 * the request being answered. When neither can be told (a unit test, a timer with no request),
 * nothing is recorded: the file then counts as untraced and belongs to the install's
 * administrator (comfy-file-access-server.ts) — never to a guess.
 *
 * Every function here is best-effort and never throws: recording must not stop a job.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { resolveRequestUser } from '@/lib/auth/access';
import { isOperatorToken } from '@/lib/auth/server-admin-server';
import { isAuthEnabled } from '@/lib/auth/store';
import { linkAdultJobOutputs } from '@/lib/sqlite/adult-held';
import {
  COMFY_OWNER_ADMIN,
  COMFY_OWNER_SHARED,
  recordComfyFileOwner,
  recordComfyJobOutputs,
  comfyJobOwners,
  recordComfyJobOwner,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';

const ownerStorage = new AsyncLocalStorage<{ owner: string }>();

/** '' / '_global' / null: the shared owner (sign-in off); else the user id. */
function normalizeOwner(owner: string | null | undefined): string {
  const trimmed = owner?.trim() ?? '';
  return trimmed === '_global' ? COMFY_OWNER_SHARED : trimmed;
}

/** Run `fn` as `owner`'s work: what it queues or uploads is recorded as theirs. */
export function runAsComfyOwner<T>(owner: string | null | undefined, fn: () => T): T {
  return ownerStorage.run({ owner: normalizeOwner(owner) }, fn);
}

/**
 * The owner a server job runs as (runAsComfyOwner), or undefined outside one. Never the request's
 * user: only work that said whose it is.
 */
export function serverJobComfyOwner(): string | undefined {
  return ownerStorage.getStore()?.owner;
}

/**
 * Whose adult lists what `owner` made is recorded in ('' for the shared ones): the operator's work
 * goes in the shared lists, which every reader asks. The file itself stays the operator's.
 */
export function adultListOwner(owner: string | null | undefined): string {
  const who = normalizeOwner(owner);
  return who === COMFY_OWNER_ADMIN ? COMFY_OWNER_SHARED : who;
}

function bearerToken(headers: Headers): string | undefined {
  const authorization = headers.get('authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim() || undefined;
  }
  return headers.get('x-prompt-api-token')?.trim() || undefined;
}

/**
 * The owner of a request's work: '' with sign-in off; the signed-in user; the operator's token
 * (PROMPT_API_TOKEN, no user) is the administrator's. null: no one can be told.
 */
export function comfyOwnerOfRequest(request: Request): string | null {
  try {
    if (!isAuthEnabled()) return COMFY_OWNER_SHARED;
    const user = resolveRequestUser(request);
    if (user?.enabled) return user.id;
    // The operator's token, compared in constant time (server-admin-server.ts).
    if (isOperatorToken(bearerToken(request.headers))) return COMFY_OWNER_ADMIN;
    return null;
  } catch {
    return null;
  }
}

/** Who the work in progress is for (see the file's comment); null: it can't be told. */
export async function currentComfyOwner(): Promise<string | null> {
  const explicit = ownerStorage.getStore();
  if (explicit) return explicit.owner;
  let incoming: Headers;
  try {
    const { headers } = await import('next/headers');
    incoming = new Headers(await headers());
  } catch {
    // Not answering a request.
    return null;
  }
  return comfyOwnerOfRequest(new Request('http://castcut.invalid/', { headers: incoming }));
}

/** A job the app just queued: its owner, and the ComfyUI it went to. */
export async function noteQueuedComfyJob(
  promptId: string | null | undefined,
  comfyUrl?: string | null,
  owner?: string | null
): Promise<void> {
  if (!promptId?.trim()) return;
  try {
    const who = owner !== undefined ? owner : await currentComfyOwner();
    if (who === null) {
      console.warn(
        `[file-owner] no one can be told for job ${promptId}: its owner is not recorded`
      );
      return;
    }
    recordComfyJobOwner(promptId, normalizeOwner(who), { comfyUrl: comfyUrl ?? null });
  } catch (error) {
    console.warn('[file-owner] job owner not recorded:', error);
  }
}

/**
 * A server job's owner, checked after it was queued: recorded (or written again when the record
 * is missing — noteQueuedComfyJob only logs a failure). False when it can't be: the caller says
 * so where the user sees it, never only a log line. Never throws.
 */
export function ensureComfyJobOwner(
  promptId: string,
  owner: string | null | undefined,
  comfyUrl?: string | null
): boolean {
  try {
    const who = normalizeOwner(owner);
    if (comfyJobOwners(promptId).includes(who)) return true;
    recordComfyJobOwner(promptId, who, { comfyUrl: comfyUrl ?? null });
    return comfyJobOwners(promptId).includes(who);
  } catch (error) {
    console.error('[file-owner] a server job’s owner could not be recorded:', error);
    return false;
  }
}

/**
 * A job's outputs, now known: first linked to what the job was made from (kept when it was queued:
 * graph-job-sources-server.ts; marked for their own picture check when it loaded what the app
 * can't follow), then recorded under the job's owners (none: they stay untraced). Outputs whose
 * link can't be written are not recorded as the owners': they stay untraced and are checked.
 */
export function noteComfyJobOutputs(
  promptId: string | null | undefined,
  files: readonly ComfyFileRef[] | null | undefined
): void {
  if (!promptId?.trim() || !files?.length) return;
  try {
    linkAdultJobOutputs(promptId, files);
  } catch (error) {
    console.error("[file-owner] a job's outputs could not be linked to its sources:", error);
    return;
  }
  try {
    recordComfyJobOutputs(promptId, files);
  } catch (error) {
    console.warn('[file-owner] outputs not recorded:', error);
  }
}

/** A file the app put in ComfyUI's input folder (or a server job wrote): its owner's. */
export async function noteComfyUpload(file: ComfyFileRef, owner?: string | null): Promise<void> {
  if (!file.filename?.trim()) return;
  try {
    const who = owner !== undefined ? owner : await currentComfyOwner();
    if (who === null) return;
    recordComfyFileOwner({ ...file, type: file.type || 'input' }, normalizeOwner(who), 'upload');
  } catch (error) {
    console.warn('[file-owner] upload owner not recorded:', error);
  }
}
