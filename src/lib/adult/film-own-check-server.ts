/**
 * Server: the way on for a film whose clips left the Gallery (adult-check.ts `clipsGone`). It can't
 * be checked from them, so it stays held until the server's own checks passed both:
 *
 * 1. Every file its clip list names (its shots, what is laid over them, the logo), each by the
 *    server's stored answer under the file's own name, as strong as the file needs
 *    (storedFilePassStands). Each clip has to name a file the server can check.
 * 2. The film's own kept file, by its content now: by its frames when a file in it needs the full
 *    check, else by the picture read.
 *
 * Both are looked up each time (database and file times only), never stored as a mark: a later "no"
 * or a later wait on the film or on any of those files holds it again, and so does another file in
 * its place. No Gallery row changes.
 *
 * The checks start on a way out that meets the hold, one film at a time and at most every 10
 * minutes for each: the files first, then the film. The film is read where it is, not loaded.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import {
  ADULT_COMPUTED_HOLD_REASONS as SAYS,
  adultFileKey,
  adultLegacyFilmKind,
  adultMediaKeys,
  type AdultLegacyFilmRow,
  type AdultShotLike,
} from '@/lib/gallery/adult-check';
import {
  keptGalleryFile,
  keptGalleryFileIndexes,
  keptGalleryFolder,
} from '@/lib/gallery/kept-files';
import { isAuthEnabled } from '@/lib/auth/store';
import { engineOfViewPath } from '@/lib/engine/engine-view-type';
import {
  adultFileKeyNeedsFullCheck,
  adultKeptCopySources,
  markAdultFileFullCheck,
  onFilmOwnCheck,
  raiseAdultHold,
} from '@/lib/sqlite/adult-held';
import {
  comfyFileCheckCleared,
  comfyFileCheckOpen,
  comfyFileOwners,
  readComfyFileCheck,
  type ComfyFileCheck,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import { readGalleryEntryById, readGalleryEntryForCheck } from '@/lib/sqlite/gallery';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import { getStudioDb, studioDbInTransaction, studioDbStamp } from '@/lib/sqlite/studio-db';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import { needOfContent, needWithoutRow } from './kept-file-need-server';
import { keptFileRef, keptMediaOf } from './kept-media-address';
import { isCleanReadReason } from './nudity-classifier';
import type { PictureFile } from './nudity-classifier-server';
import { pictureCheckNotReady } from './picture-check-ready-server';
import {
  ageUnsettled,
  bareAnswerStands,
  contentsThatStay,
  type ClothedScene,
  gateAnswersOnFile,
  gateKeyOf,
  gatePassedFile,
  gateVerdictOf,
  gateWithheldFile,
  readGateVerdict,
  refusedContents,
} from './server-verdict-server';
import { sawNobodyIn } from './untraced-file-check';
import {
  filmFileNeedOf,
  keptCopyFullCheck,
  noticeSawNobody,
  restsOnOrdinary,
  stillNeedOf,
  storedFilePassStands,
  untracedChecksIdle,
} from './untraced-file-check-server';
import { UNTRACED_RETRY_AFTER_MS } from './untraced-waiting';

/** A larger file can't be read, or sent, by the app at all (Node reads no more at once). */
const FILM_MAX_BYTES = 2 * 1024 * 1024 * 1024 - 1;
let filmMaxBytes = FILM_MAX_BYTES;
/** Tests: another limit (null: the real one). */
export function setFilmMaxBytesForTests(bytes: number | null): void {
  filmMaxBytes = bytes ?? FILM_MAX_BYTES;
  standings.clear();
}

/** One file of a film, by the name its check is kept under. */
type FilmFile = {
  key: string;
  file: ComfyFileRef;
  /** A Gallery entry's kept copy of it. */
  kept?: { entryId: string; index: number };
  /** Named by its place in ComfyUI: that file is the one used, its kept copy only once it is gone. */
  inComfy?: true;
  /** Checked as itself, by its content now. */
  asItself?: { path: string; small: boolean };
};

type Standing =
  | { is: 'passed' }
  /** Nothing the server could check ends it. */
  | { is: 'stays' }
  /** `file`: which one it is now. */
  | { is: 'too large'; file: string }
  /** `missing`: the files without a pass. None: the film's own is. `full`: only frames count. */
  | { is: 'open'; missing: FilmFile[]; full: boolean };

