import 'server-only';

/**
 * The owner rule for the other engines' files (Diffusers and the cloud engines), as ComfyUI's
 * files have it (comfyui/file-access-server.ts, the user's rule of 2026-12-08): a file is served to
 * the account that made it; work made with sign-in off is shared; work no one can be traced to
 * is the install administrator's; anyone else gets not found. With sign-in off, or with the
 * operator's token, everything is served.
 *
 * Who made a job is recorded when it is queued (recordEngineJobOwner, from the queue functions
 * themselves, so a server job is its owner's as a request is its user's). The records live in
 * comfy_owned_jobs under a key of their own — `engine:<engine>:<job>` — that ComfyUI's ids never
 * take (they have no colon), with landed_at set at once and origin 'engine': ComfyUI is never asked
 * about them, and they are never counted as ComfyUI work in flight (comfyJobsInFlight).
 *
 * A file names its job: the cloud engines and Diffusers save a job's outputs as `<job>.<ext>`, a
 * second one as `<job>-<n>.<ext>`. The rule is checked before anything is fetched — before a
 * cache read and before an engine or provider is asked — so a refused request costs nothing and
 * learns nothing. A refusal is a 404 (ComfyFileRefused), never a 403.
 *
 * Every function here is best-effort for recording and fail-closed for reading: a record that
 * can't be written leaves the job untraced (the administrator's); an answer that can't be had is no.
 */

import { getStudioDb } from '@/lib/sqlite/studio-db';
import {
  COMFY_OWNER_SHARED,
  comfyFileOwners,
  comfyJobOwners,
} from '@/lib/sqlite/comfy-file-owners';
import {
  comfyJobAllowed,
  comfyReaderOf,
  installAdministratorId,
  type ComfyReader,
} from '@/lib/comfyui/file-access-server';
import { ComfyFileRefused } from '@/lib/comfyui/file-read-server';
import { currentComfyOwner } from '@/lib/comfyui/file-owner-server';
import { randomUUID } from 'node:crypto';
import { isAuthEnabled } from '@/lib/auth/store';
import { adultFileNeedsOwnCheck, linkAdultJobOutputs } from '@/lib/sqlite/adult-held';

/** The engines whose files this rule covers (ComfyUI has its own: file-access-server.ts). */
export type OwnedEngineId =
  'diffusers' | 'fal' | 'replicate' | 'luma' | 'runway' | 'openai' | 'gemini' | 'grok';

export const OWNED_ENGINE_IDS: readonly OwnedEngineId[] = [
  'diffusers',
  'fal',
  'replicate',
  'luma',
  'runway',
  'openai',
  'gemini',
  'grok',
];
const OWNED_ENGINES: ReadonlySet<string> = new Set(OWNED_ENGINE_IDS);

export function isOwnedEngineId(value: string | null | undefined): value is OwnedEngineId {
  return Boolean(value && OWNED_ENGINES.has(value));
}

/** The one prefix engine records take in comfy_owned_jobs (ComfyUI ids never hold a colon). */
export const ENGINE_JOB_KEY_PREFIX = 'engine:';

const JOB_ID = /^[A-Za-z0-9_.-]{1,160}$/;
/** A Diffusers job id (the engine's uuid4): the only shape looked up in ComfyUI's records too. */
const DIFFUSERS_JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A job's record key; null when the id isn't one an engine gives. */
export function engineJobKey(
  engine: OwnedEngineId,
  jobId: string | null | undefined
): string | null {
  const id = jobId?.trim() ?? '';
  if (!JOB_ID.test(id)) return null;
  return `${ENGINE_JOB_KEY_PREFIX}${engine}:${id}`;
}

/** A Diffusers input's record key (an upload, named by the app: engineInputName). */
function engineInputKey(engine: OwnedEngineId, name: string): string | null {
  const id = name.trim();
  if (!JOB_ID.test(id)) return null;
  return `${ENGINE_JOB_KEY_PREFIX}${engine}:input:${id}`;
}

/**
 * The job a prompt id names: what follows the last `::` (`<model>::<job>`, every cloud engine),
 * or the whole id (Diffusers' own).
 */
export function engineJobIdOfPromptId(promptId: string | null | undefined): string | null {
  const trimmed = promptId?.trim() ?? '';
  if (!trimmed) return null;
  const sep = trimmed.lastIndexOf('::');
  const id = sep >= 0 ? trimmed.slice(sep + 2) : trimmed;
  return JOB_ID.test(id) ? id : null;
}

