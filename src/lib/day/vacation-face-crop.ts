import { madeFrom } from '@/lib/media/file-source';
import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import type { CharacterRecord } from '@/lib/character/os';
import type { DayPlate } from '@/lib/day/plate';
import { resolveDayFaceOnlyPlate } from '@/lib/day/plate';
import {
  collectIsolateSourceUrls,
  isolateSubjectOnFill,
  isolateSubjectOnWhite,
  ISOLATE_FILL_NEUTRAL,
  loadImageBlobFromUrls,
} from '@/lib/edit/isolate-subject';
import { cropCastFaceFromBlob } from '@/lib/cast/face-crop';
import { resolveQueueInputImage } from '@/lib/queue/input-image';

type FaceBreakResult = {
  facePlate: DayPlate | null;
  /** Always null — full-body Image 2 cutouts teach studio voids on Edit-2511. */
  outfitVlPlate: DayPlate | null;
  bodyPlate: DayPlate | null;
  autoCropped: boolean;
  /**
   * The face detector ran and found no face on the plate, so the crop is the top of the plate
   * (often only hair on a plate where she lies down). Day says so (NO_FACE_ON_PLATE_MESSAGE)
   * and Face finish is not conditioned on it.
   */
  noFaceFound?: boolean;
};

/**
 * One stable face crop per Day queue — re-uploading a new face file every slot
 * is a major identity-drift source on Lightning (each slot invents from slightly
 * different Image 1 + IP pixels).
 */
let faceBreakCache: { key: string; result: FaceBreakResult } | null = null;

/**
 * How a face plate's pictures are fetched, the face found, cut out and uploaded. The page's way by
 * default; the server passes its own (FINISHING_PLAN Phase 3: face-plate-ops-server.ts) — the same
 * steps, ComfyUI asked directly.
 */
export type DayFacePlateOps = {
  loadBlob: (urls: string[]) => Promise<Blob>;
  locate?: NonNullable<Parameters<typeof cropCastFaceFromBlob>[3]>['locate'];
  isolateOnWhite: (file: File) => Promise<File>;
  /** The uploaded file's name in ComfyUI's input folder, or undefined. */
  upload: (
    file: File,
    model: string | undefined,
    comfyUrl: string | undefined
  ) => Promise<string | undefined>;
};

const PAGE_FACE_PLATE_OPS: DayFacePlateOps = {
  loadBlob: urls => loadImageBlobFromUrls(urls),
  isolateOnWhite: file => isolateFaceCropOnWhite(file),
  upload: async (file, model, comfyUrl) =>
    (
      await resolveQueueInputImage({
        tool: 'day',
        file,
        filename: file.name,
        model,
        comfyUrl,
      })
    )?.filename,
};
let identityVlCache: { key: string; plate: DayPlate } | null = null;

export function clearDayVacationFaceBreakCache(): void {
  faceBreakCache = null;
  identityVlCache = null;
}

/**
 * A short stable id for one plate + Cast, used in the uploaded filenames. They were all
 * `…-day-shared.png`: a second plate (another outfit's dressed plate, another browser session on
 * the same ComfyUI) overwrote the file while earlier stills that named it were still waiting in
 * the queue, and those stills rendered from the wrong person or outfit.
 */
export function dayPlateUploadStamp(key: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `day-${(hash >>> 0).toString(36)}`;
}

function faceBreakCacheKey(input: {
  bodyPlate: DayPlate | null | undefined;
  character?: CharacterRecord | null;
}): string {
  const body = input.bodyPlate;
  const cast = resolveDayFaceOnlyPlate(input.character);
  return [
    input.character?.id ?? '',
    cast?.filename ?? '',
    cast?.imageUrl ?? '',
    body?.filename ?? '',
    body?.imageUrl ?? '',
    body?.originalFilename ?? '',
    body?.originalUrl ?? '',
    'face-v4-located',
  ].join('\0');
}

