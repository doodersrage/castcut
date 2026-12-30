import 'server-only';

/**
 * The bytes a page sends up for a cloud engine (the fal, Replicate, Runway, Luma, Grok, Gemini and
 * OpenAI upload routes): checked by the server themselves before they go, whatever source the page
 * names (or none):
 *
 * - Their sha256 is asked about in the user's held list (the shared register included): withheld
 *   there, they stay.
 * - Then the picture check reads them, now, with its usual time limits
 *   (untraced-file-check-server.ts readPictureBytesNow). Clean: they go, and the answer is kept.
 * - Flagged, or not read (no model, a failure): they wait, and the full check runs in the
 *   background, keyed by their sha256 (the untraced file machinery: held in the shared register
 *   while it runs, its answer kept in comfy_file_checks). The page's retry with the same bytes
 *   gets that answer: clear goes, withheld stays.
 *
 * They get the check that a file on record with the same content gets.
 *
 * These routes take no audio: every upload is judged as a picture, whatever type the page claims
 * (upload-parse.ts also admits application/octet-stream and an unnamed type).
 */

import { isEarlierAgePass } from './age-passes';
import { adultFileKey } from '@/lib/gallery/adult-check';
import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import { adultHeldContentElsewhere } from '@/lib/sqlite/adult-held';
import { sha256Hex } from '@/lib/gallery/adult-seal-server';
import { readComfyFileCheck, readStoredFileCheck } from '@/lib/sqlite/comfy-file-owners';
import {
  contentWaitsForPerson,
  gateKeyOf,
  readGateVerdict,
  refusedContents,
  stillAnswered,
  writeFileCheckUnlessWithheld,
} from './server-verdict-server';
import { nudityClassifierEnabled, nudityReadReason } from './nudity-classifier';
import {
  contentFullCheck,
  ensureUntracedFileCheck,
  readPictureBytesNow,
  untracedCheckKey,
  untracedCheckWaiting,
} from './untraced-file-check-server';
import { pictureCheckNotReady, refreshPictureCheckReady } from './picture-check-ready-server';
import { heldForPictureCheckOnly } from './untraced-waiting';

/** The check's own scope: these bytes have no file, only their content. */
export const CLOUD_UPLOAD_CHECK_SCOPE = 'cloud-upload';

/** At most this many bytes kept in memory for uploads whose check runs in the background. */
export const CLOUD_UPLOAD_BYTES_CAP = 200 * 1024 * 1024;
let bytesCap = CLOUD_UPLOAD_BYTES_CAP;
let heldBytes = 0;

/** Bytes kept in memory now for uploads whose check runs in the background. */
export function cloudUploadBytesHeld(): number {
  return heldBytes;
}

/** Tests: another cap (null: the usual one). */
export function setCloudUploadBytesCapForTests(cap: number | null): void {
  bytesCap = cap ?? CLOUD_UPLOAD_BYTES_CAP;
}

/** The record the check of these bytes is kept under (named by their sha256 only). */
export function cloudUploadCheckFile(sha256: string) {
  return { filename: `${sha256}.upload`, subfolder: '', type: 'input' };
}

/**
 * What the held lists and the stored refusals say of this content, for this account: 'adult' (it
 * stays), 'waiting' (it waits for its check, or for a review), or null (nothing). Throws when a
 * list
 * can't be read.
 */
function contentHeld(userId: string | null, sha256: string): 'adult' | 'waiting' | null {
  const ref = { sha256 };
  const index = adultHeldIndexFor(userId);
  if (index.unreadable) return 'adult';
  // Held by content (a held take's bytes, or these bytes' own check withheld them).
  if (index.held(ref) && !heldForPictureCheckOnly(index, ref)) return 'adult';
  // The install's other lists, by content. One that can't be read throws: it doesn't go.
  const elsewhere = adultHeldContentElsewhere(userId)?.(sha256);
  if (elsewhere) return elsewhere === 'withheld' ? 'adult' : 'waiting';
  // The stored answers about these bytes come first.
  if (refusedContents().has(sha256)) return 'adult';
  // An answer that waits for a review stands for the content.
  return contentWaitsForPerson(sha256) ? 'waiting' : null;
}

const checkKeyOf = (sha256: string) =>
  untracedCheckKey(adultFileKey(cloudUploadCheckFile(sha256)) ?? '', CLOUD_UPLOAD_CHECK_SCOPE);

/** Did the full check pass this content, on every question it needs? */
function passedAsSent(sha256: string, need: { full: boolean; bare: boolean }): boolean {
  const key = adultFileKey(cloudUploadCheckFile(sha256));
  return stillAnswered(key ? readGateVerdict(gateKeyOf(key), sha256) : null, need);
}

/**
 * What a film or package holds that was sent inside its request, known by its hash: may the film
 * go, by the answers on record now? No check is asked for here. 'again': one still needs its check,
 * which it gets when the film is cut again. What can't be read waits. Never throws.
 */