/* ---- a file as it is on disk ---- */

/** Which file is at this path now: another in its place, or a write to it, changes it. '' for none. */
function fileNow(path: string): { id: string; size: number } {
  try {
    const stat = fs.statSync(/* turbopackIgnore: true */ path, { bigint: true });
    return {
      id: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'),
      size: Number(stat.size),
    };
  } catch {
    return { id: '', size: 0 };
  }
}

const contents = new Map<string, { id: string; sha256: string }>();
const HASH_CHUNK = 4 * 1024 * 1024;

/** The files being read for it now, and how many were read: an answer told before is told again. */
const reading = new Map<string, Promise<void>>();
let contentsRead = 0;

/**
 * The content hash of the file at this path now. Null: not known yet; it is read in the
 * background, never while someone waits for the answer.
 */
function contentAt(path: string): string | null {
  const { id } = fileNow(path);
  if (!id) return null;
  const known = contents.get(path);
  if (known?.id === id) return known.sha256;
  if (!reading.has(path)) {
    const read = readContentAt(path)
      .catch(error => console.error('[film-check] a kept file could not be read:', error))
      .then(() => {
        reading.delete(path);
        contentsRead += 1;
      });
    reading.set(path, read);
  }
  return null;
}

/** Wait until every file asked for was read. */
async function contentsKnown(): Promise<void> {
  while (reading.size > 0) await Promise.all(reading.values());
}

/** The same, read now if need be. Kept only for the file it was read of. */
async function readContentAt(path: string): Promise<string | null> {
  const { id } = fileNow(path);
  if (!id) return null;
  const known = contents.get(path);
  if (known?.id === id) return known.sha256;
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(/* turbopackIgnore: true */ path, {
    highWaterMark: HASH_CHUNK,
  }))
    hash.update(chunk as Buffer);
  if (fileNow(path).id !== id) return null;
  if (contents.size >= 500) contents.clear();
  const sha256 = hash.digest('hex');
  contents.set(path, { id, sha256 });
  return sha256;
}

/* ---- the files of a film ---- */

/** The files and folders a film's standing was told by, as they were then. */
let lookedAt = new Map<string, string>();
const lookAt = (path: string | null) => path && lookedAt.set(path, fileNow(path).id);

/** The entry's own kept file, checked as itself. Null: none is kept. */
function keptAsItself(owner: string, entryId: string, index: number): FilmFile | null {
  lookAt(keptGalleryFolder({ userId: owner || null, entryId }));
  const kept = keptGalleryFile({ userId: owner || null, entryId, index });
  if (!kept) return null;
  lookAt(kept.path);
  const file = keptFileRef(owner, entryId, index, kept.small ? null : (kept.filename ?? ''));
  return { key: adultFileKey(file)!, file, kept: { entryId, index }, asItself: kept };
}

/** The file this address names. Null: none the server could have a check of its own of. */
function fileAt(owner: string, raw: string | null | undefined, entry?: string): FilmFile | null {
  const url = raw?.trim();
  if (!url || /^data:/i.test(url)) return null;
  const address = new URL(url, 'http://castcut.local');
  const media = keptMediaOf(url);
  if (media) {
    if (media.identity) return null;
    const index = Number(address.searchParams.get('index') ?? 0);
    if (!Number.isInteger(index) || index < 0 || index > 63) return null;
    const row = readGalleryEntryForCheck(owner, media.entryId);
    if (row === 'unreadable') return null;
    if (row?.engineId?.trim() && row.engineId.trim() !== 'comfyui') return null;
    const image = row?.images?.[index];
    const key = image ? adultFileKey(image) : null;
    if (!image || !key) return keptAsItself(owner, media.entryId, index);
    return anothers(owner, image)
      ? null
      : { key, file: image, kept: { entryId: media.entryId, index } };
  }
  // Another engine's file keeps its answers under the engine's name.
  if (engineOfViewPath(address.pathname)) return null;
  const file = comfyRefFromViewUrl(url);
  const key = file ? adultFileKey(file) : null;
  if (!file || !key || anothers(owner, file)) return null;
  // The app's own copy of it, when its entry lists it.
  const row = entry?.trim() ? readGalleryEntryForCheck(owner, entry.trim()) : null;
  const index =
    row && row !== 'unreadable'
      ? (row.images ?? []).findIndex(image => adultFileKey(image) === key)
      : -1;
  return {
    ...{ key, file, inComfy: true },
    ...(index >= 0 ? { kept: { entryId: entry!.trim(), index } } : {}),
  };
}

