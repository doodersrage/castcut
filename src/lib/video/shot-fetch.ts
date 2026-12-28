/**
 * Resolve film/stitch shot bytes on the server without cookie self-fetch.
 * Gallery durable originals and Comfy/cloud view proxies are read in-process.
 */

import 'server-only';

import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '../server/url-safety';
import { getComfyUiBaseUrl } from '../comfyui/client';
import { stripEmptyComfyUiRuntime } from '../comfyui/config';
import { askComfy } from '../comfyui/source-reads-server';
import {
  readGalleryMediaVariant,
  readGalleryOriginalFile,
  readIdentityFile,
} from '../gallery/media-store';
import { keptMediaOf } from '../adult/kept-media-address';
import { readFromOf, savedFaceFrom, type ReadFrom } from '../adult/read-from-server';
import { pinnedFetch } from '../server/url-safety-server';
import { engineFileType } from '../engine/engine-view-type';
import { ownPathUrl, serverOwnOrigin } from '../server/own-origin';
import { isServerStorageEnabled } from '../storage/server-storage';
import {
  adultFileChecksActive,
  adultFileVerdict,
  lastModifiedMs,
  sha256Hex,
} from '../gallery/adult-seal-server';
import { galleryEntryIdAdultMarks } from '../sqlite/gallery';
import {
  ComfyFileRefused,
  assertEngineFileServable,
  comfyReaderFor,
  isComfyFileRefused,
  isComfyUiOrigin,
  readComfyFileFor,
  type ComfyReader,
} from '../comfyui/file-read-server';
import {
  assertEngineFileOwned,
  engineFileUntraced,
  isOwnedEngineId,
} from '../engine/engine-file-owner-server';

/** Whoever keeps it was reached and doesn't have it: gone, not just out of reach. */
export class ShotGone extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShotGone';
  }
}

/** What is known of what a file was made from, once asked (file-read-server.ts `madeFrom`). */
type MadeFromAsked = { full: boolean; bare: boolean };

export type FilmShotFetchResult = {
  buffer: Buffer;
  contentType?: string;
  filenameHint?: string;
};

function parseGalleryMediaPath(
  pathname: string,
  searchParams: URLSearchParams
): {
  entryId: string;
  index?: number;
  variant: string;
} | null {
  const match = pathname.match(/^\/api\/gallery\/media\/([^/]+)\/?$/);
  if (!match?.[1]) {
    return null;
  }
  const entryId = decodeURIComponent(match[1]);
  const rawIndex = Number(searchParams.get('index'));
  const index = Number.isInteger(rawIndex) && rawIndex >= 0 ? rawIndex : undefined;
  const variant = searchParams.get('variant')?.trim() || 'thumb';
  return { entryId, index, variant };
}

/**
 * A kept Gallery copy read for `userId`: the verdict /api/gallery/media/[id] gives it — by its
 * entry (its own mark, one it inherits, a kept film's shots) and by its content. A verdict that
 * can't be had is a refusal. Throws ComfyFileRefused.
 */
function refuseUnservableKeptCopy(
  userId: string | null,
  owner: string | null,
  entryId: string,
  buffer: Uint8Array
): void {
  let serve = false;
  try {
    const rowMarks = galleryEntryIdAdultMarks(owner?.trim() || '', entryId);
    const sha256 = adultFileChecksActive() ? sha256Hex(buffer) : null;
    serve =
      adultFileVerdict(userId, { entryId, sha256, ownedBy: owner }, rowMarks).verdict === 'serve';
  } catch (error) {
    console.error('[file-owner] a kept copy could not be judged:', error);
  }
  if (!serve) throw new ComfyFileRefused('adult');
}

/**
 * A kept copy (an entry's, or the identity lock: null) read to leave the app: refused while it
 * waits for its picture check, or when it may not go (kept-copy-server.ts).
 */
async function refuseKeptCopyStaying(userId: string | null, entryId: string | null): Promise<void> {
  // At run time only: both read ComfyUI files through this module.
  const [{ identityLockLeaving, keptCopyLeaving }, { adultHeldIndexFor }] = await Promise.all([
    import('../adult/kept-copy-server'),
    import('../gallery/adult-held-server'),
  ]);
  const index = adultHeldIndexFor(userId);
  const verdict = entryId
    ? await keptCopyLeaving({ owner: userId, entryId, index, comfyUrl: getComfyUiBaseUrl() })
    : identityLockLeaving(userId, index);
  if (verdict === 'waiting' || verdict === 'adult') throw new ComfyFileRefused(verdict);
}

