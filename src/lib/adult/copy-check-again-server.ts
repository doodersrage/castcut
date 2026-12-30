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
  galleryRowsListing,
  readAdultHeldRegister,
} from '@/lib/sqlite/adult-held';
import {
  readComfyFileCheck,
  readComfyInputSha,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { readGalleryEntryById } from '@/lib/sqlite/gallery';
import { decodeJson, getStudioDb } from '@/lib/sqlite/studio-db';
import { noModelAnswered } from './adult-check-model-server';
import { mimeOf, noticeHeldUnread, readComfyFile } from './adult-release-server';
import { askAgainAfterMs, askAgainWaits } from './ask-again-wait';
import { CLOUD_UPLOAD_CHECK_SCOPE } from './cloud-upload-check-server';
import { comfysSetUp } from './hold-reads-server';
import { keptMediaOf } from './kept-media-address';
import {
  ensureUntracedFileCheck,
  untracedCheckKey,
  untracedCheckWaiting,
} from './untraced-file-check-server';
import {
  gateAnswersOnContent,
  gateKeyOf,
  gateVerdictCovers,
  ordinaryPass,
  readGateVerdict,
} from './server-verdict-server';
import { NEVER_READ } from './untraced-file-check';
import { SERVER_CHECK_HOLD_WHY } from './untraced-waiting';

/** The hold of a ComfyUI file (untracedHoldId); another engine's has the engine before its key. */
const FILE_HOLD = /^untraced:(?:([^:]+):)?(f:.+)$/;

type Load = () => Promise<Uint8Array | null>;

/** When each was last asked about here, and what came of it (ask-again-wait.ts). */
const waits = askAgainWaits();
/** One after another: no more than one copy's bytes are held at a time. */
let asks: Promise<void> = Promise.resolve();
const asking = new Set<string>();

/** Tests: each may be asked about again. */
export function resetCopyChecksForTests(): void {
  waits.clear();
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
    const { bare, given } = waitIds(recordId, copy);
    const id = same ? given : bare;
    if (asking.has(id) || !waits.due(id)) return;
    asking.add(id);
    asks = asks
      .then(async () => {
        if (!waits.due(id)) return;
        waits.started(id);
        const found = await askNow(recordId, same);
        const noModel = found && onlyModelSilent(copy);
        for (const each of found ? [bare, given] : [id]) waits.ended(each, noModel);
      })
      .catch(error => {
        console.error('[file-owner] a copy’s check could not be asked for again:', error);
      })
      .finally(() => asking.delete(id));
  } catch (error) {
    console.error('[file-owner] a copy’s check could not be asked for again:', error);
  }
}

/** (Once it has passed in full, more can be found: that doesn't wait for a try from before.) */
const waitIds = (recordId: string, { sha256, passed }: { sha256: string; passed: boolean }) => ({
  bare: `name|${recordId}|${sha256}|${passed}`,
  given: `bytes|${recordId}|${sha256}|${passed}`,
});

/**
 * Did the full check pass these very bytes, under this file's name or that of a copy of it? It says
 * only that its own check has something to finish: that check goes by all its rules.
 */
const passedInFull = (sha256: string): boolean =>
  gateAnswersOnContent(sha256).some(
    answer =>
      gateVerdictCovers(answer, { clip: true, bare: false }) ||
      gateVerdictCovers(answer, { clip: false, bare: true }) ||
      ordinaryPass(answer)
  );