export function storedContentsLeaving(
  userId: string | null,
  contents: readonly string[]
): 'go' | 'waiting' | 'again' | 'adult' {
  try {
    const index = adultHeldIndexFor(userId);
    const said = contents.map(sha256 => {
      const held = contentHeld(userId, sha256);
      if (held) return held;
      const row = readStoredFileCheck(checkKeyOf(sha256), sha256);
      if (row && isEarlierAgePass(row))
        return untracedCheckWaiting(checkKeyOf(sha256), sha256) ? 'waiting' : 'again';
      const state = row?.state;
      if (state === 'withheld') return 'adult';
      const need = contentFullCheck(sha256);
      if (need.asks && !need.passed && !passedAsSent(sha256, need)) {
        return need.runs || untracedCheckWaiting(checkKeyOf(sha256), sha256) ? 'waiting' : 'again';
      }
      // A pass of this very content counts.
      if (state === 'clear' && passedAsSent(sha256, need)) return 'go';
      return state === 'pending' || index.held({ sha256 }) ? 'waiting' : 'go';
    });
    return (['adult', 'again', 'waiting'] as const).find(each => said.includes(each)) ?? 'go';
  } catch (error) {
    console.error('[file-owner] what was sent inside a film could not be asked about:', error);
    return 'waiting';
  }
}

/**
 * May these uploaded bytes go to a cloud engine? 'go', 'waiting' (their check runs; ask again),
 * or 'adult' (withheld). Never throws: what can't be answered waits.
 */
export async function cloudUploadBytesLeaving(input: {
  userId: string | null;
  bytes: Uint8Array;
  mime?: string;
}): Promise<'go' | 'waiting' | 'adult'> {
  try {
    const sha256 = sha256Hex(input.bytes);
    const held = contentHeld(input.userId, sha256);
    if (held) return held;
    // The e2e harness's words-only switch: nothing is read or held (as for an untraced file).
    if (!nudityClassifierEnabled()) return 'go';

    const file = cloudUploadCheckFile(sha256);
    const checkKey = checkKeyOf(sha256);
    let known: ReturnType<typeof readComfyFileCheck> = null;
    try {
      known = readComfyFileCheck(checkKey, sha256);
    } catch {
      known = null;
    }
    const need = contentFullCheck(sha256);
    const asks = need.asks && !need.passed;
    if (known?.state === 'clear' && (!asks || passedAsSent(sha256, need))) return 'go';
    // Withheld stays withheld: these records are never pruned (a later upload of the same bytes
    // is refused without another check).
    if (known?.state === 'withheld') return 'adult';

    const bytes = input.bytes;
    const queue = (read?: Awaited<ReturnType<typeof readPictureBytesNow>>) => {
      // Already queued or running (with its own bytes): it waits.
      if (untracedCheckWaiting(checkKey, sha256)) return 'waiting' as const;
      // No room for its bytes: it waits, not queued; a later retry queues it once there is room.
      if (heldBytes + bytes.byteLength > bytesCap) return 'waiting' as const;
      heldBytes += bytes.byteLength;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        heldBytes -= bytes.byteLength;
      };
      let state: ReturnType<typeof ensureUntracedFileCheck>;
      try {
        state = ensureUntracedFileCheck({
          file,
          sha256,
          mime: input.mime || 'image/png',
          engine: CLOUD_UPLOAD_CHECK_SCOPE,
          // The page can't be asked again for them: kept with the waiting check.
          load: async () => bytes,
          ...(asks ? { needsGate: need.full, bare: need.bare } : {}),
          ...(read ? { read } : {}),
          onDone: release,
        });
      } catch (error) {
        release();
        throw error;
      }
      // Not queued by this call (a check of it started lately, the queue is full): not kept.
      if (!untracedCheckWaiting(checkKey, sha256)) release();
      return state === 'clear' ? 'go' : state === 'withheld' ? 'adult' : 'waiting';
    };
    // Its check is running (or waits to be tried again): it waits.
    if (known?.state === 'pending') return queue();
    // It needs the full check.
    if (asks) return queue();

    // Its model isn't in place (missing, being fetched): not read now, so the upload isn't kept
    // waiting on a download; the background check reads it once it can.
    await refreshPictureCheckReady();
    if (pictureCheckNotReady()) return queue();
    const read = await readPictureBytesNow(bytes);
    if (read.flag === 'clean') {
      try {
        // The stored answer for these bytes counts.
        if (!writeFileCheckUnlessWithheld(checkKey, sha256, 'clear', nudityReadReason(read))) {
          return 'adult';
        }
      } catch {
        // read again on the next upload of these bytes
      }
      return 'go';
    }
    return queue(read);
  } catch (error) {
    console.error('[file-owner] an upload for a cloud engine could not be checked:', error);
    return 'waiting';
  }
}
