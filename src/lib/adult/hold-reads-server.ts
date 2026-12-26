import 'server-only';

/**
 * What the server itself read of a held picture's file, kept with its hold (sqlite/adult-held.ts
 * linkAdultFileReads): the hold is then known by its content too. It is kept only when the bytes
 * are shown to be the ones the hold is about; for ComfyUI's files, all of:
 *
 * - the hold names the file, and the file is recorded for the hold's owner as an output of the
 *   hold's own job; no other account's record names another job for it;
 * - the bytes came from the ComfyUI that ran that job, which is still one this server is set up
 *   with (a job with no address on record: only when there is just one);
 * - that ComfyUI's own history has the job, with this file among its outputs, and says when it
 *   ended; the file was last written no later. Nothing else sets that time: a hold's own time
 *   moves with each push, and the time a file was recorded is when the app learned of it. The
 *   hold's and the take's times can only make it earlier.
 *
 * Another engine's file is named for its job, and the name isn't used again: it must name the
 * hold's job. In any other case nothing is kept, and the hold stands by the file's name.
 */

import { configuredEngineAddresses } from '../server/engine-addresses';
import { canonicalServiceAddress } from '../server/url-safety';
import { extractImagesFromOutputs } from '../comfyui/outputs';
import { extractComfyExecutionTiming } from '../comfyui/render-duration';
import { engineJobIdOfFilename, engineJobIdOfPromptId } from '../engine/engine-job-id';
import { adultFileKey, adultPictureCheckRecordId } from '../gallery/adult-check';
import { ADULT_SEAL_CLOCK_TOLERANCE_MS } from '../gallery/adult-seal';
import {
  linkAdultFileReads,
  readAdultHeldRegister,
  type AdultProvenRead,
} from '../sqlite/adult-held';
import { furtherComfyFileJobs } from '../sqlite/comfy-file-owners';
import { getStudioDb } from '../sqlite/studio-db';

/** One of a hold's files as the server read it, whole, from the file itself (never a copy). */
export type HeldFileRead = {
  file: { filename?: string; subfolder?: string; type?: string };
  sha256: string;
  /** The ComfyUI it was read from, and the modified time in that same answer. */
  comfyUrl?: string;
  modifiedMs?: number | null;
  /** Another engine's file (Diffusers, a cloud engine). */
  engine?: string;
};

/** How long ComfyUI gets to say when a job ended. */
const HISTORY_TIMEOUT_MS = 3000;
/** A file's modified time is in whole seconds, and it is written just before its job ends. */
const WRITTEN_BY_END_MS = 2000;

const ownerOf = (owner: string | null | undefined) => {
  const trimmed = owner?.trim() ?? '';
  return trimmed === '_global' ? '' : trimmed;
};

/** Is this file on record as an output of this job for this owner, and of no other job? */
function recordedForJob(owner: string, fileKey: string, promptId: string): boolean {
  const rows = getStudioDb()
    .prepare('SELECT owner, origin, prompt_id FROM comfy_owned_files WHERE file_key = ?')
    .all(fileKey) as { owner: string; origin: string; prompt_id: string | null }[];
  const own = rows.find(row => row.owner === owner);
  if (own?.origin !== 'output' || own.prompt_id !== promptId) return false;
  return (
    !rows.some(row => row.prompt_id && row.prompt_id !== promptId) &&
    furtherComfyFileJobs(fileKey).length === 0
  );
}

const sameAddress = (left: string | undefined, right: string) =>
  canonicalServiceAddress(left) === canonicalServiceAddress(right);

/** The ComfyUI that ran this owner's job; null when it isn't known, or isn't configured now. */
function comfyOfJob(owner: string, promptId: string): string | null {
  const row = getStudioDb()
    .prepare('SELECT comfy_url FROM comfy_owned_jobs WHERE prompt_id = ? AND owner = ?')
    .get(promptId, owner) as { comfy_url: string | null } | undefined;
  if (!row) return null;
  // The canonical form is for comparing only: the address itself is asked.
  const all = new Map(
    configuredEngineAddresses('comfyui').map(address => [
      canonicalServiceAddress(address),
      address.replace(/\/+$/, ''),
    ])
  );
  if (row.comfy_url) return all.get(canonicalServiceAddress(row.comfy_url)) ?? null;
  return all.size === 1 ? [...all.values()][0]! : null;
}

