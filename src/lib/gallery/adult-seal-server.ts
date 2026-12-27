/**
 * The server's half of tying adult marks to a picture's content (adult-seal.ts):
 *  - hashing a ComfyUI file and reading its modified time (ComfyUI's /view sends Last-Modified);
 *  - the seal results kept per owner (kv `adult-seals`) for the page to apply to its Gallery;
 *  - the one-time rollout pass over the server's Gallery rows after the upgrade (resumable, in the
 *    background, a server notice and a log line with the counts at the end);
 *  - the file readers' check (/api/comfyui/view, /api/gallery/media/[id]): withheld bytes — by
 *    name or by content, inherited too — go to nobody; held ones only to their owner.
 */

import { createHash } from 'node:crypto';
import { kvScopeForUser, readKv, writeKv } from '@/lib/sqlite/kv';
import {
  decodeJson,
  getStudioDb,
  inStudioWrite,
  studioDbInTransaction,
  studioDbStamp,
} from '@/lib/sqlite/studio-db';
import { isAuthEnabled } from '@/lib/auth/store';
import { comfyFileOnlyAnothers, comfyFileSoleOwner } from '@/lib/sqlite/comfy-file-owners';
import { readGalleryEntries } from '@/lib/sqlite/gallery';
import {
  AdultRegisterUnreadable,
  adultHeldIndexAllOwners,
  adultOwnerScope,
  markMayBeByNameOnly,
  recordAdultHeldPush,
  reportAdultRegisterUnreadable,
} from '@/lib/sqlite/adult-held';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import { refusedContents } from '@/lib/adult/server-verdict-server';
import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  ADULT_REGISTER_UNREADABLE_ID,
  adultFileKey,
  adultServeVerdict,
  normalizeAdultSha256,
  type AdultHeldIndex,
  type AdultHeldMark,
} from './adult-check';
import {
  adultChangedCheck,
  adultSealCase,
  adultSealDue,
  adultSealFile,
  adultSealMarkTime,
  adultSealSummary,
  emptyAdultSealCounts,
  planAdultSeal,
  type AdultSealCounts,
  type AdultSealEntry,
  type AdultSealResult,
} from './adult-seal';

export type AdultSealFileRef = { filename: string; subfolder: string; type: string };

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A Last-Modified header as ms, or null. */
export function lastModifiedMs(header: string | null | undefined): number | null {
  if (!header?.trim()) return null;
  const ms = Date.parse(header);
  return Number.isFinite(ms) ? ms : null;
}

function viewUrl(baseUrl: string, file: AdultSealFileRef): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/view`);
  url.searchParams.set('filename', file.filename);
  url.searchParams.set('subfolder', file.subfolder);
  url.searchParams.set('type', file.type);
  return url.toString();
}

/** The app's own address for a ComfyUI file (what the held register's name keys follow). */
export function appViewUrl(file: AdultSealFileRef): string {
  const params = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder,
    type: file.type,
  });
  return `/api/comfyui/view?${params.toString()}`;
}

/** ComfyUI's file: its modified time only (HEAD). null: not there. Throws when ComfyUI can't say. */
export async function statComfyFile(
  baseUrl: string,
  file: AdultSealFileRef,
  fetchImpl: typeof fetch = fetch
): Promise<number | null> {
  const response = await fetchImpl(viewUrl(baseUrl, file), {
    method: 'HEAD',
    signal: AbortSignal.timeout(10_000),
    redirect: 'manual',
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`ComfyUI view returned HTTP ${response.status}`);
  // There, with no time to read: Infinity (it can't be shown unchanged).
  return lastModifiedMs(response.headers.get('last-modified')) ?? Number.POSITIVE_INFINITY;
}

/** ComfyUI's file: its hash and modified time. null: not there. Throws when ComfyUI can't say. */
export async function hashComfyFile(
  baseUrl: string,
  file: AdultSealFileRef,
  fetchImpl: typeof fetch = fetch
): Promise<{ sha256: string; mtimeMs: number | null } | null> {
  const response = await fetchImpl(viewUrl(baseUrl, file), {
    signal: AbortSignal.timeout(30_000),
    redirect: 'manual',
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`ComfyUI view returned HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    sha256: sha256Hex(bytes),
    mtimeMs: lastModifiedMs(response.headers.get('last-modified')),
  };
}

