/**
 * Server: what a sound is made from, for the sounds the app writes itself (a voice sample, a read
 * line, a line fitted to a clip). A sound made from one that has a record follows it; your own
 * recording, music and the built-in voices have none and are left alone.
 */

import type { ToolOutputSource } from '../adult/tool-output-server';
import type { UploadedFile, UploadMadeFrom } from '../comfyui/comfy-input-upload-server';
import type { ComfyFileRef } from '../sqlite/comfy-file-owners';

/** A read line whose source couldn't be recorded: it isn't kept, and the read says so. */
export class LineNotRecordedError extends Error {
  constructor(options?: ErrorOptions) {
    super(
      'The line wasn’t kept: what its voice was made from could not be recorded. Try again.',
      options
    );
    this.name = 'LineNotRecordedError';
  }
}

/** A ComfyUI file's address in the app. */
export const comfyFileAddress = (file: ComfyFileRef): string =>
  `/api/comfyui/view?${new URLSearchParams({
    filename: file.filename ?? '',
    subfolder: file.subfolder ?? '',
    type: file.type || 'input',
  }).toString()}`;

async function hasSource(file: ComfyFileRef): Promise<boolean> {
  const [{ soundHasSource }, { currentComfyReader }] = await Promise.all([
    import('../comfyui/graph-job-sources-server'),
    import('../comfyui/graph-file-access-server'),
  ]);
  return soundHasSource(await currentComfyReader(), file, comfyFileAddress(file));
}

/**
 * For uploadComfyInputContent: a line made from `sound` (a ComfyUI file, and its bytes), recorded
 * as made from it when that has a record itself. LineNotRecordedError when it can't be written:
 * nothing is sent then.
 */
export async function madeFromSound(
  sound: ComfyFileRef,
  bytes: Uint8Array
): Promise<UploadMadeFrom> {
  if (!(await hasSource(sound))) return 'sound only';
  return {
    link: async (file: UploadedFile) => {
      try {
        const [{ linkToolOutput }, { adultListOwner, currentComfyOwner }] = await Promise.all([
          import('../adult/tool-output-server'),
          import('../comfyui/file-owner-server'),
        ]);
        const owner = adultListOwner(await currentComfyOwner());
        linkToolOutput(owner || null, { url: comfyFileAddress(sound), bytes, readFrom: null }, [
          file,
        ]);
      } catch (error) {
        console.error('[read-line] a line was not linked to its source:', error);
        throw new LineNotRecordedError({ cause: error });
      }
    },
  };
}

/**
 * A read whose job loaded `sample`: `track`, its result, was linked to it as the job landed. When
 * the sample has a record and that link isn't there, the line isn't kept (LineNotRecordedError):
 * a sound gets no check of its own that would hold it.
 */
export async function assertReadRecorded(sample: ComfyFileRef, track: ComfyFileRef): Promise<void> {
  if (!(await hasSource(sample))) return;
  const [{ adultFileLinkedInAny }, { currentComfyReader }] = await Promise.all([
    import('../sqlite/adult-held'),
    import('../comfyui/graph-file-access-server'),
  ]);
  const reader = await currentComfyReader();
  const owner = reader?.kind === 'user' ? reader.id : null;
  if (!adultFileLinkedInAny([owner], track)) throw new LineNotRecordedError();
}

/** The whole content hash the app noted for a file it wrote; null when it isn't known. */
async function writtenHash(file: ComfyFileRef): Promise<string | null> {
  try {
    const [{ adultFileKey }, { readComfyInputSha }] = await Promise.all([
      import('../gallery/adult-check'),
      import('../sqlite/comfy-file-owners'),
    ]);
    const key = adultFileKey(file);
    return key ? readComfyInputSha(key) : null;
  } catch {
    return null;
  }
}