type JobEnd = { endedAt: number; files: ReadonlySet<string> };
const asking = new Map<string, Promise<JobEnd | null>>();

/** When a job ended and what it wrote, in its ComfyUI's own history. Null: it doesn't say. */
function jobEnd(comfyUrl: string, promptId: string): Promise<JobEnd | null> {
  const key = `${comfyUrl}|${promptId}`;
  const known = asking.get(key);
  if (known) return known;
  const asked = (async () => {
    const response = await fetch(`${comfyUrl}/history/${encodeURIComponent(promptId)}`, {
      signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS),
      redirect: 'manual',
    });
    if (!response.ok) return null;
    const entry = (
      (await response.json()) as Record<
        string,
        { outputs?: Record<string, unknown>; status?: { messages?: never } }
      > | null
    )?.[promptId];
    const { executionEndedAt } = extractComfyExecutionTiming({ messages: entry?.status?.messages });
    if (typeof executionEndedAt !== 'number') return null;
    const files = extractImagesFromOutputs(entry?.outputs).flatMap(
      file => adultFileKey(file) ?? []
    );
    return { endedAt: executionEndedAt, files: new Set(files) };
  })()
    .catch(() => null)
    .finally(() => asking.delete(key));
  asking.set(key, asked);
  return asked;
}

/** When the take a hold is about was done, by its Gallery row (the page's word); null: no row. */
function takeDoneAt(owner: string, holdId: string): number | null {
  const pictureCheck = adultPictureCheckRecordId('');
  const row = getStudioDb()
    .prepare('SELECT completed_at FROM gallery_entries WHERE owner = ? AND id = ?')
    .get(owner, holdId.startsWith(pictureCheck) ? holdId.slice(pictureCheck.length) : holdId) as
    { completed_at?: number | null } | undefined;
  return typeof row?.completed_at === 'number' ? row.completed_at : null;
}

/**
 * Keeps what was read of a hold's files with the hold: each file on its own, by the rules above.
 * Returns the keys of the files now shown. Never throws: what can't be shown, or written, isn't
 * kept, and the hold stands by name.
 */
export async function proveHoldReads(
  who: string | null | undefined,
  holdId: string,
  reads: readonly HeldFileRead[]
): Promise<string[]> {
  try {
    const owner = ownerOf(who);
    const held = () => {
      const { entries } = readAdultHeldRegister(owner);
      return Object.hasOwn(entries, holdId) ? entries[holdId]! : null;
    };
    const promptId = held()?.p?.trim();
    if (!promptId) return [];
    const shown: AdultProvenRead[] = [];
    for (const read of reads) {
      const fileKey = adultFileKey(read.file);
      if (!fileKey || !held()?.k.includes(fileKey)) continue;
      if (read.engine) {
        const job = engineJobIdOfPromptId(promptId);
        if (job && job === engineJobIdOfFilename(read.file.filename)) {
          shown.push({ fileKey, sha256: read.sha256 });
        }
        continue;
      }
      const { modifiedMs } = read;
      if (typeof modifiedMs !== 'number' || !Number.isFinite(modifiedMs)) continue;
      if (!recordedForJob(owner, fileKey, promptId)) continue;
      const comfyUrl = comfyOfJob(owner, promptId);
      if (!comfyUrl || !sameAddress(read.comfyUrl, comfyUrl)) continue;
      const end = await jobEnd(comfyUrl, promptId);
      const hold = held();
      if (!end?.files.has(fileKey) || hold?.p !== promptId) continue;
      const said = Math.min(hold.t, takeDoneAt(owner, holdId) ?? hold.t);
      const limit = Math.min(end.endedAt + WRITTEN_BY_END_MS, said + ADULT_SEAL_CLOCK_TOLERANCE_MS);
      if (modifiedMs <= limit) shown.push({ fileKey, sha256: read.sha256 });
    }
    if (shown.length > 0) linkAdultFileReads(owner, holdId, shown);
    return shown.map(each => each.fileKey);
  } catch (error) {
    console.error('[adult-held] what was read of a held file was not kept:', error);
    return [];
  }
}
