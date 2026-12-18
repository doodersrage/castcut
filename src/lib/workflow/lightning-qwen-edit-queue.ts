/**
 * Qwen Edit reference-image wiring for the queue path: aligning
 * ReferenceLatent / VAEEncode / LoadImage chains to the target latent
 * size, pruning unresolved figure loaders, and the top-level
 * prepareQwenEditReferenceImagesForQueue orchestrator that
 * prepareLightningWorkflowForQueue calls.
 *
 * Extracted from workflow-lightning-queue.ts (which re-exports these
 * names to keep its public API unchanged, and imports the ones it
 * calls internally from prepareLightningWorkflowForQueue). The reverse
 * imports below (helpers/consts/types that stayed behind) are the only
 * coupling back to that file.
 */

import {
  type WorkflowNodeRecord,
  getLinkedNodeId,
  isNodeOutputRef,
  findVaeSourceRef,
  findPrimarySampler,
  disconnectQwenEditEncodeVae,
  wireQwenEditEncodeVisionImages,
  ensureQwenEmptyLatentForReferenceEdit,
  peelQwenReferenceLatentChain,
  ensureRefImageScaleNode,
  readEmptyLatentSize,
  QWEN_EDIT_ENCODE_TYPES,
  QWEN_EDIT_IMAGE_INPUT_KEYS,
  LOAD_IMAGE_TYPES,
} from './lightning-queue';
import type { WorkflowParamValues } from '../comfyui/config';
import { queuePictureLabel, queuePictureRoleFor, type QueuePictureRole } from './picture-roles';
import { isEditCapableModel, isBooguEditModel } from '../model/denoise-defaults';
import {
  normalizeInputImageFilenames,
  QWEN_EDIT_ENCODE_IMAGE_KEYS,
  QWEN_EDIT_ENCODER_IMAGE_SLOTS,
} from './load-image-bindings';

export function disconnectQwenEditReferenceImagesForTxt2Img(
  workflow: Record<string, unknown>,
  options?: { hasInputImage?: boolean; model?: string }
): {
  workflow: Record<string, unknown>;
  disconnectedNodeIds: string[];
} {
  if (options?.hasInputImage) {
    return { workflow, disconnectedNodeIds: [] };
  }

  const next = structuredClone(workflow) as Record<string, WorkflowNodeRecord>;
  const disconnectedNodeIds: string[] = [];
  const removedLoadImageIds = new Set<string>();

  for (const [nodeId, node] of Object.entries(next)) {
    if (!node?.inputs || !QWEN_EDIT_ENCODE_TYPES.has(node.class_type ?? '')) {
      continue;
    }
    let changed = false;
    for (const key of QWEN_EDIT_IMAGE_INPUT_KEYS) {
      if (key in node.inputs) {
        const linked = getLinkedNodeId(node.inputs[key]);
        if (linked && next[linked]?.class_type === 'LoadImage') {
          removedLoadImageIds.add(linked);
        }
        delete node.inputs[key];
        changed = true;
      }
    }
    if (changed) {
      disconnectedNodeIds.push(nodeId);
    }
    if ('vae' in (node.inputs ?? {})) {
      delete node.inputs!.vae;
      if (!changed) {
        disconnectedNodeIds.push(nodeId);
      }
    }
  }

  // Drop LoadImage nodes that only existed for edit refs (still validated by ComfyUI).
  for (const [nodeId, node] of Object.entries(next)) {
    if (node?.class_type !== 'LoadImage') {
      continue;
    }
    const stillReferenced = Object.values(next).some(other => {
      if (!other?.inputs || other === node) {
        return false;
      }
      return Object.values(other.inputs).some(value => getLinkedNodeId(value) === nodeId);
    });
    if (!stillReferenced || removedLoadImageIds.has(nodeId)) {
      if (!stillReferenced) {
        delete next[nodeId];
        disconnectedNodeIds.push(nodeId);
      }
    }
  }
  for (const nodeId of removedLoadImageIds) {
    const node = next[nodeId];
    if (!node) {
      continue;
    }
    // A LoadImage feeding the edit-encode node can also be shared by another node (e.g. a
    // ControlNet/FaceDetailer reusing the same reference image) — the loop above already
    // checks this and correctly keeps it. Re-check here too: deleting it unconditionally
    // would leave that other node pointing at a node ID that no longer exists, which fails
    // ComfyUI's prompt validation.
    const stillReferenced = Object.values(next).some(other => {
      if (!other?.inputs || other === node) {
        return false;
      }
      return Object.values(other.inputs).some(value => getLinkedNodeId(value) === nodeId);
    });
    if (stillReferenced) {
      continue;
    }
    delete next[nodeId];
    if (!disconnectedNodeIds.includes(nodeId)) {
      disconnectedNodeIds.push(nodeId);
    }
  }

  return { workflow: next, disconnectedNodeIds };
}