/** Another account's file: nothing stored about it is told. */
function anothers(owner: string, file: ComfyFileRef): boolean {
  if (!isAuthEnabled()) return false;
  const known = comfyFileOwners(file).filter(({ origin }) => origin !== 'untraced');
  return known.length > 0 && !known.some(row => !row.owner || row.owner === owner);
}

/**
 * What the check last read for a file named by its place in ComfyUI. In memory: read again after a
 * restart.
 */
const readInComfy = new Map<string, string>();

/**
 * The content such a file has now: its entry's kept original when it is named as that, else what
 * was read. Null: not known (yet).
 */
function usedNow(owner: string, { key, kept, inComfy }: FilmFile): string | null {
  if (kept && !inComfy) {
    const at = { userId: owner || null, entryId: kept.entryId };
    lookAt(keptGalleryFolder(at));
    const file = keptGalleryFile({ ...at, index: kept.index });
    if (file && !file.small) {
      lookAt(file.path);
      return contentAt(file.path);
    }
  }
  return readInComfy.get(key) ?? null;
}

/** Did the server's own check pass this file, as strong as it needs, with nothing since? */
function filePassed(owner: string, file: FilmFile): boolean {
  const { key, kept, asItself } = file;
  const at = placeOf(file);
  const need = needOf(owner, { key, kept, asItself });
  if (!asItself || !kept) {
    const now = usedNow(owner, file);
    // One with new content goes by an answer about itself.
    if (ownContentNeed(owner, file) && !(now && contentCleared(key, now))) return false;
    return (
      storedFilePassStands(key, need.bare, now, at) &&
      (!need.full || gatePassedFile(key, need.bare, now))
    );
  }
  const sha256 = contentAt(asItself.path);
  if (!sha256 || contentsThatStay().has(sha256)) return false;
  // Its check may be kept under another of its names (kept-copy-server.ts).
  const sources = adultKeptCopySources(owner, kept.entryId);
  return [key, ...(sources.includes(`h:${sha256}`) ? copyOf(owner, key, kept.entryId) : [])].some(
    name =>
      storedFilePassStands(name, need.bare, sha256, at) &&
      (!need.full || gatePassedFile(name, need.bare, sha256)) &&
      contentCleared(name, sha256)
  );
}

/** Its name, and the entry it is checked as a kept file of. */
const placeOf = ({ file, kept, asItself }: FilmFile) => ({
  name: file.filename,
  ...(asItself && kept ? { of: kept.entryId } : {}),
});

const contentCleared = (name: string, sha256: string): boolean => {
  if (contentsThatStay().has(sha256)) return false;
  if (readComfyFileCheck(name, sha256)?.state === 'clear') return true;
  const gate = readGateVerdict(gateKeyOf(name), sha256);
  // (Not by a pass on age from before: GateVerdict.earlier.)
  return gate?.state === 'clear' && !gate.earlier;
};

/** needOfContent, of the kept file that goes in this one's place. */
const ownContentNeed = (owner: string, { kept, asItself }: Partial<FilmFile>) =>
  kept
    ? needOfContent(owner, kept.entryId, kept.index, asItself?.small ? 'small' : 'original')
    : null;

/** The files the app linked an entry's kept copy to as a copy of. */
const copyOf = (owner: string, key: string, entryId: string): string[] =>
  adultKeptCopySources(owner, entryId).filter(source => source.startsWith('f:') && source !== key);

/**
 * What a file in a film needs, by the rule every way out goes by (fullCheckOf): by its name, by what
 * it is a copy of, and by what any of those and its entry were made from. `told`: the server's own
 * record says that it needs no full check. The one place here that asks; from the database only.
 */