/**
 * Re-upload a garment / Keep still as `day-outfit-vl-*` so Qwen Edit treats Image 2
 * as VL vision only (no ReferenceLatent pose pin).
 * When `neutralBackdrop` is set, MODNet-cut the subject onto mid-gray so white Keep
 * voids cannot become the scene background.
 *
 * Face-break Day must NOT call this with a full-body Keep — gray cutouts still teach
 * a studio-void composition on Edit-2511. Prefer clothing-only packshots, or skip
 * Image 2 and dress from the garment description text.
 */
export async function uploadDayOutfitVlPlate(input: {
  imageUrl?: string | null;
  filename?: string | null;
  model?: string | null;
  comfyUrl?: string | null;
  /** Cut subject onto mid-gray; on failure return null (skip Image 2) rather than white Keep. */
  neutralBackdrop?: boolean;
}): Promise<DayPlate | null> {
  const comfyUrl = input.comfyUrl?.trim() || undefined;
  const urls = collectIsolateSourceUrls({
    imageUrl: input.imageUrl?.trim() || undefined,
    filename: input.filename?.trim() || undefined,
    comfyUrl,
  });
  if (urls.length === 0) {
    return null;
  }
  try {
    let blob = await loadImageBlobFromUrls(urls);
    const stamp = Date.now();
    if (input.neutralBackdrop) {
      try {
        blob = await isolateSubjectOnFill(
          blob,
          `day-outfit-cut-${stamp}.png`,
          ISOLATE_FILL_NEUTRAL
        );
      } catch {
        // Prefer no Image 2 over a white-void Keep that paints studio backgrounds.
        return null;
      }
    }
    const outfitFile = madeFrom(
      new File([blob], `day-outfit-vl-${stamp}.png`, {
        type: blob.type || 'image/png',
        lastModified: stamp,
      }),
      blob
    );
    const outfitUploaded = await resolveQueueInputImage({
      tool: 'day',
      file: outfitFile,
      filename: outfitFile.name,
      model: input.model ?? undefined,
      comfyUrl,
    });
    const outfitFilename = outfitUploaded?.filename?.trim();
    if (!outfitFilename) {
      return null;
    }
    return {
      filename: outfitFilename,
      imageUrl: undefined,
      isolated: false,
      isolateSubject: false,
      source: 'keeper',
    };
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    return null;
  }
}

/**
 * Face-break identity boost: the full body plate as a mid-size ReferenceLatent only (never a
 * VL image — VL on the full plate is what froze upright poses). `day-identity-rl-*` tells the
 * queue wiring to skip VL. Live (Rapid AIO Day, 4 upright beats × 2 seeds): face distance
 * 0.56 → 0.42, closer 7/8, poses held; 2/8 borrowed some of the plate outfit's cut.
 */
export async function uploadDayIdentityLatentPlate(input: {
  imageUrl?: string | null;
  filename?: string | null;
  model?: string | null;
  comfyUrl?: string | null;
  /** The server's steps (face-plate-ops-server.ts); the page's by default. */
  ops?: Pick<DayFacePlateOps, 'loadBlob' | 'upload'>;
}): Promise<DayPlate | null> {
  const ops = input.ops ?? PAGE_FACE_PLATE_OPS;
  const comfyUrl = input.comfyUrl?.trim() || undefined;
  const urls = collectIsolateSourceUrls({
    imageUrl: input.imageUrl?.trim() || undefined,
    filename: input.filename?.trim() || undefined,
    comfyUrl,
  });
  if (urls.length === 0) {
    return null;
  }
  try {
    const blob = await ops.loadBlob(urls);
    const stamp = Date.now();
    const file = madeFrom(
      new File([blob], `day-identity-rl-${stamp}.png`, {
        type: blob.type || 'image/png',
        lastModified: stamp,
      }),
      blob
    );
    const filename = (await ops.upload(file, input.model ?? undefined, comfyUrl))?.trim();
    return filename
      ? { filename, imageUrl: undefined, isolated: false, isolateSubject: false, source: 'keeper' }
      : null;
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    return null;
  }
}