/** When a reference image is queued, ensure EditPlus encode nodes receive it. */
export function ensureQwenEditReferenceImagesForImg2Img(
  workflow: Record<string, unknown>,
  options?: {
    hasInputImage?: boolean;
    inputImageFilename?: string;
    inputImageFilenames?: string[];
    /**
     * When true (default), overwrite existing encode→LoadImage links so stale
     * pack refs adopt Figure 1–N from the queue.
     */
    forceRewire?: boolean;
    /** When false, only create/update Figure LoadImages (ReferenceLatent path). */
    wireEncodeSlots?: boolean;
  }
): {
  workflow: Record<string, unknown>;
  wiredNodeIds: string[];
} {
  if (!options?.hasInputImage) {
    return { workflow, wiredNodeIds: [] };
  }

  const filenames = normalizeInputImageFilenames(
    options.inputImageFilename,
    options.inputImageFilenames
  );

  if (filenames.length === 0) {
    return { workflow, wiredNodeIds: [] };
  }

  const forceRewire = options.forceRewire !== false;
  const wireEncodeSlots = options.wireEncodeSlots !== false;
  const next = structuredClone(workflow) as Record<string, WorkflowNodeRecord>;
  const encodeImageKeys = QWEN_EDIT_ENCODE_IMAGE_KEYS;
  // Boogu's encoder stays at four pictures.
  const booguEncodeImageKeys = [
    'images.image_1',
    'images.image_2',
    'images.image_3',
    'images.image_4',
  ] as const;
  const legacyBooguEncodeImageKeys = ['image_1', 'image_2', 'image_3', 'image_4'] as const;

  const findOrCreateFigureLoader = (figureIndex: number, filename: string): string => {
    const title = `Figure ${figureIndex}`;
    const existing = Object.entries(next).find(([, node]) => {
      if (node?.class_type !== 'LoadImage' && node?.class_type !== 'LoadImageOutput') {
        return false;
      }
      const nodeTitle = node._meta?.title?.trim() ?? '';
      return (
        nodeTitle === title ||
        new RegExp(
          `\\b(?:figure|image|ref|reference|photo|picture)\\s*${figureIndex}\\b`,
          'i'
        ).test(nodeTitle)
      );
    });
    if (existing) {
      const [id, node] = existing;
      if (node?.inputs) {
        node.inputs.image = filename;
      }
      if (node && !node._meta?.title) {
        node._meta = { ...(node._meta ?? {}), title };
      }
      return id;
    }

    // Prefer reusing the first untitled LoadImage for Figure 1 only.
    if (figureIndex === 1) {
      const first = Object.entries(next).find(
        ([, node]) => node?.class_type === 'LoadImage' || node?.class_type === 'LoadImageOutput'
      );
      if (first) {
        const [id, node] = first;
        if (node?.inputs) {
          node.inputs.image = filename;
        }
        if (node) {
          node._meta = { ...(node._meta ?? {}), title };
        }
        return id;
      }
    }

    const loadImageId = String(Math.max(0, ...Object.keys(next).map(id => Number(id) || 0)) + 1);
    next[loadImageId] = {
      class_type: 'LoadImage',
      inputs: { image: filename },
      _meta: { title },
    };
    return loadImageId;
  };

  const loaderIds: Array<string | undefined> = [];
  for (let index = 0; index < filenames.length; index += 1) {
    const filename = filenames[index]?.trim();
    if (!filename) {
      loaderIds[index] = undefined;
      continue;
    }
    loaderIds[index] = findOrCreateFigureLoader(index + 1, filename);
  }

  if (!wireEncodeSlots) {
    return { workflow: next, wiredNodeIds: loaderIds.filter(Boolean) as string[] };
  }

  const shouldWireSlot = (current: unknown): boolean => {
    if (forceRewire) {
      return true;
    }
    return current == null || typeof current === 'string';
  };

  const wiredNodeIds: string[] = [];
  for (const [nodeId, node] of Object.entries(next)) {
    if (!node?.inputs || !QWEN_EDIT_ENCODE_TYPES.has(node.class_type ?? '')) {
      continue;
    }
    if (node.class_type === 'TextEncodeQwenImageEdit') {
      const current = node.inputs.image;
      if (loaderIds[0] && shouldWireSlot(current)) {
        node.inputs.image = [loaderIds[0], 0];
        wiredNodeIds.push(nodeId);
      }
      continue;
    }

    if (node.class_type === 'TextEncodeBooguEdit') {
      let changed = false;
      for (const legacyKey of legacyBooguEncodeImageKeys) {
        if (legacyKey in node.inputs) {
          delete node.inputs[legacyKey];
          changed = true;
        }
      }
      for (let i = 0; i < booguEncodeImageKeys.length; i += 1) {
        const key = booguEncodeImageKeys[i]!;
        const loaderId = loaderIds[i];
        if (loaderId && shouldWireSlot(node.inputs[key])) {
          node.inputs[key] = [loaderId, 0];
          changed = true;
        } else if (forceRewire && !loaderId && key in node.inputs) {
          delete node.inputs[key];
          changed = true;
        }
      }
      if (changed) {
        wiredNodeIds.push(nodeId);
      }
      continue;
    }

    let changed = false;
    for (let i = 0; i < encodeImageKeys.length; i += 1) {
      const key = encodeImageKeys[i]!;
      const loaderId = loaderIds[i];
      if (loaderId && shouldWireSlot(node.inputs[key])) {
        node.inputs[key] = [loaderId, 0];
        changed = true;
      } else if (forceRewire && !loaderId && key in node.inputs) {
        delete node.inputs[key];
        changed = true;
      }
    }
    if (changed) {
      wiredNodeIds.push(nodeId);
    }
  }

  return { workflow: next, wiredNodeIds };
}

