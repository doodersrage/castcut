import { arrivePicture, pictureKey, type ArrivalReport } from './arrival-server';
import { recordArrival } from './arrival-record-server';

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