/** The job a file names: `<job>.<ext>`, or `<job>-<n>.<ext>` for a job's later outputs. */
export function engineJobIdOfFilename(filename: string | null | undefined): string | null {
  const base = (filename?.trim() ?? '').split('/').pop() ?? '';
  const stem = base.replace(/\.[A-Za-z0-9]{1,8}$/, '');
  if (!stem || stem === base) return null;
  const id = stem.replace(/-\d{1,2}$/, '');
  return JOB_ID.test(id) ? id : null;
}

/* ----------------------------------------- records ----------------------------------------- */

function writeEngineRecord(key: string, owner: string, now: number): void {
  getStudioDb()
    .prepare(
      `INSERT INTO comfy_owned_jobs (prompt_id, owner, origin, comfy_url, at, landed_at)
       VALUES (?, ?, 'engine', NULL, ?, ?)
       ON CONFLICT (prompt_id, owner) DO NOTHING`
    )
    .run(key, owner, now, now);
}

function normalizeOwner(owner: string | null | undefined): string {
  const trimmed = owner?.trim() ?? '';
  return trimmed === '_global' ? COMFY_OWNER_SHARED : trimmed;
}

async function ownerOfWork(owner: string | null | undefined): Promise<string | null> {
  if (owner !== undefined) return owner === null ? null : normalizeOwner(owner);
  const who = await currentComfyOwner();
  return who === null ? null : normalizeOwner(who);
}

/**
 * A job an engine just took: whose it is (the work's owner — a server job's, else the request's
 * user). Nothing is recorded when no one can be told: the job is then untraced, the
 * administrator's. Never throws.
 */
export async function recordEngineJobOwner(
  engine: OwnedEngineId,
  promptId: string | null | undefined,
  owner?: string | null,
  now = Date.now()
): Promise<void> {
  try {
    const key = engineJobKey(engine, engineJobIdOfPromptId(promptId));
    if (!key) return;
    const who = await ownerOfWork(owner);
    if (who === null) return;
    writeEngineRecord(key, who, now);
  } catch (error) {
    console.warn('[file-owner] engine job owner not recorded:', error);
  }
}

const UPLOAD_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/**
 * The name a Diffusers upload is given: random, chosen here. The extension follows the bytes'
 * type, else the browser's name (png, jpg, webp or gif only), else png.
 */
export function diffusersUploadName(
  browserName: string | null | undefined,
  mimeType?: string
): string {
  const fromType = mimeType ? UPLOAD_EXT[mimeType.toLowerCase()] : undefined;
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(browserName?.trim() ?? '')?.[1]?.toLowerCase();
  const fromName = ext && Object.values(UPLOAD_EXT).includes(ext) ? ext : undefined;
  return `castcut-${randomUUID()}.${fromType ?? fromName ?? 'png'}`;
}

/** A file the app put in an engine's input folder (a Diffusers upload): its owner's. */
export async function recordEngineInputOwner(
  engine: OwnedEngineId,
  name: string,
  owner?: string | null,
  now = Date.now()
): Promise<void> {
  try {
    const key = engineInputKey(engine, name);
    if (!key) return;
    const who = await ownerOfWork(owner);
    if (who === null) return;
    writeEngineRecord(key, who, now);
  } catch (error) {
    console.warn('[file-owner] engine upload owner not recorded:', error);
  }
}

function ownersOfKey(key: string | null): string[] {
  return key ? comfyJobOwners(key) : [];
}

/* ----------------------------------------- the rule ----------------------------------------- */

export type EngineFileRef = {
  filename: string;
  subfolder?: string;
  type?: string;
  /** The prompt id the request named, if any: it must name the file's own job. */
  promptId?: string | null;
};

/**
 * Who owns this engine file (the records above; for Diffusers' own outputs also the records
 * ComfyUI's tables already hold for them: its workflow jobs are queued through the ComfyUI client
 * under their bare id, and the 2026-12-08 back-fill named older outputs by file). Empty: untraced.
 * Null: the request names something that isn't this file's (refused outright).
 */
export function engineFileOwners(engine: OwnedEngineId, file: EngineFileRef): string[] | null {
  const type = file.type?.trim() || 'output';
  if (type === 'input') {
    // Only Diffusers keeps uploads the app can read back; an input names no job.
    if (engine !== 'diffusers' || file.promptId?.trim()) return null;
    return ownersOfKey(engineInputKey(engine, file.filename));
  }
  if (type !== 'output') return null;
  const jobId = engineJobIdOfFilename(file.filename);
  if (!jobId) return [];
  if (file.promptId?.trim() && engineJobIdOfPromptId(file.promptId) !== jobId) return null;
  const owners = new Set(ownersOfKey(engineJobKey(engine, jobId)));
  // ComfyUI's own records name files and jobs in the same space as ComfyUI's: consulted only for
  // the name Diffusers gives its outputs (`<prompt id>.png`, a UUID), never for a name a ComfyUI
  // file could also have.
  if (engine === 'diffusers' && DIFFUSERS_JOB_ID.test(jobId) && file.filename === `${jobId}.png`) {
    for (const owner of comfyJobOwners(jobId)) owners.add(owner);
    for (const row of comfyFileOwners({
      filename: file.filename,
      subfolder: file.subfolder ?? '',
      type: 'output',
    })) {
      if (row.origin !== 'untraced') owners.add(row.owner);
    }
  }
  return [...owners];
}