/**
 * Lightning Vacation: full Keep/Cast as Image 1. Filename must NOT be VL-skip
 * (`day-vacation-id-vl-*`) so ReferenceLatent can pin identity. Pose comes from
 * text (no Image 3) so RL does not fight a pose diagram. Same file every slot.
 */
export async function resolveDayVacationIdentityVlPlate(input: {
  bodyPlate: DayPlate | null | undefined;
  character?: CharacterRecord | null;
  model?: string | null;
  comfyUrl?: string | null;
  /** The server's steps (face-plate-ops-server.ts); the page's by default. */
  ops?: Pick<DayFacePlateOps, 'loadBlob' | 'upload'>;
}): Promise<DayPlate | null> {
  const ops = input.ops ?? PAGE_FACE_PLATE_OPS;
  const body = input.bodyPlate ?? null;
  if (!body) {
    return null;
  }
  const cacheKey = `${faceBreakCacheKey(input)}\0keep-rl-v1`;
  if (identityVlCache?.key === cacheKey) {
    return identityVlCache.plate;
  }
  const comfyUrl = input.comfyUrl?.trim() || undefined;
  const urls = collectIsolateSourceUrls({
    imageUrl: body.imageUrl?.trim() || body.originalUrl?.trim() || undefined,
    filename: body.filename?.trim() || body.originalFilename?.trim() || undefined,
    comfyUrl,
  });
  if (urls.length === 0) {
    return body.filename?.trim() ? body : null;
  }
  try {
    const blob = await ops.loadBlob(urls);
    const stamp = dayPlateUploadStamp(cacheKey);
    // day-vacation-keep-* is NOT in the VL-only skip list — ReferenceLatent holds face.
    const file = madeFrom(
      new File([blob], `day-vacation-keep-${stamp}.png`, { type: blob.type || 'image/png' }),
      blob
    );
    const filename = (await ops.upload(file, input.model ?? undefined, comfyUrl))?.trim();
    if (!filename) {
      return body.filename?.trim() ? body : null;
    }
    const plate: DayPlate = {
      filename,
      imageUrl: undefined,
      isolated: false,
      isolateSubject: false,
      source: body.source,
    };
    identityVlCache = { key: cacheKey, plate };
    return plate;
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    return body.filename?.trim() ? body : null;
  }
}

async function isolateFaceCropOnWhite(file: File): Promise<File> {
  try {
    return await isolateSubjectOnWhite(file, file.name);
  } catch {
    return file;
  }
}

async function uploadFaceCropFile(input: {
  file: File;
  model?: string | null;
  comfyUrl?: string | null;
  source: DayPlate['source'];
  ops?: DayFacePlateOps;
}): Promise<DayPlate | null> {
  const faceFilename = (
    await (input.ops ?? PAGE_FACE_PLATE_OPS).upload(
      input.file,
      input.model ?? undefined,
      input.comfyUrl ?? undefined
    )
  )?.trim();
  if (!faceFilename) {
    return null;
  }
  return {
    filename: faceFilename,
    imageUrl: undefined,
    isolated: false,
    isolateSubject: false,
    source: input.source,
  };
}

/**
 * Face-only Image 1 for Vacation/Suggestive pose unlock on Edit-2511.
 * Prefer Cast face lock when available. Cut the tight face onto white so
 * dark plate rooms cannot overlay the invented SETTING. Never pad onto mid-gray
 * (Edit-2511 copies that void). Never attach a full-body Keep as Image 2.
 * Results are cached for the Day queue so all four slots share one face plate.
 */
