import { createHash } from 'node:crypto';
import { contentAddressedInputName } from './comfy-input-name';
import { keepComfyInputCopy } from './input-store-server';
import { adultListOwner, currentComfyOwner, noteComfyUpload } from './file-owner-server';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { forgetComfyInputSha, noteComfyInputSha } from '@/lib/sqlite/comfy-file-owners';
import { arrivePicture, pictureKey, type ArrivalReport } from '../media/arrival-server';
import { recordPictureVersions } from '../sqlite/picture-versions';
import { recordArrival } from '../media/arrival-record-server';

/**
 * One way into ComfyUI's input folder for server code: the file is named by its content
 * (`<prefix>-<sha256[:16]>.<ext>`) and not sent again when ComfyUI already has that name.
 *
 * ComfyUI has no "does this input exist" API, but `HEAD /view?type=input` answers 200 with the
 * file's Content-Length (404 when missing) without sending the body. Names seen recently are
 * remembered per ComfyUI URL so a Day of stills does not HEAD the same pose map every slot.
 */

/** `arrived`: a picture already made ready (arrival-server.ts), sent as it is. */
export type ComfyInputUploadKind = 'image' | 'mask' | 'arrived';

export type ComfyInputOriginalRef = {
  filename: string;
  type?: string;
  subfolder?: string;
};