export function nextLightningWorkflowNodeId(workflow: Record<string, WorkflowNodeRecord>): string {
  return String(Math.max(0, ...Object.keys(workflow).map(id => Number(id) || 0)) + 1);
}

/**
 * Match reference pixels to EmptyLatent W×H with a separate ImageScale node
 * before TextEncodeQwenImageEditPlus / TextEncoderQwenEditPlus.
 * Do not scale inside the text-encoder node (cropping/zooming bugs).
 * Uploads stay ≤2048 while Lightning EmptyLatent snaps to ~1328 — wiring full-res
 * refs straight into encode mosaics CFG-1 Edit Lightning.
 */
export function scaleQwenEditReferenceImagesToLatentSize(
  workflow: Record<string, unknown>,
  params?: Pick<WorkflowParamValues, 'width' | 'height'>
): {
  workflow: Record<string, unknown>;
  scaledSlotCount: number;
} {
  const width = Number(params?.width);
  const height = Number(params?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { workflow, scaledSlotCount: 0 };
  }

  const next = structuredClone(workflow) as Record<string, WorkflowNodeRecord>;
  const encodeImageKeys = [
    'image',
    ...QWEN_EDIT_ENCODE_IMAGE_KEYS,
    'image_1',
    'image_2',
    'image_3',
    'image_4',
    'images.image_1',
    'images.image_2',
    'images.image_3',
    'images.image_4',
  ];
  const scaledLoaderIds = new Map<string, string>();
  let scaledSlotCount = 0;

  const ensureScaledLoader = (loaderId: string): string => {
    const existing = scaledLoaderIds.get(loaderId);
    if (existing) {
      return existing;
    }
    const scaleId = nextLightningWorkflowNodeId(next);
    next[scaleId] = {
      class_type: 'ImageScale',
      inputs: {
        image: [loaderId, 0],
        upscale_method: 'lanczos',
        width,
        height,
        // Never stretch — cover + center crop keeps anatomy when figure AR
        // and EmptyLatent differ slightly (ladder snap).
        crop: 'center',
      },
      _meta: { title: 'Castcut — ref → latent size' },
    };
    scaledLoaderIds.set(loaderId, scaleId);
    return scaleId;
  };

  for (const node of Object.values(next)) {
    if (!node?.inputs || !QWEN_EDIT_ENCODE_TYPES.has(node.class_type ?? '')) {
      continue;
    }
    for (const key of encodeImageKeys) {
      if (!(key in node.inputs)) {
        continue;
      }
      const linked = getLinkedNodeId(node.inputs[key]);
      if (!linked) {
        continue;
      }
      const linkedNode = next[linked];
      if (!linkedNode) {
        continue;
      }
      // Pack resize may already match latent W×H but omit crop — still enforce center-crop.
      if (
        linkedNode.class_type === 'ImageScale' &&
        Number(linkedNode.inputs?.width) === width &&
        Number(linkedNode.inputs?.height) === height
      ) {
        if (linkedNode.inputs) {
          linkedNode.inputs.upscale_method = linkedNode.inputs.upscale_method ?? 'lanczos';
          if (linkedNode.inputs.crop !== 'center') {
            linkedNode.inputs.crop = 'center';
            scaledSlotCount += 1;
          }
        }
        continue;
      }
      // Walk through an existing absolute resize to the LoadImage when present.
      let loaderId = linked;
      if (linkedNode.class_type === 'ImageScale' || linkedNode.class_type === 'ResizeImage') {
        const upstream = getLinkedNodeId(linkedNode.inputs?.image);
        if (upstream) {
          // Patch existing resize node to queue latent size.
          if (linkedNode.inputs) {
            linkedNode.inputs.width = width;
            linkedNode.inputs.height = height;
            if (linkedNode.class_type === 'ImageScale') {
              linkedNode.inputs.upscale_method = linkedNode.inputs.upscale_method ?? 'lanczos';
              linkedNode.inputs.crop = 'center';
            }
          }
          scaledSlotCount += 1;
          continue;
        }
      }
      // Pack ImageScaleBy only has a factor — replace with absolute W×H scale.
      if (linkedNode.class_type === 'ImageScaleBy') {
        const upstream = getLinkedNodeId(linkedNode.inputs?.image);
        if (upstream) {
          loaderId = upstream;
          const upstreamNode = next[upstream];
          if (
            upstreamNode?.class_type === 'LoadImage' ||
            upstreamNode?.class_type === 'LoadImageOutput'
          ) {
            const scaleId = ensureScaledLoader(loaderId);
            node.inputs[key] = [scaleId, 0];
            scaledSlotCount += 1;
            continue;
          }
        }
      }
      if (linkedNode.class_type !== 'LoadImage' && linkedNode.class_type !== 'LoadImageOutput') {
        continue;
      }
      const scaleId = ensureScaledLoader(loaderId);
      node.inputs[key] = [scaleId, 0];
      scaledSlotCount += 1;
    }
  }

  return { workflow: next, scaledSlotCount };
}

