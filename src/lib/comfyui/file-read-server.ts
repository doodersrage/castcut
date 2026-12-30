import 'server-only';

/**
 * The one check every server path runs before it reads a ComfyUI file by its name for someone
 * (shot-fetch.ts, picture-ref-server.ts, engine/output-fetch.ts, the Gallery ZIP, the Pictures
 * backup): the same answer /api/comfyui/view gives that someone.
 *
 *  1. The owner rule (file-access-server.ts): a file someone else owns, or one no one could be
 *     traced to (the administrator's), is refused before it is fetched.
 *  2. The adult verdict on what was read (adult-seal-server.ts adultFileVerdict): by the file's
 *     name and by its content under any name, inherited marks too. An untraced file starts its
 *     picture check, as on /api/comfyui/view.
 *
 * A refusal is ComfyFileRefused: "Not found." and nothing else, so no answer says the file exists.
 * A server run may tell its own user that the adult check refused the picture (picture-io-server.ts).
 *
 * Who reads (a ComfyReader): the request's requester, or for a server job (a resumed render, a
 * scene run, a clip job) the owner it recorded. No one to read for, with sign-in on: refused.
 */

import { nudityClassifierEnabled } from '@/lib/adult/nudity-classifier';
import { apiError } from '@/lib/api/response';
import { isAuthEnabled } from '@/lib/auth/store';
import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '@/lib/server/url-safety';
import {
  adultFileChecksActive,
  adultFileVerdict,
  resolveMissingSealOnRead,
  sha256Hex,
} from '@/lib/gallery/adult-seal-server';
import {
  ensureUntracedFileCheck,
  keepableBytes,
  UntracedHoldFailed,
} from '@/lib/adult/untraced-file-check-server';
import { isSoundFile } from '@/lib/adult/film-sounds';
import { fromRefusedContent } from '@/lib/adult/known-content-server';
import { refusedContents, unsettledContents } from '@/lib/adult/server-verdict-server';
import { comfyFileAddress } from '@/lib/audio/sound-source-server';
import {
  COMFY_OWNER_ADMIN,
  COMFY_OWNER_SHARED,
  comfyFileOwners,
  type ComfyFileRef,
} from '@/lib/sqlite/comfy-file-owners';
import {
  comfyFileReadableBy,
  comfyReaderForOwner,
  comfyReaderOf,
  installAdministratorId,
  resolveComfyFileAccessFor,
  type ComfyReader,
} from './file-access-server';

// The reader and the owner-rule check live in file-access-server.ts (not server-only, so the
// ComfyUI client's graph check can use them); re-exported here for every file reader.
export { comfyFileReadableBy, comfyReaderForOwner, comfyReaderOf, type ComfyReader };
import { serverJobComfyOwner } from './file-owner-server';
import { resolveComfyOutputMediaKind } from './outputs';
import { getComfyUiBaseUrl } from './client';
import { isConfiguredComfyUiAddress } from '@/lib/server/engine-addresses';
import { stripEmptyComfyUiRuntime } from './config';
import {
  ComfyDidNotAnswer,
  comfyLastUnanswered,
  comfySilent,
  isNoAnswer,
  SourceMayGo,
  sourceKey,
  sourceReads,
} from './source-reads-server';

/**
 * Why a read was refused. 'waiting': a file no one could be traced to, read to leave the app (an
 * export, a package, an upload to another engine) before its picture check let it go.
 */
export type ComfyFileRefusal = 'owner' | 'adult' | 'waiting';

/** A refused read: answered as a plain 404, with no other text. */
export class ComfyFileRefused extends Error {
  readonly status = 404;
  /**
   * For the caller's own counts and words. Never sent for another account's file, and never as the
   * answer of a file route.
   */
  readonly reason: ComfyFileRefusal;
  /** 'waiting' because what it was made from couldn't be read just now. */
  readonly sourceUnread: boolean;
  /** 'waiting', and what it was made from waits for its check too. */
  readonly sourceWaits: boolean;
  constructor(reason: ComfyFileRefusal, sourceUnread = false, sourceWaits = false) {
    super('Not found.');
    this.name = 'ComfyFileRefused';
    this.reason = reason;
    this.sourceUnread = sourceUnread;
    this.sourceWaits = sourceWaits;
  }
}

