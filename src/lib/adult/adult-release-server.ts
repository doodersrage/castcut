/**
 * Server: the only step that lifts an adult hold a page asked to lift (P3, 2026-12-20). A Gallery
 * push that says `passed` (or carries no mark) only asks (adult-check.ts
 * nextAdultHeldRegisterWithAsks); an exit that meets an old page pass the server never confirmed
 * asks too (adult-held-server.ts adultHeldIndexFor). Each ask runs here, one at a time, in the
 * background:
 *
 * 1. The bytes that can leave: the entry's kept copies and its ComfyUI files, read by the server
 *    itself (its own configured ComfyUI — never an address the page named), each hashed.
 * 2. The strength needed: gate (the vision age gate) unless the record says picture (`n: 'p'`,
 *    set only by the server).
 * 3. Every readable source has a clear verdict of that strength (server-verdict-server.ts): the
 *    hold and what follows it come off, and the entry is marked confirmed. Any source withheld:
 *    the hold is raised to withheld. Otherwise the server asks its own check (the picture check,
 *    then the gate with its own questions — a clip on frames it picked from its own read) and
 *    writes what it found. A check that can't run leaves the hold with its reason.
 *
 * Nothing the page sent (its marks, its frames, its bare-skin or anatomy answers, its bytes) can
 * lift a hold here; a source that can't be read keeps it when none can be read.
 */

import 'server-only';

import {
  adultEntryHoldId,
  adultEntryMayLeave,
  adultFileKey,
  adultMediaKeys,
  entryIdOfHold,
  nextAdultHeldRegisterWithAsks,
  type AdultReleaseAsk,
} from '@/lib/gallery/adult-check';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import {
  ADULT_UNCONFIRMED_RECORD,
  adultHeldIndexForUser,
  adultPictureCheckHeld,
  adultUnconfirmedRootsOf,
  awaitOwnCheck,
  liftAdultHolds,
  onAdultReleaseAsked,
  raiseAdultHold,
  readAdultHeldRegister,
  sealAdultHold,
} from '@/lib/sqlite/adult-held';
import { readGalleryEntries, readGalleryEntryById } from '@/lib/sqlite/gallery';
import {
  keptGalleryFileIndexes,
  readGalleryOriginalFile,
  readGalleryThumbFile,
} from '@/lib/gallery/media-store';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import type { ComfyFileRef } from '@/lib/sqlite/comfy-file-owners';
import { inStudioWrite } from '@/lib/sqlite/studio-db';
import { nudityReadReason } from './nudity-classifier';
import { readPictureBytesNow } from './untraced-file-check-server';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import {
  fileJobIds,
  gateFileKey,
  gateKeptKey,
  gateVerdictCovers,
  judgeGateResult,
  markEntryConfirmed,
  GATE_BARE_PENDING_WHY,
  readGateVerdict,
  readPictureVerdict,
  serverGateAsk,
  stillQuestionsFor,
  writeGateVerdict,
  writePictureClear,
  type GateAsked,
} from './server-verdict-server';

const FETCH_TIMEOUT_MS = 60_000;
const MAX_BYTES = 400 * 1024 * 1024;
/** Asks waiting; more are dropped (asked again on the next push or exit). */
const QUEUE_MAX = 2000;

type Item = { tries?: number } & (
  | { kind: 'record'; owner: string; ask: AdultReleaseAsk }
  /** An old page pass (adultUnconfirmedPassRegisterFor): no record, its row only. */
  | { kind: 'unconfirmed'; owner: string; entryId: string }
);

/** A hold that changed while it was checked is asked about again at once, this often. */
const CHANGED_TRIES = 3;

const queue: Item[] = [];
const waiting = new Set<string>();
let draining: Promise<void> | null = null;

const itemKey = (item: Item) =>
  `${item.kind}\u0000${item.owner}\u0000${item.kind === 'record' ? item.ask.id : item.entryId}`;