async function fetchComfyViewBytes(
  searchParams: URLSearchParams,
  reader: ComfyReader,
  leaving = false,
  madeFrom?: MadeFromAsked
): Promise<FilmShotFetchResult> {
  const filename = sanitizeComfyViewFilename(searchParams.get('filename') ?? '');
  const subfolder = sanitizeComfyViewSubfolder(searchParams.get('subfolder') ?? '');
  const type = normalizeComfyViewType(searchParams.get('type')?.trim() || 'output');
  const runtime = stripEmptyComfyUiRuntime({
    apiUrl: searchParams.get('comfyUrl') ?? undefined,
  });
  const comfyUrl = getComfyUiBaseUrl(runtime);
  const viewUrl = new URL(`${comfyUrl.replace(/\/+$/, '')}/view`);
  viewUrl.searchParams.set('filename', filename);
  viewUrl.searchParams.set('subfolder', subfolder);
  viewUrl.searchParams.set('type', type);
  // The owner rule and the adult verdict, as /api/comfyui/view gives them to this reader
  // (file-read-server.ts): a refusal throws ComfyFileRefused.
  const read = await readComfyFileFor(
    reader,
    { filename, subfolder, type },
    { comfyUrl, leaving, ...(madeFrom ? { madeFrom } : {}) },
    () =>
      askComfy(comfyUrl, async () => {
        const response = await fetch(viewUrl.toString(), {
          signal: AbortSignal.timeout(60_000),
          redirect: 'manual',
        });
        if (!response.ok) {
          const said = `ComfyUI view returned HTTP ${response.status}`;
          throw response.status === 404 ? new ShotGone(said) : new Error(said);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.byteLength === 0) {
          throw new Error('ComfyUI view returned an empty file.');
        }
        return {
          bytes,
          contentType: response.headers.get('content-type'),
          modifiedMs: lastModifiedMs(response.headers.get('last-modified')),
        };
      })
  );
  if (!read) throw new Error('ComfyUI view returned an empty file.');
  return {
    buffer: read.bytes,
    contentType: read.contentType ?? undefined,
    filenameHint: filename,
  };
}

/**
 * A ComfyUI address named directly (its own `/view`, not the app's): read through the same check
 * as the app's address. Anything else on a ComfyUI address is refused (never fetched as it is).
 * Null: not a ComfyUI address.
 */
function directComfyView(parsed: URL): URLSearchParams | 'refused' | null {
  if (!isComfyUiOrigin(parsed.origin)) return null;
  const view = /^(.*?)\/(?:api\/)?view\/?$/.exec(parsed.pathname);
  if (!view) return 'refused';
  const params = new URLSearchParams(parsed.searchParams);
  params.set('comfyUrl', `${parsed.origin}${view[1] ?? ''}`);
  return params;
}

/** A ComfyUI's or an engine's file by its view address, the app's own or ComfyUI's directly. */
export function isAppMediaViewAddress(raw: string, pageOrigin?: string | null): boolean {
  try {
    const own = ownPathUrl(raw, pageOrigin);
    if (own) return /^\/api\/[a-z]+\/view\/?$/.test(own.pathname);
    return directComfyView(new URL(raw)) !== null;
  } catch {
    return false;
  }
}

/**
 * An engine's output by its view address (Diffusers and the cloud engines), read in-process: the
 * owner rule and the adult verdict its own view route gives, for `reader`
 * (assertEngineFileOwned, assertEngineFileServable). A refusal
 * throws ComfyFileRefused, which the caller never falls back from.
 */
