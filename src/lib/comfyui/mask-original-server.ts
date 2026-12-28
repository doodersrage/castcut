import 'server-only';

/**
 * A mask upload names an original (ComfyUI's /upload/mask `original_ref`): ComfyUI opens that
 * file and saves its pixels, with the mask's alpha, as a new input file the uploader owns. So the
 * original is judged before anything is sent, as a read to leave the app would judge it:
 *
 *  - the owner rule (file-read-server.ts): another account's file, or one no one could be traced
 *    to that this account may not open, is "Not found.";
 *  - withheld (by name or content, inherited marks too): refused;
 *  - waiting for its picture check (pending in the held list, or an untraced file whose check
 *    hasn't let it go): refused until it has.
 *
 * Nothing is copied, and nothing is recorded, for a refusal. One that waits is put to the server's
 * own check, as at every other way out (adult-held-server.ts).
 *
 * One exception keeps an own upload usable while it waits (tool-output-check.ts: every own upload
 * is checked before it leaves): an original that is this account's own upload, held only for its
 * own picture check, may be painted over. The mask copy is linked to it (held while it is) and is
 * itself an own upload, so it is checked before it leaves too.
 */

import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '@/lib/server/url-safety';
import { isComfyFileRefused, readComfyFileFor, type ComfyReader } from './file-read-server';
import { ownUploadNeedsPictureCheck } from '@/lib/adult/tool-output-check';
import { heldForPictureCheckOnly } from '@/lib/adult/untraced-waiting';
import { untracedHoldId } from '@/lib/adult/untraced-file-check-server';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { comfyFileOwners } from '@/lib/sqlite/comfy-file-owners';

export type MaskOriginalRefusal = 'owner' | 'adult' | 'waiting' | 'unreadable' | 'invalid';

/** A mask's original that may not be copied. Not an HTTP error: the route says which. */
export class MaskOriginalRefused extends Error {
  readonly refusal: MaskOriginalRefusal;
  constructor(refusal: MaskOriginalRefusal) {
    super(
      refusal === 'owner'
        ? 'Not found.'
        : refusal === 'invalid'
          ? 'Invalid original picture.'
          : 'The original picture may not be copied.'
    );
    this.name = 'MaskOriginalRefused';
    this.refusal = refusal;
  }
}

export function isMaskOriginalRefused(error: unknown): error is MaskOriginalRefused {
  return error instanceof MaskOriginalRefused;
}

/**
 * The file ComfyUI will open, spelled as the view route spells it. A name ComfyUI reads an
 * annotation from (`name.png [output]`, which picks another folder than `type`) is refused, so
 * what is judged is what is opened.
 */
export function maskOriginalFile(ref: { filename: string; type?: string; subfolder?: string }): {
  filename: string;
  subfolder: string;
  type: 'output' | 'input' | 'temp';
} {
  try {
    const filename = sanitizeComfyViewFilename(ref.filename ?? '');
    if (/\[(?:output|input|temp)\]$/.test(filename)) throw new Error('annotated');
    return {
      filename,
      subfolder: sanitizeComfyViewSubfolder(ref.subfolder ?? ''),
      type: normalizeComfyViewType(ref.type?.trim() || 'input'),
    };
  } catch {
    throw new MaskOriginalRefused('invalid');
  }
}

/** The original a mask copy is made from: its address and the bytes read (for its link). */
export type MaskOriginalSource = { url: string; bytes: Uint8Array; readFrom: null };

/** Is this original an own upload (an 'upload' owner row, or an input from before the owner tables: 'before')? Never throws: no. */
function ownUploadOriginal(file: { filename: string; subfolder: string; type: string }): boolean {
  try {
    return ownUploadNeedsPictureCheck(comfyFileOwners(file), file);
  } catch {
    return false;
  }
}

/**
 * Judge a mask's original for `reader` before it is copied. Throws MaskOriginalRefused; returns
 * what was read (the caller links the copy to it) when it may be copied.
 */
export async function assertMaskOriginalMayBeCopied(
  reader: ComfyReader,
  file: { filename: string; subfolder: string; type: string },
  options: {
    comfyUrl: string;
    fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  }
): Promise<MaskOriginalSource> {
  // An own upload is read as its owner uses it in the app (one waiting for its own check is
  // served); the held list below still refuses any other hold on it.
  const ownUpload = ownUploadOriginal(file);
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = options.comfyUrl.replace(/\/+$/, '');
  const params = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder,
    type: file.type,
  });
  const url = `/api/comfyui/view?${params.toString()}`;
  const userId = reader?.kind === 'user' ? reader.id : null;
  let bytes: Uint8Array;
  let readSha256: string | undefined;
  try {
    const loaded = await readComfyFileFor(
      reader,
      file,
      // Its pixels go into a new file: judged as a read that leaves (an untraced original waits).
      {
        comfyUrl: base,
        leaving: !ownUpload,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl as typeof fetch } : {}),
      },
      async () => {
        const response = await fetchImpl(`${base}/view?${params.toString()}`, {
          signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) return null;
        const modified = Date.parse(response.headers.get('last-modified') ?? '');
        const read = new Uint8Array(await response.arrayBuffer());
        readSha256 = sha256Hex(read);
        return {
          bytes: read,
          contentType: response.headers.get('content-type'),
          modifiedMs: Number.isFinite(modified) ? modified : null,
        };
      }
    );
    // Not there: nothing to copy (and nothing said about whose it would be).
    if (!loaded) throw new MaskOriginalRefused('owner');
    bytes = loaded.bytes;
  } catch (error) {
    if (isMaskOriginalRefused(error)) throw error;
    if (isComfyFileRefused(error)) {
      // The read names no hold, so it starts no row's check: asking the held list does.
      if (error.reason === 'waiting') {
        adultHeldIndexFor(userId).marks?.({ url, ...(readSha256 ? { sha256: readSha256 } : {}) });
      }
      throw new MaskOriginalRefused(error.reason);
    }
    throw error;
  }
  // The read serves its owner a picture still waiting for its check: the held list decides that.
  const index = adultHeldIndexFor(userId);
  if (index.unreadable) throw new MaskOriginalRefused('unreadable');
  const ref = { url, sha256: sha256Hex(bytes) };
  // Held only by its own picture check (its own hold: not one it follows from a source).
  const key = adultFileKey(file);
  const ownHold = key ? untracedHoldId(key) : null;
  const onlyOwnCheck =
    ownUpload &&
    heldForPictureCheckOnly(index, ref) &&
    (index.marks?.(ref) ?? []).every(mark => mark.id === ownHold);
  const heldBy = index.heldBy(ref);
  if (heldBy && !onlyOwnCheck) {
    throw new MaskOriginalRefused(heldBy.state === 'pending' ? 'waiting' : 'adult');
  }
  if (index.held(ref) && !onlyOwnCheck) throw new MaskOriginalRefused('adult');
  // As stored: nothing turns it here.
  return { url: ref.url, bytes, readFrom: null };
}