function findLoadImageForFigure(
  workflow: Record<string, WorkflowNodeRecord>,
  figureIndex: number
): string | null {
  const patterns = [
    new RegExp(`\\bfigure\\s*${figureIndex}\\b`, 'i'),
    new RegExp(`\\b(?:image|ref|reference|photo|picture)\\s*${figureIndex}\\b`, 'i'),
  ];
  if (figureIndex === 1) {
    patterns.push(/\b(?:input image|init|canvas)\b/i);
  }
  for (const [nodeId, node] of Object.entries(workflow)) {
    if (!node?.class_type || !LOAD_IMAGE_TYPES.has(node.class_type)) {
      continue;
    }
    const title = node._meta?.title ?? '';
    if (patterns.some(re => re.test(title))) {
      return nodeId;
    }
  }
  return null;
}

/**
 * Day/Story pose guides AND Day outfit VL-only Keep plates — keep on VL encode
 * (imageN) but skip ReferenceLatent.
 *
 * Pose guides: RL grafts neon/outline color into the still.
 * Outfit VL Keep (Image 2 after face-break): RL re-pins the standing fashion plate
 * even when Image 1 is a face crop — MID-STRIDE/WAVING freeze as catalog stands.
 * Face crop (Image 1): RL still biases toward a mid-thigh catalog portrait for
 * extreme beats (DANCING) — keep face VL-only so Image 3 can win. (IP/InstantID
 * do not splice on Lightning Qwen — identity is VL face crop + Cast LoRA.)
 */
export function isPoseGuideReferenceFilename(filename: string | null | undefined): boolean {
  const name = String(filename ?? '')
    .trim()
    .split(/[/\\]/)
    .pop();
  if (!name) {
    return false;
  }
  return (
    /^(?:day|story)-pose-guide/i.test(name) ||
    /^day-outfit-vl[-_]/i.test(name) ||
    /^day-vacation-face[-_]/i.test(name) ||
    /^day-vacation-id-vl[-_]/i.test(name) ||
    // Day partner face on clothed stills: as a ReferenceLatent the lone head crop came back as
    // an extra person (three women 6/6 → 2/6 with this + consistent naming, live 2026-09-30).
    /^day-partner-vl[-_]/i.test(name)
  );
}

/** Day face-break crop (`day-vacation-face*`) — Image 1 when the Keep plate would freeze the pose. */
export function isDayFaceBreakCropFilename(filename: string | null | undefined): boolean {
  const name = String(filename ?? '')
    .trim()
    .split(/[/\\]/)
    .pop();
  return Boolean(name && /^day-vacation-face[-_]/i.test(name));
}

/** Face-break body plate riding as a ReferenceLatent only (`day-identity-rl-*`). */
export function isDayIdentityLatentFilename(filename: string | null | undefined): boolean {
  const name = String(filename ?? '')
    .trim()
    .split(/[/\\]/)
    .pop();
  return Boolean(name && /^day-identity-rl[-_]/i.test(name));
}

/** ~0.44 MP (576×768 on a 3:4 canvas) — full size re-pins the plate's stance, small barely helps. */
export const IDENTITY_PLATE_REF_PIXELS = 576 * 768;

function appendIdentityPlateReferenceLatent(
  workflow: Record<string, WorkflowNodeRecord>,
  loadId: string,
  vaeRef: [string, number],
  conditioning: [string, number],
  latent: { width: number; height: number },
  figureIndex: number,
  insertedNodeIds: string[]
): [string, number] {
  const scale = Math.sqrt(IDENTITY_PLATE_REF_PIXELS / (latent.width * latent.height));
  const snap = (value: number) => Math.max(64, Math.round((value * scale) / 16) * 16);
  const padId = nextLightningWorkflowNodeId(workflow);
  workflow[padId] = {
    class_type: 'ResizeAndPadImage',
    inputs: {
      image: [loadId, 0],
      target_width: snap(latent.width),
      target_height: snap(latent.height),
      padding_color: 'white',
      interpolation: 'lanczos',
    },
    _meta: { title: `Identity plate fit (Image ${figureIndex})` },
  };
  const encodeId = nextLightningWorkflowNodeId(workflow);
  workflow[encodeId] = {
    class_type: 'VAEEncode',
    inputs: { pixels: [padId, 0], vae: vaeRef },
    _meta: { title: `VAE Encode Identity Plate ${figureIndex}` },
  };
  const refId = nextLightningWorkflowNodeId(workflow);
  workflow[refId] = {
    class_type: 'ReferenceLatent',
    inputs: { conditioning, latent: [encodeId, 0] },
    _meta: { title: `Reference Latent Identity Plate ${figureIndex}` },
  };
  insertedNodeIds.push(padId, encodeId, refId);
  return [refId, 0];
}