function needOf(
  owner: string,
  { key, kept, asItself }: Pick<FilmFile, 'key' | 'kept' | 'asItself'>
): { full: boolean; bare: boolean; told: boolean } & ClothedScene {
  const names = [key, ...(asItself && kept ? copyOf(owner, key, kept.entryId) : [])];
  const each = names.map(filmFileNeedOf);
  const above = !kept
    ? { full: false, bare: false }
    : asItself && readGalleryEntryForCheck(owner, kept.entryId) === null
      ? needWithoutRow(owner, kept.entryId, kept.index)
      : keptCopyFullCheck(kept.entryId);
  const own = ownContentNeed(owner, { kept, asItself });
  const full = above.full || own?.full === true || each.some(need => need.full);
  // Who says anything of the skin question: one of these names, or what the entry was made from.
  const says = each.flatMap(need => need.skin ?? []);
  if (above.full) says.push(above.bare);
  if (own?.full) says.push(own.bare);
  return {
    full,
    bare: says.length === 0 || says.includes(true),
    mustStayClothed: each.some(need => need.mustStayClothed),
    bareWithholds: each.some(need => need.bareWithholds),
    told: !asItself && !full && each.every(need => need.told),
  };
}

/** Has a check seen this file and said something that another try won't change? */
function answeredNo({ key, asItself }: FilmFile): boolean {
  if (gateWithheldFile(key)) return true;
  if (asItself && contentsThatStay().has(contentAt(asItself.path) ?? '')) return true;
  const rows = getStudioDb()
    .prepare(
      `SELECT file_key AS key, sha256, state, reason, at FROM comfy_file_checks
       WHERE file_key IN (?, ?) AND state <> 'clear'`
    )
    .all(key, gateKeyOf(key)) as Array<ComfyFileCheck & { key: string }>;
  return rows.some(row => stands(row));
}

const verdictOf = (row: ComfyFileCheck & { key: string }) =>
  row.key.startsWith('gate:')
    ? gateVerdictOf(row)
    : { state: row.state, asked: new Set(), why: row.reason ?? '', at: row.at };

/** A "no", or an answer that waits for a person. */
function stands(row: ComfyFileCheck & { key: string }): boolean {
  const answer = verdictOf(row);
  return (
    answer.state === 'withheld' ||
    (answer.state === 'pending' &&
      (sawNobodyIn(answer.why) || bareAnswerStands(answer) || ageUnsettled(answer)))
  );
}

/**
 * The server's answers on this very content, under any name: a pass of the strength needed, with
 * no "no" and no later wait beside it. 'no': one that another try won't change.
 */
function contentPassed(sha256: string, full: boolean): 'yes' | 'no' | 'open' {
  if (refusedContents().has(sha256)) return 'no';
  const rows = getStudioDb()
    .prepare(
      `SELECT file_key AS key, sha256, state, reason, at FROM comfy_file_checks WHERE sha256 = ?`
    )
    .all(sha256) as Array<ComfyFileCheck & { key: string }>;
  if (rows.some(stands)) return 'no';
  const passes = rows.filter(row => {
    const answer = verdictOf(row);
    if (answer.state !== 'clear') return false;
    return (
      answer.asked.has('frames') ||
      (!full && !row.key.startsWith('gate:') && isCleanReadReason(row.reason))
    );
  });
  if (passes.length === 0) return 'open';
  const passed = Math.max(...passes.map(row => row.at));
  return rows.some(row => row.state !== 'clear' && row.at >= passed) ? 'open' : 'yes';
}

/** Has the server's own check an answer on this file by its own name, that it could go by? */
const hasAnswer = ({ key }: FilmFile) =>
  comfyFileCheckCleared(key) || comfyFileCheckCleared(gateKeyOf(key));

/**
 * The film's own kept file, the only one of it, by the name its ways out ask about it (its file in
 * ComfyUI, kept-copy-server.ts keptFileCheck), so one check answers both. Else by its own name.
 */
function filmFile(owner: string, film: AdultLegacyFilmRow): FilmFile | null {
  if ((film.images?.length ?? 0) > 1) return null;
  const { originals } = keptGalleryFileIndexes({ userId: owner || null, entryId: film.id! });
  if (originals.length !== 1 || originals[0] !== 0) return null;
  const own = keptAsItself(owner, film.id!, 0);
  const [named] = filmNames(owner, film);
  return own && named ? { ...own, key: adultFileKey(named)!, file: named } : own;
}

