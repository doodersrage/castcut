/**
 * Server-only: "Fix an area" (fix-area.ts) in ComfyUI — prepare the masks and the grey-filled
 * still, queue one masked re-render per seed on the still's own graph, and read the results.
 */

import { renderSeed } from '../comfyui/test-seed';
import sharp from 'sharp';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
import { noteComfyJobOutputs, noteQueuedComfyJob } from '@/lib/comfyui/file-owner-server';
import { assertGraphFilesReadable, type ComfyReader } from '@/lib/comfyui/graph-file-access-server';
import {
  comfyBaseUrl,
  comfyRunErrorMessage,
  parseComfyViewRef,
  readComfyImageGraph,
  stageComfyImageAsInput,
  type ComfyHistoryEntry,
  type ComfyImageRef,
} from '@/lib/comfyui/comfy-utility-graph-server';
import {
  buildFixAreaGraph,
  FIX_AREA_CANDIDATES,
  findFixAreaIdentityImages,
  fixAreaSeeds,
  resolveFixAreaRun,
  type FixAreaMode,
  type FixAreaReference,
} from '@/lib/edit/fix-area';
import { buildFixAreaMasks, fillMaskedGrey, type FixAreaFeather } from '@/lib/edit/fix-area-mask';
import { locateFaceInComfy } from '@/lib/face/locate-server';
import { computeFaceBoxCropRect } from '@/lib/face/portrait-face-crop';
import { COMFY_RUN_READ_MS } from '@/lib/comfyui/read-limits';
import {
  hashedSource,
  linkToolOutput,
  sourceRefs,
  type ToolOutputSource,
} from '@/lib/adult/tool-output-server';
import { linkAdultJobOutputs, recordAdultJobSources } from '@/lib/sqlite/adult-held';
import { noteToolJob } from '@/lib/sqlite/tool-jobs';

/** ComfyUI client id of fix jobs (the queue shows them as the app's). */
export const FIX_AREA_CLIENT_ID = 'castcut-fix-area';

/** A painted area smaller than this (pixels at the still's size) is treated as no paint. */
const MIN_PAINTED_PIXELS = 16;

export type FixAreaQueueResult =
  | {
      available: true;
      jobs: Array<{ promptId: string; seed: number }>;
      reference: FixAreaReference;
      denoise: number;
      /** Painted share of the picture (0–1). */
      coverage: number;
      /** Fix the face: the Cast face went in as the identity reference. */
      identity: boolean;
      /** Why not, when it did not (no face picture in the graph, an engine that reads no images). */
      identityNote?: string;
    }
  | { available: false; reason: string };

function normalizeFeather(value: unknown): FixAreaFeather | undefined {
  return value === 'narrow' || value === 'guided' || value === 'wide' ? value : undefined;
}

/**
 * Fix the face: the Cast face crop as a ComfyUI input name — the caller's face picture, else
 * the face crop the still's own graph used, else a face cut (InsightFace box, padded square)
 * from the plate the graph used. Null with a note when there is none.
 */