/* ---- seal results kept per owner, for the page to apply ---- */

export const SEALS_KEY = 'adult-seals';
/** Past this many results the log says so. */
const SEALS_MAX = 50_000;

/** A file that was missing when its mark was sealed: judged when it is read again. */
type AdultSealMissing = { id: string; m: number; s?: string };

export type AdultSealStore = {
  v: 1;
  entries: Record<string, AdultSealResult>;
  /** By file key (adultFileKey): the entry whose file was missing, and its mark's time. */
  missing: Record<string, AdultSealMissing>;
};

function normalizeSealStore(raw: unknown): AdultSealStore {
  const store: AdultSealStore = { v: 1, entries: {}, missing: {} };
  const value = raw as Partial<AdultSealStore> | null;
  for (const [id, seal] of Object.entries(value?.entries ?? {})) {
    if (!seal || (seal.c !== 'sealed' && seal.c !== 'changed' && seal.c !== 'missing')) continue;
    const h = normalizeAdultSha256(seal.h);
    store.entries[id] = { c: seal.c, ...(h ? { h } : {}), t: Number(seal.t) || 0 };
  }
  for (const [key, missing] of Object.entries(value?.missing ?? {})) {
    if (missing && typeof missing.id === 'string' && typeof missing.m === 'number') {
      store.missing[key] = { id: missing.id, m: missing.m };
    }
  }
  return store;
}

/**
 * A stored seal row, decoded strictly (part of the adult check record): no row is none; a row
 * that won't decode, or isn't a seal store, is AdultRegisterUnreadable.
 */
function decodeSealRow(scope: string, json: unknown): AdultSealStore {
  if (typeof json !== 'string') throw new AdultRegisterUnreadable(scope, 'undecodable');
  let raw: unknown;
  try {
    raw = decodeJson<unknown>(json);
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'undecodable', error);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AdultRegisterUnreadable(scope, 'undecodable');
  }
  return normalizeSealStore(raw);
}

/**
 * An owner's seal results. Row missing = none. A query that throws, or a row that won't decode:
 * AdultRegisterUnreadable — never read as empty (a writer would replace the owner's seals).
 */
export function readAdultSeals(owner: string | null | undefined): AdultSealStore {
  const scope = adultOwnerScope(owner);
  let row: { json?: unknown } | undefined;
  try {
    row = getStudioDb()
      .prepare('SELECT json FROM kv WHERE scope = ? AND key = ?')
      .get(scope, SEALS_KEY) as { json?: unknown } | undefined;
  } catch (error) {
    throw new AdultRegisterUnreadable(scope, 'query-failed', error);
  }
  return row === undefined ? { v: 1, entries: {}, missing: {} } : decodeSealRow(scope, row.json);
}

let missingCache: {
  dir: string;
  stamp: string;
  /** The stored rows it was worked out from. */
  rows: Array<{ scope: string; json?: unknown }>;
  byKey: Map<string, { scope: string; m: number; id: string }>;
} | null = null;

function writeAdultSeals(scope: string, store: AdultSealStore): void {
  const count = Object.keys(store.entries).length;
  if (count > SEALS_MAX) {
    console.warn(
      `[adult-held] a list holds ${count} seal results (past ${SEALS_MAX}); none is dropped`
    );
  }
  writeKv(scope, SEALS_KEY, store);
}

/**
 * Record seal results for an owner (the rollout, a page's seal round, a file read). Throws
 * AdultRegisterUnreadable, writing nothing, when the owner's seals can't be read.
 */