export type ComfyInputUploadResult = {
  name: string;
  subfolder: string;
  type: string;
  /** True when ComfyUI already had the file and nothing was sent. */
  reused: boolean;
  /** What arriving did to the picture (arrival-server.ts), when anything. */
  arrival?: ArrivalReport;
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** How long a name ComfyUI had stays trusted without asking again. */
export const KNOWN_INPUT_TTL_MS = 10 * 60 * 1000;
const KNOWN_INPUT_MAX_PER_HOST = 5000;

const knownInputs = new Map<string, Map<string, number>>();

function hostKey(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function rememberInput(baseUrl: string, name: string, now = Date.now()): void {
  const key = hostKey(baseUrl);
  let names = knownInputs.get(key);
  if (!names) {
    names = new Map();
    knownInputs.set(key, names);
  }
  names.delete(name);
  names.set(name, now + KNOWN_INPUT_TTL_MS);
  while (names.size > KNOWN_INPUT_MAX_PER_HOST) {
    const oldest = names.keys().next().value;
    if (oldest === undefined) break;
    names.delete(oldest);
  }
}

function isKnownInput(baseUrl: string, name: string, now = Date.now()): boolean {
  const names = knownInputs.get(hostKey(baseUrl));
  const expires = names?.get(name);
  if (expires === undefined) return false;
  if (expires <= now) {
    names?.delete(name);
    return false;
  }
  return true;
}

/** Drop remembered names (all hosts, or one) — after the input folder was cleaned up. */
export function forgetKnownComfyInputs(baseUrl?: string): void {
  if (baseUrl === undefined) {
    knownInputs.clear();
    return;
  }
  knownInputs.delete(hostKey(baseUrl));
}

/**
 * Which bytes the app wrote to a ComfyUI file, so a job that loads it later can find its picture
 * check's verdict without reading it again (graph-job-sources-server.ts). Best effort: unnoted, the
 * file is read.
 */
function noteWrittenSha(
  file: { filename: string; subfolder: string; type: string },
  sha256: string | null
): void {
  try {
    const key = adultFileKey(file);
    if (key) noteComfyInputSha(key, sha256);
  } catch (error) {
    console.warn('[comfy-upload] content hash not noted:', error);
  }
}

export function sha256Hex(bytes: Uint8Array, extra?: string): string {
  const hash = createHash('sha256').update(bytes);
  if (extra) {
    hash.update('\0').update(extra);
  }
  return hash.digest('hex');
}

/**
 * True when ComfyUI's input folder has `name` (and, when `expectedBytes` is given and the server
 * sends a `Content-Length` header, a file of that size). A missing `Content-Length` on HEAD is
 * treated as present (e.g. proxies that strip it) so content-addressed files aren't re-uploaded.
 * Any failure answers false — the caller then uploads, which is always safe.
 */
export async function comfyInputExists(
  baseUrl: string,
  name: string,
  expectedBytes?: number,
  fetchImpl: FetchLike = fetch
): Promise<boolean> {
  const params = new URLSearchParams({ filename: name, type: 'input', subfolder: '' });
  try {
    const response = await fetchImpl(`${hostKey(baseUrl)}/view?${params.toString()}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    if (expectedBytes === undefined) return true;
    const rawLength = response.headers.get('content-length');
    if (rawLength === null || rawLength.trim() === '') return true;
    const length = Number(rawLength);
    return Number.isFinite(length) && length === expectedBytes;
  } catch {
    return false;
  }
}

export type UploadedFile = { filename: string; subfolder: string; type: string };
type PictureSource = import('@/lib/adult/tool-output-server').ToolOutputSource;

/** What an uploaded file is made from (uploadComfyInputContent). */
export type UploadMadeFrom =
  /**
   * Every picture or clip its pixels come from: it is held while any one is. `owner`: whose work
   * it is (unset: the work's owner, as the job that loads it is recorded: file-owner-server.ts).
   */
  | {
      sources: PictureSource | readonly PictureSource[];
      owner?: string | null;
      /** Records more of what it is made from, after those. Throws when it can't. */
      link?: (file: UploadedFile) => void | Promise<void>;
    }
  /** The caller records it itself, under the name it is given. Throws when it can't. */
  | {
      link: (file: UploadedFile) => void | Promise<void>;
    }
  | 'sound only'
  | "the user's own upload"
  /** Nothing the app holds a picture of: why. */
  | { noPicture: string };

/** Record `madeFrom` for a file about to be sent. Throws when it can't be. */
async function recordMadeFrom(madeFrom: UploadMadeFrom, file: UploadedFile): Promise<void> {
  if (typeof madeFrom === 'string' || 'noPicture' in madeFrom) return;
  if (!('sources' in madeFrom)) return madeFrom.link(file);
  const owner = madeFrom.owner === undefined ? await currentComfyOwner() : madeFrom.owner;
  const { linkToolOutput } = await import('@/lib/adult/tool-output-server');
  linkToolOutput(adultListOwner(owner) || null, madeFrom.sources, [file]);
  await madeFrom.link?.(file);
}

/**
 * Upload `bytes` to ComfyUI's input folder under a content-addressed name, or reuse the copy
 * ComfyUI already has. `keepName` sends the file under `filename` exactly (overwrite on), for a
 * server caller that needs a fixed name: never set from a request, and not with a source
 * (`madeFrom`).
 */
export async function uploadComfyInputContent(input: {
  baseUrl: string;
  bytes: Uint8Array;
  filename: string;
  mimeType?: string;
  kind?: ComfyInputUploadKind;
  originalRef?: ComfyInputOriginalRef;
  keepName?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /**
   * Keep the app's own copy (input-store-server) — for pictures saved data points at (clothing,
   * Cast plates, face crops), not a job's scratch files.
   */
  keepCopy?: boolean;
  /** Store folder override (tests). */
  storeRoot?: string;
  /**
   * A mask with an `originalRef`: who asks. ComfyUI copies the original's pixels into the new
   * file, so the original is judged for this reader first (mask-original-server.ts) — required.
   */
  maskOriginalReader?: import('./file-access-server').ComfyReader;
  /**
   * What the file is made from: recorded under its final name before anything is sent or reused.
   * Not recorded: it throws and nothing is sent. Recorded again if ComfyUI saves the file under
   * another name.
   */
  madeFrom: UploadMadeFrom;
}): Promise<ComfyInputUploadResult> {
  if (
    input.keepName &&
    typeof input.madeFrom === 'object' &&
    ('sources' in input.madeFrom || 'link' in input.madeFrom)
  ) {
    throw new Error('A file sent under a fixed name cannot name what it is made from.');
  }
  // A picture arrives upright and in sRGB, its original kept beside it (arrival-server.ts);
  // a mask, audio or video passes through untouched.
  if (input.kind !== 'mask' && input.kind !== 'arrived') {
    const arrived = await arrivePicture(input.bytes);
    // What a check says of the one holds for the other. Not recorded: it throws, nothing is sent.
    if (arrived.changed) recordPictureVersions(pictureKey(input.bytes), pictureKey(arrived.bytes));
    if (arrived.changed || arrived.report.unconvertedProfile) {
      await recordArrival([pictureKey(input.bytes), pictureKey(arrived.bytes)], arrived.report);
    }
    if (arrived.changed) {
      const filename =
        arrived.mimeType === 'image/jpeg'
          ? input.filename.replace(/\.[^.]+$/, '.jpg')
          : input.filename;
      const result = await uploadComfyInputContent({
        ...input,
        bytes: arrived.bytes,
        filename,
        mimeType: arrived.mimeType ?? input.mimeType,
        kind: 'arrived',
      });
      // The original, untouched, beside the working copy.
      if (input.keepCopy) {
        keepComfyInputCopy(
          {
            filename: result.name.replace(/(\.[^.]+)?$/, ext => `.original${ext || ''}`),
            subfolder: result.subfolder,
            type: result.type,
          },
          input.bytes,
          input.storeRoot
        );
      }
      return { ...result, arrival: arrived.report };
    }
    if (arrived.report.unconvertedProfile) {
      const result = await uploadComfyInputContent({ ...input, kind: 'arrived' });
      return { ...result, arrival: arrived.report };
    }
  }
  const baseUrl = hostKey(input.baseUrl);
  const fetchImpl = input.fetchImpl ?? fetch;
  const isMask = input.kind === 'mask' && Boolean(input.originalRef?.filename);
  let originalRef: { filename: string; type: string; subfolder: string } | undefined;
  let maskSource: import('./mask-original-server').MaskOriginalSource | null = null;
  if (isMask) {
    // Judged before anything is sent or reused: a copy of a file this reader may not have, or of
    // one that is held, is never made (nor recorded as theirs).
    const { assertMaskOriginalMayBeCopied, maskOriginalFile } =
      await import('./mask-original-server');
    originalRef = maskOriginalFile(input.originalRef!);
    if (input.maskOriginalReader === undefined) {
      throw new Error('A mask upload must name who asks for its original.');
    }
    maskSource = await assertMaskOriginalMayBeCopied(input.maskOriginalReader, originalRef, {
      comfyUrl: baseUrl,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
  }

  const name = input.keepName
    ? input.filename.trim().split(/[\\/]/).pop() || 'upload.png'
    : contentAddressedInputName(
        input.filename,
        // A mask upload saves the original with this mask as alpha: the result depends on both.
        sha256Hex(input.bytes, originalRef ? JSON.stringify(originalRef) : undefined)
      );

  // The app keeps its own copy (input-store-server) so a new ComfyUI install does not lose the
  // picture. A mask upload's file is made by ComfyUI, so it is kept later from ComfyUI's copy.
  const keepAppCopy = (savedName: string, subfolder = '', type = 'input') => {
    if (input.keepCopy && !isMask) {
      keepComfyInputCopy({ filename: savedName, subfolder, type }, input.bytes, input.storeRoot);
    }
  };

  // Whose file this is (the owner rule: comfy-file-owners.ts) — a second user sending the same
  // picture owns it too.
  const owned = async (result: ComfyInputUploadResult): Promise<ComfyInputUploadResult> => {
    await noteComfyUpload({
      filename: result.name,
      subfolder: result.subfolder,
      type: result.type,
    });
    return result;
  };

  const link = async (file: UploadedFile) => {
    // A mask copy carries its original's pixels: held while the original is.
    if (maskSource) {
      const reader = input.maskOriginalReader;
      const { linkToolOutput } = await import('@/lib/adult/tool-output-server');
      linkToolOutput(reader?.kind === 'user' ? reader.id : null, maskSource, [file]);
    }
    await recordMadeFrom(input.madeFrom, file);
  };
  await link({ filename: name, subfolder: '', type: 'input' });

  if (!input.keepName) {
    if (isKnownInput(baseUrl, name)) {
      keepAppCopy(name);
      return owned({ name, subfolder: '', type: 'input', reused: true });
    }
    // An image is stored byte for byte, so its size must match too; a mask's result differs.
    if (
      await comfyInputExists(baseUrl, name, isMask ? undefined : input.bytes.byteLength, fetchImpl)
    ) {
      rememberInput(baseUrl, name);
      keepAppCopy(name);
      return owned({ name, subfolder: '', type: 'input', reused: true });
    }
  }

  // What the app noted about this name's bytes no longer holds once it is written: dropped first,
  // so no failure below can leave the old hash naming new bytes (not dropped: nothing is sent).
  forgetComfyInputSha({ filename: name, subfolder: '', type: 'input' });
  const body = new Uint8Array(input.bytes.byteLength);
  body.set(input.bytes);
  const form = new FormData();
  form.append('image', new Blob([body], { type: input.mimeType || 'image/png' }), name);
  form.append('overwrite', 'true');
  if (originalRef) {
    form.append('original_ref', JSON.stringify(originalRef));
  }
  const response = await fetchImpl(`${baseUrl}${isMask ? '/upload/mask' : '/upload/image'}`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(input.timeoutMs ?? 60000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw Object.assign(
      new Error(text.trim() || `ComfyUI upload returned HTTP ${response.status}`),
      { status: response.status }
    );
  }
  const data = (await response.json()) as { name?: string; subfolder?: string; type?: string };
  const savedName = data.name?.trim();
  if (!savedName) {
    throw new Error('ComfyUI upload did not return a filename.');
  }
  const subfolder = data.subfolder?.trim() || '';
  const type = data.type?.trim() || 'input';
  if (savedName !== name || subfolder || type !== 'input') {
    try {
      await link({ filename: savedName, subfolder, type });
    } catch (error) {
      console.error('[upload] ComfyUI saved a file under another name, not recorded:', error);
      throw error;
    }
  }
  if (!subfolder && !input.keepName) {
    rememberInput(baseUrl, savedName);
  }
  keepAppCopy(savedName, subfolder, type);
  noteWrittenSha(
    { filename: savedName, subfolder, type },
    // An image is stored byte for byte; a mask's file is made by ComfyUI, so its bytes aren't known.
    isMask ? null : createHash('sha256').update(input.bytes).digest('hex')
  );
  return owned({ name: savedName, subfolder, type, reused: false });
}
