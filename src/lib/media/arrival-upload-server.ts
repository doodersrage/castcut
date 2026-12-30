import { apiError } from '../api/response';
import { arrivePicture, pictureKey, type ArrivalReport } from './arrival-server';
import { isServerStorageEnabled } from '../storage/server-storage';
import { recordArrival } from './arrival-record-server';
import { recordPictureVersions } from '../sqlite/picture-versions';

/**
 * An engine upload route's picture made ready (arrival-server.ts) and what was done recorded: a
 * cloud engine gets the working copy — upright, sRGB, personal metadata removed — never the
 * original bytes; a local engine (Diffusers) the same without the metadata step.
 */
export async function arriveEngineUpload(
  file: { bytes: Buffer; mimeType?: string; filename?: string },
  options: { forCloud: boolean }
): Promise<{ bytes: Buffer; mimeType?: string; filename?: string; arrival?: ArrivalReport }> {
  const arrived = await arrivePicture(file.bytes, { forCloud: options.forCloud });
  if (!arrived.changed && !arrived.report.unconvertedProfile) return file;
  if (arrived.changed) {
    // What a check says of the one holds for the other. Not recorded: it throws, nothing is sent.
    recordPictureVersions(pictureKey(file.bytes), pictureKey(arrived.bytes));
    if (options.forCloud) await stopRefusedVersion(pictureKey(file.bytes));
  }
  await recordArrival([pictureKey(file.bytes), pictureKey(arrived.bytes)], arrived.report);
  return {
    bytes: arrived.bytes,
    mimeType: arrived.mimeType ?? file.mimeType,
    filename:
      arrived.mimeType === 'image/jpeg' && file.filename
        ? file.filename.replace(/\.[^.]+$/, '.jpg')
        : file.filename,
    arrival: arrived.report,
  };
}

/** A picture that stays, found as it was made ready for a cloud engine: answered as the check does. */
class UploadStaysError extends Error {}

/** An engine upload that failed, as its route answers it. `fallback`: for an error without words. */
export function engineUploadFailed(error: unknown, fallback: string): Response {
  const message = error instanceof Error ? error.message : fallback;
  if (error instanceof UploadStaysError) return apiError(message, 409);
  const theirs = /required|empty|must be|too large|12mb|invalid/i.test(message);
  return apiError(message, theirs ? 400 : 502);
}

/**
 * The bytes sent up were asked about before they were made ready. Now it is known which picture they
 * are a version of: refused, held or waiting under that, nothing is sent. Throws then, and when it
 * can't be read.
 */
async function stopRefusedVersion(sha256: string): Promise<void> {
  if (!isServerStorageEnabled()) return;
  const { contentsThatStay } = await import('../adult/server-verdict-server');
  const { waitsByAnotherVersion } = await import('../adult/untraced-file-check-server');
  const { adultHeldIndexAllOwners } = await import('../sqlite/adult-held');
  const { heldForPictureCheckOnly } = await import('../adult/untraced-waiting');
  const index = adultHeldIndexAllOwners();
  // (One that only waits for its own check was asked about just now.)
  const held = index.held({ sha256 }) && !heldForPictureCheckOnly(index, { sha256 });
  if (index.unreadable || held || contentsThatStay().has(sha256) || waitsByAnotherVersion(sha256)) {
    const { adultHeldUploadMessage } = await import('../gallery/adult-check');
    throw new UploadStaysError(adultHeldUploadMessage());
  }
}
