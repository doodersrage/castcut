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
 *
 * Also here: which pictures a hold is about, and what they are called (holdNeeds, heldNames), for
 * the step that lets it go (adult-release-server.ts).
 */

import { configuredEngineAddresses } from '../server/engine-addresses';
import { canonicalServiceAddress } from '../server/url-safety';
import { extractImagesFromOutputs } from '../comfyui/outputs';
import { extractComfyExecutionTiming } from '../comfyui/render-duration';
import { engineJobIdOfFilename, engineJobIdOfPromptId } from '../engine/engine-job-id';
import {
  adultEntryHoldId,
  adultFileKey,
  adultPictureCheckRecordId,
  adultReadLinkId,
  entryIdOfHold,
  type AdultHeldRecord,
} from '../gallery/adult-check';
import { ADULT_SEAL_CLOCK_TOLERANCE_MS } from '../gallery/adult-seal';
import {
  ADULT_HELD_KEY,
  adultHoldFurtherJobs,
  adultHoldJobs,
  adultHoldOutputs,
  adultHoldsRead,
  adultHoldContents,
  linkAdultFileReads,
  readAdultHeldRegister,
  type AdultProvenRead,
} from '../sqlite/adult-held';
import { keptGalleryFileIndexes } from '../gallery/media-store';
import {
  COMFY_OWNER_ADMIN,
  COMFY_OWNER_SHARED,
  furtherComfyFileJobs,
} from '../sqlite/comfy-file-owners';
import { getStudioDb } from '../sqlite/studio-db';
import { fileJobIdsByKey } from './server-verdict-server';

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

type FileName = HeldFileRead['file'];
/** `endedAt`: null when the history doesn't say, or no longer has the job (`files` is empty). */
type JobEnd = { endedAt: number | null; files: ReadonlyMap<string, readonly FileName[]> };
const asking = new Map<string, Promise<JobEnd | null>>();

/** When a job ended and what it wrote, in its ComfyUI's own history. Null: it couldn't be asked. */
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
    const files = new Map<string, FileName[]>();
    for (const { filename, subfolder, type } of extractImagesFromOutputs(entry?.outputs)) {
      const file = { filename, subfolder, type };
      const key = adultFileKey(file);
      if (key) files.set(key, [...(files.get(key) ?? []), file]);
    }
    return { endedAt: typeof executionEndedAt === 'number' ? executionEndedAt : null, files };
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
 * Asked before a hold's ComfyUI file is read for it: 'kept', what the server read of it is with the
 * hold already; 'provable', reading it can show that it is the hold's (proveHoldReads decides, on
 * the read); 'no', it can't now, by the same rules. Never throws.
 */
