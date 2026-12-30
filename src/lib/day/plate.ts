import { isSharedPlateUrl, plateUrl, shownPlateUrl } from '@/lib/gallery/shared-plate';
import { activeLook, type CharacterRecord } from '@/lib/character/os';
import {
  galleryEntryDownloadUrls,
  galleryEntryPrimaryViewUrl,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { resolveFittingPlateFromCharacter, type FittingPlate } from '@/lib/fitting/room';
import { resolveCastFaceForPlate } from '@/lib/look/outfit-plate';
import { isCastPlateReferenceName } from '@/lib/checks/reference-check';
import { keeperStandInEntry } from '@/lib/fitting/keeper-stand-in';
import { platePictureName } from './plate-picture-name';

export type DayPlateSource = 'keeper' | 'cast';

/** Identity / preview still for Day — Outfit Keep preferred for display. */
export type DayPlate = FittingPlate & {
  source: DayPlateSource;
};

/**
 * Qwen Edit 2511 VL anchors body pose from Image 1. Keep must stay Image 1 for
 * worn-kit fidelity (Cast-as-Image-1 drops the outfit). Pose unlock is prompt-led.
 */
export function isQwenEdit2511PoseStickyModel(model?: string | null): boolean {
  return /qwen-image-edit-2511/i.test(String(model ?? ''));
}

/**
 * Lightning 2511 cannot hold a face crop as identity (no IP/InstantID) and
 * pose-guide Image 3 leaks as a color overlay. Use the full Keep/Cast plate
 * as Image 1 with ReferenceLatent and drive pose from text.
 */
export function isDayVacationLightningIdentityVlModel(model?: string | null): boolean {
  return isQwenEdit2511PoseStickyModel(model) && /lightning/i.test(String(model ?? ''));
}

/**
 * Optional Image 2 packshot while Keep stays Image 1 — same garment-reinforce
 * pattern Outfit/Fitting uses. Never put Cast on Image 1 for Day Keep restages.
 * Custom BYO clothing attaches for Keep (reinforce) and Cast (try-on Image 2).
 */
export function resolveDayGarmentReinforce(input: {
  plateSource?: DayPlateSource | null;
  packshotUrl?: string | null;
  customGarmentUrl?: string | null;
  customGarmentFilename?: string | null;
}): { imageUrl?: string; imageFilename?: string; source: 'custom' | 'packshot' } | null {
  const customFilename = input.customGarmentFilename?.trim();
  const customUrl = input.customGarmentUrl?.trim();
  if (customUrl || customFilename) {
    if (input.plateSource !== 'keeper' && input.plateSource !== 'cast') {
      return null;
    }
    return {
      ...(customUrl ? { imageUrl: customUrl } : {}),
      ...(customFilename ? { imageFilename: customFilename } : {}),
      source: 'custom',
    };
  }
  if (input.plateSource !== 'keeper') {
    return null;
  }
  const url = input.packshotUrl?.trim();
  return url ? { imageUrl: url, source: 'packshot' } : null;
}

// A Day dress plate (day-dress-plate.ts) stands in for the packshot on face-crop engines: it
// is the Cast herself, dressed, on white — measured to hold poses there, unlike a BYO worn photo.
const FITTING_GARMENT_PACKSHOT_RE = /(?:^|[/\\=])(?:fitting-garment-packshot|day-dress-plate)[-_]/i;

/**
 * Clothing-only garment image (no worn body): the Keep packshot, or a custom
 * garment that Fitting Room already turned into a packshot. Face-break Day
 * stills can take these as Image 2; BYO worn photos teach studio voids.
 */
export function isClothingOnlyDayGarment(
  garment: { imageUrl?: string; imageFilename?: string; source: 'custom' | 'packshot' } | null
): boolean {
  if (!garment) {
    return false;
  }
  if (garment.source === 'packshot') {
    return true;
  }
  return [garment.imageFilename, garment.imageUrl].some(value =>
    FITTING_GARMENT_PACKSHOT_RE.test(value?.trim() ?? '')
  );
}

/**
 * Resolve the Day display plate: latest Outfit keeper when available, else Cast look.
 * Queue Image 1 uses this Keep when present (outfit continuity).
 */
export function resolveDayPlate(input: {
  character: CharacterRecord | null | undefined;
  gallery?: ComfyGalleryEntry[] | null;
}): DayPlate | null {
  const character = input.character;
  if (!character) {
    return null;
  }

  let look;
  try {
    look = activeLook(character);
  } catch {
    look = undefined;
  }
  const keeperIds = [...(look?.keeperEntryIds ?? [])].map(id => id.trim()).filter(Boolean);
  // The keeper picked "Use for Day and Story" first (M2 C6), then the newest finished one.
  const preferred = look?.preferredKeeperId?.trim();
  const order = [
    ...(preferred && keeperIds.includes(preferred) ? [preferred] : []),
    ...keeperIds.reverse().filter(id => id !== preferred),
  ];
  const gallery = input.gallery ?? [];
  if (order.length > 0 && gallery.length > 0) {
    for (const keeperId of order) {
      const kept = gallery.find(item => item.id === keeperId && item.status === 'completed');
      if (!kept) {
        continue;
      }
      // A posed Keep's standing picture, once it landed (fitting/keeper-stand-in.ts): her pose
      // in the kept picture was held into every Day still. Until then, the posed picture.
      const standing = keeperStandInEntry(look?.keeperStandIns?.[keeperId], gallery);
      const entry = standing && galleryEntryPrimaryViewUrl(standing)?.trim() ? standing : kept;
      const imageUrl = galleryEntryPrimaryViewUrl(entry)?.trim();
      if (!imageUrl) {
        continue;
      }
      const download = galleryEntryDownloadUrls(entry);
      const filename =
        download.filename[0]?.trim() || entry.images[0]?.filename?.trim() || undefined;
      return {
        imageUrl,
        filename,
        isolated: false,
        isolateSubject: false,
        source: 'keeper',
      };
    }
  }

  return resolveDayCastPlate(character);
}

/** Cast look plate only — no Outfit Keep garments (Sport kit replace). */
export function resolveDayCastPlate(
  character: CharacterRecord | null | undefined
): DayPlate | null {
  if (!character) {
    return null;
  }
  const cast = resolveFittingPlateFromCharacter(character);
  if (!cast?.filename?.trim() && !cast?.imageUrl?.trim()) {
    return null;
  }
  return {
    ...cast,
    source: 'cast',
  };
}

/**
 * Face / IP crop when it is a real face-only asset. Returns null when the
 * “face” lock is the same file as the Cast body plate (Cast sync often copies
 * the underwear plate into ipAdapter) — callers should fall back to the body
 * plate and discard clothing in the prompt instead of dropping Image 1.
 */
export function resolveDayFaceOnlyPlate(
  character: CharacterRecord | null | undefined
): DayPlate | null {
  const face = resolveCastFaceForPlate(character);
  if (!face?.filename?.trim() && !face?.imageUrl?.trim()) {
    return null;
  }
  if (castFaceDuplicatesBodyPlate(character)) {
    return null;
  }
  // A face lock that is itself a Cast plate (`cast-plate-…`: a whole body in the base-layer
  // underwear) is not a face picture. A look whose plate changed kept its old plate as the lock,
  // and nude stills took that underwear plate whole as Image 1 — beige bra and briefs in sex
  // scenes (user report 2026-10-05). The queue face-crops the body plate instead.
  if (isCastPlateFilename(face.filename) || isCastPlateFilename(face.imageUrl)) {
    return null;
  }
  return {
    filename: face.filename?.trim() || undefined,
    imageUrl: face.imageUrl?.trim() || undefined,
    isolated: false,
    isolateSubject: false,
    source: 'cast',
  };
}

/**
 * A Cast plate upload (`cast-plate-…`, `cast-plate-prepared-…`, `cast-plate-base-…`): a whole
 * body. The one implementation lives with the reference checks (reference-check.ts), which must
 * stay free of this module's imports.
 */
export const isCastPlateFilename = isCastPlateReferenceName;

/**
 * True when Cast IP/face lock points at the same asset as the Cast body plate.
 */
export function castFaceDuplicatesBodyPlate(
  character: CharacterRecord | null | undefined
): boolean {
  const face = resolveCastFaceForPlate(character);
  if (!face) {
    return false;
  }
  const body = resolveDayCastPlate(character);
  if (!body) {
    return false;
  }
  const faceFile = (face.filename ?? '').trim().toLowerCase();
  const bodyFile = (body.filename ?? body.originalFilename ?? '').trim().toLowerCase();
  if (faceFile && bodyFile && faceFile === bodyFile) {
    return true;
  }
  const faceUrl = (face.imageUrl ?? '').trim().toLowerCase();
  const bodyUrl = (body.imageUrl ?? body.originalUrl ?? '').trim().toLowerCase();
  if (faceUrl && bodyUrl && faceUrl === bodyUrl) {
    return true;
  }
  const faceBase = faceFile.split(/[/\\]/).pop() || '';
  const bodyBase = bodyFile.split(/[/\\]/).pop() || '';
  if (faceBase && bodyBase && faceBase === bodyBase) {
    return true;
  }
  return false;
}

/**
 * True when two plates are the same picture — by file, URL, or the original an isolated
 * (cut-out) copy was made from. The queue cuts Image 1 out on white, so its name differs
 * from the plate's while the person in it is the same.
 */
export function dayPlatesShareAPicture(
  a: FittingPlate | null | undefined,
  b: FittingPlate | null | undefined
): boolean {
  if (!a || !b) return false;
  const names = (plate: FittingPlate) =>
    [plate.filename, plate.imageUrl, plate.originalFilename, plate.originalUrl]
      .map(platePictureName)
      .filter(Boolean);
  const seen = new Set(names(a));
  return names(b).some(name => seen.has(name));
}

/**
 * The lead's body plate as an extra picture on a Qwen-Image 2.1 still (a duo's third image, a
 * nude solo's second), or null when it would only repeat her. It belongs next to a face crop;
 * since 2.1 started every clothed still from the full plate (day/still-plan.ts, 2026-10-20)
 * Image 1 already is that plate, and duo graphs carried her whole body twice — a cut-out copy
 * as Image 1 and the same picture again as Image 3 (user report 2026-10-22). A nude still whose
 * face crop failed starts from the whole Cast plate the same way.
 */
export function dayLeadBodyPlate<T extends FittingPlate>(input: {
  candidate: T | null | undefined;
  imageOne: FittingPlate | null | undefined;
  imageOneIsFaceCrop: boolean;
}): T | null {
  const plate = input.candidate ?? null;
  if (!plate || !(plate.filename?.trim() || plate.imageUrl?.trim())) return null;
  if (!input.imageOneIsFaceCrop) return null;
  if (dayPlatesShareAPicture(plate, input.imageOne)) return null;
  return plate;
}

/**
 * True when nude Day should auto-crop a face window from the Cast body plate
 * (no distinct face lock, or face lock is the same lingerie file).
 */
export function dayNudeNeedsAutoFaceCrop(character: CharacterRecord | null | undefined): boolean {
  if (!character) {
    return false;
  }
  if (resolveDayFaceOnlyPlate(character)) {
    return false;
  }
  return Boolean(resolveDayCastPlate(character));
}

/**
 * Nude adult Day: prefer a distinct face crop; otherwise Cast body plate as a
 * sync fallback (queue path auto-crops a top-center face window when needed).
 */
export function resolveDayQueueIdentityPlate(input: {
  character: CharacterRecord | null | undefined;
  displayPlate?: DayPlate | null;
  /** When true, never queue Outfit Keep as Image 1. */
  preferCastPlate?: boolean;
  /**
   * When true (nude omit-garment): use a distinct face crop if available,
   * else Cast body plate (queue may replace with an auto face crop).
   */
  preferFaceOnlyPlate?: boolean;
}): DayPlate | null {
  if (input.preferFaceOnlyPlate) {
    return resolveDayFaceOnlyPlate(input.character) ?? resolveDayCastPlate(input.character) ?? null;
  }
  if (input.preferCastPlate) {
    return resolveDayCastPlate(input.character) ?? input.displayPlate ?? null;
  }
  if (input.displayPlate?.source === 'keeper') {
    return input.displayPlate;
  }
  return resolveDayCastPlate(input.character) ?? input.displayPlate ?? null;
}

/** Stable key for the resolved Day plate so isolate overrides invalidate on change. */
export function dayPlateSourceKey(plate: DayPlate | null | undefined): string {
  if (!plate) {
    return '';
  }
  const url = plate.originalUrl?.trim() || plate.imageUrl?.trim() || '';
  const filename = plate.originalFilename?.trim() || plate.filename?.trim() || '';
  return `${plate.source}:${filename || url}`;
}

export type DayPlateIsolateCache = {
  isolateSubject?: boolean;
  referenceIsolated?: boolean;
  plateIsolateSourceKey?: string;
  /** The plate whose cut-out failed: queued as it is (not pending). */
  plateIsolateFailedKey?: string;
  plateImageUrl?: string;
  plateImageFilename?: string;
  plateOriginalUrl?: string;
  plateOriginalFilename?: string;
};

function pictureNames(...values: Array<string | undefined | null>): Set<string> {
  return new Set(values.map(value => platePictureName(value ?? undefined)).filter(Boolean));
}

/**
 * True only when the cache's plate picture is a cut-out: there is one, and it is neither the
 * plate's original picture nor the original it names (#264). Isolate off saves the original as
 * the plate and keeps the cut-out key, so a matching key alone once sent the photo, background
 * and all, as cut out. Any doubt reads as not cut out: pending, and the cut-out is made again.
 */
function cacheHoldsCutout(base: DayPlate, cache: DayPlateIsolateCache): boolean {
  const shown = pictureNames(cache.plateImageFilename, cache.plateImageUrl);
  if (!shown.size) return false;
  const originals = pictureNames(
    base.originalFilename,
    base.filename,
    base.originalUrl,
    base.imageUrl,
    cache.plateOriginalFilename,
    cache.plateOriginalUrl
  );
  for (const name of shown) if (originals.has(name)) return false;
  return true;
}

/**
 * Plate shown / queued for Day — applies isolate-on-white override when it matches
 * the current source plate, or falls back to the Cast original when isolate is off.
 */
export function resolveDayPlateForIsolate(input: {
  basePlate: DayPlate | null;
  isolateSubject: boolean;
  cache: DayPlateIsolateCache;
}): DayPlate | null {
  const base = input.basePlate;
  if (!base) {
    return null;
  }
  const sourceKey = dayPlateSourceKey(base);
  if (!input.isolateSubject) {
    const originalUrl = base.originalUrl?.trim() || base.imageUrl?.trim() || '';
    const originalFilename = base.originalFilename?.trim() || base.filename?.trim() || '';
    return {
      ...base,
      imageUrl: originalUrl || undefined,
      filename: originalFilename || undefined,
      isolated: false,
      isolateSubject: false,
    };
  }
  const overrideKey = input.cache.plateIsolateSourceKey?.trim() || '';
  const overrideUrl = input.cache.plateImageUrl?.trim() || '';
  const overrideFilename = input.cache.plateImageFilename?.trim() || '';
  if (
    (input.cache.plateIsolateFailedKey?.trim() || '') !== sourceKey &&
    overrideKey === sourceKey &&
    (overrideUrl || overrideFilename) &&
    cacheHoldsCutout(base, input.cache)
  ) {
    return {
      ...base,
      imageUrl: plateUrl(overrideUrl, overrideFilename) || base.imageUrl,
      // (An address that could be another Cast's takes no other picture's name: it is refused.)
      filename: overrideFilename || (isSharedPlateUrl(overrideUrl) ? undefined : base.filename),
      originalUrl:
        shownPlateUrl(plateUrl(input.cache.plateOriginalUrl, input.cache.plateOriginalFilename)) ||
        base.originalUrl ||
        base.imageUrl,
      originalFilename:
        input.cache.plateOriginalFilename?.trim() || base.originalFilename || base.filename,
      isolated: true,
      isolateSubject: true,
    };
  }
  if (base.isolated === true) {
    return { ...base, isolateSubject: true };
  }
  return {
    ...base,
    imageUrl: base.originalUrl?.trim() || base.imageUrl,
    filename: base.originalFilename?.trim() || base.filename,
    isolated: false,
    isolateSubject: true,
  };
}

/** The photo shown and kept once the cut-out is switched off: its own file, never one that can't be told. */
export function uncutDayPlate(
  base: DayPlate | null,
  cache: Pick<DayPlateIsolateCache, 'plateOriginalUrl' | 'plateOriginalFilename'>
): { imageUrl: string; filename: string } {
  const pairs = [
    [cache.plateOriginalUrl, cache.plateOriginalFilename],
    [base?.originalUrl, base?.originalFilename],
    [base?.imageUrl, base?.filename],
  ] as const;
  const firstName = pairs.map(([, name]) => name?.trim()).find(Boolean) || '';
  for (const [url, name] of pairs) {
    const imageUrl = shownPlateUrl(plateUrl(url, name));
    if (imageUrl) return { imageUrl, filename: name?.trim() || firstName };
  }
  return { imageUrl: '', filename: firstName };
}

/** True when isolate is on but the cutout for this plate is not ready yet. */
export function dayPlateIsolatePending(input: {
  basePlate: DayPlate | null;
  isolateSubject: boolean;
  cache: DayPlateIsolateCache;
}): boolean {
  if (!input.isolateSubject || !input.basePlate) {
    return false;
  }
  if (input.basePlate.isolated === true) {
    return false;
  }
  const sourceKey = dayPlateSourceKey(input.basePlate);
  // Its cut-out failed (no matte to be had): the photo goes as it is, not held for ever.
  if ((input.cache.plateIsolateFailedKey?.trim() || '') === sourceKey) return false;
  return !(
    (input.cache.plateIsolateSourceKey?.trim() || '') === sourceKey &&
    Boolean(input.cache.plateImageUrl?.trim() || input.cache.plateImageFilename?.trim()) &&
    cacheHoldsCutout(input.basePlate, input.cache)
  );
}
