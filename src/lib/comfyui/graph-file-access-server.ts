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
import type { ComfyFileRef } from '@/lib/sqlite/comfy-file-owners';
import {
  normalizeComfyViewType,
  sanitizeComfyViewFilename,
  sanitizeComfyViewSubfolder,
} from '@/lib/server/url-safety';
import { comfyFileReadableBy, comfyReaderForOwner, type ComfyReader } from './file-access-server';
import { currentComfyOwner } from './file-owner-server';
import { parseComfyInputName } from './comfy-input-presence';

export type { ComfyReader };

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

/** A loader node's file value that is a picture, clip or sound (not a model's .safetensors). */
const MEDIA_NAME =
  /\.(png|jpe?g|webp|gif|bmp|tiff?|avif|heic|exr|mp4|webm|mov|mkv|avi|m4v|wav|mp3|flac|ogg|m4a|aac|opus)(\s*\[(input|output|temp)\])?$/i;
const LOADER_CLASS = /load/i;
const PLACEHOLDER = /^\{\{[A-Z0-9_]+\}\}$/;

/** One file a graph names: a ComfyUI ref, or `null` for a name no ComfyUI file can have. */
type GraphFileName = { ref: ComfyFileRef | null; raw: string };

/** A ComfyUI `/view` address (ComfyUI's own, or the app's) a loader node was given. */
function viewAddressRef(raw: string): ComfyFileRef | null | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (!/^(?:.*\/)?(?:api\/)?(?:comfyui\/)?view\/?$/.test(url.pathname.replace(/^\/+/, ''))) {
    return undefined;
  }
  const filename = url.searchParams.get('filename');
  if (!filename?.trim()) return undefined;
  try {
    return {
      filename: sanitizeComfyViewFilename(filename),
      subfolder: sanitizeComfyViewSubfolder(url.searchParams.get('subfolder') ?? ''),
      type: normalizeComfyViewType(url.searchParams.get('type')?.trim() || 'output'),
    };
  } catch {
    return null;
  }
}

/** A loader's file name as ComfyUI reads it ("sub/name.png [output]"), checked as /view checks it. */
function annotatedNameRef(raw: string): ComfyFileRef | null {
  const parsed = parseComfyInputName(raw);
  if (!parsed) return null;
  try {
    return {
      filename: sanitizeComfyViewFilename(parsed.filename),
      subfolder: sanitizeComfyViewSubfolder(parsed.subfolder),
      type: normalizeComfyViewType(parsed.type),
    };
  } catch {
    return null;
  }
}

/** comfy-input-presence.ts INPUT_FIELDS (not exported there): the known loaders' file field. */
const KNOWN_LOADER_FIELDS: Record<string, string> = {
  LoadImage: 'image',
  LoadImageMask: 'image',
  LoadImageOutput: 'image',
  LoadVideo: 'file',
  LoadAudio: 'audio',
  VHS_LoadVideo: 'video',
  VHS_LoadAudioUpload: 'audio',
};

/**
 * Every file a graph loads by name: the known loaders' file field (whatever it holds), and any
 * other loader node's string input that names a picture, clip or sound, or a `/view` address. A
 * name no ComfyUI file can have ('..', an absolute path) has a null ref. Pure.
 */
export function graphFileNames(graph: Record<string, unknown> | null | undefined): GraphFileName[] {
  const found = new Map<string, GraphFileName>();
  const add = (raw: string, ref: ComfyFileRef | null) => {
    const key = ref ? `${ref.type}/${ref.subfolder}/${ref.filename}` : `!${raw}`;
    if (!found.has(key)) found.set(key, { ref, raw });
  };
  const named = (raw: string) => {
    // A placeholder nothing filled ("{{INPUT_IMAGE}}") names no file: ComfyUI refuses the graph.
    if (PLACEHOLDER.test(raw)) return;
    const address = viewAddressRef(raw);
    add(raw, address !== undefined ? address : annotatedNameRef(raw));
  };
  for (const node of Object.values(graph ?? {})) {
    if (!node || typeof node !== 'object') continue;
    const { class_type: classType, inputs } = node as {
      class_type?: unknown;
      inputs?: Record<string, unknown>;
    };
    if (typeof classType !== 'string') continue;
    const field = KNOWN_LOADER_FIELDS[classType];
    if (field) {
      const value = inputs?.[field];
      if (typeof value === 'string' && value.trim()) named(value.trim());
      continue;
    }
    if (!LOADER_CLASS.test(classType)) continue;
    for (const value of Object.values(inputs ?? {})) {
      if (typeof value !== 'string') continue;
      const raw = value.trim();
      if (!raw) continue;
      const address = viewAddressRef(raw);
      if (address !== undefined) add(raw, address);
      else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && MEDIA_NAME.test(raw)) {
        add(raw, annotatedNameRef(raw));
      }
    }
  }
  return [...found.values()];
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