async function fetchNamedEngineViewBytes(
  engine: string,
  searchParams: URLSearchParams,
  reader: ComfyReader,
  leaving = false
): Promise<FilmShotFetchResult> {
  const filename = sanitizeComfyViewFilename(searchParams.get('filename') ?? '');
  const subfolder = sanitizeComfyViewSubfolder(searchParams.get('subfolder') ?? '');
  const type = normalizeComfyViewType(engineFileType(engine, searchParams.get('type') ?? 'output'));
  const promptId = searchParams.get('promptId')?.trim() || undefined;
  // The owner rule its view route gives (engine-file-owner-server.ts), before anything is read or
  // a provider asked: another account's file is refused (ComfyFileRefused), never fetched another
  // way.
  if (isOwnedEngineId(engine)) {
    assertEngineFileOwned(reader, engine, { filename, subfolder, type, promptId });
  }
  // No owner record: an unknown source, held for its picture check on this read; read to leave
  // the app, it goes only once that check let it go (file-read-server.ts).
  const untraced = (contentType?: string | null, load?: () => Promise<Uint8Array>) =>
    isOwnedEngineId(engine) && engineFileUntraced(engine, { filename, subfolder, type })
      ? { engine, contentType: contentType ?? null, ...(load ? { load } : {}) }
      : null;

  if (engine === 'diffusers') {
    const { getDiffusersBaseUrl } = await import('../engine/diffusers-client');
    const engineUrl = getDiffusersBaseUrl(
      searchParams.get('engineUrl')?.trim() || searchParams.get('comfyUrl')?.trim() || undefined
    );
    const upstream = new URL(`${engineUrl}/v1/view`);
    upstream.searchParams.set('filename', filename);
    upstream.searchParams.set('subfolder', subfolder);
    upstream.searchParams.set('type', type);
    const response = await fetch(upstream.toString(), {
      signal: AbortSignal.timeout(60_000),
      redirect: 'manual',
    });
    if (!response.ok) {
      const said = `Diffusers output not found for stitch (${response.status}).`;
      throw response.status === 404 ? new ShotGone(said) : new Error(said);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type');
    assertEngineFileServable(
      reader,
      { filename, subfolder, type },
      bytes,
      untraced(contentType, async () => {
        const again = await fetch(upstream.toString(), {
          signal: AbortSignal.timeout(60_000),
          redirect: 'manual',
        });
        if (!again.ok) throw new Error(`Diffusers output is gone (${again.status}).`);
        return new Uint8Array(await again.arrayBuffer());
      }),
      leaving
    );
    return {
      buffer: bytes,
      contentType: contentType ?? undefined,
      filenameHint: filename,
    };
  }
  if (engine === 'openai' || engine === 'gemini' || engine === 'grok') {
    const file = await (
      await import('../llm/image-client')
    ).ensureLlmImageOutput({ engineId: engine, filename, subfolder });
    if (!file) {
      // Kept by this server only.
      throw new ShotGone(`${engine} output not found for stitch.`);
    }
    const reread = async () => {
      const again = await (
        await import('../llm/image-client')
      ).ensureLlmImageOutput({ engineId: engine, filename, subfolder });
      if (!again) throw new Error('the file is gone');
      return again.bytes;
    };
    assertEngineFileServable(
      reader,
      { filename, subfolder },
      file.bytes,
      untraced(file.mimeType, reread),
      leaving
    );
    return { buffer: Buffer.from(file.bytes), contentType: file.mimeType, filenameHint: filename };
  }
  if (engine === 'fal') {
    const file = await (
      await import('../cloud/fal-client')
    ).ensureFalOutput({
      promptId,
      filename,
      subfolder,
    });
    const reread = async () => {
      const again = await (
        await import('../cloud/fal-client')
      ).ensureFalOutput({ promptId, filename, subfolder });
      if (!again) throw new Error('the file is gone');
      return again.bytes;
    };
    if (!file) {
      throw new Error('Fal output not found for stitch.');
    }
    assertEngineFileServable(
      reader,
      { filename, subfolder },
      file.bytes,
      untraced(file.mimeType, reread),
      leaving
    );
    return { buffer: file.bytes, contentType: file.mimeType, filenameHint: filename };
  }
  if (engine === 'replicate') {
    const file = await (
      await import('../cloud/replicate-client')
    ).ensureReplicateOutput({
      promptId,
      filename,
      subfolder,
    });
    const reread = async () => {
      const again = await (
        await import('../cloud/replicate-client')
      ).ensureReplicateOutput({ promptId, filename, subfolder });
      if (!again) throw new Error('the file is gone');
      return again.bytes;
    };
    if (!file) {
      throw new Error('Replicate output not found for stitch.');
    }
    assertEngineFileServable(
      reader,
      { filename, subfolder },
      file.bytes,
      untraced(file.mimeType, reread),
      leaving
    );
    return { buffer: file.bytes, contentType: file.mimeType, filenameHint: filename };
  }
  if (engine === 'runway') {
    const file = await (
      await import('../cloud/runway-client')
    ).ensureRunwayOutput({
      promptId,
      filename,
      subfolder,
    });
    const reread = async () => {
      const again = await (
        await import('../cloud/runway-client')
      ).ensureRunwayOutput({ promptId, filename, subfolder });
      if (!again) throw new Error('the file is gone');
      return again.bytes;
    };
    if (!file) {
      throw new Error('Runway output not found for stitch.');
    }
    assertEngineFileServable(
      reader,
      { filename, subfolder },
      file.bytes,
      untraced(file.mimeType, reread),
      leaving
    );
    return { buffer: file.bytes, contentType: file.mimeType, filenameHint: filename };
  }
  if (engine === 'luma') {
    const file = await (
      await import('../cloud/luma-client')
    ).ensureLumaOutput({
      promptId,
      filename,
      subfolder,
    });
    const reread = async () => {
      const again = await (
        await import('../cloud/luma-client')
      ).ensureLumaOutput({ promptId, filename, subfolder });
      if (!again) throw new Error('the file is gone');
      return again.bytes;
    };
    if (!file) {
      throw new Error('Luma output not found for stitch.');
    }
    assertEngineFileServable(
      reader,
      { filename, subfolder },
      file.bytes,
      untraced(file.mimeType, reread),
      leaving
    );
    return { buffer: file.bytes, contentType: file.mimeType, filenameHint: filename };
  }

  throw new Error(`Direct ${engine} view resolve is not wired; use a durable gallery original.`);
}

/**
 * Load shot bytes for film assemble. Prefer in-process gallery/Comfy reads so
 * auth cookies are never required on a loopback self-fetch.
 */
export async function fetchShotBytesAsStored(input: {
  url: string;
  entryId?: string;
  userId?: string | null;
  /**
   * Who reads a ComfyUI file (file-read-server.ts). Unset: `userId` (with sign-in off, the local
   * user), or inside a server job its recorded owner; none of those with sign-in on: refused.
   */
  reader?: ComfyReader;
  requestOrigin?: string;
  /**
   * Read to leave the app (an export, a package, an upload to another engine): a file no one
   * could be traced to goes only once its picture check let it go (ComfyFileRefused 'waiting').
   */
  leaving?: boolean;
  /** With `leaving`: what it was made from was asked about already, and this came of it. */
  madeFrom?: MadeFromAsked;
}): Promise<FilmShotFetchResult> {
  const trimmed = input.url.trim();
  if (!trimmed) {
    throw new Error('Shot URL is required.');
  }

  if (trimmed.startsWith('data:')) {
    const match = /^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(trimmed);
    if (!match) {
      throw new Error('Invalid data URL.');
    }
    const payload = match[3] ?? '';
    const buffer = match[2]
      ? Buffer.from(payload, 'base64')
      : Buffer.from(decodeURIComponent(payload), 'utf8');
    return { buffer, contentType: match[1] || undefined };
  }

  if (input.entryId?.trim() && isServerStorageEnabled()) {
    const entryId = input.entryId.trim();
    // The shared `_global` area only when there is no signed-in user (login off): a signed-in
    // user reads their own gallery, not another's.
    for (const owner of input.userId ? [input.userId] : [null]) {
      try {
        const original = readGalleryOriginalFile({ userId: owner, entryId });
        if (original?.buffer?.byteLength) {
          refuseUnservableKeptCopy(input.userId ?? null, owner, entryId, original.buffer);
          if (input.leaving) await refuseKeptCopyStaying(owner, entryId);
          return {
            buffer: original.buffer,
            contentType: original.contentType,
            filenameHint: original.filename,
          };
        }
      } catch (error) {
        if (isComfyFileRefused(error)) throw error;
        // try next owner
      }
    }
  }

  // One of the app's own paths is fetched from the server's own origin (own-origin.ts), never
  // from the host the request's Host header named (requestOrigin is built from it).
  const ownPath = ownPathUrl(trimmed, input.requestOrigin);
  if (trimmed.startsWith('/') && !ownPath) {
    throw new Error('Invalid shot URL.');
  }
  const absolute = ownPath ? ownPath.toString() : trimmed;

  let parsed: URL;
  try {
    parsed = new URL(absolute);
  } catch {
    throw new Error('Invalid shot URL.');
  }

  // The identity lock on its way out: judged, then the server's own copy.
  if (input.leaving && keptMediaOf(parsed.toString())?.identity && isServerStorageEnabled()) {
    const owner = input.userId ?? null;
    await refuseKeptCopyStaying(owner, null);
    const lock = readIdentityFile({ userId: owner });
    if (!lock) throw new Error('There is no saved face picture.');
    return { buffer: lock.buffer, contentType: lock.contentType };
  }

  const gallery = parseGalleryMediaPath(parsed.pathname, parsed.searchParams);
  // A kept picture, the original or its thumbnail, read from the store as the page's route serves
  // it: fetched over HTTP it needs a session the server doesn't have, and with sign-in on a film
  // with a thumbnail shot failed "Could not fetch shot (401)" (sign-in e2e, 2026-12-04).
  if (gallery && isServerStorageEnabled()) {
    for (const owner of input.userId ? [input.userId] : [null]) {
      try {
        const original = readGalleryMediaVariant({
          userId: owner,
          entryId: gallery.entryId,
          index: gallery.index,
          variant: gallery.variant === 'original' ? 'original' : 'thumb',
        });
        if (original?.buffer?.byteLength) {
          refuseUnservableKeptCopy(input.userId ?? null, owner, gallery.entryId, original.buffer);
          if (input.leaving) await refuseKeptCopyStaying(owner, gallery.entryId);
          return {
            buffer: original.buffer,
            contentType: original.contentType,
            filenameHint: original.filename,
          };
        }
      } catch (error) {
        if (isComfyFileRefused(error)) throw error;
        // try next
      }
    }
  }

  if (parsed.pathname === '/api/comfyui/view' || parsed.pathname.startsWith('/api/comfyui/view')) {
    return fetchComfyViewBytes(
      parsed.searchParams,
      comfyReaderFor(input),
      input.leaving === true,
      input.madeFrom
    );
  }

  const direct = directComfyView(parsed);
  if (direct === 'refused') throw new ComfyFileRefused('owner');
  if (direct) {
    return fetchComfyViewBytes(
      direct,
      comfyReaderFor(input),
      input.leaving === true,
      input.madeFrom
    );
  }

  const engineView = parsed.pathname.match(
    /^\/api\/(fal|replicate|runway|luma|diffusers|grok|gemini|openai)\/view\/?$/
  );
  if (engineView?.[1]) {
    try {
      return await fetchNamedEngineViewBytes(
        engineView[1],
        parsed.searchParams,
        comfyReaderFor(input),
        input.leaving === true
      );
    } catch (error) {
      // Refused: never fetched another way. Otherwise fall through to HTTP for engines without
      // a direct resolver (their view route gives its own verdict).
      if (isComfyFileRefused(error) || error instanceof ShotGone) throw error;
    }
  }

  // Anything else must be a public address — a shot URL comes from the browser, and this used to
  // fetch private ones too (a logged-in user could make the server request the router, LM Studio
  // or any local port). The configured ComfyUI and this server's own origin may stay private.
  // Fetched from the address that was checked (pinnedFetch), never looked up a second time; a
  // redirect is not followed (it is not ok).
  const response = await pinnedFetch(parsed.toString(), {
    allowOrigins: [getComfyUiBaseUrl(), serverOwnOrigin()],
    headers: { Accept: 'image/*,video/*,*/*' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    const said = `Could not fetch shot (${response.status}).`;
    // (This app's own answer says "not found" of a refusal too.)
    const elsewhere = parsed.origin !== serverOwnOrigin() && !ownPath;
    throw elsewhere && [404, 410].includes(response.status) ? new ShotGone(said) : new Error(said);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength === 0) {
    throw new Error('Shot download was empty.');
  }
  if (buffer.byteLength > 250 * 1024 * 1024) {
    throw new Error('Shot is too large to assemble on the server.');
  }
  return {
    buffer,
    contentType: response.headers.get('content-type') ?? undefined,
  };
}

/**
 * A shot's bytes (above), a still stored sideways with an orientation tag turned upright first
 * (arrival-server.ts uprightStill): every server step reading a picture by its address sees it
 * as it is meant to be seen. `readFrom`: what it was as stored, for what is made from it.
 */
export async function fetchFilmShotBytes(
  input: Parameters<typeof fetchShotBytesAsStored>[0]
): Promise<FilmShotFetchResult & { readFrom: ReadFrom | null }> {
  const before = await savedFaceFrom(input.url, input.userId);
  const fetched = await fetchShotBytesAsStored(input);
  const savedFrom = [...before, ...(await savedFaceFrom(input.url, input.userId))];
  const { uprightStill } = await import('../media/arrival-server');
  const buffer = await uprightStill(fetched.buffer).catch(() => fetched.buffer);
  const stored = buffer === fetched.buffer ? null : fetched.buffer;
  return { ...fetched, buffer, readFrom: readFromOf(stored, savedFrom) };
}