/**
 * The film's file in ComfyUI: one name of this account's, checked by its own bytes before it
 * leaves.
 */
const filmNames = (owner: string, film: AdultLegacyFilmRow): ComfyFileRef[] =>
  ((film.images ?? []) as ComfyFileRef[]).filter(
    image => adultFileKey(image) && !anothers(owner, image)
  );

function standingOf(owner: string, film: AdultLegacyFilmRow): Standing {
  const recipe = film.cutRecipe as
    { shots?: readonly AdultShotLike[]; logo?: { url?: string } } | undefined;
  const shots = recipe?.shots ?? [];
  // (Films cut from shots only.)
  if (shots.length === 0 || adultLegacyFilmKind(film) !== 'assembled') return { is: 'stays' };
  const files = [
    ...shots.map(shot => fileAt(owner, shot?.url, shot?.entryId ?? undefined)),
    ...[...shots.map(shot => shot?.pipUrl), recipe?.logo?.url]
      .filter(url => url?.trim())
      .map(url => fileAt(owner, url)),
  ];
  const own = filmFile(owner, film);
  if (!own?.asItself || files.some(file => !file)) return { is: 'stays' };
  const each = [...new Map(files.map(file => [file!.key, file!])).values()];
  const missing = each.filter(file => !filePassed(owner, file));
  // (The film's own name included.)
  if ([...missing, own].some(answeredNo)) return { is: 'stays' };
  // (Told: none of them needs it.)
  const full = each.some(file => !needOf(owner, file).told);
  const file = fileNow(own.asItself.path);
  if (file.size > filmMaxBytes)
    return {
      is: 'too large',
      file: createHash('sha256').update(`${owner} ${film.id} ${file.id}`).digest('hex'),
    };
  if (missing.length > 0) return { is: 'open', missing, full };
  // The same strength as under its name in ComfyUI.
  if (full && filmNames(owner, film).some(file => !adultFileKeyNeedsFullCheck(adultFileKey(file)!)))
    return { is: 'open', missing, full };
  // Read only once there is an answer it could be (after a restart; the check read it).
  const { path } = own.asItself;
  const sha256 = contents.has(path) || hasAnswer(own) ? contentAt(path) : null;
  const waits = comfyFileCheckOpen(own.key) || !sha256;
  const passed = waits ? 'open' : contentPassed(sha256, full);
  if (passed === 'no') return { is: 'stays' };
  return passed === 'yes' ? { is: 'passed' } : { is: 'open', missing, full };
}

const standings = new Map<
  string,
  {
    stamp: string;
    auth: boolean;
    read: number;
    looked: ReadonlyMap<string, string>;
    standing: Standing;
  }
>();

/** standingOf, told again once anything was written to the database, or one of its files changed or was read. */
function standingNow(owner: string, film: AdultLegacyFilmRow): Standing {
  const id = filmId(owner, film.id!);
  const stamp = studioDbStamp();
  const auth = isAuthEnabled();
  const known = standings.get(id);
  if (
    known?.stamp === stamp &&
    known.auth === auth &&
    known.read === contentsRead &&
    [...known.looked].every(([path, was]) => fileNow(path).id === was)
  )
    return known.standing;
  lookedAt = new Map();
  const read = contentsRead;
  const standing = standingOf(owner, film);
  if (!studioDbInTransaction())
    standings.set(id, { stamp, auth, read, looked: lookedAt, standing });
  return standing;
}

/* ---- what is said, and the check ---- */

const filmId = (owner: string, entryId: string) => `${owner}\u0000${entryId}`;

/** How a film's last check ended, when it left the film held, and when. In memory only. */
const ended = new Map<string, { at: number; as: 'unread' | 'no answer' }>();

/** Why this film stays; null: the server's own checks passed it and every file in it. */
function filmStays(owner: string, film: AdultLegacyFilmRow): string | null {
  try {
    const standing = standingNow(owner, film);
    if (standing.is === 'passed') return null;
    if (standing.is === 'stays') return SAYS.clipsGone;
    if (standing.is === 'too large') {
      noticeTooLarge(film.id!, standing.file);
      return SAYS.filmTooLarge;
    }
    const last = ended.get(filmId(owner, film.id!))?.as;
    if (last === 'unread') return SAYS.clipsGone;
    return last === 'no answer' || pictureCheckNotReady() ? SAYS.filmNoAnswer : SAYS.filmChecking;
  } catch (error) {
    console.error('[film-check] what a film waits for could not be told:', error);
    return SAYS.clipsGone;
  }
}
onFilmOwnCheck(filmStays);