export async function resolveFaceReference(input: {
  baseUrl: string;
  graph: unknown;
  faceUrl?: string;
  /**
   * The caller's face picture, read for the asker (the owner rule and the adult verdict) and
   * staged from those bytes: never read straight from ComfyUI. Returns what it read, to link to.
   */
  readFace?: (ref: ComfyImageRef) => Promise<{ name: string; bytes: Uint8Array }>;
}): Promise<{ name: string | null; note?: string; source?: ToolOutputSource }> {
  if (input.faceUrl) {
    const ref = parseComfyViewRef(input.faceUrl);
    if (ref && input.readFace) {
      const read = await input.readFace(ref);
      return {
        name: read.name,
        source: { url: viewUrlOf(ref), bytes: read.bytes, readFrom: null },
      };
    }
    if (ref) return { name: await stageComfyImageAsInput(input.baseUrl, ref, 'fix-area-face') };
  }
  const found = findFixAreaIdentityImages(input.graph);
  if (!found.face && !found.plate) {
    return { name: null, note: 'The still was made without a Cast picture.' };
  }
  const inputRef = (name: string): ComfyImageRef => {
    const slash = name.lastIndexOf('/');
    return {
      filename: slash >= 0 ? name.slice(slash + 1) : name,
      subfolder: slash >= 0 ? name.slice(0, slash) : '',
      type: 'input',
    };
  };
  const readInput = async (name: string) => {
    try {
      const bytes = await fetchComfyBytes(input.baseUrl, inputRef(name));
      const raw = await sharp(Buffer.from(bytes))
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return { ...raw, bytes };
    } catch {
      return null;
    }
  };
  const locate = (name: string, size: { width: number; height: number }) =>
    locateFaceInComfy({
      imageUrl: `/api/comfyui/view?${new URLSearchParams({ ...inputRef(name) }).toString()}`,
      width: size.width,
      height: size.height,
      comfyUrl: input.baseUrl,
    }).catch(() => null);
  // The face crop the still used — when it shows a face (a lying plate's old top-window crop
  // held only hair).
  if (found.face) {
    const crop = await readInput(found.face);
    if (crop) {
      const located = await locate(found.face, crop.info);
      if (located?.available && located.face) return { name: found.face };
      if (!located?.available) return { name: found.face };
    }
  }
  if (!found.plate) {
    return {
      name: null,
      note: "The still's face picture shows no face (an older top-of-plate crop).",
    };
  }
  // A whole plate: cut the face out of it (the padded square the Cast face crop uses).
  const plate = await readInput(found.plate);
  if (!plate) return { name: null, note: 'The plate the still used is no longer in ComfyUI.' };
  const located = await locate(found.plate, plate.info);
  if (!located?.available || !located.face) {
    return { name: null, note: 'No face was found on the plate the still used.' };
  }
  const rect = computeFaceBoxCropRect(plate.info.width, plate.info.height, located.face);
  const crop = await sharp(Buffer.from(plate.data), {
    raw: { width: plate.info.width, height: plate.info.height, channels: 3 },
  })
    .extract({ left: rect.x, top: rect.y, width: rect.width, height: rect.height })
    .png()
    .toBuffer();
  const staged = await uploadComfyInputContent({
    baseUrl: input.baseUrl,
    bytes: new Uint8Array(crop),
    filename: 'fix-area-face.png',
    mimeType: 'image/png',
    timeoutMs: 30000,
    madeFrom: {
      sources: { url: viewUrlOf(inputRef(found.plate)), bytes: plate.bytes, readFrom: null },
    },
  });
  return { name: staged.subfolder ? `${staged.subfolder}/${staged.name}` : staged.name };
}