/** The sounds the app names by their content (comfy-input-name.ts), as each is uploaded. */
const APP_SOUNDS = [
  'castcut-line.wav',
  'castcut-line-fit.wav',
  'castcut-voice.wav',
  'castcut-voice-anchor.mp4',
];

/** What a sound sent as bytes (a recording picked in the page) is made from: itself, and appSoundsIn. */
export async function knownSoundSources(bytes: Uint8Array): Promise<ToolOutputSource[]> {
  return [{ bytes, readFrom: null }, ...((await appSoundsIn(bytes)) ?? [])];
}

/**
 * Bytes the server was sent that are one of the app's own sounds: that file, when it has a record,
 * known by the content the app named it by. Null for any other sound.
 */
export async function appSoundsIn(bytes: Uint8Array): Promise<ToolOutputSource[] | null> {
  const [{ contentAddressedInputName }, { sha256Hex }] = await Promise.all([
    import('../comfyui/comfy-input-name'),
    import('../comfyui/comfy-input-upload-server'),
  ]);
  const hash = sha256Hex(bytes);
  const sources: ToolOutputSource[] = [];
  for (const name of APP_SOUNDS) {
    const file = { filename: contentAddressedInputName(name, hash), subfolder: '', type: 'input' };
    // The whole hash is noted as the app writes the file.
    const written = await writtenHash(file);
    if (written && written !== hash) continue;
    if (await hasSource(file)) sources.push({ url: comfyFileAddress(file), bytes, readFrom: null });
  }
  return sources.length > 0 ? sources : null;
}

/** A picked sound kept as a new Gallery file couldn't be recorded: it isn't kept, and that is said. */
export const PICKED_SOUND_NOT_RECORDED =
  'The sound wasn’t kept: what it was made from could not be recorded. Try again.';

/**
 * A sound picked for a film, about to be kept as a Gallery file: when its bytes are one of the
 * app's own sounds with a record, or a clip the server knows (recordingSources), the copy is
 * linked to that first. Any other sound gets no record. Throws when the link can't be written:
 * nothing is kept then.
 */
export async function recordPickedSound(
  userId: string | null,
  entryId: string,
  bytes: Uint8Array
): Promise<void> {
  const sources = await recordingSources(bytes);
  if (!sources) return;
  const [{ recordAdultKeptCopy }, { sha256Hex }, { cloudUploadCheckFile }] = await Promise.all([
    import('../sqlite/adult-held'),
    import('../comfyui/comfy-input-upload-server'),
    import('../adult/cloud-upload-check-server'),
  ]);
  const sha256 = sha256Hex(bytes);
  for (const { url } of sources) {
    if (!url) {
      // A clip is known by its content alone: the name its check goes by.
      recordAdultKeptCopy(userId, entryId, { file: cloudUploadCheckFile(sha256), sha256 });
      continue;
    }
    const query = new URL(url, 'http://castcut.local').searchParams;
    recordAdultKeptCopy(userId, entryId, {
      file: {
        filename: query.get('filename')!,
        subfolder: query.get('subfolder') ?? '',
        type: query.get('type') ?? 'input',
      },
      sha256,
    });
  }
}

/**
 * What a recording of your own is made from: the app's own sound it is, or the clip it is when the
 * server knows that content already (a hold, a stored check or a link names it). Null for any
 * other: a recording gets no record. A list that can't be read counts as naming it.
 */
export async function recordingSources(bytes: Uint8Array): Promise<ToolOutputSource[] | null> {
  const sounds = await appSoundsIn(bytes);
  if (sounds) return sounds;
  const [{ contentIsKnown }, { sha256Hex }, { hasPictureTrack }] = await Promise.all([
    import('../adult/known-content-server'),
    import('../comfyui/comfy-input-upload-server'),
    import('./picture-track-server'),
  ]);
  if (!contentIsKnown(sha256Hex(bytes))) return null;
  return (await hasPictureTrack(bytes)) ? [{ bytes, readFrom: null }] : null;
}
