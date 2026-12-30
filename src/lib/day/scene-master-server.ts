/** A shot cut from its scene's master and given its detail back (scene-master.ts), in ComfyUI. */

import 'server-only';
import { renderSeed } from '../comfyui/test-seed';

import { randomInt } from 'node:crypto';
import type { ReadFrom } from '../adult/read-from-server';
import { linkToolOutput } from '@/lib/adult/tool-output-server';
import {
  sha256Hex,
  uploadComfyInputContent,
  type UploadedFile,
  type UploadMadeFrom,
} from '../comfyui/comfy-input-upload-server';
import {
  comfyBaseUrl,
  readComfyImageGraph,
  runComfyUtilityGraph,
  type ComfyImageRef,
} from '../comfyui/comfy-utility-graph-server';
import { locateFacesInComfy } from '../face/locate-server';
import {
  buildShotReframeGraph,
  reframeSourceOf,
  SHOT_REFRAME_SAVE_NODE,
  shotReframeRect,
  shotReframeRectForFaces,
} from '../pose/shot-reframe';
import { fetchFilmShotBytes } from '../video/shot-fetch';
import {
  buildMasterCutDetailGraph,
  masterGraphSources,
  pngSize,
  type MasterCut,
} from './scene-master';

export type MasterCutResult =
  | { available: true; image: ComfyImageRef; plain?: true }
  | {
      available: false;
      reason: string;
      /** The master has no Qwen-Image 2.1 settings to give the cut its detail back. */
      noDetail?: true;
    };

const firstImage = (entry: { outputs?: Record<string, unknown> }) => {
  for (const output of Object.values(entry.outputs ?? {})) {
    const image = (output as { images?: ComfyImageRef[] }).images?.[0];
    if (image?.filename) return image;
  }
  return undefined;
};