export function recordAdultSeals(
  owner: string | null | undefined,
  results: Record<string, AdultSealResult>,
  missing: Record<string, AdultSealMissing> = {}
): void {
  if (!Object.keys(results).length && !Object.keys(missing).length) return;
  const scope = adultOwnerScope(owner);
  inStudioWrite(() => {
    const store = readAdultSeals(owner);
    for (const [id, result] of Object.entries(results)) {
      store.entries[id] = result;
      if (result.c !== 'missing') {
        for (const [key, was] of Object.entries(store.missing))
          if (was.id === id) delete store.missing[key];
      }
    }
    Object.assign(store.missing, missing);
    writeAdultSeals(scope, store);
  });
}

/**
 * Every owner's missing files by key (the view route asks on every read: kept in memory, and
 * compared with the stored rows once anything was written to the database). A
 * query that throws, or a row that won't decode: AdultRegisterUnreadable — never an empty map,
 * never kept (the readers then hold every file for its owner: adultFileVerdict).
 */
function missingFilesIndex(): Map<string, { scope: string; m: number; id: string }> {
  const dir = process.env.PROMPT_DATA_DIR ?? '';
  const known = missingCache?.dir === dir ? missingCache : null;
  let stamp: string;
  const byKey = new Map<string, { scope: string; m: number; id: string }>();
  let rows: Array<{ scope: string; json?: unknown }>;
  try {
    stamp = studioDbStamp();
    if (known?.stamp === stamp) return known.byKey;
    rows = getStudioDb()
      .prepare('SELECT scope, json FROM kv WHERE key = ? ORDER BY scope')
      .all(SEALS_KEY) as Array<{ scope: string; json?: unknown }>;
  } catch (error) {
    throw new AdultRegisterUnreadable('*', 'query-failed', error);
  }
  if (
    known &&
    known.rows.length === rows.length &&
    rows.every((row, at) => {
      const before = known.rows[at]!;
      return before.scope === row.scope && before.json === row.json;
    })
  ) {
    if (!studioDbInTransaction()) known.stamp = stamp;
    return known.byKey;
  }
  for (const row of rows) {
    const store = decodeSealRow(row.scope, row.json);
    for (const [key, missing] of Object.entries(store.missing)) {
      byKey.set(key, { scope: row.scope, m: missing.m, id: missing.id });
    }
  }
  if (!studioDbInTransaction()) missingCache = { dir, stamp, rows, byKey };
  return byKey;
}

/** Test hook. */
export function resetAdultSealCaches(): void {
  missingCache = null;
}

const ownerOfScope = (scope: string) => (scope.startsWith('user:') ? scope.slice(5) : '');

/**
 * A file read whose mark was sealed while it was missing: now it is here, hash it and judge it by
 * the same rule (unchanged since the mark → sealed; modified after → a new picture, gated).
 */
export function resolveMissingSealOnRead(
  file: AdultSealFileRef,
  sha256: string,
  mtimeMs: number | null,
  now = Date.now()
): void {
  const key = adultFileKey(file);
  if (!key) return;
  const missing = missingFilesIndex().get(key);
  if (!missing) return;
  const entry: AdultSealEntry = {
    id: missing.id,
    status: 'completed',
    completedAt: missing.m,
    adultCheck: { state: 'passed', at: missing.m },
    images: [file],
  };
  const sealCase = adultSealCase(entry, mtimeMs);
  if (sealCase !== 'sealed' && sealCase !== 'changed') return;
  const owner = ownerOfScope(missing.scope);
  // Another account's file: the hold stays, by name.
  const h = comfyFileOnlyAnothers(owner, file) ? null : sha256;
  if (sealCase === 'changed') {
    // Held for the owner's gate from now on: the server refuses it to anyone else meanwhile.
    // Held first: a register that can't be read throws here, and the file stays 'missing' (judged
    // again on its next read) instead of sealed with no hold.
    recordAdultHeldPush(owner, [
      { id: missing.id, adultCheck: adultChangedCheck(null, h, now), images: [file] },
    ] as ComfyGalleryEntry[]);
  }
  inStudioWrite(() => {
    const store = readAdultSeals(owner);
    delete store.missing[key];
    store.entries[missing.id] = { c: sealCase, ...(h ? { h } : {}), t: now };
    writeAdultSeals(missing.scope, store);
  });
}