export function isComfyFileRefused(error: unknown): error is ComfyFileRefused {
  return error instanceof ComfyFileRefused;
}

/**
 * The reader for a call that names its user only (the shot readers' `userId`): an explicit reader
 * wins; with sign-in off, the local user; a user id, that user; inside a server job, its recorded
 * owner. Nothing else: null (refused).
 */
export function comfyReaderFor(input: {
  reader?: ComfyReader;
  userId?: string | null;
}): ComfyReader {
  if (input.reader !== undefined) return input.reader;
  if (!isAuthEnabled()) return { kind: 'local' };
  const userId = input.userId?.trim();
  if (userId && userId !== '_global') return { kind: 'user', id: userId };
  const jobOwner = serverJobComfyOwner();
  if (jobOwner !== undefined) return comfyReaderForOwner(jobOwner);
  return null;
}

/** Pictures and clips: what the picture check can read (not audio, not a mesh). */
export function pictureCheckApplies(filename: string, contentType?: string | null): boolean {
  if (contentType?.startsWith('audio/') || contentType?.startsWith('model/')) return false;
  const kind = resolveComfyOutputMediaKind({
    filename,
    ...(contentType ? { format: contentType } : {}),
  });
  return kind === 'image' || kind === 'video';
}

type NamedComfyFile = { filename: string; subfolder: string; type: string };

export type ComfyFileLoaded = {
  bytes: Uint8Array;
  contentType?: string | null;
  /** ComfyUI's Last-Modified, as ms (a mark sealed while the file was missing is judged by it). */
  modifiedMs?: number | null;
};

/**
 * Read one ComfyUI file for `reader`: the owner rule first (nothing is fetched for a refusal),
 * then `load`, then the adult verdict on the bytes. Null: `load` found nothing. Throws
 * ComfyFileRefused on a refusal; `load`'s own errors pass through. Inside a backup or a ZIP
 * (source-reads-server.ts) a source read before isn't read again: judged by its hash, and one that
 * may go is SourceMayGo.
 */
