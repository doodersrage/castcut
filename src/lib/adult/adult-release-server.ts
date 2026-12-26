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
 * lift a hold here. Every picture of the take is read and passes, or the hold stays: one that can't
 * be read just now keeps it, and is asked about again with the next push or way out.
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
import { lastModifiedMs, sha256Hex } from '@/lib/gallery/adult-seal-server';
import { readComfyFileCheck, type ComfyFileRef } from '@/lib/sqlite/comfy-file-owners';
import { inStudioWrite } from '@/lib/sqlite/studio-db';
import { replyShowsNobody } from './adult-appearance-gate';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import { nudityReadReason } from './nudity-classifier';
import { proveHoldReads } from './hold-reads-server';
import { SAW_NOBODY, sawNobodyIn } from './untraced-file-check';
import { noticeSawNobody, readPictureBytesNow } from './untraced-file-check-server';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import {
  bareAnswerStands,
  gateAskedLately,
  gateFileKey,
  gateKeptKey,
  gateVerdictCovers,
  judgeGateResult,
  markEntryConfirmed,
  GATE_BARE_PENDING_WHY,
  readFileJobIds,
  readGateVerdict,
  readPictureVerdict,
  refusedContents,
  sceneMustStayClothed,
  serverGateAsk,
  stillQuestionsFor,
  writeGateVerdict,
  writePictureClear,
  type GateAsked,
} from './server-verdict-server';

const FETCH_TIMEOUT_MS = 60_000;
const MAX_BYTES = 400 * 1024 * 1024;
/** What may move: a small copy of one is a single still of it. */
const MAY_MOVE = /\.(?:mp4|webm|mov|mkv|m4v|avi|gif|webp)$/i;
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
  /** When ComfyUI last wrote the file, as it says. */
  modifiedMs?: number | null;
  /** Its place among the take's pictures. */
  index: number;
  /** A kept original, or its small copy. */
  small?: true;
};

/** A ComfyUI file's bytes, read by the server itself (the background picture check too). */
export async function readServerComfyFileBytes(file: ComfyFileRef): Promise<Uint8Array | null> {
  return (await readComfyFile(file))?.bytes ?? null;
}