/**
 * Face-break crops are the top of the plate, so their lower third shows shoulders
 * and the plate's straps. Normalize to a known size (core nodes only), keep the
 * head and neck, and attach it as a small ReferenceLatent.
 *
 * Live A/B (Rapid AIO Day suggestive, face distance to the Keep plate, lower =
 * closer): VL-only crop 0.81; full-crop latent 0.44 but it dressed her in the
 * plate's straps' print 5/6; head-only small latent 0.59 with the packshot
 * garment kept. A full-size latent pinned a catalog portrait; small keeps poses.
 */
export const FACE_BREAK_HEAD_REF_NORMALIZE = { width: 464, height: 544 } as const;
export const FACE_BREAK_HEAD_REF_CROP = { width: 464, height: 336 } as const;

function appendHeadOnlyFaceReferenceLatent(
  workflow: Record<string, WorkflowNodeRecord>,
  loadId: string,
  vaeRef: [string, number],
  conditioning: [string, number],
  figureIndex: number,
  insertedNodeIds: string[]
): [string, number] {
  const scaleId = nextLightningWorkflowNodeId(workflow);
  workflow[scaleId] = {
    class_type: 'ImageScale',
    inputs: {
      image: [loadId, 0],
      upscale_method: 'lanczos',
      ...FACE_BREAK_HEAD_REF_NORMALIZE,
      crop: 'center',
    },
    _meta: { title: `Face crop normalize (Image ${figureIndex})` },
  };
  const cropId = nextLightningWorkflowNodeId(workflow);
  workflow[cropId] = {
    class_type: 'ImageCrop',
    inputs: { image: [scaleId, 0], ...FACE_BREAK_HEAD_REF_CROP, x: 0, y: 0 },
    _meta: { title: `Face crop head only (Image ${figureIndex})` },
  };
  const encodeId = nextLightningWorkflowNodeId(workflow);
  workflow[encodeId] = {
    class_type: 'VAEEncode',
    inputs: { pixels: [cropId, 0], vae: vaeRef },
    _meta: { title: `VAE Encode Face Head ${figureIndex}` },
  };
  const refId = nextLightningWorkflowNodeId(workflow);
  workflow[refId] = {
    class_type: 'ReferenceLatent',
    inputs: { conditioning, latent: [encodeId, 0] },
    _meta: { title: `Reference Latent Face Head ${figureIndex}` },
  };
  insertedNodeIds.push(scaleId, cropId, encodeId, refId);
  return [refId, 0];
}

/**
 * Qwen Edit Compose: disconnect VAE from TextEncodeQwenImageEditPlus (keep image1–4
 * for VL prompt referencing), attach appearance refs via chained ReferenceLatent
 * nodes (LoadImage → ImageScale → VAEEncode). Avoids encode-node auto downscaling.
 *
 * Pose-guide figures stay LoadImage + imageN vision only (no ReferenceLatent).
 */