function enqueue(item: Item): void {
  const key = itemKey(item);
  if (waiting.has(key) || queue.length >= QUEUE_MAX) return;
  waiting.add(key);
  queue.push(item);
  draining ??= drain().finally(() => {
    draining = null;
  });
}

/** The page asked for these held records to be lifted (a Gallery push). */
export function queueAdultReleases(owner: string, asks: readonly AdultReleaseAsk[]): void {
  for (const ask of asks) enqueue({ kind: 'record', owner, ask });
}

/**
 * A way out asks again at most this often for one hold (a check that couldn't run — no vision
 * model, the LLM off — isn't asked on every download).
 */
const EXIT_RETRY_MS = 10 * 60_000;
const lastExitAsk = new Map<string, number>();

function enqueueFromExit(item: Item): void {
  const key = itemKey(item);
  const now = Date.now();
  if (now - (lastExitAsk.get(key) ?? -Infinity) < EXIT_RETRY_MS) return;
  if (lastExitAsk.size >= QUEUE_MAX) lastExitAsk.clear();
  lastExitAsk.set(key, now);
  enqueue(item);
}

/** An exit met a computed "waiting for the server's adult check" record: check its passes. */
export function queueUnconfirmedRelease(recordId: string): void {
  if (!recordId.startsWith(ADULT_UNCONFIRMED_RECORD)) return;
  const found = adultUnconfirmedRootsOf(recordId);
  if (!found) return;
  for (const entryId of found.roots) {
    enqueueFromExit({ kind: 'unconfirmed', owner: found.owner, entryId });
  }
}

/**
 * An exit met a held record whose Gallery row the page says may leave (its pass, or no mark): the
 * page's last word is asked again, so a hold whose check couldn't run then (or was lost to a
 * restart) isn't waiting for a push that may never come. Withheld records are never asked.
 * Never throws.
 */
export function queueHeldRecordRelease(owners: readonly string[], recordId: string): void {
  try {
    for (const owner of owners) {
      const record = readAdultHeldRegister(owner || null).entries[recordId];
      if (!record) continue;
      if (record.s === 'withheld') return;
      const row = recordId.startsWith('clip:')
        ? (readGalleryEntries(owner).find(entry => entry.promptId && entry.promptId === record.p) ??
          null)
        : readGalleryEntryById(owner, entryIdOfHold(recordId));
      if (!row?.id || !adultEntryMayLeave(row)) return;
      enqueueFromExit({
        kind: 'record',
        owner,
        ask: {
          id: recordId,
          entryId: row.id,
          files: (row.images ?? []).map(image => ({
            filename: image.filename,
            subfolder: image.subfolder,
            type: image.type,
          })),
        },
      });
      return;
    }
  } catch (error) {
    console.error('[adult-release] a held record was not asked about:', error);
  }
}

// Gallery pushes hand their asks here once this module is loaded (adult-held-server.ts loads it).
onAdultReleaseAsked(queueAdultReleases, queueUnconfirmedRelease, queueHeldRecordRelease);

/** Tests: wait until every queued ask has run. */
export async function adultReleasesIdle(): Promise<void> {
  while (draining) await draining;
}

/** Tests: forget what is queued. */
export function resetAdultReleasesForTests(): void {
  queue.splice(0);
  waiting.clear();
  lastExitAsk.clear();
}

async function drain(): Promise<void> {
  for (let item = queue.shift(); item; item = queue.shift()) {
    let changed = false;
    try {
      changed = (await releaseOne(item)) === 'changed';
    } catch (error) {
      console.error('[adult-release] a release ask failed (the hold stays):', error);
    } finally {
      waiting.delete(itemKey(item));
    }
    const tries = (item.tries ?? 0) + 1;
    if (changed && tries < CHANGED_TRIES) enqueue({ ...item, tries });
  }
}

type Source = {
  /** The key its gate verdict is kept under. */
  gateKey: string;
  /** A ComfyUI file (its picture-check verdict is under its bare key); null for a kept copy. */
  file: ComfyFileRef | null;
  bytes: Uint8Array;
  sha256: string;
};