async function readComfyFile(
  file: ComfyFileRef
): Promise<{ bytes: Uint8Array; modifiedMs: number | null } | null> {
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
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return null;
    return { bytes, modifiedMs: lastModifiedMs(response.headers.get('last-modified')) };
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

/**
 * The entry's kept copies (original, else small copy, per index), read from the server's store.
 * null: there may be one that can't be read just now.
 */
function keptSources(owner: string, entryId: string): Source[] | null {
  const where = { userId: owner || null, entryId };
  let indexes: number[] = [];
  try {
    const kept = keptGalleryFileIndexes(where);
    indexes = [...new Set([...kept.originals, ...kept.thumbs])];
  } catch {
    return null;
  }
  const out: Source[] = [];
  for (const index of indexes) {
    const original = readGalleryOriginalFile({ ...where, index });
    const file = original ?? readGalleryThumbFile({ ...where, index });
    if (!file) return null;
    const bytes = new Uint8Array(file.buffer);
    out.push({
      gateKey: gateKeptKey(owner, entryId, index),
      file: null,
      bytes,
      sha256: sha256Hex(bytes),
      index,
      ...(original ? {} : { small: true as const }),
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

/** The reason of the file's own check, when that saw nobody in a picture that read as adult. */
function ownCheckSawNobody(file: ComfyFileRef, sha256: string): string | null {
  const key = adultFileKey(file);
  try {
    const reason = key ? readComfyFileCheck(key, sha256)?.reason : null;
    return reason && sawNobodyIn(reason) ? reason : null;
  } catch {
    return null;
  }
}

/**
 * The server's own verdict on one source, asking its checks when it has none yet. `keys`: every
 * name the take's pictures have an answer under (the same bytes are asked about once).
 */
async function judgeSource(
  source: Source,
  need: { picture: boolean; bare: boolean; mustStayClothed: boolean },
  keys: readonly string[]
): Promise<Found> {
  const known = [...new Set([source.gateKey, ...keys])].flatMap(
    key => readGateVerdict(key, source.sha256) ?? []
  );
  const withheld = known.find(gate => gate.state === 'withheld');
  if (withheld) return { state: 'withheld', why: withheld.why };
  if (refusedContents().has(source.sha256))
    return { state: 'withheld', why: 'the same picture was withheld under another name' };
  const bare = need.bare ? known.find(bareAnswerStands) : undefined;
  if (bare && !need.mustStayClothed) return { state: 'pending', why: bare.why };
  if (bare) {
    try {
      writeGateVerdict(source.gateKey, source.sha256, 'withheld', [...bare.asked], bare.why);
    } catch {
      // Read again next time.
    }
    return { state: 'withheld', why: bare.why };
  }
  // It read as adult and nobody was seen in it, under any of its names: that answer stands, it
  // isn't asked again.
  const nobody = known.find(gate => gate.state === 'pending' && sawNobodyIn(gate.why));
  if (nobody) return { state: 'pending', why: nobody.why };
  const covering = known.find(
    gate =>
      gateVerdictCovers(gate, { clip: true, bare: false }) ||
      gateVerdictCovers(gate, { clip: false, bare: need.bare })
  );
  if (covering) return { state: 'clear', why: covering.why };
  if (source.file) {
    const picture = readPictureVerdict(source.file, source.sha256);
    if (picture === 'withheld') return { state: 'withheld', why: 'the picture check withheld it' };
    const own = ownCheckSawNobody(source.file, source.sha256);
    if (own) return { state: 'pending', why: own };
    if (need.picture && picture === 'clear')
      return { state: 'clear', why: 'the picture check cleared it' };
  }
  const lately = known.find(gate => gateAskedLately(gate));
  if (lately && !need.picture) return { state: 'pending', why: lately.why };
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
  if (lately) return { state: 'pending', why: lately.why };
  const { askAboutClipFrames, frameReplyPasses } = await import('./clip-frame-gate-server');
  // A clip: the frames the server's own read scored highest (never the page's).
  const clip = await askAboutClipFrames(Buffer.from(source.bytes), read.top ?? [], imageDataUrl =>
    serverGateAsk({ imageDataUrl, clothed: false })
  );
  let found: Found;
  let asked: GateAsked[];
  // "Nobody shown" on a picture that read as adult: held for another look, as the file's own check
  // holds it (untraced-file-check.ts).
  const sawNobody = (result: AdultGateVisionResult): Found | null =>
    read.flag === 'adult' && result.available && replyShowsNobody(result.reply)
      ? { state: 'pending', why: `${nudityReadReason(read)}; ${SAW_NOBODY}` }
      : null;
  if (clip) {
    asked = ['frames'];
    const seen = sawNobody(clip);
    if (seen) {
      found = seen;
    } else if (clip.available && frameReplyPasses(clip.reply)) {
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
    found = sawNobody(result) ?? judgeGateResult(result, need);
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
 * kept copy goes under the picture it is a copy of (else the take's first file). `hashed`: the
 * hold has a picture's hash; without one it takes the first picture's.
 */
async function keepPictures(
  owner: string,
  id: string,
  pictures: readonly ComfyFileRef[],
  sources: readonly Source[],
  hashed: boolean
): Promise<void> {
  const firstFile = pictures.find(file => adultFileKey(file));
  if (!firstFile) return;
  sealAdultHold(
    owner || null,
    id,
    sources.map(({ file, sha256, index }) => ({
      file: file ?? (adultFileKey(pictures[index] ?? {}) ? pictures[index]! : firstFile),
      sha256,
      first: !hashed && file === firstFile,
    }))
  );
  const comfyUrl = getComfyUiBaseUrl();
  await proveHoldReads(
    owner,
    id,
    sources.flatMap(({ file, sha256, modifiedMs }) =>
      file ? [{ file, sha256, modifiedMs, comfyUrl }] : []
    )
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
  const pictures: ComfyFileRef[] = (
    isClip
      ? item.kind === 'record'
        ? item.ask.files
        : []
      : ((row?.images as ComfyFileRef[] | undefined) ??
        (item.kind === 'record' ? item.ask.files : []))
  ).filter(file => {
    // A clip's record names its own file: only that file is read for it.
    if (!isClip) return true;
    const key = adultFileKey(file);
    return !!key && !!keys?.has(key);
  });
  const named = pictures.filter(file => adultFileKey(file));
  const sources: Source[] = [];
  const kept = isClip ? [] : keptSources(owner, entryId);
  // The pictures that weren't read: with one, the take stays held, whatever the others say.
  let unread = kept ? 0 : 1;
  for (const [index, file] of pictures.entries()) {
    const gateKey = gateFileKey(file);
    const read = gateKey ? await readComfyFile(file) : null;
    if (!read || !gateKey) {
      // The app's copy of that very picture stands for it (a clip's small copy is one still of it).
      const still = !MAY_MOVE.test(file.filename?.trim() ?? '');
      if (!kept?.some(copy => copy.index === index && (still || !copy.small))) unread += 1;
      continue;
    }
    const { bytes, modifiedMs } = read;
    const sha256 = sha256Hex(bytes);
    // Other bytes under the name now: not the content this hold is about.
    if (isClip && record?.h && record.h !== sha256) continue;
    sources.push({ gateKey, file, bytes, sha256, modifiedMs, index });
  }
  sources.push(...(kept ?? []));
  if (sources.length === 0) return;

  // 2. The strength needed, and the questions the server asks itself.
  // (The jobs on record for its files.)
  const own = named.flatMap(file => readFileJobIds(adultFileKey(file)!));
  const jobs = { own, page: [row?.promptId, record?.p] };
  const mustStayClothed = sceneMustStayClothed([...jobs.page, ...jobs.own]);
  const need = {
    picture: record?.n === 'p',
    // A scene that must stay clothed is always asked about skin, whatever else its words say.
    bare: mustStayClothed || stillQuestionsFor(jobs).bare,
    mustStayClothed,
  };
  const answeredAs = [
    ...named.flatMap(file => gateFileKey(file) ?? []),
    ...sources.map(source => source.gateKey),
  ];

  // 3. Each source's verdict (the server's own).
  const results: Found[] = [];
  for (const source of sources) {
    const found = await judgeSource(source, need, answeredAs);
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
    if (!isClip) await keepPictures(owner, recordId ?? entryId, pictures, sources, true);
    console.info(`[adult-release] a take was withheld by the server's own check`);
    if (results.some(found => found.why === GATE_BARE_PENDING_WHY))
      noticeBareReview(owner, entryId, 'withheld');
    return;
  }
  const waiting = results.find(found => found.state !== 'clear');
  if (waiting) {
    console.info(`[adult-release] a hold stays: ${waiting.why}`);
    if (recordId && record && !isClip)
      await keepPictures(owner, recordId, pictures, sources, Boolean(record.h));
    if (results.some(bareAnswerStands)) noticeBareReview(owner, entryId, 'waits');
    // Once per picture: its file, and the app's copy of it, have the same place in the take.
    const said = new Set<number>();
    results.forEach(({ why }, at) => {
      const { index, sha256 } = sources[at]!;
      if (!sawNobodyIn(why) || said.has(index)) return;
      said.add(index);
      noticeSawNobody(sha256, `take id: ${entryId}`);
    });
    return;
  }
  if (unread > 0) {
    console.info('[adult-release] a hold stays: a picture of it could not be read just now');
    if (recordId && record && !isClip)
      await keepPictures(owner, recordId, pictures, sources, Boolean(record.h));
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
function noticeBareReview(owner: string, entryId: string, now: 'waits' | 'withheld'): void {
  try {
    addServerNotice({
      // A take that waited and is withheld later is said again: other words, so another key.
      key: `${ADULT_BARE_REVIEW_KEY}${now === 'withheld' ? 'withheld:' : ''}${owner}:${entryId}`,
      title:
        now === 'withheld'
          ? 'A take is withheld: bare skin in a clothed scene'
          : 'A take stays held: bare skin, its mood unknown',
      // Promises only what the app does: the Gallery doesn't show this hold or its reason (so no
      // link there), and there is no release for it yet (a deferred design).
      body:
        (now === 'withheld'
          ? 'The server’s own check saw bare skin on a take whose scene must stay clothed. ' +
            "It is withheld and can't leave the app."
          : 'The server’s own check saw bare skin on a take whose mood it can’t tell. It stays ' +
            "held and can't leave the app; it can still be used inside it.") +
        ` (take id: ${entryId})`,
      tone: 'danger',
    });
  } catch {
    // addServerNotice logs its own failure.
  }
}