export function ensureQwenReferenceLatentWiringInWorkflow(
  workflow: Record<string, unknown>,
  options?: {
    inputImageFilename?: string;
    inputImageFilenames?: string[];
    width?: number | string;
    height?: number | string;
  }
): {
  workflow: Record<string, unknown>;
  wired: boolean;
  insertedNodeIds: string[];
} {
  const filenames = normalizeInputImageFilenames(
    options?.inputImageFilename,
    options?.inputImageFilenames
  );
  if (filenames.length === 0) {
    return { workflow, wired: false, insertedNodeIds: [] };
  }

  const width = Number(options?.width);
  const height = Number(options?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { workflow, wired: false, insertedNodeIds: [] };
  }

  const next = structuredClone(workflow) as Record<string, WorkflowNodeRecord>;
  const sampler = findPrimarySampler(next);
  if (!sampler) {
    return { workflow, wired: false, insertedNodeIds: [] };
  }

  const vaeRef = findVaeSourceRef(next);
  if (!vaeRef) {
    return { workflow, wired: false, insertedNodeIds: [] };
  }

  const samplerNode = next[sampler.samplerId];
  if (!samplerNode?.inputs) {
    return { workflow, wired: false, insertedNodeIds: [] };
  }

  disconnectQwenEditEncodeVae(next);
  const insertedNodeIds: string[] = [];
  ensureQwenEmptyLatentForReferenceEdit(next, width, height, insertedNodeIds);

  const conditioningRef: [string, number] | null = isNodeOutputRef(samplerNode.inputs.positive)
    ? samplerNode.inputs.positive
    : null;
  if (!conditioningRef) {
    return { workflow: next, wired: false, insertedNodeIds };
  }

  let currentCond = peelQwenReferenceLatentChain(next, conditioningRef);
  const loaderIds: string[] = [];

  for (let index = 0; index < filenames.length; index += 1) {
    const filename = filenames[index]!;
    const figureIndex = index + 1;
    // Sparse slots (e.g. no garment on Image 2) stay empty — keep index alignment for image3.
    if (!filename.trim()) {
      loaderIds.push('');
      continue;
    }
    let loadId = findLoadImageForFigure(next, figureIndex);
    if (!loadId) {
      loadId = nextLightningWorkflowNodeId(next);
      next[loadId] = {
        class_type: 'LoadImage',
        inputs: { image: filename },
        _meta: {
          title: isPoseGuideReferenceFilename(filename)
            ? `Pose guide (Image ${figureIndex})`
            : figureIndex === 1
              ? 'Figure 1'
              : `Figure ${figureIndex}`,
        },
      };
      insertedNodeIds.push(loadId);
    } else if (next[loadId]?.inputs) {
      next[loadId]!.inputs!.image = filename;
    }
    loaderIds.push(loadId);

    // Face-break identity plate: mid-size ReferenceLatent only, never a VL image.
    if (isDayIdentityLatentFilename(filename)) {
      loaderIds[loaderIds.length - 1] = '';
      currentCond = appendIdentityPlateReferenceLatent(
        next,
        loadId,
        vaeRef,
        currentCond,
        { width, height },
        figureIndex,
        insertedNodeIds
      );
      continue;
    }

    // Face-break crop: VL keeps the full crop; a small head-only latent carries identity.
    if (isDayFaceBreakCropFilename(filename)) {
      currentCond = appendHeadOnlyFaceReferenceLatent(
        next,
        loadId,
        vaeRef,
        currentCond,
        figureIndex,
        insertedNodeIds
      );
      continue;
    }

    // VL-only refs (pose guides, Day outfit Keep after face-break): no ReferenceLatent.
    if (isPoseGuideReferenceFilename(filename)) {
      continue;
    }

    const scaleId = ensureRefImageScaleNode(next, loadId, width, height, insertedNodeIds);
    const encodeId = nextLightningWorkflowNodeId(next);
    next[encodeId] = {
      class_type: 'VAEEncode',
      inputs: {
        pixels: [scaleId, 0],
        vae: vaeRef,
      },
      _meta: { title: `VAE Encode Figure ${figureIndex}` },
    };
    insertedNodeIds.push(encodeId);

    const refId = nextLightningWorkflowNodeId(next);
    next[refId] = {
      class_type: 'ReferenceLatent',
      inputs: {
        conditioning: currentCond,
        latent: [encodeId, 0],
      },
      _meta: { title: `Reference Latent ${figureIndex}` },
    };
    insertedNodeIds.push(refId);
    currentCond = [refId, 0];
  }

  samplerNode.inputs.positive = currentCond;
  // VL path: figures stay on encode image slots (384×384 internal) for "Figure N" / Image 3 prompts.
  wireQwenEditEncodeVisionImages(next, loaderIds);
  return { workflow: next, wired: true, insertedNodeIds };
}