/** The too-large films told about since the server started, each as its file was. */
const toldTooLarge = new Set<string>();

/** Told to the administrator once per film file, as noticeSawNobody does. */
function noticeTooLarge(entryId: string, file: string): void {
  if (studioDbInTransaction() || toldTooLarge.has(file)) return;
  toldTooLarge.add(file);
  addServerNotice({
    key: `adult-film-too-large:${file}`,
    title: 'A film stays held: too large to be checked',
    body:
      'Some of its clips are no longer in the Gallery, and the film is too large for the adult ' +
      `check to read by itself. It can’t leave the app; it can still be watched in it. (film id: ${entryId})`,
    tone: 'danger',
  });
}

/** The films asked about, one after another. */
let checks: Promise<void> = Promise.resolve();
const lastAsk = new Map<string, number>();

/** Is this one of the reasons a check here may end? */
export const filmMayBeChecked = (why: string | undefined): boolean =>
  why === SAYS.clipsGone || why === SAYS.filmChecking || why === SAYS.filmNoAnswer;

/** A way out met a film held for its missing clips (`filmMayBeChecked`): its checks start. */
export function askFilmOwnCheck(userId: string | null | undefined, entryId: string): void {
  const asker = userId?.trim() && userId !== '_global' ? userId.trim() : '';
  const now = Date.now();
  for (const owner of new Set([asker, ''])) {
    const id = filmId(owner, entryId);
    if (now - (lastAsk.get(id) ?? -Infinity) < UNTRACED_RETRY_AFTER_MS) continue;
    let film: AdultLegacyFilmRow | null = null;
    try {
      film = readGalleryEntryById(owner, entryId) as AdultLegacyFilmRow | null;
      if (!film || standingNow(owner, film).is !== 'open') continue;
    } catch {
      continue;
    }
    if (lastAsk.size >= 500) lastAsk.clear();
    lastAsk.set(id, now);
    checks = checks
      .then(() => checkFilm(owner, entryId))
      .catch(error => console.error('[film-check] a film could not be checked:', error))
      // The 10 minutes count from its end: a long one isn't asked about again at once.
      .then(() => void lastAsk.set(id, Date.now()));
  }
}

/** Tests: wait until every film asked about was checked. */
export async function filmOwnChecksIdle(): Promise<void> {
  for (let known: Promise<void> | null = null; known !== checks;) {
    known = checks;
    await known;
    await contentsKnown();
  }
}

/** Tests: as after a restart. */
export function resetFilmOwnChecksForTests(): void {
  for (const memo of [ended, lastAsk, standings, contents, readInComfy, toldTooLarge]) memo.clear();
}

async function checkFilm(owner: string, entryId: string): Promise<void> {
  const id = filmId(owner, entryId);
  const film = () => readGalleryEntryById(owner, entryId) as AdultLegacyFilmRow | null;
  const now = () => {
    const row = film();
    const standing = row ? standingNow(owner, row) : null;
    return standing?.is === 'open' ? { ...standing, row: row! } : null;
  };
  const ends = (as: 'unread' | 'no answer') => void ended.set(id, { at: Date.now(), as });
  // What is known already is told first, once its files were read.
  now();
  await contentsKnown();
  let open = now();
  if (!open) return;
  if (open.missing.length > 0) {
    let unread = false;
    for (const file of open.missing) unread = !(await checkFile(owner, file)) || unread;
    open = now();
    if (!open) return void ended.delete(id);
    if (open.missing.length > 0) return ends(unread ? 'unread' : 'no answer');
  }
  ended.delete(id);
  const own = filmFile(owner, open.row);
  const path = own?.asItself?.path;
  if (!own || !path) return;
  const was = fileNow(path).id;
  const sha256 = await readContentAt(path);
  if (!sha256) return;
  const file: PictureFile = { path, sha256, unchanged: () => fileNow(path).id === was };
  // From here on its file in ComfyUI, if there is one, goes by the full check too.
  if (open.full) for (const name of filmNames(owner, open.row)) markAdultFileFullCheck(name);
  const { judgeFile } = await import('./adult-release-server');
  const found = await judgeFile(own.file, file, {
    picture: !open.full,
    frames: open.full,
    bare: false,
    mustStayClothed: false,
    bareWithholds: false,
  });
  if (found.state === 'withheld') {
    // (With its row's job and files, when they are this account's.)
    const its = filmNames(owner, open.row).length === (open.row.images?.length ?? 0);
    raiseAdultHold(owner || null, entryId, {
      ...(its && open.row.promptId ? { p: open.row.promptId } : {}),
      k: [`e:${entryId}`, ...(its ? adultMediaKeys(open.row) : [])],
      h: sha256,
    });
    console.info('[film-check] a film was withheld by the server’s own check');
  } else if (found.state === 'pending') {
    if (sawNobodyIn(found.why)) noticeSawNobody(sha256, `film id: ${entryId}`);
    ends('no answer');
  }
}