/** By what is stored of this very file: is an answer no model gave all it waits for? */
function onlyModelSilent({
  engine,
  fileKey,
  checkKey,
  sha256,
}: NonNullable<ReturnType<typeof dueCopy>>) {
  const known = readComfyFileCheck(checkKey, sha256);
  const gate = engine ? null : readGateVerdict(gateKeyOf(fileKey), sha256);
  const open = [
    ...(known?.state === 'pending' && known.reason !== NEVER_READ ? [known.reason] : []),
    ...(gate?.state === 'pending' ? [gate.why] : []),
  ];
  return open.length > 0 && open.every(noModelAnswered);
}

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
  const passed = !engine && passedInFull(sha256);
  // (A clean read is no try that found nothing: with a full pass, only the hold is left.)
  if (known && !(passed && known.state === 'clear')) {
    const { bare, given } = waitIds(recordId, { sha256, passed });
    const silences = Math.max(1, waits.silences(same ? given : bare));
    const wait = askAgainAfterMs(noModelAnswered(known.reason) ? silences : 0);
    if (Date.now() - known.at < wait) return null;
  }
  return { engine, fileKey, checkKey, sha256, passed, traced: hold.r === SERVER_CHECK_HOLD_WHY };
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
 * The copy's bytes: once they have passed, from the app's own copy of a Gallery entry that lists it;
 * else read from ComfyUI by its name, and when no ComfyUI has it any more, from what it was made
 * from. Whatever is read, the check judges it only if its hash is the hold's. Throws when they can't
 * be had now; when they are nowhere any more, that is said.
 */
async function bytesOf(fileKey: string, sha256: string, same?: Load): Promise<Uint8Array> {
  // Gallery entries are gone by only to finish what has passed. What still has to be asked is asked
  // by who uses it, no more often than that allows (waiting-check-again-server.ts).
  const rows = passedInFull(sha256) ? galleryRowsListing(fileKey) : [];
  for (const { owner, id } of rows) {
    const kept = keptWith(owner, id, sha256);
    if (kept) return kept;
  }
  const file = nameOf(fileKey) ?? nameInRows(fileKey, rows);
  let other: Uint8Array | null = null;
  const missed = { unread: false };
  if (file) {
    const read = await readFromComfy(file, sha256, missed);
    if (read && sha256Hex(read) === sha256) return read;
    other = read;
  }
  // Another picture has the name by now: the check says so, and the hold stays.
  if (other && rows.length === 0) return other;
  if (!file && readComfyInputSha(fileKey) !== sha256) {
    throw new Error('the copy’s name is not known');
  }
  try {
    return await sameBytes(sha256, same, fileKey, missed);
  } catch (error) {
    if (file && !missed.unread)
      for (const { owner, id } of rows) noticeHeldUnread(owner, id, false);
    throw error;
  }
}

/** Bytes with this content that are at hand, or in what the copy was made from. */
async function sameBytes(
  sha256: string,
  same?: Load,
  fileKey?: string,
  missed?: { unread: boolean }
): Promise<Uint8Array> {
  const given = await same?.().catch(() => null);
  if (given && sha256Hex(given) === sha256) return given;
  for (const { owner, entries, addresses } of fileKey ? madeFrom(fileKey) : []) {
    for (const entryId of entries) {
      const kept = keptWith(owner, entryId, sha256);
      if (kept) return kept;
    }
    for (const address of addresses) {
      const file = comfyRefFromViewUrl(address);
      const read = file ? await readFromComfy(file, sha256, missed).catch(() => null) : null;
      if (read && sha256Hex(read) === sha256) return read;
    }
  }
  throw new Error('the copy is gone');
}

/**
 * From any ComfyUI set up here; null: none has it. Throws when one of them can't say, and `missed`
 * then says so (also when another has other bytes under the name).
 */
async function readFromComfy(
  file: ComfyFileRef,
  sha256: string,
  missed?: { unread: boolean }
): Promise<Uint8Array | null> {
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
  if (unread && missed) missed.unread = true;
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

/** Its name in a Gallery entry that lists it. Only the name: the entry's address isn't gone by. */
function nameInRows(
  fileKey: string,
  rows: readonly { owner: string; id: string }[]
): ComfyFileRef | null {
  for (const { owner, id } of rows) {
    for (const { filename, subfolder, type } of readGalleryEntryById(owner, id)?.images ?? []) {
      const params = { filename, subfolder: subfolder ?? '', type: type || 'output' };
      const address = `/api/comfyui/view?${new URLSearchParams(params)}`;
      if (filename && isOfFile(address, fileKey)) return comfyRefFromViewUrl(address);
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