/** Drop unused Figure LoadImages that still hold unresolved {{INPUT_IMAGE*}} tokens. */
export function pruneUnresolvedQwenEditFigureLoaders(workflow: Record<string, unknown>): {
  workflow: Record<string, unknown>;
  removedNodeIds: string[];
} {
  const next = structuredClone(workflow) as Record<string, WorkflowNodeRecord>;
  const removedNodeIds: string[] = [];

  for (const [nodeId, node] of Object.entries(next)) {
    if (node?.class_type !== 'LoadImage' && node?.class_type !== 'LoadImageOutput') {
      continue;
    }
    const image = node.inputs?.image;
    if (typeof image !== 'string' || !/\{\{\s*INPUT_IMAGE/i.test(image)) {
      continue;
    }
    const stillReferenced = Object.values(next).some(other => {
      if (!other?.inputs || other === node) {
        return false;
      }
      return Object.values(other.inputs).some(value => getLinkedNodeId(value) === nodeId);
    });
    if (!stillReferenced) {
      delete next[nodeId];
      removedNodeIds.push(nodeId);
    }
  }

  return { workflow: next, removedNodeIds };
}

/**
 * Ensure / disconnect Qwen edit encode refs for any edit-capable model
 * (Lightning and non-Lightning packs/scaffolds).
 */
export function prepareQwenEditReferenceImagesForQueue(
  workflow: Record<string, unknown>,
  model?: string,
  params?: Pick<
    WorkflowParamValues,
    'inputImageFilename' | 'inputImageFilenames' | 'width' | 'height'
  >,
  options?: { forceRewire?: boolean }
): Record<string, unknown> {
  const modelId = model?.trim() ?? '';
  const hasInputImage = Boolean(
    params?.inputImageFilename?.toString().trim() ||
    params?.inputImageFilenames?.some((name: string) => Boolean(name?.toString().trim()))
  );

  if (!hasInputImage) {
    return disconnectQwenEditReferenceImagesForTxt2Img(workflow, {
      hasInputImage: false,
    }).workflow;
  }

  if (!modelId) {
    return workflow;
  }
  if (!isEditCapableModel(modelId) && !/edit/i.test(modelId)) {
    return workflow;
  }

  let next = ensureQwenEditReferenceImagesForImg2Img(workflow, {
    hasInputImage: true,
    inputImageFilename: params?.inputImageFilename?.toString(),
    inputImageFilenames: params?.inputImageFilenames,
    forceRewire: options?.forceRewire,
  }).workflow;

  // Boogu builds reference latents inside TextEncodeBooguEdit (needs vae on that node).
  if (!isBooguEditModel(modelId)) {
    next = ensureQwenReferenceLatentWiringInWorkflow(next, {
      inputImageFilename: params?.inputImageFilename?.toString(),
      inputImageFilenames: params?.inputImageFilenames,
      width: params?.width,
      height: params?.height,
    }).workflow;
    const latentSize = readEmptyLatentSize(next);
    if (latentSize) {
      next = ensureQwenReferenceLatentWiringInWorkflow(next, {
        inputImageFilename: params?.inputImageFilename?.toString(),
        inputImageFilenames: params?.inputImageFilenames,
        width: latentSize.width,
        height: latentSize.height,
      }).workflow;
    }
  }

  next = pruneUnresolvedQwenEditFigureLoaders(next).workflow;
  return next;
}

/**
 * Where an edit encoder's picture limit came from: `comfyui` this install's /object_info declares
 * it; `not-listed` the node list was read but doesn't show the encoder's picture inputs;
 * `unread` no node list was read for the job; `diffusers` the Diffusers engine's own (image1–4).
 */
export type QwenEditEncoderLimitSource = 'comfyui' | 'not-listed' | 'unread' | 'diffusers';

/** A picture link taken off an edit encoder input the engine's node does not declare. */
export type QwenEditEncoderDetachedPicture = {
  nodeId: string;
  /** The encoder's node class. */
  nodeType: string;
  /** N of the `imageN` input it was on. */
  slot: number;
  /** How many picture inputs the encoder takes, and where that number came from. */
  limit: number;
  limitFrom: QwenEditEncoderLimitSource;
  /** The LoadImage file behind the link, when it leads to one. */
  filename: string | null;
  /** The picture still reaches the sampler as a ReferenceLatent (only its text-encoder view went). */
  keptAsLatent: boolean;
};

/** The Diffusers engine's TextEncodeQwenImageEditPlus reads image1–image4 (castcut-diffusers v1.0.1). */
export const DIFFUSERS_EDIT_ENCODER_IMAGE_SLOTS: Readonly<Record<string, number>> = {
  TextEncodeQwenImageEditPlus: 4,
};

/** The node a link (or a chain of resizes / crops) starts from: walks `image` / `pixels` up. */
function pictureSourceId(
  workflow: Record<string, WorkflowNodeRecord>,
  startId: string | null
): string | null {
  let cursor = startId;
  for (let hops = 0; cursor && hops < 8; hops += 1) {
    const node = workflow[cursor];
    if (!node) return cursor;
    if (LOAD_IMAGE_TYPES.has(node.class_type ?? '')) return cursor;
    const up = getLinkedNodeId(node.inputs?.image) ?? getLinkedNodeId(node.inputs?.pixels);
    if (!up) return cursor;
    cursor = up;
  }
  return cursor;
}

/**
 * Last step before /prompt: take every `imageN` link off an edit text encoder past the picture
 * inputs it declares. ComfyUI passes linked inputs to execute() whether declared or not, so one
 * extra link fails the whole job ("got an unexpected keyword argument 'image4'").
 *
 * `declared`: what this install's /object_info says (readEditEncoderImageSlots) — an object when
 * the node list was read (a class it doesn't name: `not-listed`), null / undefined when it wasn't
 * (`unread`); either way core's count (QWEN_EDIT_ENCODER_IMAGE_SLOTS) is used. `limitFrom` set
 * says where the count came from instead (`diffusers`). Image 1 … N stay (slot order is the
 * queue's priority: Image 1 is the lead); a picture past them keeps its ReferenceLatent, when it
 * has one. Mutates `workflow`. Runs after the Qwen-Image 2.1 conversion, which reads every slot.
 */
export function capQwenEditEncoderImageInputs(
  workflow: Record<string, unknown>,
  declared?: Readonly<Record<string, number>> | null,
  options?: { limitFrom?: 'diffusers' }
): QwenEditEncoderDetachedPicture[] {
  const graph = workflow as Record<string, WorkflowNodeRecord>;
  const detached: QwenEditEncoderDetachedPicture[] = [];
  for (const [nodeId, node] of Object.entries(graph)) {
    const nodeType = node?.class_type ?? '';
    const fallback = QWEN_EDIT_ENCODER_IMAGE_SLOTS[nodeType];
    if (fallback === undefined || !node?.inputs) continue;
    const fromList = declared?.[nodeType];
    const listed = typeof fromList === 'number' && fromList > 0;
    const limit = listed ? fromList : fallback;
    const limitFrom: QwenEditEncoderLimitSource =
      options?.limitFrom ?? (listed ? 'comfyui' : declared ? 'not-listed' : 'unread');
    for (const key of Object.keys(node.inputs)) {
      const match = /^image(\d+)$/.exec(key);
      if (!match || Number(match[1]) <= limit) continue;
      const sourceId = pictureSourceId(graph, getLinkedNodeId(node.inputs[key]));
      delete node.inputs[key];
      const source = sourceId ? graph[sourceId] : undefined;
      const filename =
        source &&
        LOAD_IMAGE_TYPES.has(source.class_type ?? '') &&
        typeof source.inputs?.image === 'string'
          ? source.inputs.image
          : null;
      const keptAsLatent = Boolean(
        sourceId &&
        Object.values(graph).some(other => {
          if (other?.class_type !== 'ReferenceLatent') return false;
          const encodeId = getLinkedNodeId(other.inputs?.latent);
          const encode = encodeId ? graph[encodeId] : undefined;
          return (
            encode?.class_type === 'VAEEncode' &&
            pictureSourceId(graph, getLinkedNodeId(encode.inputs?.pixels)) === sourceId
          );
        })
      );
      detached.push({
        nodeId,
        nodeType,
        slot: Number(match[1]),
        limit,
        limitFrom,
        filename,
        keptAsLatent,
      });
    }
  }
  return detached.sort((a, b) => a.slot - b.slot);
}

/**
 * What the queue took off the edit encoder, in words for a take's notes, the Gallery entry and a
 * run's record: one sentence per picture, named by what it is when the job says (`roles`, by
 * filename: picture-roles.ts — the same on the page and in a server run, whose uploads are all
 * `castcut-run-…`), else by its number (Image N). Built from what was taken off the graph sent.
 *
 * A picture kept as a ReferenceLatent still conditions the render on its look (its VAE latent),
 * but the text encoder never sees it, so the prompt's "Image N" has nothing to point to. The
 * Diffusers engine (castcut-diffusers v1.0.1, _trace_qwen_edit) reads ReferenceLatent pictures
 * only when the encoder has no picture links: there, a picture past its four is left out.
 */
export function qwenEditEncoderCapNotes(
  detached: readonly QwenEditEncoderDetachedPicture[],
  roles?: Readonly<Record<string, QueuePictureRole>> | null
): string[] {
  return detached.map(entry => {
    const role = queuePictureRoleFor(roles, entry.filename);
    const picture = role ? queuePictureLabel(role) : `Image ${entry.slot}`;
    const reads =
      entry.limitFrom === 'diffusers'
        ? `the Diffusers engine reads ${entry.limit} pictures`
        : entry.limitFrom === 'comfyui'
          ? `the edit model here reads ${entry.limit} pictures`
          : `the edit model here is assumed to read ${entry.limit} pictures; ComfyUI didn’t report its limit`;
    return entry.keptAsLatent && entry.limitFrom !== 'diffusers'
      ? `${picture} still guided the picture, but the prompt can’t refer to it: ${reads}.`
      : `${picture} was left out: ${reads}.`;
  });
}

/**
 * The edit encoder cap for the engine a job goes to, with its notes. Diffusers: a capped copy at
 * that engine's four (the graph itself is left for a ComfyUI fallback); ComfyUI: the graph capped
 * in place at the install's limit (`declared`: its node list, null when none was read).
 */
export function capQwenEditEncoderForEngine(
  workflow: Record<string, unknown>,
  engine: 'diffusers' | 'comfyui',
  declared?: Readonly<Record<string, number>> | null,
  roles?: Readonly<Record<string, QueuePictureRole>> | null
): { workflow: Record<string, unknown>; notes: string[] } {
  if (engine === 'diffusers') {
    const copy = structuredClone(workflow);
    const notes = qwenEditEncoderCapNotes(
      capQwenEditEncoderImageInputs(copy, DIFFUSERS_EDIT_ENCODER_IMAGE_SLOTS, {
        limitFrom: 'diffusers',
      }),
      roles
    );
    return { workflow: copy, notes };
  }
  return {
    workflow,
    notes: qwenEditEncoderCapNotes(
      capQwenEditEncoderImageInputs(workflow, declared ?? null),
      roles
    ),
  };
}