/* ---- the file readers' check ---- */

/** The marks that apply to these bytes, for this user's decision. */
export function adultFileMarks(
  ref: { file?: AdultSealFileRef | null; entryId?: string | null; sha256?: string | null },
  index: AdultHeldIndex = adultHeldIndexAllOwners()
): AdultHeldMark[] {
  if (index.size === 0 || !index.marks) return [];
  return index.marks({
    ...(ref.file ? { url: appViewUrl(ref.file) } : {}),
    ...(ref.entryId ? { entryId: ref.entryId } : {}),
    ...(ref.sha256 ? { sha256: ref.sha256 } : {}),
  });
}

/**
 * Of the marks found for these bytes, those of another account's hold that say only the name of
 * this account's own file: found by the file's name and nothing else, the file on record for this
 * account only (comfyFileSoleOwner), and its content not refused. They don't keep the file from its
 * owner; it leaves once its own full check has passed. Sign-in off, bytes not known, or anything
 * that can't be read: none.
 */
function marksByNameOnly(
  userId: string | null | undefined,
  ref: { file?: AdultSealFileRef | null; entryId?: string | null; sha256?: string | null },
  marks: readonly AdultHeldMark[],
  index: AdultHeldIndex
): Set<AdultHeldMark> {
  const none = new Set<AdultHeldMark>();
  const account = userId?.trim();
  const sha256 = normalizeAdultSha256(ref.sha256);
  const key = ref.file ? adultFileKey(ref.file) : null;
  if (!account || !sha256 || !key || !index.marksOf || !isAuthEnabled()) return none;
  try {
    const mine = adultOwnerScope(account);
    const named = new Set(index.marksOf(key));
    const otherwise = new Set([
      ...index.marksOf(`h:${sha256}`),
      ...(ref.entryId ? index.marksOf(`e:${ref.entryId.trim()}`) : []),
    ]);
    const found = marks.filter(
      mark => named.has(mark) && !otherwise.has(mark) && markMayBeByNameOnly(mark, mine)
    );
    if (found.length === 0 || comfyFileSoleOwner(key) !== account) return none;
    return refusedContents().has(sha256) ? none : new Set(found);
  } catch (error) {
    console.error('[adult-held] whose a held name is could not be read:', error);
    return none;
  }
}

/** A mark no requester's scope matches: whose the bytes are isn't known. */
const UNKNOWN_OWNER = '\u0000unknown';

/**
 * May these bytes go to this user? Withheld (by name or content, inherited too): nobody. Pending or
 * a legacy 'unchecked': its owner only. `extra` marks (a Gallery row's own) are judged with them.
 *
 * The registers or the seals can't be read (the query failed, a seal row won't decode): every file is held, 'pending' — served to its
 * owner (the app goes on working for them), to nobody else. `ref.ownedBy`: whose the bytes are
 * when the reader knows (a kept copy read from the requester's own folder: their user id, null
 * for the shared owner); unset, they are nobody's (refused) — a ComfyUI file read with sign-in
 * off passes `ownedBy: null`, the one local user owning every file.
 *
 * `byName`: another account's hold knows this account's own file by name only (marksByNameOnly);
 * those marks are not among `marked`, and the file leaves on its own full check only.
 */
