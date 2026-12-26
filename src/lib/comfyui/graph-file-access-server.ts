/**
 * The owner rule (file-access-server.ts) on a graph before it is queued: every file a node loads by
 * name (LoadImage, LoadImageMask, LoadImageOutput, LoadVideo, LoadAudio, the VHS loaders, and any
 * other loader node given a picture, clip or sound file name) must be one the work's reader may
 * open on /api/comfyui/view. Without this, a signed-in account could send POST /api/comfyui a graph
 * that loads another account's output (`their_00001_.png [output]`) or an untraced file, and get
 * it back as its own render.
 *
 * Nothing is fetched and nothing is queued for a refusal; it reads as "Not found." (a 404, as on
 * /api/comfyui/view: a refusal must not say the file exists). The adult verdict is not judged
 * here: ComfyUI reads the bytes, not the app; the render it makes is checked as every render is.
 *
 * The reader and the owner rule are file-access-server.ts's (comfyReaderForOwner,
 * comfyFileReadableBy), which file-read-server.ts re-exports.
 */

import { isAuthEnabled } from '@/lib/auth/store';
import { comfyFileReadableBy, comfyReaderForOwner, type ComfyReader } from './file-access-server';
import { currentComfyOwner } from './file-owner-server';
import { annotatedNameRef, graphFileNames } from './graph-file-names';

export type { ComfyReader };
export {
  graphFileNames,
  graphJobSources,
  graphSoundFiles,
  type GraphJobSources,
} from './graph-file-names';

/** The reader of the work in progress: the request's user, or the server job's recorded owner. */
export async function currentComfyReader(): Promise<ComfyReader> {
  if (!isAuthEnabled()) return { kind: 'local' };
  try {
    return comfyReaderForOwner(await currentComfyOwner());
  } catch {
    return null;
  }
}

/** A graph names a file it may not load. Answered as a plain 404 ("Not found."). */
export class ComfyGraphFileRefused extends Error {
  readonly status = 404;
  constructor() {
    super('Not found.');
    this.name = 'ComfyGraphFileRefused';
  }
}

/** By name too: a build can hold two copies of this module, and `instanceof` then fails. */
export function isComfyGraphFileRefused(error: unknown): error is ComfyGraphFileRefused {
  return (
    error instanceof ComfyGraphFileRefused ||
    (error instanceof Error && error.name === 'ComfyGraphFileRefused')
  );
}

/**
 * Before a graph is queued: may `reader` load every file it names? Throws ComfyGraphFileRefused
 * when not (nothing is fetched for it). Sign-in off and the operator's token: every file.
 */
export async function assertGraphFilesReadable(
  reader: ComfyReader,
  graph: Record<string, unknown> | null | undefined,
  options: {
    comfyUrl: string;
    fetchImpl?: typeof fetch;
    /**
     * Input files this same request staged in ComfyUI itself ("subfolder/name" as the upload
     * answered): the request's own, whether or not an owner record was written (a stage through
     * the Castcut pack's route writes none). Never a name a page sent.
     */
    ownStagedInputs?: readonly string[];
  }
): Promise<void> {
  if (reader && reader.kind !== 'user') return;
  const staged = new Set<string>();
  for (const name of options.ownStagedInputs ?? []) {
    const ref = annotatedNameRef(name.trim());
    if (ref?.type === 'input') staged.add(`${ref.subfolder}/${ref.filename}`);
  }
  const names = graphFileNames(graph).filter(
    name =>
      !(name.ref?.type === 'input' && staged.has(`${name.ref.subfolder}/${name.ref.filename}`))
  );
  if (names.length === 0) return;
  if (!reader) throw new ComfyGraphFileRefused();
  const access = {
    comfyUrl: options.comfyUrl,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  };
  for (const name of names) {
    if (!name.ref) throw new ComfyGraphFileRefused();
    if (!(await comfyFileReadableBy(reader, name.ref, access))) {
      throw new ComfyGraphFileRefused();
    }
  }
}