/**
 * No one could be traced to this engine output (made before Castcut kept who made engine files,
 * or its record couldn't be written): an unknown source, held for its picture check on use
 * (file-read-server.ts untracedFileState). With sign-in off, work recorded since is the shared
 * owner's ('') and traced; older work is untraced too. An answer that can't be had counts as
 * untraced (checked). A Diffusers upload: true (an own upload is checked before it leaves). Other
 * inputs and names that aren't the file's own: false (refused elsewhere).
 */
export function engineFileUntraced(engine: OwnedEngineId, file: EngineFileRef): boolean {
  try {
    const owners = engineFileOwners(engine, file);
    if (owners === null) return false;
    // A Diffusers upload is the account's own upload: checked as one before it leaves, whoever
    // owns it (adult/tool-output-check.ts ownUploadNeedsPictureCheck). Its owner still reads it.
    if (engine === 'diffusers' && (file.type?.trim() || 'output') === 'input') return true;
    if (owners.length === 0) return true;
    // A Diffusers workflow job's output: linked to what its graph loaded before it is judged
    // (comfyui/graph-job-sources-server.ts kept it at queue time), or checked itself when its graph
    // loaded what the app can't follow. A link that can't be written: checked itself.
    if (engine === 'diffusers') {
      const jobId = engineJobIdOfFilename(file.filename);
      if (jobId) linkAdultJobOutputs(jobId, [{ ...file, type: 'output' }]);
      if (adultFileNeedsOwnCheck({ ...file, type: 'output' })) return true;
    }
    return false;
  } catch (error) {
    console.error("[file-owner] an engine file's owner could not be read:", error);
    return true;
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
 * May this reader have this engine file? (The table in file-access-server.ts, by the file's job.)
 * Never throws: an answer that can't be had is no.
 */
export function engineFileAllowed(
  reader: ComfyReader,
  engine: OwnedEngineId,
  file: EngineFileRef
): boolean {
  try {
    if (!isAuthEnabled()) return true;
    if (!reader) return false;
    if (reader.kind !== 'user') return true;
    const owners = engineFileOwners(engine, file);
    if (owners === null) return false;
    return comfyJobAllowed(reader, owners, safeAdminId());
  } catch (error) {
    console.error('[file-owner] an engine file could not be judged:', error);
    return false;
  }
}

/**
 * May this reader see this engine job (its status, which names its outputs)? Never throws.
 */
export function engineJobAllowed(
  reader: ComfyReader,
  engine: OwnedEngineId,
  promptId: string | null | undefined
): boolean {
  try {
    if (!isAuthEnabled()) return true;
    if (!reader) return false;
    if (reader.kind !== 'user') return true;
    const key = engineJobKey(engine, engineJobIdOfPromptId(promptId));
    if (!key) return false;
    const owners = new Set(ownersOfKey(key));
    if (engine === 'diffusers') {
      const bare = engineJobIdOfPromptId(promptId);
      if (bare && DIFFUSERS_JOB_ID.test(bare))
        for (const owner of comfyJobOwners(bare)) owners.add(owner);
    }
    return comfyJobAllowed(reader, [...owners], safeAdminId());
  } catch (error) {
    console.error('[file-owner] an engine job could not be judged:', error);
    return false;
  }
}

/** engineFileAllowed for a request's asker (as /api/comfyui/view reads it). Never throws. */
export function engineFileAllowedFor(
  request: Request,
  engine: OwnedEngineId,
  file: EngineFileRef
): boolean {
  return engineFileAllowed(comfyReaderOf(request), engine, file);
}

/** engineJobAllowed for a request's asker. Never throws. */
export function engineJobAllowedFor(
  request: Request,
  engine: OwnedEngineId,
  promptId: string | null | undefined
): boolean {
  return engineJobAllowed(comfyReaderOf(request), engine, promptId);
}

/**
 * For in-process reads (a film's shot, a Gallery copy): refused as /api/comfyui/view refuses,
 * with ComfyFileRefused (a plain 404), before anything is fetched.
 */
export function assertEngineFileOwned(
  reader: ComfyReader,
  engine: OwnedEngineId,
  file: EngineFileRef
): void {
  if (!engineFileAllowed(reader, engine, file)) throw new ComfyFileRefused('owner');
}
