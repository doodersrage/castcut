/**
 * A file's own picture check, asked again when something with the same content is about to leave.
 *
 * A tool sends ComfyUI a copy of a picture or clip, and the copy has its own check and its own hold
 * (untraced-file-check-server.ts). The hold is known by its content too, so the picture waits with
 * it. The copy is in no Gallery row and nobody opens it, so what waits for it asks for its check
 * here: the same check as when the copy is read, as strict as the copy needs. Only a pass of that
 * check takes the hold off, and one that is withheld is not asked again.
 */

import { adultRefKeys } from '@/lib/gallery/adult-check';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import { keptGalleryFileIndexes, readGalleryOriginalFile } from '@/lib/gallery/media-store';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import {
  ADULT_JOB_SOURCES_KEY,
  ADULT_LINKS_KEY,
  adultHeldIndexAllOwners,
  readAdultHeldRegister,
} from '@/lib/sqlite/adult-held';
import {
  readComfyFileCheck,
  readComfyInputSha,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { decodeJson, getStudioDb } from '@/lib/sqlite/studio-db';
import { mimeOf, readComfyFile } from './adult-release-server';
import { CLOUD_UPLOAD_CHECK_SCOPE } from './cloud-upload-check-server';
import { comfysSetUp } from './hold-reads-server';
import { keptMediaOf } from './kept-media-address';
import {
  ensureUntracedFileCheck,
  untracedCheckKey,
  untracedCheckWaiting,
} from './untraced-file-check-server';
import { SERVER_CHECK_HOLD_WHY, UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

/** The hold of a ComfyUI file (untracedHoldId); another engine's has the engine before its key. */
const FILE_HOLD = /^untraced:(?:([^:]+):)?(f:.+)$/;

type Load = () => Promise<Uint8Array | null>;

/** When each was last asked about here, whatever came of it: not again before the same wait. */
const askedAt = new Map<string, number>();
/** One after another: no more than one copy's bytes are held at a time. */
let asks: Promise<void> = Promise.resolve();
const asking = new Set<string>();

/** Tests: each may be asked about again. */
export function resetCopyChecksForTests(): void {
  askedAt.clear();
}

/**
 * Asks for the check of the file this waiting hold is about, when none is running and the last one
 * was asked for long enough ago. `same`: bytes that have the same content, if at hand. The bytes
 * are found first: when they can't be, nothing is stored, so whoever reads the file itself still
 * gets its check at once. Never throws.
 */
export function askCopyCheckAgain(recordId: string, same?: Load): void {
  try {
    const copy = dueCopy(recordId, same);
    if (!copy) return;
    // Asked with bytes at hand, it can go where an ask without them found nothing.
    const [bare, given] = ['name', 'bytes'].map(by => `${by}|${recordId}|${copy.sha256}`);
    const id = same ? given! : bare!;
    if (asking.has(id) || askedLately(id)) return;
    asking.add(id);
    asks = asks
      .then(async () => {
        if (askedLately(id)) return;
        const at = Date.now();
        askedAt.set(id, at);
        if (await askNow(recordId, same)) for (const each of [bare!, given!]) askedAt.set(each, at);
      })
      .catch(error => {
        console.error('[file-owner] a copy’s check could not be asked for again:', error);
      })
      .finally(() => asking.delete(id));
  } catch (error) {
    console.error('[file-owner] a copy’s check could not be asked for again:', error);
  }
}

const askedLately = (id: string) => Date.now() - (askedAt.get(id) ?? 0) < UNTRACED_RETRY_AFTER_MS;

/** The waiting hold, if its check may be asked for now. */
function dueCopy(recordId: string, same?: Load) {
  const [, engine, fileKey] = FILE_HOLD.exec(recordId) ?? [];
  if (!fileKey) return null;
  // Bytes the page sent for a cloud engine: no file has them, so only the same bytes can be asked
  // about. Another engine's own file is asked about when it is read.
  if (engine && !(engine === CLOUD_UPLOAD_CHECK_SCOPE && same)) return null;
  const checkKey = untracedCheckKey(fileKey, engine);
  const { entries } = readAdultHeldRegister('');
  const hold = Object.hasOwn(entries, recordId) ? entries[recordId]! : null;
  const sha256 = hold?.h;
  if (hold?.s !== 'pending' || !sha256 || untracedCheckWaiting(checkKey, sha256)) return null;
  const known = readComfyFileCheck(checkKey, sha256);
  if (known && Date.now() - known.at < UNTRACED_RETRY_AFTER_MS) return null;
  return { engine, fileKey, checkKey, sha256, traced: hold.r === SERVER_CHECK_HOLD_WHY };
}

/** Whether its bytes were found (or it needn't be asked any more); returns once the check has run. */
async function askNow(recordId: string, same?: Load): Promise<boolean> {
  const before = dueCopy(recordId, same);
  if (!before) return true;
  const bytes = await (
    before.engine ? sameBytes(before.sha256, same) : bytesOf(before.fileKey, before.sha256, same)
  ).catch(() => null);
  if (!bytes) return false;
  // It may have been asked, or answered, while they were read.
  const copy = dueCopy(recordId, same);
  if (copy?.sha256 !== before.sha256) return true;
  await new Promise<void>(done => {
    ensureUntracedFileCheck({
      file: {},
      fileKey: copy.fileKey,
      sha256: copy.sha256,
      mime: mimeOf(bytes),
      load: async () => bytes,
      onDone: done,
      ...(copy.engine ? { engine: copy.engine } : {}),
      ...(copy.traced ? { traced: true } : {}),
    });
    if (!untracedCheckWaiting(copy.checkKey, copy.sha256)) done();
  });
  return true;
}

/** askCopyCheckAgain for every waiting hold on this content. Never throws. */
export function askCopyChecksOf(sha256: string, same: Load): void {
  try {
    for (const mark of adultHeldIndexAllOwners().marksOf?.(`h:${sha256}`) ?? []) {
      if (mark.state === 'pending') askCopyCheckAgain(mark.id, same);
    }
  } catch (error) {
    console.error('[file-owner] a copy’s check could not be asked for again:', error);
  }
}

/**
 * The copy's bytes, read from ComfyUI by its name; when no ComfyUI has it any more, the same bytes
 * from what it was made from. Whatever is read, the check judges it only if its hash is the hold's.
 * Throws when they can't be had now.
 */
async function bytesOf(fileKey: string, sha256: string, same?: Load): Promise<Uint8Array> {
  const file = nameOf(fileKey);
  if (file) {
    const read = await readFromComfy(file, sha256);
    if (read) return read;
  } else if (readComfyInputSha(fileKey) !== sha256) {
    throw new Error('the copy’s name is not known');
  }
  return sameBytes(sha256, same, fileKey);
}

/** Bytes with this content that are at hand, or in what the copy was made from. */
async function sameBytes(sha256: string, same?: Load, fileKey?: string): Promise<Uint8Array> {
  const given = await same?.().catch(() => null);
  if (given && sha256Hex(given) === sha256) return given;
  for (const { owner, entries, addresses } of fileKey ? madeFrom(fileKey) : []) {
    for (const entryId of entries) {
      const kept = keptWith(owner, entryId, sha256);
      if (kept) return kept;
    }
    for (const address of addresses) {
      const file = comfyRefFromViewUrl(address);
      const read = file ? await readFromComfy(file, sha256).catch(() => null) : null;
      if (read && sha256Hex(read) === sha256) return read;
    }
  }
  throw new Error('the copy is gone');
}

/** From any ComfyUI set up here; null: none has it. Throws when one of them can't say. */
async function readFromComfy(file: ComfyFileRef, sha256: string): Promise<Uint8Array | null> {
  let other: Uint8Array | null = null;
  let unread = false;
  for (const comfyUrl of comfysSetUp()) {
    const read = await readComfyFile(file, comfyUrl);
    if (read === 'unread') unread = true;
    else if (read !== 'gone') {
      if (sha256Hex(read.bytes) === sha256) return read.bytes;
      other = read.bytes;
    }
  }
  // Another picture has the name by now: the check says so, and the hold stays.
  if (other) return other;
  if (unread) throw new Error('the copy can’t be read just now');
  return null;
}

/** The app's own copy of a Gallery entry's picture with this content. */
function keptWith(owner: string, entryId: string, sha256: string): Uint8Array | null {
  const where = { userId: owner || null, entryId };
  for (const index of keptGalleryFileIndexes(where).originals) {
    const bytes = readGalleryOriginalFile({ ...where, index })?.buffer;
    if (bytes && sha256Hex(bytes) === sha256) return bytes;
  }
  return null;
}

const isOfFile = (address: string, fileKey: string) =>
  adultRefKeys({ url: address }).includes(fileKey);

/**
 * What the file is called. A hold has only its key: the address is with a job that loaded it, or
 * with what was made from it.
 */
function nameOf(fileKey: string): ComfyFileRef | null {
  const jobs = getStudioDb()
    .prepare('SELECT json FROM kv WHERE key LIKE ? ORDER BY updated_at DESC')
    .iterate(`${ADULT_JOB_SOURCES_KEY}:%`) as Iterable<{ json: string }>;
  for (const { json } of jobs) {
    for (const source of decodeJson<{ s?: { url?: string }[] }>(json).s ?? []) {
      if (source.url && isOfFile(source.url, fileKey)) return comfyRefFromViewUrl(source.url);
    }
  }
  for (const { links } of storedLinks()) {
    for (const link of Object.values(links)) {
      if (!link.src?.includes(fileKey)) continue;
      const address = link.from?.find(each => each.a && isOfFile(each.a, fileKey))?.a;
      if (address) return comfyRefFromViewUrl(address);
    }
  }
  return null;
}

/** The Gallery entries and addresses the file was made from, by whose list says so. */
function madeFrom(fileKey: string): { owner: string; entries: string[]; addresses: string[] }[] {
  return storedLinks().flatMap(({ owner, links }) => {
    const link = links[`file:${fileKey}`];
    if (!link) return [];
    const addresses = (link.from ?? []).flatMap(({ a }) => a ?? []);
    const kept = addresses.map(keptMediaOf).flatMap(of => (of && !of.identity ? of.entryId : []));
    const named = (link.src ?? []).flatMap(key => (key.startsWith('e:') ? key.slice(2) : []));
    return [{ owner, entries: [...new Set([...named, ...kept])], addresses }];
  });
}

type StoredLinks = Record<string, { src?: string[]; from?: { a?: string }[] }>;

function storedLinks(): { owner: string; links: StoredLinks }[] {
  const rows = getStudioDb()
    .prepare('SELECT scope, json FROM kv WHERE key = ?')
    .all(ADULT_LINKS_KEY) as { scope: string; json: string }[];
  return rows.map(({ scope, json }) => ({
    owner: scope.startsWith('user:') ? scope.slice('user:'.length) : '',
    links: decodeJson<{ links?: StoredLinks }>(json).links ?? {},
  }));
}