/** A ComfyUI file read from the server's own ComfyUI (null: not readable now). */
/** A ComfyUI file's bytes, read by the server itself (the background picture check too). */
export function readServerComfyFileBytes(file: ComfyFileRef): Promise<Uint8Array | null> {
  return readComfyFile(file);
}

async function readComfyFile(file: ComfyFileRef): Promise<Uint8Array | null> {
  try {
    const view = new URL(`${getComfyUiBaseUrl()}/view`);
    view.searchParams.set('filename', file.filename ?? '');
    view.searchParams.set('subfolder', file.subfolder ?? '');
    view.searchParams.set('type', file.type || 'output');
    const response = await fetch(view.toString(), {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'manual',
    });
    if (!response.ok) return null;
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > MAX_BYTES) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > 0 && bytes.byteLength <= MAX_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

function mimeOf(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8')) return 'image/jpeg';
  if (head.slice(8, 12) === 'WEBP') return 'image/webp';
  return 'image/png';
}

/** The entry's kept copies (original, else small copy, per index), read from the server's store. */
function keptSources(owner: string, entryId: string): Source[] {
  const where = { userId: owner || null, entryId };
  let indexes: number[] = [];
  try {
    const kept = keptGalleryFileIndexes(where);
    indexes = [...new Set([...kept.originals, ...kept.thumbs])];
  } catch {
    indexes = [];
  }
  const out: Source[] = [];
  for (const index of indexes) {
    const file =
      readGalleryOriginalFile({ ...where, index }) ?? readGalleryThumbFile({ ...where, index });
    if (!file) continue;
    const bytes = new Uint8Array(file.buffer);
    out.push({
      gateKey: gateKeptKey(owner, entryId, index),
      file: null,
      bytes,
      sha256: sha256Hex(bytes),
    });
  }
  return out;
}

/** Is anything this entry was made from still held on the server (apart from itself)? */
function sourcesHeld(owner: string, row: ComfyGalleryEntry | null, selfIds: Set<string>): boolean {
  if (!row) return false;
  const index = adultHeldIndexForUser(owner || null);
  const refs = [
    ...(row.parentGalleryEntryId ? [{ entryId: row.parentGalleryEntryId }] : []),
    ...(row.cutRecipe?.shots ?? []).flatMap(shot => [
      ...(shot?.entryId ? [{ entryId: shot.entryId }] : []),
      ...(shot?.url ? [{ url: shot.url }] : []),
      ...(shot?.pipUrl ? [{ url: shot.pipUrl }] : []),
    ]),
  ];
  return refs.some(ref =>
    (index.marks?.(ref) ?? []).some(mark => !selfIds.has(mark.id) && mark.state !== 'passed')
  );
}

/** Is the entry withheld by a hold other than the one being released? */
function withheldOtherwise(
  owner: string,
  entryId: string,
  row: ComfyGalleryEntry | null,
  selfIds: Set<string>
): boolean {
  const index = adultHeldIndexForUser(owner || null);
  const refs = [
    { entryId },
    ...(row?.promptId ? [{ promptId: row.promptId }] : []),
    ...(row?.images ?? [])
      .filter(image => image?.filename?.trim())
      .map(image => ({
        url: `/api/comfyui/view?${new URLSearchParams({
          filename: image.filename,
          subfolder: image.subfolder ?? '',
          type: image.type?.trim() || 'output',
        })}`,
      })),
  ];
  return refs.some(ref =>
    (index.marks?.(ref) ?? []).some(mark => !selfIds.has(mark.id) && mark.state === 'withheld')
  );
}

type Found = { state: 'clear' | 'withheld' | 'pending'; why: string };

/** The server's own verdict on one source, asking its checks when it has none yet. */
async function judgeSource(
  source: Source,
  need: { picture: boolean; bare: boolean }
): Promise<Found> {
  const gate = readGateVerdict(source.gateKey, source.sha256);
  if (gate?.state === 'withheld') return { state: 'withheld', why: gate.why };
  if (
    gateVerdictCovers(gate, { clip: true, bare: false }) ||
    gateVerdictCovers(gate, { clip: false, bare: need.bare })
  ) {
    return { state: 'clear', why: gate!.why };
  }
  if (source.file) {
    const picture = readPictureVerdict(source.file, source.sha256);
    if (picture === 'withheld') return { state: 'withheld', why: 'the picture check withheld it' };
    if (need.picture && picture === 'clear')
      return { state: 'clear', why: 'the picture check cleared it' };
  }
  // No verdict of the strength needed: the server's own checks, now.
  const read = await readPictureBytesNow(source.bytes);
  if (need.picture && read.flag === 'clean') {
    if (source.file) {
      const key = adultFileKey(source.file);
      try {
        if (key) writePictureClear(key, source.sha256, nudityReadReason(read));
      } catch {
        // read again next time
      }
    }
    return { state: 'clear', why: nudityReadReason(read) };
  }
  const { askAboutClipFrames, frameReplyPasses } = await import('./clip-frame-gate-server');
  // A clip: the frames the server's own read scored highest (never the page's).
  const clip = await askAboutClipFrames(Buffer.from(source.bytes), read.top ?? [], imageDataUrl =>
    serverGateAsk({ imageDataUrl, clothed: false })
  );
  let found: Found;
  let asked: GateAsked[];
  if (clip) {
    asked = ['frames'];
    if (clip.available && frameReplyPasses(clip.reply)) {
      found = { state: 'clear', why: 'the adult check passed its frames' };
    } else {
      const judged = judgeGateResult(clip, { bare: false });
      found =
        judged.state === 'clear'
          ? { state: 'pending', why: 'the adult check did not pass its frames' }
          : judged;
    }
  } else {
    asked = need.bare ? ['age', 'bare'] : ['age'];
    const result = await serverGateAsk({
      imageDataUrl: `data:${mimeOf(source.bytes)};base64,${Buffer.from(source.bytes).toString('base64')}`,
      clothed: need.bare,
    });
    found = judgeGateResult(result, { bare: need.bare });
  }
  try {
    writeGateVerdict(source.gateKey, source.sha256, found.state, asked, found.why);
  } catch {
    // asked again next time
  }
  return found;
}

/**
 * A take stays held: the hashes of its pictures, as just read, go with its hold (sealAdultHold). A
 * kept copy goes under the take's first file. `hashed`: the hold has a picture's hash; without one
 * it takes the first picture's.
 */
function keepPictures(
  owner: string,
  id: string,
  named: readonly ComfyFileRef[],
  sources: readonly Source[],
  hashed: boolean
): void {
  const firstFile = named[0];
  if (!firstFile) return;
  sealAdultHold(
    owner || null,
    id,
    sources.map(({ file, sha256 }) => ({
      file: file ?? firstFile,
      sha256,
      first: !hashed && file === firstFile,
    }))
  );
}

/** What a Gallery row says of its pictures and its check: other than when it was read? */
const rowSays = (row: ComfyGalleryEntry | null) =>
  JSON.stringify(
    row && [
      row.promptId,
      row.images,
      row.adultCheck,
      row.parentGalleryEntryId,
      row.cutRecipe?.shots,
    ]
  );

async function releaseOne(item: Item): Promise<'changed' | void> {
  const owner = item.owner;
  const register = readAdultHeldRegister(owner || null);
  const recordId = item.kind === 'record' ? item.ask.id : null;
  const record = recordId ? register.entries[recordId] : undefined;
  if (recordId && !record) return;
  const entryId = item.kind === 'record' ? item.ask.entryId : item.entryId;
  // The server's own picture check withheld it: only that check decides.
  if (adultPictureCheckHeld(register, entryId)) return;
  const isClip = recordId?.startsWith('clip:') === true;
  let row: ComfyGalleryEntry | null = null;
  try {
    row = readGalleryEntryById(owner, entryId);
  } catch {
    return;
  }
  if (item.kind === 'unconfirmed' && row?.adultCheck?.state !== 'passed') return;
  // Made from something still held: it stays with it. Withheld by another hold: no check can
  // let it go here, so none is asked.
  // The holds being released: the record asked about, or an old pass's computed hold (any
  // record of its own in the register — withheld by a file, say — is not one of them).
  const selfIds = new Set(
    recordId ? [recordId] : [`${ADULT_UNCONFIRMED_RECORD}${owner}\u0000${entryId}`]
  );
  if (!isClip && sourcesHeld(owner, row, selfIds)) return;
  if (withheldOtherwise(owner, entryId, row, selfIds)) return;

  // 1. The bytes that can leave, read by the server.
  const keys = record ? new Set(record.k) : null;
  const named: ComfyFileRef[] = (
    isClip
      ? item.kind === 'record'
        ? item.ask.files
        : []
      : ((row?.images as ComfyFileRef[] | undefined) ??
        (item.kind === 'record' ? item.ask.files : []))
  ).filter(file => {
    const key = adultFileKey(file);
    // A clip's record names its own file: only that file is read for it.
    return !!key && (!isClip || !!keys?.has(key));
  });
  const sources: Source[] = [];
  for (const file of named) {
    const bytes = await readComfyFile(file);
    if (!bytes) continue;
    const sha256 = sha256Hex(bytes);
    // Other bytes under the name now: not the content this hold is about.
    if (isClip && record?.h && record.h !== sha256) continue;
    const gateKey = gateFileKey(file);
    if (gateKey) sources.push({ gateKey, file, bytes, sha256 });
  }
  if (!isClip) sources.push(...keptSources(owner, entryId));
  if (sources.length === 0) return;

  // 2. The strength needed, and the questions the server asks itself.
  const promptIds = [row?.promptId, record?.p, ...named.flatMap(fileJobIds)];
  const need = { picture: record?.n === 'p', ...stillQuestionsFor(promptIds) };

  // 3. Each source's verdict (the server's own).
  const results: Found[] = [];
  for (const source of sources) {
    const found = await judgeSource(source, need);
    results.push(found);
    if (found.state === 'withheld') break;
  }
  if (results.some(found => found.state === 'withheld')) {
    raiseAdultHold(owner || null, recordId ?? entryId, {
      ...(row?.promptId ? { p: row.promptId } : record?.p ? { p: record.p } : {}),
      k: [
        `e:${entryId}`,
        ...(row ? adultMediaKeys(row) : []),
        ...named.flatMap(file => adultFileKey(file) ?? []),
      ],
      h: sources[0]!.sha256,
    });
    if (!isClip) keepPictures(owner, recordId ?? entryId, named, sources, true);
    console.info(`[adult-release] a take was withheld by the server's own check`);
    return;
  }
  const waiting = results.find(found => found.state !== 'clear');
  if (waiting) {
    console.info(`[adult-release] a hold stays: ${waiting.why}`);
    if (recordId && record && !isClip)
      keepPictures(owner, recordId, named, sources, Boolean(record.h));
    if (waiting.why === GATE_BARE_PENDING_WHY) noticeBareReview(owner, entryId);
    return;
  }
  // Only the record the checks were about is let go, with what it was made from. One that changed
  // while they ran is checked again.
  const followers = followersOf(owner, entryId);
  const letGo = inStudioWrite(() => {
    if (rowSays(readGalleryEntryById(owner, entryId)) !== rowSays(row)) return false;
    if (adultPictureCheckHeld(readAdultHeldRegister(owner || null), entryId)) return false;
    if (!isClip && sourcesHeld(owner, row, selfIds)) return false;
    if (withheldOtherwise(owner, entryId, row, selfIds)) return false;
    if (recordId && !liftAdultHolds(owner || null, [recordId], register)) return false;
    if (!isClip) markEntryConfirmed(owner || null, entryId, sources[0]!.sha256);
    awaitOwnCheck(owner || null, followers.filter(heldOnlyForItsSource(owner)).map(holdIdOf));
    return true;
  });
  if (!letGo) {
    console.info('[adult-release] a hold stays: it changed while it was checked');
    // Asked about again only as a way out would (queueHeldRecordRelease): not once it is withheld,
    // nor when its row no longer says it may leave.
    const now = recordId ? readAdultHeldRegister(owner || null).entries[recordId] : undefined;
    const rowNow = readGalleryEntryById(owner, entryId);
    return now?.s !== 'withheld' && rowNow && adultEntryMayLeave(rowNow) ? 'changed' : undefined;
  }
  queueFollowers(owner, followers);
}

const holdIdOf = (row: ComfyGalleryEntry) => adultEntryHoldId(row.id);

/** No check of its own withheld it, and nothing else it was made from is held any more. */
const heldOnlyForItsSource =
  (owner: string) =>
  ({ id }: ComfyGalleryEntry): boolean => {
    const row = readGalleryEntryById(owner, id);
    if (!row) return false;
    const own = row.adultCheck;
    if (own?.state === 'withheld' && !own.inherited) return false;
    return !sourcesHeld(owner, row, new Set([holdIdOf(row)]));
  };

/**
 * What was made from an entry the server just let go (its clips, films cutting it): the page's
 * last word on them is asked again now, so a hold they kept only because of it doesn't wait for a
 * push that may never come (the page pushes only when its Gallery changes). Each is then checked
 * by the server itself, as any ask. Never throws.
 */
function queueFollowers(owner: string, followers: readonly ComfyGalleryEntry[]): void {
  try {
    if (followers.length === 0) return;
    const { asks } = nextAdultHeldRegisterWithAsks(
      readAdultHeldRegister(owner || null),
      followers,
      Date.now()
    );
    queueAdultReleases(owner, asks);
  } catch (error) {
    console.error('[adult-release] what was made from a released take was not asked about:', error);
  }
}

/** This owner's rows made from an entry: from it, or a film with a shot of it. Never throws. */
function followersOf(owner: string, entryId: string): ComfyGalleryEntry[] {
  try {
    const rows = readGalleryEntries(owner);
    const lifted = rows.find(row => row.id === entryId);
    const liftedUrls = new Set(
      (lifted?.images ?? [])
        .filter(image => image?.filename?.trim())
        .map(image =>
          adultFileKey({
            filename: image.filename,
            subfolder: image.subfolder ?? '',
            type: image.type?.trim() || 'output',
          })
        )
        .filter(Boolean)
    );
    const madeFrom = (row: ComfyGalleryEntry) =>
      row.parentGalleryEntryId?.trim() === entryId ||
      (row.cutRecipe?.shots ?? []).some(
        shot =>
          shot?.entryId === entryId ||
          [shot?.url, shot?.pipUrl].some(url => {
            const file = url ? comfyRefFromViewUrl(url) : null;
            const key = file ? adultFileKey(file) : null;
            return Boolean(key && liftedUrls.has(key));
          })
      );
    return rows.filter(row => row.id !== entryId && madeFrom(row));
  } catch (error) {
    console.error('[adult-release] what was made from a released take was not found:', error);
    return [];
  }
}

/**
 * The administrator's review list for a take kept held on a bare-skin "yes" (the server can't tell
 * its mood allows it), so it never waits unseen: one notice per take, owned by no one (with sign-in
 * only administrators read those: server-notices.ts). Ids only: no names, prompts or files.
 */
export const ADULT_BARE_REVIEW_KEY = 'adult-bare-review:';
function noticeBareReview(owner: string, entryId: string): void {
  try {
    addServerNotice({
      key: `${ADULT_BARE_REVIEW_KEY}${owner}:${entryId}`,
      title: 'A take stays held: bare skin, its mood unknown',
      // Promises only what the app does: the Gallery doesn't show this hold or its reason (so no
      // link there), and there is no release for it yet (a deferred design).
      body:
        'The server’s own check saw bare skin on a take whose mood it can’t tell. It stays held ' +
        `and can't leave the app; it can still be used inside it. (take id: ${entryId})`,
      tone: 'danger',
    });
  } catch {
    // addServerNotice logs its own failure.
  }
}