export function adultFileVerdict(
  userId: string | null | undefined,
  ref: {
    file?: AdultSealFileRef | null;
    entryId?: string | null;
    sha256?: string | null;
    ownedBy?: string | null;
  },
  extra: readonly AdultHeldMark[] = [],
  index?: AdultHeldIndex
): { verdict: 'serve' | 'refuse'; marked: boolean; byName?: true } {
  let marks: AdultHeldMark[] = [];
  let byName = false;
  try {
    // The seals too: a file sealed while missing is judged when it is read again — unknown, it
    // is held like the rest.
    missingFilesIndex();
    const lists = index ?? adultHeldIndexAllOwners();
    const found = adultFileMarks(ref, lists);
    const named = marksByNameOnly(userId, ref, found, lists);
    byName = named.size > 0;
    marks = [...found.filter(mark => !named.has(mark)), ...extra];
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a file reader');
    marks = [
      ...extra,
      {
        id: ADULT_REGISTER_UNREADABLE_ID,
        state: 'pending',
        owner: ref.ownedBy === undefined ? UNKNOWN_OWNER : adultOwnerScope(ref.ownedBy),
      },
    ];
  }
  return {
    verdict: adultServeVerdict(marks, kvScopeForUser(userId?.trim() === '_global' ? '' : userId)),
    marked: marks.length > 0,
    ...(byName ? { byName: true as const } : {}),
  };
}

/**
 * Is any adult record kept (the readers then hash what they send)? Never throws: a register that
 * can't be read counts as kept (true) — the readers then judge every file (adultFileVerdict).
 */
export function adultFileChecksActive(): boolean {
  try {
    return adultHeldIndexAllOwners().size > 0 || missingFilesIndex().size > 0;
  } catch (error) {
    reportAdultRegisterUnreadable(error, 'a file reader');
    return true;
  }
}

/* ---- the rollout pass ---- */

export const ROLLOUT_KEY = 'adult-hash-rollout';

type RolloutState = {
  v: 1;
  done: boolean;
  counts?: AdultSealCounts;
  copiedFolder?: boolean;
  at?: number;
};

export type AdultHashRolloutDeps = {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Trust file modified times even when the folder looks copied (CASTCUT_ADULT_ROLLOUT_TRUST_MTIMES). */
  trustTimes?: boolean;
  now?: () => number;
  log?: (line: string) => void;
};

/**
 * Seal the marks on the server's Gallery rows that have no hash: once per data folder, resumable
 * (each entry's result is kept as it goes; a restart skips those). Only rows that carry their
 * file names — the server keeps held entries as text-free stubs, so those are sealed by the page
 * (the seal round, same rule). Returns null when it already ran, or when ComfyUI can't be reached
 * (tried again on the next start).
 */