export async function cutShotFromMaster(input: {
  masterUrl: string;
  masterEntryId?: string;
  cut: MasterCut;
  comfyUrl?: string;
  userId?: string | null;
  requestOrigin?: string;
  /**
   * A master with no detail-pass settings: cut plain (softer) when asked; otherwise not cut, and
   * said — a plain crop isn't made behind your back (the after-release list, 2026-11-18).
   */
  plain?: boolean;
  /** The request's signal: aborted, this run's prompt is taken off ComfyUI's queue. */
  signal?: AbortSignal;
  /**
   * Called with each file this cut puts in ComfyUI (the master and the plain crop as staged, the
   * plain crop and the detailed cut as written) as soon as it is known — before anything else can
   * fail or the page go away — so the caller links it to its master's adult hold whatever happens
   * next. `master`: the content hash of the master as read. A throw stops the cut.
   */
  onOutput?: (image: ComfyImageRef, master: { sha256: string; readFrom: ReadFrom | null }) => void;
  /** Told each ComfyUI job it queues (the crop, the detail pass), as soon as it is queued. */
  onQueued?: (promptId: string) => void;
}): Promise<MasterCutResult> {
  const baseUrl = comfyBaseUrl(input.comfyUrl);
  const fetched = await fetchFilmShotBytes({
    url: input.masterUrl,
    entryId: input.masterEntryId,
    userId: input.userId,
    requestOrigin: input.requestOrigin,
  }).catch(() => null);
  if (!fetched?.buffer.byteLength)
    return { available: false, reason: 'The master could not be read.' };
  const { readFrom } = fetched;
  const master = { sha256: sha256Hex(new Uint8Array(fetched.buffer)), readFrom };
  // Held while the master is, and so is the cut made from either copy.
  const madeFromMaster: UploadMadeFrom = {
    link: (file: UploadedFile) => {
      const source = {
        url: input.masterUrl,
        entryId: input.masterEntryId,
        bytes: fetched.buffer,
        readFrom,
      };
      try {
        linkToolOutput(input.userId, source, [file]);
      } catch (error) {
        console.error('[scene-master] a copy could not be tied to its wide:', error);
        throw new Error('it could not be recorded as made from its wide', { cause: error });
      }
    },
  };
  const staged = await uploadComfyInputContent({
    baseUrl,
    bytes: new Uint8Array(fetched.buffer),
    filename: 'castcut-scene-master.png',
    mimeType: 'image/png',
    madeFrom: madeFromMaster,
  });
  const stagedName = staged.subfolder ? `${staged.subfolder}/${staged.name}` : staged.name;
  const ref: ComfyImageRef = { filename: staged.name, subfolder: staged.subfolder, type: 'input' };
  input.onOutput?.(ref, master);
  const graph = await readComfyImageGraph(baseUrl, ref);
  // The picture's own size when its graph doesn't say (a face finish): the cut needs only that.
  const size = reframeSourceOf(graph)?.size ?? pngSize(new Uint8Array(fetched.buffer));
  if (!size) return { available: false, reason: 'The master is not a picture Castcut can read.' };
  const source = { size };
  // She is on the left, the other on the right (script-shots.ts poseLead).
  const faces = (
    await locateFacesInComfy({
      imageName: stagedName,
      comfyUrl: input.comfyUrl,
      signal: input.signal,
    })
  )
    .filter(face => face.width > 0 && face.height > 0)
    .sort((a, b) => a.x - b.x);
  if (!faces.length) return { available: false, reason: 'No face was found in the master.' };
  const face = input.cut.who === 'partner' ? faces[faces.length - 1]! : faces[0]!;
  const rect =
    input.cut.who === 'both'
      ? faces.length >= 2
        ? shotReframeRectForFaces(source.size, faces, input.cut.shot)
        : null
      : shotReframeRect(source.size, face, input.cut.shot);
  let cutName = stagedName;
  let plainCut: ComfyImageRef | undefined;
  if (rect) {
    const cropped = await runComfyUtilityGraph({
      baseUrl,
      label: 'scene-master-cut',
      signal: input.signal,
      onQueued: input.onQueued,
      // Written before the page went away: returned (and linked), not dropped.
      keepResultOnAbort: true,
      timeoutMs: 120_000,
      prompt: buildShotReframeGraph({ stillName: stagedName, rect, size: source.size }),
      read: entry =>
        (entry.outputs?.[SHOT_REFRAME_SAVE_NODE] as { images?: ComfyImageRef[] } | undefined)
          ?.images?.[0],
    });
    const image = cropped.result;
    if (!image?.filename) return { available: false, reason: 'The cut made no picture.' };
    input.onOutput?.(image, master);
    plainCut = image;
    // The crop, as an input the detail pass loads.
    const view = new URLSearchParams({
      filename: image.filename,
      subfolder: image.subfolder ?? '',
      type: image.type ?? 'output',
    });
    const bytes = await fetch(`${baseUrl}/view?${view.toString()}`)
      .then(async response => (response.ok ? new Uint8Array(await response.arrayBuffer()) : null))
      .catch(() => null);
    if (!bytes) return { available: false, reason: 'The cut could not be read back.' };
    const up = await uploadComfyInputContent({
      baseUrl,
      bytes,
      filename: 'castcut-scene-master-cut.png',
      mimeType: 'image/png',
      madeFrom: madeFromMaster,
    });
    input.onOutput?.({ filename: up.name, subfolder: up.subfolder, type: 'input' }, master);
    cutName = up.subfolder ? `${up.subfolder}/${up.name}` : up.name;
  }
  const seed = renderSeed('scene-master', { roll: () => randomInt(1, 2 ** 31 - 1) });
  let detail = graph ? buildMasterCutDetailGraph(graph, cutName, seed) : null;
  // A face-finished master: the still it finished carries the Qwen-Image 2.1 graph (its models
  // and the two faces) — two finishes back at most (his face, then hers). The cut is still taken
  // from the finished master.
  let sources = detail ? [] : masterGraphSources(graph);
  for (let hop = 0; hop < 2 && !detail && sources.length; hop += 1) {
    const next: string[] = [];
    for (const source of sources) {
      const slash = source.lastIndexOf('/');
      const earlier = await readComfyImageGraph(baseUrl, {
        filename: slash >= 0 ? source.slice(slash + 1) : source,
        subfolder: slash >= 0 ? source.slice(0, slash) : '',
        type: 'input',
      }).catch(() => null);
      detail = earlier ? buildMasterCutDetailGraph(earlier, cutName, seed) : null;
      if (detail) break;
      // Only the still a finish worked on (its first picture), not the face it was given.
      next.push(...masterGraphSources(earlier).slice(0, 1));
    }
    sources = next;
  }
  if (!detail) {
    // No Qwen-Image 2.1 graph here or in what it finished: a plain cut only when asked for.
    if (!input.plain || !plainCut) {
      return {
        available: false,
        noDetail: true,
        reason:
          'its master has no Qwen-Image 2.1 settings to give the cut its detail back (a plain cut is softer)',
      };
    }
    return { available: true, image: plainCut, plain: true };
  }
  const run = await runComfyUtilityGraph({
    baseUrl,
    label: 'scene-master-detail',
    signal: input.signal,
    onQueued: input.onQueued,
    keepResultOnAbort: true,
    timeoutMs: 10 * 60_000,
    priority: 'queue',
    prompt: detail,
    read: firstImage,
  });
  if (!run.result) return { available: false, reason: 'The detail pass made no picture.' };
  input.onOutput?.(run.result, master);
  return { available: true, image: run.result };
}