/** One file's own check, started as its next way out would start it. False: it can't be read. */
async function checkFile(owner: string, file: FilmFile): Promise<boolean> {
  const { untracedWaitingAddresses } = await import('./untraced-egress-server');
  const { key, kept, asItself } = file;
  const userId = owner || null;
  const addresses = [
    ...(kept
      ? [
          `/api/gallery/media/${encodeURIComponent(kept.entryId)}?variant=original&index=${kept.index}`,
        ]
      : []),
    ...(asItself
      ? []
      : [
          `/api/comfyui/view?${new URLSearchParams({
            filename: file.file.filename ?? '',
            subfolder: file.file.subfolder ?? '',
            type: file.file.type?.trim() || 'output',
          })}`,
        ]),
  ];
  // Its open answers, compared as rows, whatever the clock says.
  const openAnswers = () =>
    JSON.stringify(
      getStudioDb()
        .prepare(
          `SELECT sha256, state, reason, at FROM comfy_file_checks
           WHERE file_key = ? AND state <> 'clear' ORDER BY sha256`
        )
        .all(key)
    );
  const before = openAnswers();
  const answeredNow = () => comfyFileCheckOpen(key) && openAnswers() !== before;
  for (const address of addresses) {
    await untracedWaitingAddresses([address], { userId });
    await untracedChecksIdle();
    if (filePassed(owner, file) || answeredNo(file) || answeredNow()) return true;
  }
  // No check of its own started: it is asked for here.
  const { judgeFile, readServerComfyFileBytes } = await import('./adult-release-server');
  let bytes: Uint8Array | null = null;
  if (asItself) {
    bytes = await fs.promises.readFile(/* turbopackIgnore: true */ asItself.path).catch(() => null);
  } else {
    const fromComfy = async () => {
      const read = await readServerComfyFileBytes(file.file);
      return typeof read === 'object' ? read : null;
    };
    const fromKept = async () => {
      if (!kept) return null;
      const { readGalleryOriginalFile } = await import('@/lib/gallery/media-store');
      return readGalleryOriginalFile({ userId, ...kept })?.buffer ?? null;
    };
    bytes = file.inComfy
      ? ((await fromComfy()) ?? (await fromKept()))
      : ((await fromKept()) ?? (await fromComfy()));
    if (!bytes) return false;
    if (readInComfy.size >= 500) readInComfy.clear();
    readInComfy.set(key, createHash('sha256').update(bytes).digest('hex'));
    contentsRead += 1;
    // An older content's answer was all that stood in its way.
    if (filePassed(owner, file)) return true;
  }
  if (!bytes) return false;
  const { full, bare, mustStayClothed, bareWithholds } = needOf(owner, file);
  const at = placeOf(file);
  const need = stillNeedOf(key, at);
  // With an answer of the full check on record, that is what counts; a question still open is asked
  // now. (A still whose clean read isn't enough is asked anyway.)
  const picture = !full && (!need.clean || gateAnswersOnFile(key).length === 0);
  const ordinary = restsOnOrdinary(key, at.of && `e:${at.of}`);
  await judgeFile(file.file, bytes, {
    ...{ picture, bare, mustStayClothed, bareWithholds, ordinary, cleanGoes: need.clean },
  });
  return true;
}