export async function holdReadAhead(
  who: string | null | undefined,
  holdId: string,
  file: HeldFileRead['file'],
  comfyUrl: string
): Promise<'kept' | 'provable' | 'no'> {
  try {
    const owner = ownerOf(who);
    const fileKey = adultFileKey(file);
    const { entries } = readAdultHeldRegister(owner);
    const hold = Object.hasOwn(entries, holdId) ? entries[holdId]! : null;
    const promptId = hold?.p?.trim();
    if (
      !fileKey ||
      !promptId ||
      !hold?.k.includes(fileKey) ||
      adultHoldFurtherJobs(holdId, hold).length
    )
      return 'no';
    const kept = `link:${adultReadLinkId(holdId, fileKey, '')}`;
    if (Object.keys(entries).some(id => id.startsWith(kept))) return 'kept';
    if (!recordedForJob(owner, fileKey, promptId)) return 'no';
    const ranOn = comfyOfJob(owner, promptId);
    if (!ranOn || !sameAddress(comfyUrl, ranOn)) return 'no';
    const end = await jobEnd(ranOn, promptId);
    return end && end.endedAt !== null && end.files.has(fileKey) ? 'provable' : 'no';
  } catch {
    // Said where the record is read.
    return 'no';
  }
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
      if (!end || end.endedAt === null || !end.files.has(fileKey)) continue;
      if (hold?.p !== promptId || adultHoldFurtherJobs(holdId, hold).length) continue;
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

/* ---- which pictures a hold is about ---- */

/** What has to have passed before a hold comes off, by the hold itself. */
export type HoldNeeds = {
  /** Its files: those it names, and for a job of it that none of them is of, that job's outputs. */
  keys: string[];
  /** Its jobs, the first one first. */
  jobs: string[];
  /** The contents it is known to have. */
  contents: string[];
  /** Those of them that are its own: its hash, and what the server read of its very files. */
  own: string[];
  /** What it was set for isn't known. */
  untold: boolean;
};

/** Throws when the records can't be read. */
export function holdNeeds(
  who: string | null | undefined,
  holdId: string,
  hold: AdultHeldRecord
): HoldNeeds {
  const keys = new Set(hold.k.filter(key => key.startsWith('f:')));
  const named = keys.size;
  const jobs = adultHoldJobs(holdId, hold);
  let untold = named === 0 && jobs.length === 0 && !hold.h;
  const outputs = adultHoldOutputs();
  // Not the files its jobs loaded.
  const namesNone = [...keys].every(key => jobs.some(job => outputs.loadedBy(job).has(key)));
  for (const { files } of outputs.of([[holdId, hold]])[0]!) {
    for (const key of files) keys.add(key);
    if (files.length === 0 && (namesNone || jobs.length > 1)) untold = true;
  }
  const { all, read } = adultHoldContents(ownerOf(who), holdId, hold);
  return {
    keys: [...keys].sort(),
    jobs,
    contents: all,
    own: [...new Set([...(hold.h ? [hold.h] : []), ...read.map(each => each.sha256)])].sort(),
    untold,
  };
}

/** A name one of a hold's files has, and the ComfyUIs to read it from (null: none it is known at). */
export type HeldName = { key: string; file: FileName; at: string[] | null };

/**
 * The ComfyUI of a job on record for this owner or the shared one (the operator's count as shared);
 * undefined: not on record.
 */
function comfyOnRecord(owner: string, promptId: string): string | null | undefined {
  const rows = getStudioDb()
    .prepare('SELECT owner FROM comfy_owned_jobs WHERE prompt_id = ?')
    .all(promptId) as { owner: string }[];
  if (rows.length === 0) return undefined;
  const mine = [owner, COMFY_OWNER_SHARED, COMFY_OWNER_ADMIN].find(each =>
    rows.some(row => row.owner === each)
  );
  return mine === undefined ? null : comfyOfJob(mine, promptId);
}

/** Every ComfyUI this server is set up with, each once. */
export function comfysSetUp(): string[] {
  const all = new Map(
    configuredEngineAddresses('comfyui').map(each => [
      canonicalServiceAddress(each),
      each.replace(/\/+$/, ''),
    ])
  );
  return [...all.values()];
}

/** The one ComfyUI this server is set up with; null when there are several. */
function onlyComfy(): string | null {
  const all = comfysSetUp();
  return all.length === 1 ? all[0]! : null;
}

const comfyFor = (owner: string, promptId: string): string | null => {
  const known = comfyOnRecord(owner, promptId);
  return known === undefined ? onlyComfy() : known;
};

/** Where a hold's file is: with the job of the hold that made it, else with those on record for it. */
function placesOf(owner: string, key: string, jobs: readonly string[], found?: string) {
  const made = fileJobIdsByKey(key);
  const own = made.filter(job => jobs.includes(job));
  if (own.length === 0 && found) return [found];
  const known = made.filter(job => comfyOnRecord(owner, job) !== undefined);
  const from = own.length > 0 ? own : known.length > 0 ? known : jobs.slice(0, 1);
  const places = from.length > 0 ? from.map(job => comfyFor(owner, job)) : [onlyComfy()];
  return places.includes(null) ? null : [...new Set(places as string[])];
}

/**
 * What the files a hold needs are called: a hold keeps only their keys. By the names given (the
 * take's Gallery row, and that row before a save), else by the outputs ComfyUI's history has for
 * the hold's own jobs. Several names for one key are all given. A name only says what to read.
 * `lost`: keys no name was found for; `asked` false: a ComfyUI didn't answer, so not just now;
 * `noComfy`: one of the jobs asked about has no ComfyUI that is known and set up.
 */
export async function heldNames(
  who: string | null | undefined,
  needs: HoldNeeds,
  given: readonly FileName[]
): Promise<{ names: HeldName[]; lost: string[]; asked: boolean; noComfy: boolean }> {
  const owner = ownerOf(who);
  const names = new Map<string, HeldName>();
  const add = (file: FileName, found?: string) => {
    const key = adultFileKey(file);
    if (!key || !needs.keys.includes(key)) return;
    const id = fileNameId(file);
    if (!names.has(id)) names.set(id, { key, file, at: placesOf(owner, key, needs.jobs, found) });
  };
  for (const file of given) add(file);
  const lost = () => {
    const known = new Set([...names.values()].map(each => each.key));
    return needs.keys.filter(key => !known.has(key));
  };
  let asked = true;
  let noComfy = false;
  const missing = lost();
  if (missing.length > 0) {
    for (const job of needs.jobs) {
      const comfyUrl = comfyFor(owner, job);
      if (!comfyUrl) {
        noComfy = true;
        continue;
      }
      const end = await jobEnd(comfyUrl, job);
      if (!end) asked = false;
      else for (const key of missing) end.files.get(key)?.forEach(file => add(file, comfyUrl));
    }
  }
  return { names: [...names.values()], lost: lost(), asked, noComfy };
}

/** One file name, whole: two names are the same file only when all of it is. */
export const fileNameId = (file: FileName): string =>
  JSON.stringify([
    file.type?.trim() || 'output',
    file.subfolder?.trim() ?? '',
    file.filename?.trim() ?? '',
  ]);

/**
 * How many takes wait because the ComfyUI of a picture they are held for isn't known, or isn't set
 * up any more: of every account, a take and its clip once. `asked`: the holds (heldAt) found so
 * when they were asked about. Besides those, the waiting ones that nothing else could let go: no
 * hash of their own, and no original kept. Throws when the records can't be read.
 */
export function takesWithoutComfy(asked: ReadonlySet<string>): number {
  const takes = new Set<string>();
  const scopes = getStudioDb()
    .prepare('SELECT scope FROM kv WHERE key = ?')
    .all(ADULT_HELD_KEY) as { scope: string }[];
  for (const { scope } of scopes) {
    const owner = scope.startsWith('user:') ? scope.slice('user:'.length) : '';
    const read = adultHoldsRead(owner || null);
    const isKnown = (id: string) => asked.has(heldAt(owner, id));
    const holds = Object.entries(readAdultHeldRegister(owner || null).entries).filter(
      ([id, hold]) =>
        isKnown(id) || (hold.s === 'pending' && !hold.h && !read.has(id) && isTakeHold(id))
    );
    const wrote = adultHoldOutputs().of(holds, true);
    for (const [at, [id, hold]] of holds.entries()) {
      const known = isKnown(id);
      const jobs = adultHoldJobs(id, hold);
      const keys = [
        ...hold.k.filter(key => key.startsWith('f:')),
        ...wrote[at]!.flatMap(({ files }) => files),
      ];
      if (!keys.some(key => placesOf(owner, key, jobs) === null)) continue;
      if (!known) {
        const kept = keptGalleryFileIndexes({ userId: owner || null, entryId: entryIdOfHold(id) });
        if (kept.originals.length > 0) continue;
      }
      takes.add(`${owner}|${hold.p ?? id}`);
    }
  }
  return takes.size;
}

export const heldAt = (owner: string, holdId: string): string => `${owner}|${holdId}`;

/** A take's own hold: not a clip's, a picture check's or a link's record. */
const isTakeHold = (id: string) => adultEntryHoldId(entryIdOfHold(id)) === id;