export async function runAdultHashRollout(
  deps: AdultHashRolloutDeps
): Promise<{ counts: AdultSealCounts; copiedFolder: boolean } | null> {
  const state = readKv<RolloutState>('global', ROLLOUT_KEY);
  if (state?.done) return null;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const owners = (
    getStudioDb().prepare('SELECT DISTINCT owner FROM gallery_entries').all() as Array<{
      owner: string;
    }>
  ).map(row => row.owner);
  const counts = emptyAdultSealCounts();
  let copiedAny = false;
  for (const owner of owners) {
    const entries = readGalleryEntries(owner);
    const due = entries.filter(adultSealDue);
    const mtimes = new Map<string, number | null>();
    try {
      for (const entry of due) {
        const file = adultSealFile(entry)!;
        const key = adultFileKey(file)!;
        if (!mtimes.has(key)) mtimes.set(key, await statComfyFile(deps.baseUrl, file, fetchImpl));
      }
    } catch (error) {
      deps.log?.(`[adult-hash] ComfyUI not reachable, tried again next start: ${String(error)}`);
      return null;
    }
    const plan = planAdultSeal(entries, file => mtimes.get(adultFileKey(file)!) ?? null, {
      ...(deps.trustTimes ? { trustTimes: true } : {}),
    });
    copiedAny ||= plan.copiedFolder;
    const kept = readAdultSeals(owner);
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    let results: Record<string, AdultSealResult> = {};
    let missing: Record<string, AdultSealMissing> = {};
    const flush = () => {
      // The holds first: a register that can't be read throws here, before the seals are kept,
      // so the next start does these again (a kept seal is skipped).
      const changed = Object.entries(results)
        .filter(([, result]) => result.c === 'changed')
        .map(([id, result]) => {
          const entry = byId.get(id)!;
          return {
            ...entry,
            adultCheck: adultChangedCheck(entry.adultCheck, result.h ?? null, now()),
          };
        });
      if (changed.length) recordAdultHeldPush(owner, changed);
      recordAdultSeals(owner, results, missing);
      results = {};
      missing = {};
    };
    for (const item of plan.items) {
      counts[item.case] += 1;
      if (item.case !== 'sealed' && item.case !== 'changed' && item.case !== 'missing') continue;
      if (kept.entries[item.id]) continue;
      const entry = byId.get(item.id)!;
      const file = adultSealFile(entry)!;
      if (item.case === 'missing') {
        missing[adultFileKey(file)!] = { id: entry.id, m: adultSealMarkTime(entry) };
        results[entry.id] = { c: 'missing', t: now() };
      } else if (comfyFileOnlyAnothers(owner, file)) {
        // Another account's file: judged by its time, and its content isn't kept with this mark.
        results[entry.id] = { c: item.case, t: now() };
      } else {
        let hashed: Awaited<ReturnType<typeof hashComfyFile>> = null;
        try {
          hashed = await hashComfyFile(deps.baseUrl, file, fetchImpl);
        } catch (error) {
          flush();
          deps.log?.(
            `[adult-hash] ComfyUI stopped answering, tried again next start: ${String(error)}`
          );
          return null;
        }
        if (!hashed) {
          missing[adultFileKey(file)!] = { id: entry.id, m: adultSealMarkTime(entry) };
          results[entry.id] = { c: 'missing', t: now() };
        } else {
          results[entry.id] = { c: item.case, h: hashed.sha256, t: now() };
        }
      }
      if (Object.keys(results).length >= 25) flush();
    }
    flush();
  }
  const summary = adultSealSummary(counts, copiedAny);
  writeKv('global', ROLLOUT_KEY, {
    v: 1,
    done: true,
    counts,
    copiedFolder: copiedAny,
    at: now(),
  } satisfies RolloutState);
  deps.log?.(`[adult-hash] ${summary}`);
  addServerNotice({
    key: 'adult-hash-rollout',
    title: 'Adult marks are tied to each picture now',
    body: summary,
    tone: 'success',
  });
  return { counts, copiedFolder: copiedAny };
}

/** The rollout's state (done, and its counts), for a status line. */
export function readAdultHashRolloutState(): RolloutState | null {
  return readKv<RolloutState>('global', ROLLOUT_KEY);
}

/** For the page's seal round: one entry's result, from ComfyUI's file now. */
export async function sealOneForPage(
  baseUrl: string,
  entry: AdultSealEntry,
  fetchImpl: typeof fetch = fetch,
  now = Date.now()
): Promise<{
  result: AdultSealResult;
  missing?: AdultSealMissing;
  modifiedMs?: number | null;
} | null> {
  if (!adultSealDue(entry)) return null;
  const file = adultSealFile(entry)!;
  const hashed = await hashComfyFile(baseUrl, file, fetchImpl);
  if (!hashed) {
    return {
      result: { c: 'missing', t: now },
      missing: { id: entry.id, m: adultSealMarkTime(entry) },
    };
  }
  const sealCase = adultSealCase(entry, hashed.mtimeMs ?? Number.POSITIVE_INFINITY);
  return {
    result: { c: sealCase === 'sealed' ? 'sealed' : 'changed', h: hashed.sha256, t: now },
    modifiedMs: hashed.mtimeMs,
  };
}