export async function resolveDayVacationFaceBreakPlate(input: {
  bodyPlate: DayPlate | null | undefined;
  character?: CharacterRecord | null;
  model?: string | null;
  comfyUrl?: string | null;
  /** The server's steps (face-plate-ops-server.ts); the page's by default. */
  ops?: DayFacePlateOps;
}): Promise<FaceBreakResult> {
  const ops = input.ops ?? PAGE_FACE_PLATE_OPS;
  const body = input.bodyPlate ?? null;
  if (!body) {
    return { facePlate: null, outfitVlPlate: null, bodyPlate: null, autoCropped: false };
  }

  const cacheKey = faceBreakCacheKey(input);
  if (faceBreakCache?.key === cacheKey) {
    return faceBreakCache.result;
  }

  try {
    const comfyUrl = input.comfyUrl?.trim() || undefined;
    // Stable name across slots for one plate — cache still guarantees one crop/upload path.
    const stamp = dayPlateUploadStamp(cacheKey);

    const castFace = resolveDayFaceOnlyPlate(input.character);
    let facePlate: DayPlate | null = null;
    let autoCropped = false;
    let noFaceFound = false;

    if (castFace?.filename || castFace?.imageUrl) {
      const castUrls = collectIsolateSourceUrls({
        imageUrl: castFace.imageUrl?.trim() || undefined,
        filename: castFace.filename?.trim() || undefined,
        comfyUrl,
      });
      if (castUrls.length > 0) {
        try {
          const castBlob = await ops.loadBlob(castUrls);
          const castCrop = await cropCastFaceFromBlob(
            castBlob,
            // Prefix must match day-vacation-face* so Lightning skips ReferenceLatent
            // (same VL-only path as Keep auto-crops — cast-face* used to pin RL).
            `day-vacation-face-cast-${stamp}.png`,
            {
              // 0.42 was clamped to 0.4 until the cap rose (2026-11-11): kept as it ran.
              heightRatio: 0.4,
              aspect: 0.88,
              topInsetRatio: 0.01,
            },
            { comfyUrl, ...(ops.locate ? { locate: ops.locate } : {}) }
          );
          noFaceFound = castCrop.face === 'missing';
          facePlate = await uploadFaceCropFile({
            file: await ops.isolateOnWhite(castCrop.file),
            model: input.model,
            comfyUrl,
            source: 'cast',
            ops,
          });
        } catch (error) {
          if (error instanceof UploadSourceRefused) throw error;
          facePlate = null;
        }
      }
    }

    if (!facePlate) {
      const urls = collectIsolateSourceUrls({
        imageUrl: body.imageUrl?.trim() || body.originalUrl?.trim() || undefined,
        filename: body.filename?.trim() || body.originalFilename?.trim() || undefined,
        comfyUrl,
      });
      const blob = await ops.loadBlob(urls);
      const bodyFace = await cropCastFaceFromBlob(
        blob,
        `day-vacation-face-${stamp}.png`,
        {
          heightRatio: 0.3,
          aspect: 0.85,
          topInsetRatio: 0.01,
        },
        { comfyUrl, ...(ops.locate ? { locate: ops.locate } : {}) }
      );
      noFaceFound = bodyFace.face === 'missing';
      facePlate = await uploadFaceCropFile({
        file: await ops.isolateOnWhite(bodyFace.file),
        model: input.model,
        comfyUrl,
        source: body.source,
        ops,
      });
      autoCropped = Boolean(facePlate);
    }

    const result: FaceBreakResult = !facePlate
      ? { facePlate: null, outfitVlPlate: null, bodyPlate: body, autoCropped: false }
      : {
          facePlate,
          outfitVlPlate: null,
          bodyPlate: body,
          autoCropped: autoCropped || facePlate.source === 'cast',
          ...(noFaceFound ? { noFaceFound: true } : {}),
        };
    faceBreakCache = { key: cacheKey, result };
    return result;
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    return { facePlate: null, outfitVlPlate: null, bodyPlate: body, autoCropped: false };
  }
}