async function fetchComfyBytes(baseUrl: string, ref: ComfyImageRef): Promise<Uint8Array> {
  const params = new URLSearchParams({
    filename: ref.filename,
    subfolder: ref.subfolder,
    type: ref.type,
  });
  const response = await fetch(`${baseUrl}/view?${params.toString()}`, {
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) {
    throw new Error(`Could not read the still from ComfyUI (HTTP ${response.status}).`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * A picture the fix is made from, read for `reader` as /api/comfyui/view would serve it: the
 * owner rule, then the adult verdict (a withheld picture is refused: ComfyFileRefused). Never
 * straight from ComfyUI.
 */
async function readSourceFor(
  reader: ComfyReader,
  baseUrl: string,
  ref: ComfyImageRef
): Promise<Uint8Array> {
  // At run time: the reader is server-only, and this module's job reads run in tests without it.
  const { readComfyFileFor } = await import('@/lib/comfyui/file-read-server');
  const loaded = await readComfyFileFor(reader, ref, { comfyUrl: baseUrl }, async () => {
    const bytes = await fetchComfyBytes(baseUrl, ref);
    return { bytes };
  });
  if (!loaded) throw new Error('Could not read the still from ComfyUI.');
  return loaded.bytes;
}

const viewUrlOf = (ref: ComfyImageRef) =>
  `/api/comfyui/view?${new URLSearchParams({
    filename: ref.filename,
    subfolder: ref.subfolder ?? '',
    type: ref.type || 'output',
  }).toString()}`;

/** The adult list's owner for a reader: the signed-in user's, else the shared one (null). */
const adultOwnerOf = (reader: ComfyReader): string | null =>
  reader?.kind === 'user' ? reader.id : null;

/** A `data:image/…;base64,` URL's bytes, or null. */
export function decodeImageDataUrl(dataUrl: string): Buffer | null {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const bytes = Buffer.from(match[1]!.replace(/\s+/g, ''), 'base64');
  return bytes.length > 0 ? bytes : null;
}

async function pngFromRaw(pixels: Uint8Array, width: number, height: number, channels: 1 | 3) {
  return new Uint8Array(
    await sharp(Buffer.from(pixels), { raw: { width, height, channels } })
      .png({ compressionLevel: 6 })
      .toBuffer()
  );
}

/**
 * Prepare and queue the candidates. The still (`imageUrl`, a ComfyUI view URL) is the picture
 * as shown — the composite's base; its graph comes from `graphUrl` (the render the shown picture
 * came from, when that differs — a face-finished Day still) or the still itself, or `workflow`.
 */
export async function queueFixAreaInComfy(input: {
  imageUrl: string;
  graphUrl?: string;
  workflow?: unknown;
  /** The painted mask (white = fix) as a PNG data URL, any size — scaled to the still. */
  mask: string;
  text?: string;
  reference?: unknown;
  denoise?: unknown;
  seeds?: number[];
  candidates?: number;
  comfyUrl?: string;
  /** ComfyUI client id (harnesses tag their jobs). */
  clientId?: string;
  /** `face`: Fix the face — the Cast face crop goes in as the identity reference. */
  mode?: unknown;
  /** Fix the face: a ComfyUI view URL of the face picture to use (else found from the graph). */
  faceUrl?: string;
  /** The soft ramp's shape (the A/B harness; the default is what ships). */
  feather?: unknown;
  /**
   * Who asks (the route's comfyReaderOf). Every file the still's graph loads must be one they may
   * open, as on /api/comfyui (graph-file-access-server.ts): checked before anything is read from
   * the graph, and again on each graph built for ComfyUI. A refusal throws ComfyGraphFileRefused.
   */
  fileReader: ComfyReader;
}): Promise<FixAreaQueueResult> {
  const stillRef = parseComfyViewRef(input.imageUrl);
  if (!stillRef) return { available: false, reason: 'This picture is not a ComfyUI image.' };
  const maskBytes = decodeImageDataUrl(input.mask);
  if (!maskBytes) return { available: false, reason: 'Paint the area to fix first.' };
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const graphRef = input.graphUrl ? parseComfyViewRef(input.graphUrl) : null;
  // The graph ComfyUI embedded in the render first (exactly what ran), then the stored workflow.
  let graph: unknown = graphRef ? await readComfyImageGraph(baseUrl, graphRef) : null;
  if (!graph) graph = await readComfyImageGraph(baseUrl, stillRef);
  if (!graph && input.workflow && typeof input.workflow === 'object') {
    // The API graph itself, or wrapped as { prompt } (an object or ComfyUI's PNG text).
    let wrapped = (input.workflow as { prompt?: unknown }).prompt;
    if (typeof wrapped === 'string') {
      try {
        wrapped = JSON.parse(wrapped) as unknown;
      } catch {
        wrapped = undefined;
      }
    }
    graph = wrapped && typeof wrapped === 'object' ? wrapped : input.workflow;
  }
  if (!graph) {
    return {
      available: false,
      reason: 'ComfyUI kept no graph for this picture, so it cannot be re-rendered.',
    };
  }
  // The graph's own files (its face crop, plate, pose guide…): the asker's to load, before the
  // face path reads any of them or a fix is built on them. The page may send the graph itself.
  const checkGraph = (candidate: unknown, ownStagedInputs: readonly string[] = []) =>
    assertGraphFilesReadable(
      input.fileReader,
      candidate && typeof candidate === 'object' ? (candidate as Record<string, unknown>) : null,
      { comfyUrl: baseUrl, ownStagedInputs }
    );
  await checkGraph(graph);

  // The still as its asker may have it: a withheld one is refused here (ComfyFileRefused).
  const stillBytes = await readSourceFor(input.fileReader, baseUrl, stillRef);
  const still = await sharp(Buffer.from(stillBytes))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = still.info;
  const painted = await sharp(maskBytes)
    .flatten({ background: '#000000' })
    .resize(width, height, { fit: 'fill', kernel: 'nearest' })
    .greyscale()
    .raw()
    .toBuffer();
  const stillPixels = new Uint8Array(still.data);
  const masks = buildFixAreaMasks(
    new Uint8Array(painted),
    { width, height },
    { feather: normalizeFeather(input.feather), pixels: stillPixels, channels: 3 }
  );
  if (masks.area < MIN_PAINTED_PIXELS) {
    return { available: false, reason: 'Paint the area to fix first.' };
  }
  const mode: FixAreaMode = input.mode === 'face' ? 'face' : 'area';
  // An area: the grey fill at full denoise. The face: the still itself at half denoise (a grey
  // redraw lost the Cast — see FIX_AREA_FACE_REFERENCE). Harnesses may pick either.
  const { reference, denoise } = resolveFixAreaRun({
    mode,
    reference: input.reference,
    denoise: input.denoise,
  });
  const fill = fillMaskedGrey(stillPixels, masks.hard, 3);
  const PAINTED = { noPicture: 'a mask of the painted area' };
  const owner = adultOwnerOf(input.fileReader);
  // As stored: readSourceFor turns nothing.
  const stillSource = { url: input.imageUrl, bytes: stillBytes, readFrom: null };
  const upload = async (
    bytes: Uint8Array,
    filename: string,
    source: ToolOutputSource | { noPicture: string }
  ) => {
    const staged = await uploadComfyInputContent({
      baseUrl,
      bytes,
      filename,
      mimeType: 'image/png',
      timeoutMs: 30000,
      madeFrom: 'noPicture' in source ? source : { owner, sources: source },
    });
    return staged.subfolder ? `${staged.subfolder}/${staged.name}` : staged.name;
  };
  const face: { name: string | null; note?: string; source?: ToolOutputSource } =
    mode === 'face'
      ? await resolveFaceReference({
          baseUrl,
          graph,
          faceUrl: input.faceUrl,
          readFace: async ref => {
            const bytes = await readSourceFor(input.fileReader, baseUrl, ref);
            const source = { url: viewUrlOf(ref), bytes, readFrom: null };
            return { name: await upload(bytes, 'fix-area-face.png', source), bytes };
          },
        })
      : { name: null };
  // Staged from the bytes read above (the still's own extension kept), not copied by ComfyUI.
  const stillExt = /\.[A-Za-z0-9]{1,5}$/.exec(stillRef.filename)?.[0] ?? '.png';
  const [stillName, fillName, hardMaskName, softMaskName] = await Promise.all([
    stillRef.type === 'input'
      ? stageComfyImageAsInput(baseUrl, stillRef, 'fix-area-still')
      : upload(stillBytes, `fix-area-still${stillExt}`, stillSource),
    upload(await pngFromRaw(fill, width, height, 3), 'fix-area-fill.png', stillSource),
    upload(await pngFromRaw(masks.hard, width, height, 1), 'fix-area-mask-hard.png', PAINTED),
    upload(await pngFromRaw(masks.soft, width, height, 1), 'fix-area-mask-soft.png', PAINTED),
  ]);
  // What the fix is made from: the still, and the face picture it was fixed with. Its staged
  // copies (the still, the greyed-out still) and every candidate follow them: held while they are.
  const sources = [stillSource, ...(face.source ? [face.source] : [])];
  const asInput = (name: string) => {
    const slash = name.lastIndexOf('/');
    return {
      filename: slash >= 0 ? name.slice(slash + 1) : name,
      subfolder: slash >= 0 ? name.slice(0, slash) : '',
      type: 'input',
    };
  };
  linkToolOutput(owner, sources, [
    ...(stillRef.type === 'input' ? [] : [asInput(stillName)]),
    asInput(fillName),
    ...(face.source && face.name ? [asInput(face.name)] : []),
  ]);
  const jobSources = sourceRefs(sources.map(hashedSource));

  const count = Math.min(4, Math.max(1, Math.round(input.candidates ?? FIX_AREA_CANDIDATES)));
  const seeds =
    Array.isArray(input.seeds) && input.seeds.length > 0
      ? input.seeds.filter(seed => Number.isFinite(seed)).map(seed => Math.floor(seed) >>> 0)
      : // One 32-bit seed per draw, scaled back to [0, 1): exact, so unset it is Math.random as before.
        fixAreaSeeds(count, () => renderSeed('fix-area') / 2 ** 32);
  const jobs: Array<{ promptId: string; seed: number }> = [];
  let identity = false;
  for (const seed of seeds) {
    const built = buildFixAreaGraph(graph, {
      stillName,
      fillName,
      hardMaskName,
      softMaskName,
      seed,
      denoise,
      reference,
      text: input.text,
      mode,
      faceName: face.name,
    });
    identity = Boolean(built?.identity);
    if (!built) {
      return {
        available: false,
        reason:
          "This picture's graph has no sampler to re-render (a clip, an upload or a finishing pass).",
      };
    }
    // The exact graph posted: the checked graph's files plus the ones this request staged.
    await checkGraph(built.graph, [
      stillName,
      fillName,
      hardMaskName,
      softMaskName,
      ...(face.name ? [face.name] : []),
    ]);
    // Back to back at the front: the player is waiting on these.
    const queued = await fetch(`${baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: built.graph,
        client_id: input.clientId?.trim() || FIX_AREA_CLIENT_ID,
        front: true,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!queued.ok) {
      const text = await queued.text().catch(() => '');
      throw new Error(`Fix queue failed (HTTP ${queued.status}) ${text.slice(0, 200)}`);
    }
    const { prompt_id: promptId } = (await queued.json()) as { prompt_id?: string };
    if (!promptId) throw new Error('Fix queue returned no prompt id.');
    await noteQueuedComfyJob(promptId, baseUrl);
    jobs.push({ promptId, seed });
    // Its result is linked to the still when it lands (readFixAreaJob). Can't be recorded: the
    // fix fails, and a result that lands anyway is checked itself (adult/tool-output-check.ts).
    recordAdultJobSources(promptId, owner, jobSources);
    noteToolJob(promptId);
  }
  const identityNote =
    mode !== 'face'
      ? undefined
      : identity
        ? undefined
        : (face.note ??
          "This still's engine reads no reference pictures, so the face is redrawn from the prompt alone.");
  return {
    available: true,
    jobs,
    reference,
    denoise,
    coverage: masks.area / (width * height),
    identity,
    ...(identityNote ? { identityNote } : {}),
  };
}

export type FixAreaJobStatus =
  | { status: 'pending' | 'running' }
  | { status: 'done'; image: ComfyImageRef }
  | { status: 'error'; message: string }
  /** Not in history nor the queue (cancelled, or ComfyUI restarted). */
  | { status: 'missing' };

/** Where one fix job is. */
export async function readFixAreaJob(input: {
  promptId: string;
  comfyUrl?: string;
}): Promise<FixAreaJobStatus> {
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const promptId = input.promptId.trim();
  const response = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
    signal: AbortSignal.timeout(8000),
  });
  // A history or queue that didn't answer is not a gone job (#294): the route says 502 and the
  // page asks again (fix-area-client.ts), never "missing".
  if (!response.ok) throw new Error(`ComfyUI's history didn't answer (HTTP ${response.status}).`);
  const payload = (await response.json()) as Record<string, ComfyHistoryEntry>;
  const entry = payload[promptId];
  if (entry) {
    if (entry.status?.status_str === 'error') {
      const detail = comfyRunErrorMessage(entry);
      return {
        status: 'error',
        message: `The fix failed in ComfyUI${detail ? ` — ${detail}` : ''}.`,
      };
    }
    for (const output of Object.values(entry.outputs ?? {})) {
      const image = (output as { images?: ComfyImageRef[] }).images?.[0];
      if (image?.filename) {
        // Keep the history entry: a lost status reply after deleting it left a rendered take
        // "missing" forever (user report 2026-10-05: both takes rendered, neither shown).
        noteComfyJobOutputs(promptId, [image]);
        // Linked to the still it fixed before its address is handed out (a job with no record —
        // queued before the links — is checked itself: adult/tool-output-check.ts).
        linkAdultJobOutputs(promptId, [image]);
        return {
          status: 'done',
          image: {
            filename: image.filename,
            subfolder: image.subfolder ?? '',
            type: image.type ?? 'output',
          },
        };
      }
    }
    if (entry.status?.completed) {
      return { status: 'error', message: 'The fix produced no image.' };
    }
  }
  const queue = await fetch(`${baseUrl}/queue`, {
    signal: AbortSignal.timeout(COMFY_RUN_READ_MS),
  });
  if (!queue.ok) throw new Error(`ComfyUI's queue didn't answer (HTTP ${queue.status}).`);
  const data = (await queue.json()) as {
    queue_running?: unknown[][];
    queue_pending?: unknown[][];
  };
  if ((data.queue_running ?? []).some(item => item?.[1] === promptId)) {
    return { status: 'running' };
  }
  if ((data.queue_pending ?? []).some(item => item?.[1] === promptId)) {
    return { status: 'pending' };
  }
  return { status: 'missing' };
}

/** Drop fix jobs that have not started (Keep original before they ran). Never interrupts. */
export async function cancelFixAreaJobs(input: {
  promptIds: string[];
  comfyUrl?: string;
}): Promise<void> {
  const ids = input.promptIds.map(id => id.trim()).filter(Boolean);
  if (ids.length === 0) return;
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  await fetch(`${baseUrl}/queue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ delete: ids }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => undefined);
}