export async function readComfyFileFor<T extends ComfyFileLoaded>(
  reader: ComfyReader,
  file: ComfyFileRef,
  options: {
    comfyUrl: string;
    fetchImpl?: typeof fetch;
    /**
     * Read to leave the app (an export, a package, a backup, an upload to another engine): a
     * file no one could be traced to goes only once its picture check let it go ('waiting').
     */
    leaving?: boolean;
    /**
     * With `leaving`: what it was made from was asked about already (kept-copy-server.ts), and what
     * its own check must cover because of it. Unset: asked about here. Given only when the file is
     * read as another one's source, not to be sent.
     */
    madeFrom?: { full: boolean; bare: boolean };
  },
  load: () => Promise<T | null>
): Promise<T | null> {
  const ref: NamedComfyFile = {
    filename: file.filename ?? '',
    subfolder: file.subfolder ?? '',
    type: file.type || 'output',
  };
  const access = await resolveComfyFileAccessFor(reader, ref, {
    comfyUrl: options.comfyUrl,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  if (!access.allowed) throw new ComfyFileRefused('owner');
  const madeFrom =
    options.leaving === true && !options.madeFrom
      ? await madeFromLeavingFor(reader, ref, options.comfyUrl)
      : null;
  if (madeFrom?.verdict === 'adult') throw new ComfyFileRefused('adult');
  const own = madeFrom ?? options.madeFrom;
  const sourceWaits = madeFrom?.verdict === 'waiting' && !madeFrom.unread;
  const judge = (read: ComfyFileContent) =>
    comfyFileContentVerdict(reader, ref, read, {
      // An app-queued job's output is checked like one, on its way out only (P3 ruling 5).
      untraced:
        access.untraced ||
        (options.leaving === true &&
          (access.leaveCheck?.(read.sha256) === true || own?.full === true)),
      ...(own?.full ? { needsGate: true, bare: own.bare } : {}),
      traced: !access.untraced,
      load,
      leaving: options.leaving === true,
    });
  const reads = options.leaving === true ? sourceReads() : null;
  const asSource = reads && options.madeFrom ? sourceKey(reader, options.comfyUrl, ref) : null;
  if (reads && asSource) {
    const known = reads.known.get(asSource);
    if (known === 'no answer') throw new ComfyDidNotAnswer();
    if (known) {
      const verdict = judge(known);
      if (verdict !== 'serve') throw new ComfyFileRefused(verdict);
      throw new SourceMayGo(known.sha256);
    }
    if (comfySilent(options.comfyUrl)) throw new ComfyDidNotAnswer();
  }
  // It waits for a source that is out of reach: where that is so, it isn't asked for either.
  const waitsForSource = madeFrom?.verdict === 'waiting' && madeFrom.unread;
  if (waitsForSource && comfySilent(options.comfyUrl)) throw new ComfyFileRefused('waiting', true);
  let loaded: T | null = null;
  try {
    loaded = await load();
  } catch (error) {
    if (reads && asSource && isNoAnswer(error)) reads.known.set(asSource, 'no answer');
    if (!waitsForSource || !comfyLastUnanswered(options.comfyUrl)) throw error;
  }
  if (!loaded) {
    // Out of reach as well: it still waits, and isn't said to be missing.
    if (waitsForSource && comfyLastUnanswered(options.comfyUrl)) {
      throw new ComfyFileRefused('waiting', true);
    }
    return null;
  }
  const { bytes, contentType = null, modifiedMs = null } = loaded;
  const sha256 = sha256Hex(bytes);
  if (reads && asSource) reads.known.set(asSource, { sha256, contentType, modifiedMs });
  let verdict = judge({ bytes, sha256, contentType, modifiedMs });
  // A film's own file: what is in the film counts (asked by what was read, so not before).
  if (verdict === 'serve' && options.leaving === true && !options.madeFrom) {
    const film = await filmsLeavingFor(reader, ref, sha256, options.comfyUrl);
    if (film !== 'go') verdict = film;
  }
  if (verdict !== 'serve') throw new ComfyFileRefused(verdict, false, sourceWaits);
  // Its own check is started above all the same, so that it doesn't wait twice.
  if (madeFrom?.verdict === 'waiting') {
    throw new ComfyFileRefused('waiting', madeFrom.unread, sourceWaits);
  }
  return loaded;
}

/**
 * May what this file was made from leave (kept-copy-server.ts madeFromLeaving)? Asked as the reader
 * and as each account the file is recorded for: the link is in the list of whoever made it. Can't
 * be told: 'adult'.
 */
async function madeFromLeavingFor(reader: ComfyReader, file: NamedComfyFile, comfyUrl: string) {
  const none = { verdict: 'go' as const, full: false, bare: false, unread: false };
  try {
    const owners = accountsOf(reader, file);
    // At run time only: it reads ComfyUI files through this module.
    const { madeFromLeaving, stricterMadeFrom } = await import('@/lib/adult/kept-copy-server');
    let said: Awaited<ReturnType<typeof madeFromLeaving>> = none;
    for (const owner of owners) {
      said = stricterMadeFrom(said, await madeFromLeaving(owner || null, file, comfyUrl));
    }
    return said;
  } catch (error) {
    console.error('[file-owner] what a file was made from could not be asked about:', error);
    return { ...none, verdict: 'adult' as const };
  }
}

/** The reader's account, and each the file is recorded for. */
const accountsOf = (reader: ComfyReader, file: NamedComfyFile) =>
  new Set([
    reader?.kind === 'user' ? reader.id : '',
    ...comfyFileOwners(file)
      .map(row => row.owner)
      .filter(owner => owner !== COMFY_OWNER_ADMIN && owner !== COMFY_OWNER_SHARED),
  ]);

/** May what is in the films this file is leave, asked as madeFromLeavingFor? Can't be told: 'adult'. */
async function filmsLeavingFor(
  reader: ComfyReader,
  file: NamedComfyFile,
  sha256: string,
  comfyUrl: string
): Promise<'go' | 'waiting' | 'adult'> {
  try {
    const { filmsOfFileLeaving } = await import('@/lib/adult/kept-copy-server');
    let waits = false;
    for (const owner of accountsOf(reader, file)) {
      const said = await filmsOfFileLeaving(owner || null, file, sha256, comfyUrl);
      if (said === 'adult') return said;
      waits ||= said === 'waiting';
    }
    return waits ? 'waiting' : 'go';
  } catch (error) {
    console.error('[file-owner] what is in a film could not be asked about:', error);
    return 'adult';
  }
}

/** A copy with the same content may be what waits: its own check is asked for again. */
function askCopyChecks(sha256: string, same: () => Promise<Uint8Array | null>): void {
  void import('@/lib/adult/copy-check-again-server')
    .then(copies => copies.askCopyChecksOf(sha256, same))
    .catch(error => console.error('[file-owner] a check was not asked for again:', error));
}

/** What a file held; without `bytes`: read earlier (source-reads-server.ts). */
type ComfyFileContent = {
  bytes?: Uint8Array;
  sha256: string;
  contentType: string | null;
  modifiedMs: number | null;
};

/**
 * The adult half on bytes already read (as /api/comfyui/view judges them): an untraced file is
 * held for its picture check (a hold that can't be written: refused), then the verdict for this
 * reader. Never throws.
 */
function comfyFileContentVerdict(
  reader: ComfyReader,
  file: NamedComfyFile,
  { bytes, sha256, contentType, modifiedMs }: ComfyFileContent,
  context: {
    untraced: boolean;
    /** Its owner is known (a job's output checked on its way out, not an untraced file). */
    traced?: boolean;
    load: () => Promise<ComfyFileLoaded | null>;
    leaving: boolean;
    /** Only the full check lets it go (what it was made from can't be asked about any more). */
    needsGate?: boolean;
    bare?: boolean;
  }
): 'serve' | 'adult' | 'waiting' {
  try {
    const adultActive = adultFileChecksActive();
    // The stored answers about these bytes come first.
    if (context.leaving && refusedContents().has(sha256)) return 'adult';
    if (context.leaving && unsettledContents().has(sha256)) return 'waiting';
    // A sound gets no check of its own: one made from such content goes by that answer.
    if (
      context.leaving &&
      isSoundFile(file.filename, contentType) &&
      fromRefusedContent([{ url: comfyFileAddress(file) }], [sha256])
    ) {
      return 'adult';
    }
    if (adultActive) {
      try {
        resolveMissingSealOnRead(file, sha256, modifiedMs);
      } catch {
        // best-effort: judged on the next read
      }
    }
    const userId = reader?.kind === 'user' ? reader.id : null;
    // Another account's hold knows it by name only: its owner sees it, and it leaves on its own
    // full check.
    const fullOnly =
      context.leaving && adultActive && adultFileVerdict(userId, { file, sha256 }).byName === true;
    // (With no check to run, nothing can pass it.)
    if (fullOnly && !nudityClassifierEnabled()) return 'waiting';
    if (context.untraced || fullOnly) {
      const state = untracedFileState({
        file,
        sha256,
        contentType,
        ...(bytes ? { bytes } : {}),
        load: async () => {
          const again = await context.load();
          if (!again) throw new Error('the file is gone');
          return again.bytes;
        },
        ...(context.traced ? { traced: true } : {}),
        ...(context.needsGate || fullOnly ? { needsGate: true } : {}),
        ...(context.bare || fullOnly ? { bare: true } : {}),
      });
      if (fullOnly && state === null) return 'adult';
      // Its hold couldn't be written, or its check couldn't start: not read until it can be.
      if (state === 'unheld') return 'adult';
      if (context.leaving && state === 'withheld') return 'adult';
      if (context.leaving && state === 'pending') return 'waiting';
    }
    if (!adultActive && !adultFileChecksActive()) return 'serve';
    // Whose the file is when the adult record can't be read: sign-in off, the local user's.
    const ownedBy = isAuthEnabled() ? {} : { ownedBy: null };
    const { verdict, marked } = adultFileVerdict(userId, { file, sha256, ...ownedBy });
    if (verdict !== 'serve') return 'adult';
    // Its owner may see a picture that waits for its check; it (or a copy, told by its content)
    // doesn't leave until then.
    if (!context.leaving || !marked) return 'serve';
    askCopyChecks(sha256, async () => (await context.load())?.bytes ?? null);
    return 'waiting';
  } catch (error) {
    console.error('[file-owner] a file read could not be judged:', error);
    return 'adult';
  }
}

/**
 * A file no one could be traced to (a ComfyUI file, or another engine's output with no owner
 * record), read: held for its picture check from now (untraced-file-check-server.ts), its state
 * returned. Null: the check doesn't apply (not a picture or a clip). 'unheld': its hold couldn't
 * be written or its check couldn't start (refuse it). Never throws.
 */
export function untracedFileState(input: {
  file: NamedComfyFile;
  sha256: string;
  contentType: string | null;
  /** Unset: not at hand, `load` gives them. */
  bytes?: Uint8Array;
  load: () => Promise<Uint8Array>;
  /** Another engine's output: its engine id. */
  engine?: string;
  /** Queue its check again though one started lately (ensureUntracedFileCheck). */
  requeue?: boolean;
  /** A job's output checked on its way out (ensureUntracedFileCheck `traced`). */
  traced?: boolean;
  /** Checked as this file, known by its key only (ensureUntracedFileCheck `fileKey`). */
  fileKey?: string;
  /** Only the gate lets it go (ensureUntracedFileCheck `needsGate`). */
  needsGate?: boolean;
  /** Ask about bare skin too (ensureUntracedFileCheck `bare`). */
  bare?: boolean;
  /** A kept picture: whose it is (ensureUntracedFileCheck `keptBy`). */
  keptBy?: string;
  /** A kept picture checked as itself: its entry (ensureUntracedFileCheck `copyOf`). */
  copyOf?: string;
  /** Start nothing (ensureUntracedFileCheck `knownOnly`). */
  knownOnly?: boolean;
  /** A clip's small copy (ensureUntracedFileCheck `ofClip`). */
  ofClip?: boolean;
}): 'clear' | 'pending' | 'withheld' | 'unheld' | null {
  if (!pictureCheckApplies(input.file.filename, input.contentType)) return null;
  try {
    const kept = input.bytes ? keepableBytes(input.bytes) : null;
    return ensureUntracedFileCheck({
      file: input.file,
      sha256: input.sha256,
      mime: input.contentType || 'image/png',
      load: kept ? async () => kept : input.load,
      ...(input.engine ? { engine: input.engine } : {}),
      ...(input.requeue ? { requeue: true } : {}),
      ...(input.traced ? { traced: true } : {}),
      ...(input.fileKey ? { fileKey: input.fileKey } : {}),
      ...(input.needsGate ? { needsGate: true } : {}),
      ...(input.bare ? { bare: true } : {}),
      ...(input.keptBy !== undefined ? { keptBy: input.keptBy } : {}),
      ...(input.copyOf ? { copyOf: input.copyOf } : {}),
      ...(input.knownOnly ? { knownOnly: true } : {}),
      ...(input.ofClip ? { ofClip: true } : {}),
    });
  } catch (error) {
    if (!(error instanceof UntracedHoldFailed)) {
      console.error(
        `[file-owner] an untraced file's check could not start: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    return 'unheld';
  }
}

/**
 * Another engine's output (Fal, Replicate, OpenAI, Gemini, Grok, Diffusers) read on the server for
 * `reader`: the adult verdict its own view route gives (adult-view-server.ts), on the bytes read.
 * These engines keep no owner records, so the owner rule has nothing to read; no one to read for,
 * with sign-in on, is refused as on a ComfyUI read. Throws ComfyFileRefused; a verdict that can't
 * be had is a refusal.
 */
export function assertEngineFileServable(
  reader: ComfyReader,
  file: { filename: string; subfolder: string; type?: string },
  bytes: Uint8Array,
  untraced?: {
    /** The engine whose output it is (its own hold: untraced-file-check-server.ts). */
    engine: string;
    contentType?: string | null;
    /** Its bytes again, for a check that runs after a big file's bytes were let go. */
    load?: () => Promise<Uint8Array>;
  } | null,
  /** Read to leave the app: refused ('waiting') until every check on its content let it go. */
  leaving = false
): void {
  if (isAuthEnabled() && !reader) throw new ComfyFileRefused('owner');
  // No owner record (made before Castcut kept who made engine files): an unknown source — held
  // for its picture check as an untraced ComfyUI file is (2026-12-08 rule), on use.
  if (untraced) {
    const state = untracedFileState({
      file: { filename: file.filename, subfolder: file.subfolder, type: file.type || 'output' },
      sha256: sha256Hex(bytes),
      contentType: untraced.contentType ?? null,
      bytes,
      load:
        untraced.load ??
        (async () => {
          throw new Error('the file is gone');
        }),
      engine: untraced.engine,
    });
    if (state === 'unheld') throw new ComfyFileRefused('adult');
    if (leaving && state === 'withheld') throw new ComfyFileRefused('adult');
    if (leaving && state === 'pending') throw new ComfyFileRefused('waiting');
  }
  let verdict: ReturnType<typeof adultFileVerdict> | null = null;
  try {
    if (leaving && refusedContents().has(sha256Hex(bytes))) throw new ComfyFileRefused('adult');
    if (leaving && unsettledContents().has(sha256Hex(bytes))) throw new ComfyFileRefused('waiting');
    if (!adultFileChecksActive()) return;
    const userId = reader?.kind === 'user' ? reader.id : null;
    const ownedBy = isAuthEnabled() ? {} : { ownedBy: null };
    verdict = adultFileVerdict(userId, {
      file: { filename: file.filename, subfolder: file.subfolder, type: file.type || 'output' },
      sha256: sha256Hex(bytes),
      ...ownedBy,
    });
  } catch (error) {
    if (error instanceof ComfyFileRefused) throw error;
    console.error('[file-owner] an engine file read could not be judged:', error);
  }
  if (verdict?.verdict !== 'serve') throw new ComfyFileRefused('adult');
  if (leaving && verdict.marked) {
    askCopyChecks(sha256Hex(bytes), async () => bytes);
    throw new ComfyFileRefused('waiting');
  }
}

/** Is this the address of a ComfyUI the server is configured with? Never throws. */
export function isComfyUiOrigin(origin: string): boolean {
  try {
    return origin === new URL(getComfyUiBaseUrl()).origin || isConfiguredComfyUiAddress(origin);
  } catch {
    return false;
  }
}

/** The ComfyUI file an address names (the app's /api/comfyui/view, or ComfyUI's own /view). */
function comfyFileOfUrl(
  raw: string,
  loose = false
): { file: NamedComfyFile; comfyUrl: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(raw, 'http://castcut.invalid');
  } catch {
    return null;
  }
  let params: URLSearchParams | null = null;
  if (parsed.pathname.startsWith('/api/comfyui/view')) params = parsed.searchParams;
  else if (isComfyUiOrigin(parsed.origin)) {
    const view = /^(.*?)\/(?:api\/)?view\/?$/.exec(parsed.pathname);
    if (!view) return null;
    params = new URLSearchParams(parsed.searchParams);
    params.set('comfyUrl', `${parsed.origin}${view[1] ?? ''}`);
  } else if (loose && parsed.searchParams.get('filename')?.trim()) {
    // Read as parseComfyViewRef reads a page's picture: any address with a file name.
    params = parsed.searchParams;
  }
  if (!params) return null;
  try {
    const file = {
      filename: sanitizeComfyViewFilename(params.get('filename') ?? ''),
      subfolder: sanitizeComfyViewSubfolder(params.get('subfolder') ?? ''),
      type: normalizeComfyViewType(params.get('type')?.trim() || 'output'),
    };
    const comfyUrl = getComfyUiBaseUrl(
      stripEmptyComfyUiRuntime({ apiUrl: params.get('comfyUrl') ?? undefined })
    );
    return { file, comfyUrl };
  } catch {
    // Not a file name this app reads (or an address it isn't configured with): the work that
    // reads it refuses it then.
    return null;
  }
}

/**
 * Before a route starts work from addresses a page sent: the owner rule on each ComfyUI file they
 * name (nothing is fetched). A file this reader may not have answers a plain 404 now, as it would
 * on /api/comfyui/view; null: go on (the adult verdict applies when the work reads the bytes).
 */
export async function refuseUnreadableComfyUrls(
  reader: ComfyReader,
  urls: readonly (string | null | undefined)[],
  options: {
    /**
     * Any address with a `filename` names a ComfyUI file (as parseComfyViewRef reads one, for
     * work that loads it into a graph by name), not only the app's /api/comfyui/view.
     */
    anyFilename?: boolean;
  } = {}
): Promise<Response | null> {
  for (const raw of urls) {
    const url = typeof raw === 'string' ? raw.trim() : '';
    if (!url || url.startsWith('data:')) continue;
    const named = comfyFileOfUrl(url, options.anyFilename === true);
    if (!named) continue;
    const access = await resolveComfyFileAccessFor(reader, named.file, {
      comfyUrl: named.comfyUrl,
    });
    if (!access.allowed) return apiError('Not found.', 404);
  }
  return null;
}

/**
 * May this writer put a file under this name (a restore)? A restore has its own rule, next
 * to the one on who may see it (comfyFileAllowed).
 *  - 'free': sign-in is off (or the operator), or every record is this account's own.
 *  - 'taken': another account's and not theirs: never written.
 *  - 'untraced': anything else (no record, no one could be traced to it, shared, theirs and someone
 *    else's): the caller writes it only when nothing is there to overwrite.
 * The records can't be read: 'taken'. Never throws; records nothing.
 */
export function comfyFileWriteAccess(
  writer: ComfyReader,
  file: ComfyFileRef
): 'free' | 'taken' | 'untraced' {
  try {
    const rows = comfyFileOwners(file);
    if (writer && writer.kind !== 'user') return 'free';
    // Null: signed in as no one the app knows.
    const own = rows.filter(row => writer !== null && row.owner === writer.id).length;
    if (rows.length > 0 && own === rows.length) return 'free';
    if (own > 0) return 'untraced';
    const isAdmin = writer !== null && writer.id === installAdministratorId();
    const others = rows.some(row =>
      row.owner === COMFY_OWNER_ADMIN
        ? !isAdmin && row.origin !== 'untraced'
        : row.owner !== COMFY_OWNER_SHARED
    );
    return others ? 'taken' : 'untraced';
  } catch {
    return 'taken';
  }
}
