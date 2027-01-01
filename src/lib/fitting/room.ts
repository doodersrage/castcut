import { resolveFittingPlateFromCharacter } from '../character/plate';
import type { CharacterRecord } from '@/lib/character/os';
import { buildSinglePersonUserDirective } from '@/lib/checks/single-person';
import type { RoleplayToolCache } from '@/lib/play/settings';
import { buildFeetPassPrompt, resolveFeetPassModel } from '@/lib/wardrobe/footwear-check';

export { buildFeetPassPrompt as buildFittingFeetPassPrompt, resolveFeetPassModel };

export type FittingCompareTryOn = {
  promptId: string;
  wardrobeId: string;
  wardrobeLabel?: string;
  imageUrl?: string;
  galleryEntryId?: string;
  /**
   * The dressed-plate store key for what this try-on was RENDERED with (plate, clothing, shoes,
   * engine) — absent for a custom-posed try-on, which is no base plate. Keep stores the try-on
   * under this key; the settings may have changed since it was queued.
   */
  dressPlateKey?: string;
  /**
   * Front and back: a second render of this try-on seen from behind, shown beside the front.
   * Keep, the review and the dressed plate always use {@link imageUrl} (Day and Story need the
   * front).
   */
  backImageUrl?: string;
  backPromptId?: string;
  backGalleryEntryId?: string;
  /**
   * Rendered in a custom pose (Pose → Custom). Its picture shows that pose, so Keep also renders
   * her standing in the same outfit (keeper-stand-in.ts): Day and Story start from that one.
   */
  posed?: boolean;
  /**
   * A posed try-on's dressed-plate key as if it had been rendered standing (what
   * {@link dressPlateKey} would have been): the standing picture Keep renders is stored under it.
   */
  standingDressPlateKey?: string;
};

/**
 * The try-on in flight (saved with Outfit's settings so a reload picks it up). A try-on with shoes
 * picked carries what its shoe check and feet pass need; the feet pass itself names the card it
 * replaces.
 */
export type FittingPendingTryOn = FittingCompareTryOn & {
  feetPass?: {
    shoeWords: string;
    /** Where Image 2 shows the shoes; absent when they go in words alone. */
    imagePlacement?: 'combined' | 'alone';
    /** The try-on's own Image 2 (the shoes, or the clothing with the shoes under it). */
    shoeImageFilename?: string;
    /**
     * The picked shoe picture itself (a kit's or your own photo): the pass sends it alone as
     * Image 2, large, instead of the try-on's clothing-and-shoes picture.
     */
    shoePicture?: { imageUrl?: string; imageFilename?: string };
    subject: 'she' | 'he';
    /** The engine the pass runs on (Edit 2511, whatever the try-on used); absent: the try-on's. */
    model?: string;
    /**
     * Run the pass when the shoe check cannot (no vision model): only where the shoes are known
     * to go missing (a custom pose on Edit 2511). Absent (a try-on saved before the check) = true.
     */
    whenUnchecked?: boolean;
  };
  /** This job is the feet pass for the Compare card with this prompt id. */
  replacesPromptId?: string;
  /** The feet pass's shoes, so its result is checked once more (said, never passed again). */
  verifyShoes?: string;
  /**
   * Front and back was on when the try-on was queued: once the front is final (after the feet
   * pass, when there is one) a back view is rendered from it.
   */
  backView?: {
    subject: 'she' | 'he';
    shoeWords?: string;
    /**
     * The custom pose the try-on was rendered in (lead only, no 3D rig — back-pose.ts): the back
     * view keeps that pose, seen from behind, instead of standing.
     */
    pose?: import('@/lib/pose/types').PhotoPose;
    /**
     * The same pose from the other side, drawn from its 3D rig (back-pose.ts
     * `rigSeenFromOtherSide`) when it had one: used instead of mirroring `pose`.
     */
    otherSide?: import('@/lib/pose/types').PhotoPose;
    /** The pose's camera picked a closer shot than full body: the back view keeps it. */
    closerShot?: boolean;
  };
  /** This job is the back view for the Compare card with this prompt id. */
  backOfPromptId?: string;
};

/** What follows a job of Outfit's chain that just landed: try-on → (feet pass) → back view. */
export type FittingChainStep = 'feet-pass' | 'back-view' | null;

/**
 * Whether Outfit should follow the saved in-flight job. Not when it already follows one, and not
 * when that job already landed here: the settings echo of "nothing pending" can arrive after the
 * landing, and putting the old job back landed it twice (two shoe passes for one try-on, live).
 */
export function shouldFollowFittingPending(
  saved: FittingPendingTryOn | null | undefined,
  following: FittingPendingTryOn | null | undefined,
  handledPromptIds: ReadonlySet<string>
): saved is FittingPendingTryOn {
  const id = saved?.promptId?.trim();
  if (!id || following) return false;
  return !handledPromptIds.has(id);
}

/**
 * After the shoe check of a landed try-on: the feet pass, or straight on to the back view (or the
 * end). `needsPass` is footwearNeedsFeetPass's answer.
 */
export function fittingStepAfterShoeCheck(
  landed: FittingPendingTryOn,
  needsPass: boolean
): FittingChainStep {
  if (needsPass) return 'feet-pass';
  return landed.backView ? 'back-view' : null;
}

export function fittingNextChainStep(landed: FittingPendingTryOn): FittingChainStep {
  // The back view ends the chain.
  if (landed.backOfPromptId?.trim()) return null;
  // The try-on itself (not its feet pass) may still need its shoes put on.
  if (landed.feetPass && !landed.replacesPromptId?.trim()) return 'feet-pass';
  return landed.backView ? 'back-view' : null;
}

// No cap (was 4 — the oldest try-ons dropped off the stage strip; user request 2026-10-08). Each
// entry is a picture reference, so a long list costs little in the saved settings.
export const FITTING_COMPARE_LIMIT = Number.POSITIVE_INFINITY;

/** Outfit micro-funnel chips: Look plate → try-on → Keep → Day. */
export type FittingOutfitPhaseId = 'plate' | 'tryon' | 'keep' | 'day';

export const FITTING_OUTFIT_PHASES: Array<{
  id: FittingOutfitPhaseId;
  label: string;
  description: string;
}> = [
  { id: 'plate', label: 'Plate', description: 'Lock a plate' },
  { id: 'tryon', label: 'Try-on', description: 'Queue a kit or BYO clothing' },
  { id: 'keep', label: 'Keep', description: 'Pick a winner for Short' },
  { id: 'day', label: 'Short', description: 'Continue to the short film' },
];

/** Active Outfit phase for the phase strip. */
export function resolveFittingOutfitPhase(input: {
  hasPlate: boolean;
  compareCount: number;
  continueDayReady?: boolean;
}): FittingOutfitPhaseId {
  if (input.continueDayReady) {
    return 'day';
  }
  if (input.compareCount > 0) {
    return 'keep';
  }
  if (input.hasPlate) {
    return 'tryon';
  }
  return 'plate';
}

/** Short user-facing reason Outfit queue is blocked, or null when ready. */
export function fittingQueueBlockReason(input: {
  hasCharacter: boolean;
  hasPlate: boolean;
  hasGarmentSource: boolean;
  referenceUploading?: boolean;
  garmentUploading?: boolean;
  isolateSubject?: boolean;
  isolatePending?: boolean;
  busy?: boolean;
  /** ComfyUI unreachable (render-backend-status): nothing can render. */
  renderOffline?: boolean;
}): string | null {
  if (input.renderOffline) {
    return 'ComfyUI is offline — try-ons wait until it’s back.';
  }
  if (!input.hasCharacter) {
    return 'Pick a Cast character first.';
  }
  if (!input.hasPlate) {
    return 'Add a plate (upload, Gallery, or Extract look) before Queue try-on.';
  }
  if (input.referenceUploading) {
    return 'Wait for the plate upload to finish.';
  }
  if (input.isolateSubject && input.isolatePending) {
    return 'Waiting for the plate’s cut-out to finish.';
  }
  if (input.garmentUploading) {
    return 'Wait for the clothing upload to finish.';
  }
  if (!input.hasGarmentSource) {
    return 'Pick a wardrobe kit or upload a clothing photo.';
  }
  if (input.busy) {
    return 'Already queueing a try-on…';
  }
  return null;
}

/** Remove one try-on from the compare strip (Pass / dismiss). */
export function dismissFittingCompareTryOn(
  current: FittingCompareTryOn[] | undefined,
  promptId: string
): FittingCompareTryOn[] {
  const id = promptId.trim();
  if (!id) {
    return current ?? [];
  }
  return (current ?? []).filter(item => item.promptId !== id);
}

/** Short status line for plate · kit/BYO chrome. */
export function fittingSessionStatusLine(input: {
  hasPlate: boolean;
  kitLabel?: string | null;
  hasByo?: boolean;
  byoLabel?: string | null;
}): string {
  const plate = input.hasPlate ? 'Plate ready' : 'No plate';
  if (input.hasByo) {
    // The vision description runs to a paragraph; a status line takes its opening words.
    const described = input.byoLabel?.replace(/\s+/g, ' ').trim() ?? '';
    const first = (described.split(/(?<=[.!?])\s/)[0] ?? described).replace(/[.!?]+$/, '');
    const byo = first.length > 64 ? `${first.slice(0, 63).trimEnd()}…` : first;
    return `${plate} · ${byo || 'Your clothing photo'}`;
  }
  const kit = input.kitLabel?.trim();
  if (kit) {
    return `${plate} · ${kit}`;
  }
  return `${plate} · No kit selected`;
}

/** Short outfit label for queue chrome / confirm-match line. */
export function clipFittingGarmentLabel(description: string, max = 96): string {
  const trimmed = description.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return 'uploaded clothing reference';
  }
  if (trimmed.length <= max) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Build ImageLightbox state for the compare strip (newest-first order preserved). */
export function buildFittingCompareLightboxState(
  tryOns: FittingCompareTryOn[],
  openPromptId: string,
  /** Open on the try-on's back view (when it has one) instead of its front. */
  options?: { back?: boolean }
): {
  images: string[];
  titles: string[];
  index: number;
  title: string;
} | null {
  // Each try-on's front, then its back view when it has one.
  const slides = tryOns.flatMap(tryOn => {
    const url = tryOn.imageUrl?.trim();
    if (!url) {
      return [];
    }
    const title = tryOn.wardrobeLabel?.trim() || tryOn.wardrobeId?.trim() || 'Try-on';
    const back = tryOn.backImageUrl?.trim();
    return [
      { promptId: tryOn.promptId, url, title, back: false },
      ...(back
        ? [{ promptId: tryOn.promptId, url: back, title: `${title} · back`, back: true }]
        : []),
    ];
  });
  if (slides.length === 0) {
    return null;
  }
  const wantBack = options?.back === true;
  const exact = slides.findIndex(
    slide => slide.promptId === openPromptId && slide.back === wantBack
  );
  const index = Math.max(
    0,
    exact >= 0 ? exact : slides.findIndex(slide => slide.promptId === openPromptId)
  );
  return {
    images: slides.map(slide => slide.url),
    titles: slides.map(slide => slide.title),
    index,
    title: slides[index]?.title ?? 'Try-on',
  };
}

/** Append a try-on to the compare strip (newest first, capped). */
export function pushFittingCompareTryOn(
  current: FittingCompareTryOn[] | undefined,
  entry: FittingCompareTryOn
): FittingCompareTryOn[] {
  const id = entry.promptId.trim();
  if (!id) {
    return current ?? [];
  }
  const without = (current ?? []).filter(item => item.promptId !== id);
  return [{ ...entry, promptId: id }, ...without].slice(0, FITTING_COMPARE_LIMIT);
}

/** Cast look/outfit plate → Story From-photo fields (no Day keepers / Look tiles). */
export function roleplayLookPlateFieldsFromCharacter(
  character: CharacterRecord | null | undefined
): Partial<RoleplayToolCache> | null {
  const plate = resolveFittingPlateFromCharacter(character);
  if (!plate) {
    return null;
  }
  const imageUrl = plate.imageUrl?.trim() || undefined;
  const filename = plate.filename?.trim() || undefined;
  if (!imageUrl && !filename) {
    return null;
  }
  return {
    playAs: 'photo',
    referenceImageUrl: imageUrl,
    referenceImageFilename: filename,
    referenceOriginalUrl: plate.originalUrl?.trim() || imageUrl,
    referenceOriginalFilename: plate.originalFilename?.trim() || filename,
    isolateSubject: plate.isolateSubject !== false,
    referenceIsolated: plate.isolated === true,
    ...(character?.id ? { referenceCharacterId: character.id } : {}),
  };
}

/**
 * Seed Story with the Cast look plate when the session has no reference yet.
 * Pass `force: true` after a Cast switch so a prior character's photo cannot stick.
 */
export function withRoleplayLookPlateFromCast(
  cache: RoleplayToolCache,
  character: CharacterRecord | null | undefined,
  options?: { force?: boolean }
): RoleplayToolCache {
  const fields = roleplayLookPlateFieldsFromCharacter(character);
  if (!fields) {
    return cache;
  }
  const hasRef = Boolean(cache.referenceImageUrl?.trim() || cache.referenceImageFilename?.trim());
  if (hasRef && options?.force !== true) {
    const owner = character?.id?.trim();
    const sameRef = Boolean(
      fields.referenceImageUrl && cache.referenceImageUrl?.trim() === fields.referenceImageUrl
    );
    return {
      ...cache,
      playAs: 'photo',
      ...(owner && sameRef && cache.referenceCharacterId && cache.referenceCharacterId !== owner
        ? { referenceCharacterId: owner }
        : {}),
    };
  }
  return { ...cache, ...fields };
}

export type FittingSwipeKit = {
  id: string;
  label: string;
  group?: string;
};

/**
 * Curated kit deck for Fitting swipe — non-empty catalog options in stable order
 * (outfit-group kits first, then label) so Prev/Next do not jump when selection changes.
 */
export function buildFittingSwipeDeck(
  options: Array<{ value: string; label: string; group?: string }>,
  limit?: number
): FittingSwipeKit[] {
  const kits: FittingSwipeKit[] = [];
  const seen = new Set<string>();
  for (const option of options) {
    const id = option.value?.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    kits.push({
      id,
      label: option.label?.trim() || id,
      group: option.group?.trim() || undefined,
    });
  }
  if (kits.length === 0) {
    return [];
  }

  const outfitFirst = [...kits].sort((left, right) => {
    const leftOutfit = /outfit/i.test(left.group ?? '') ? 0 : 1;
    const rightOutfit = /outfit/i.test(right.group ?? '') ? 0 : 1;
    if (leftOutfit !== rightOutfit) {
      return leftOutfit - rightOutfit;
    }
    return left.label.localeCompare(right.label);
  });

  return limit && limit > 0 ? outfitFirst.slice(0, limit) : outfitFirst;
}

export function fittingSwipeIndex(deck: FittingSwipeKit[], wardrobeId?: string): number {
  const id = wardrobeId?.trim();
  if (!id || deck.length === 0) {
    return -1;
  }
  const index = deck.findIndex(kit => kit.id === id);
  return index;
}

/** Wardrobe id used for swipe navigation — falls back to first deck kit when lock is outside the deck. */
export function resolveFittingDeckWardrobeId(
  deck: FittingSwipeKit[],
  wardrobeId?: string
): string | undefined {
  if (deck.length === 0) {
    return undefined;
  }
  const id = wardrobeId?.trim();
  if (id && deck.some(kit => kit.id === id)) {
    return id;
  }
  return deck[0]?.id;
}

export function fittingSwipeNeighbor(
  deck: FittingSwipeKit[],
  wardrobeId: string | undefined,
  delta: number
): FittingSwipeKit | null {
  if (deck.length === 0) {
    return null;
  }
  const currentId = resolveFittingDeckWardrobeId(deck, wardrobeId);
  const current = fittingSwipeIndex(deck, currentId);
  const base = current >= 0 ? current : 0;
  const next = (base + delta + deck.length) % deck.length;
  return deck[next] ?? null;
}

export type FittingPreviewPlate = {
  filename: string;
  imageUrl: string;
};

/** Stable key for preview-plate cache invalidation when the fitting reference changes. */
export function fittingPreviewPlateSourceKey(input: {
  referenceImageFilename?: string;
  referenceOriginalFilename?: string;
  referenceImageUrl?: string;
}): string {
  return [
    input.referenceImageFilename?.trim(),
    input.referenceOriginalFilename?.trim(),
    input.referenceImageUrl?.trim(),
  ]
    .filter(Boolean)
    .join('|');
}

/** Resolve a white-background plate for draft previews (sidecar cache only). */
export function resolveFittingKitPreviewPlate(input: {
  previewPlateFilename?: string;
  previewPlateUrl?: string;
  previewPlateSourceKey?: string;
  sourceKey: string;
}): FittingPreviewPlate | null {
  const cachedFilename = input.previewPlateFilename?.trim();
  if (cachedFilename && input.previewPlateSourceKey?.trim() === input.sourceKey.trim()) {
    return {
      filename: cachedFilename,
      imageUrl: input.previewPlateUrl?.trim() || '',
    };
  }
  return null;
}

/**
 * Edit instruction: turn a worn still or messy clothing photo into a clean
 * ghost-mannequin / flat-lay packshot (no person) for Outfit Image 2.
 * Keep this short — distilled edit stacks (4-step CFG 1) collapse long essays
 * into repeating patterns / glyph walls.
 */
export function buildFittingGarmentPackshotExtractPrompt(input?: {
  garmentDescription?: string;
}): string {
  const description = input?.garmentDescription?.trim();
  return [
    'Replace Image 1 with a photoreal ecommerce clothing product photograph of the same garments only.',
    description
      ? `Keep these garments exactly: ${description}.`
      : 'Keep the exact garments, colors, fabrics, and accessories from Image 1.',
    'Ghost mannequin or neat flat lay on a seamless pure white studio background.',
    'No person, no face, no skin, no hands, no head.',
    'One centered outfit, soft even studio light, sharp fabric detail.',
    'Real clothing photo — not a pattern, texture, grid, wallpaper, or text.',
  ].join(' ');
}

/**
 * Edit that turns a photo of someone wearing shoes into a shoes-only product shot.
 *
 * The shoes must be named: they are a few pixels of a full-body photo, and unnamed the edit
 * invents a pair (yellow rain boots came back as yellow heels 3/4, live 2026-10-01; named, the
 * right type 8/8).
 */
export function buildFootwearPackshotExtractPrompt(input?: { description?: string }): string {
  const named = input?.description?.trim().replace(/[.\s]+$/, '');
  return [
    `Replace Image 1 with a photoreal ecommerce product photograph of only the shoes worn in Image 1${named ? ` — ${named}` : ''}:`,
    'the same pair, both shoes side by side seen from a three-quarter angle, centered on a seamless pure white studio background.',
    'Keep the exact shoe type, colour, material, heel and straps.',
    'No person, no legs, no feet, no socks, no clothing.',
    'Soft even studio light, sharp detail.',
    'A real shoe photo — not a pattern, texture, grid or text.',
  ].join(' ');
}

export const FOOTWEAR_PACKSHOT_EXTRACT_NEGATIVE =
  'person, legs, feet, skin, dress, clothing, repeating pattern, tiled texture, wallpaper, illegible text, grid of icons, kaleidoscope, empty white frame';

/** Negatives for the packshot extract edit — fights the tiled/glyph collapse mode. */
export const FITTING_GARMENT_PACKSHOT_EXTRACT_NEGATIVE =
  'repeating pattern, tiled texture, seamless wallpaper, abstract geometry, glyph wall, illegible text, hieroglyphs, noise field, grid of icons, procedural texture, kaleidoscope, no clothing, empty frame';

const FITTING_GARMENT_NOUN_RE =
  /\b(shirt|dress|jacket|coat|pants|jeans|skirt|blouse|sweater|hoodie|suit|gown|boot|shoes?|sneakers?|blazer|trousers?|top|bottom|outfit|garment|fabric|sleeve|collar|hem|knit|denim|leather|silk|cotton|wool|vest|shorts|romper|jumpsuit|lingerie|bra|underwear|socks?|hat|scarf|bag|belt|tee|t-shirt|cardigan|parka|raincoat|kimono|robe|uniform|armor|corset|bodysuit|leggings|chino|loafer|heel|sandal|mitten|glove|tie|bow|clothing|apparel|wardrobe|fashion|ecommerce|product\s*photo|packshot|flat\s*lay|ghost\s*mannequin)\b/i;

const FITTING_GARMENT_COLLAPSE_RE =
  /\b(abstract|repeating pattern|tiled|glyph|wallpaper|texture map|geometric pattern|noise field|hieroglyph|illegible text|no clothing|empty frame)\b/i;

/**
 * True when vision (or a probe) clearly describes a collapsed packshot edit
 * (pattern wall / empty / glyph dump) — the only hard reject for Image 2.
 */
export function isCollapsedFittingGarmentDescription(text: string | null | undefined): boolean {
  const trimmed = text?.replace(/\s+/g, ' ').trim() ?? '';
  if (!trimmed) {
    return false;
  }
  return FITTING_GARMENT_COLLAPSE_RE.test(trimmed);
}

/** True when a vision scan reads as real garments (not a collapsed pattern dump). */
export function isPlausibleFittingGarmentDescription(text: string | null | undefined): boolean {
  const trimmed = text?.replace(/\s+/g, ' ').trim() ?? '';
  if (trimmed.length < 8) {
    return false;
  }
  if (isCollapsedFittingGarmentDescription(trimmed)) {
    return false;
  }
  return FITTING_GARMENT_NOUN_RE.test(trimmed);
}

/** Img2img instruction: keep identity, swap wardrobe to the locked kit. */
/**
 * Outfit's notes as styling for the clothes only. A Look handed Outfit its whole moodboard
 * prompt ("Compose a cohesive scene…", mood / lighting / palette / location lines): in a try-on
 * on white it asked for a sunset rooftop at the same time — warm, hard-lit, over-baked Klein
 * try-ons (2026-10-08). Scene lines are dropped; clothing styling stays.
 */
const FITTING_SCENE_NOTE_LINE_RE =
  /^\s*(?:compose (?:a|the) [^\n]*scene|subject:|character notes:|direction:|moodboard cues:|\d+\.\s*(?:mood|lighting|location|palette|composition|reference|setting|time)\b|notes:|\(reference still attached\)|output:|mood:|lighting:|palette:|location:|setting:|time of day:)/i;

export function fittingStylingNotes(notes: string | null | undefined): string {
  const lines = (notes ?? '').split('\n');
  const kept: string[] = [];
  let inCue = false;
  for (const line of lines) {
    if (/^\s*\d+\.\s/.test(line)) {
      inCue = FITTING_SCENE_NOTE_LINE_RE.test(line);
      if (inCue) continue;
    } else if (/^\s+notes:/i.test(line) && inCue) {
      continue;
    } else {
      inCue = false;
    }
    if (FITTING_SCENE_NOTE_LINE_RE.test(line)) continue;
    kept.push(line);
  }
  return kept
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function buildFittingOutfitPrompt(input: {
  outfitLabel: string;
  characterName?: string;
  /**
   * @deprecated Ignored — Cast look / bible clothing fights the try-on kit.
   * Identity comes from the plate image only.
   */
  characterDescriptor?: string;
  notes?: string;
  isolated?: boolean;
  /** When a garment packshot is queued as Image 2. */
  hasGarmentReference?: boolean;
  /** Vision (or manual) description of the BYO clothing photo. */
  garmentDescription?: string;
  /**
   * The footwear line (footwearPromptLine), when shoes were picked beside the clothing. Passed in
   * ready-made: this module is in most tool pages' chunks and must not pull footwear.ts into them.
   */
  footwearLine?: string;
  /** The shoes are pictured in Image 2: under the clothing, or as Image 2 on their own. */
  footwearImage?: 'combined' | 'alone' | null;
  /**
   * The Cast's marks that show in this outfit (cast-marks.ts castMarksLine), ready-made like the
   * footwear line. Glasses are not an accessory to discard; a tattoo shows where the outfit
   * leaves the skin bare.
   */
  marksLine?: string;
}): string {
  const outfit = input.outfitLabel.trim();
  const footwear = (input.footwearLine ?? '')
    // The try-on brief is a list of short lower-case instructions.
    .replace(/^FOOTWEAR \(mandatory\): /, 'footwear (mandatory): ')
    .replace(/\.$/, '')
    // Pictured shoes were drawn as a pair set down beside a barefoot model (Edit 2511, heels
    // under the dress in Image 2, 3/3 of the user's try-ons): say they are on her feet.
    .replace(
      /— exactly these, on both feet$/,
      (match, offset, whole: string) =>
        `— exactly these, worn on both feet (on ${/\bon his\b/.test(whole) ? 'his' : 'her'} feet, not set down beside ${/\bon his\b/.test(whole) ? 'him' : 'her'}); no bare feet`
    );
  const hasShoes = Boolean(footwear) && !/barefoot/i.test(footwear);
  const notes = fittingStylingNotes(input.notes);
  // No trailing full stop: the description is followed by one ("throughout.. Keep face").
  const garmentDescription = input.garmentDescription?.trim().replace(/[.\s]+$/, '');
  const garmentLine = input.hasGarmentReference
    ? garmentDescription
      ? `Apply the exact outfit from Image 2 (ghost-mannequin / flat-lay clothing packshot). Match silhouette, color, fabric, and accessories. Visible garments: ${garmentDescription}. Keep face, hair, body, and pose from Image 1.`
      : 'Apply the exact outfit from Image 2 (ghost-mannequin / flat-lay clothing packshot). Match silhouette, color, fabric, and accessories. Keep face, hair, body, and pose from Image 1.'
    : `replace: all clothing and footwear with this outfit — ${outfit}`;
  return [
    'Edit instruction for an outfit try-on:',
    input.hasGarmentReference
      ? input.footwearImage === 'combined'
        ? 'Image 1 is the person plate; Image 2 is the clothing-only packshot with the shoes underneath it (no person)'
        : 'Image 1 is the person plate; Image 2 is the clothing-only packshot (no person)'
      : input.footwearImage === 'alone'
        ? 'Image 1 is the person plate; Image 2 is a packshot of the shoes only (no person)'
        : null,
    'keep: face, hair, body identity, skin tone, and likeness from the reference plate only',
    // No `subject: <name>`: identity is Image 1's, and an unusual name ("Pemble the
    // Cap-Weaver") was painted into the try-on as a logo (2026-10-11).
    // Never inject Cast look / bible notes — they often name the plate's clothes and
    // the edit model will "keep" them. Wardrobe authority is outfit / Image 2 only.
    'ignore Cast look notes, character bible clothing, and any wardrobe described on the character record',
    garmentLine,
    input.hasGarmentReference ? `outfit name (confirm match): ${outfit}` : null,
    // A photo of a top alone: Klein 9B Distilled left the plate's underwear as the bottoms (2/2);
    // with this line it added shorts 3/3, one-piece garments unchanged (live A/B, 2026-10-08).
    // Said for anyone, lengths kept: a man's three-piece suit (full-length trousers in the
    // packshot) came out with shorts 2/2 on the "she … (shorts, a skirt or trousers)" wording;
    // trousers 2/2 with this (Turbo, 2026-10-18).
    input.hasGarmentReference
      ? 'keep every garment the length it is in Image 2 (full-length trousers stay full length); if Image 2 shows only a top, the person also wears simple bottoms that go with it (trousers, jeans, shorts or a skirt) — never underwear showing; a one-piece garment (dress, romper, bodysuit) needs nothing added'
      : null,
    footwear || null,
    input.marksLine?.trim()
      ? `keep the person's own marks (part of them, not clothing): ${input.marksLine.trim()}`
      : null,
    `${
      hasShoes
        ? 'discard every garment, uniform, shoe, bag, hat, and accessory from Image 1 unless the new outfit explicitly includes them — the footwear above replaces its shoes'
        : 'discard every garment, uniform, shoe, bag, hat, and accessory from Image 1 unless the new outfit explicitly includes them'
    }${input.marksLine?.trim() ? ' (the marks above stay)' : ''}`,
    'do not restore the reference photo street clothes even if they match older look notes',
    input.isolated
      ? 'background: clean plain studio / white seamless; no scene from the original photo'
      : 'background: keep a simple neutral setting; do not invent a busy location',
    // The opener allows the lighting to change; a try-on on white wants plain studio light (a
    // Look's sunset backlight in the notes gave Klein try-ons hard, warm, over-baked light).
    input.isolated
      ? 'lighting: soft, even studio light from the front — no sunset, backlight, colored light or hard shadows'
      : null,
    notes
      ? `styling tweaks for the new outfit only (never restore Image 1 clothes): ${notes}`
      : null,
    hasShoes
      ? // A three-quarter crop cuts off the shoes that were picked.
        'output: single full-body fashion still of the same person in the new kit — head to feet in frame, both feet and the shoes on them visible'
      : 'output: single full-body or three-quarter fashion still of the same person in the new kit',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Tighter instruction for draft swipe thumbs — identity comes from the plate only;
 * no character hints, notes, or scene flavor that can spawn weapons/props/backgrounds.
 */
export function buildFittingKitPreviewPrompt(input: {
  outfitLabel: string;
  hasGarmentReference?: boolean;
}): string {
  const outfit = input.outfitLabel.trim();
  const garmentLine = input.hasGarmentReference
    ? 'Apply the exact outfit from Image 2 (garment packshot). Match silhouette, color, and fabric. Keep face, hair, body, and pose from Image 1.'
    : `Replace all clothing, armor, footwear, and accessories with: ${outfit}.`;
  return [
    buildSinglePersonUserDirective(),
    garmentLine,
    input.hasGarmentReference ? `Outfit name (confirm match): ${outfit}.` : null,
    'Remove every garment, weapon, prop, mask, and handheld item from the reference photo unless the new outfit explicitly includes them.',
    'Same person, face, hair, skin tone, body shape, and pose as the reference photo.',
    'Plain white studio background. One person only — no duplicates, panels, or extra figures.',
    'Empty hands unless the new outfit explicitly includes handheld items.',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Outfit custom pose (the joint editor's skeleton as Image 3): the try-on prompt keeps "pose from
 * Image 1" in several places — take the stance from the pose map instead and keep the rest.
 */
export function withFittingCustomPose(prompt: string): string {
  return [
    prompt
      .replace(
        /\bbody, and pose from Image 1\b/g,
        'and body from Image 1 — but the stance from the pose map in Image 3'
      )
      .replace(
        /\bbody shape, and pose as the reference photo\b/g,
        'and body shape as the reference photo, in the pose from Image 3'
      )
      .replace(/\band pose\b(?= from Image 1)/g, ''),
    'POSE: Image 3 is a pose map (a skeleton, not a person) — the body takes exactly that stance: arms, legs, head tilt and weight as drawn. Change only the stance; the outfit, face and setting stay.',
  ].join('\n');
}

/** Stored footwear words that mean no shoes (mirrors footwear.ts, which this module must not pull in). */
const FITTING_BAREFOOT_RE = /^(?:barefoot|bare feet|no shoes|none|nothing)$/i;

/**
 * The shoe check and feet pass for a try-on (any engine) with real shoes picked — not barefoot,
 * not left to the outfit — or null when there is nothing to check or no engine to pass on.
 * `whenUnchecked`: run the pass even without a vision check — always (picked shoes land ~1 of 10).
 */
export function fittingFeetPassPlan(input: {
  model?: string | null;
  hasCustomPose: boolean;
  footwear?: string | null;
  hasShoeImage?: boolean;
  installed?: ((modelId: string) => boolean) | null;
}): { model: string; whenUnchecked: boolean } | null {
  const words = (input.footwear ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,\s]+$/, '');
  if (FITTING_BAREFOOT_RE.test(words)) return null;
  if (!words && input.hasShoeImage !== true) return null;
  const model = resolveFeetPassModel(input.model, input.installed);
  if (!model) return null;
  // Unchecked (no vision model, or LM Studio could not load it while ComfyUI held the card): pass
  // anyway — try-ons with picked shoes came back right ~1 of 10 without it (Castcut_03148 stayed
  // barefoot that way), and the pass put them on 9 of 9.
  // Klein 9B Distilled put the picked shoes on 12 of 12 try-ons by itself (2511: 2 of 12), and a
  // blind pass would swap the card over to Edit 2511 — only a failed check sends it there.
  return { model, whenUnchecked: !/klein/i.test(input.model ?? '') };
}

/**
 * Edit 2511 paints a custom pose's figure barefoot: picked shoes came back 0 of 12 with the pose
 * map. A second, short edit of the finished try-on (no pose map) put them on 4 of 4 — needed only
 * there, and only for real shoes (not barefoot or left to the model). Shoes pictured with no words
 * still count: the try-on named them "the shoes shown in Image 2".
 */
export function fittingNeedsFeetPass(input: {
  model?: string | null;
  hasCustomPose: boolean;
  footwear?: string | null;
  hasShoeImage?: boolean;
}): boolean {
  if (!input.hasCustomPose) return false;
  if (!String(input.model ?? '').includes('qwen-image-edit-2511')) return false;
  const words = (input.footwear ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;,\s]+$/, '');
  if (FITTING_BAREFOOT_RE.test(words)) return false;
  return Boolean(words) || input.hasShoeImage === true;
}

/**
 * The feet pass landed: its picture takes the try-on's card in place (same spot in Compare), with
 * the pass's job and gallery entry. A card dismissed meanwhile stays gone.
 */
export function replaceFittingCompareTryOnImage(
  current: FittingCompareTryOn[],
  replacesPromptId: string,
  next: { promptId: string; imageUrl: string; galleryEntryId?: string }
): FittingCompareTryOn[] {
  const id = replacesPromptId.trim();
  if (!id || !current.some(item => item.promptId === id)) return current;
  return current.map(item => {
    if (item.promptId !== id) return item;
    const {
      dressPlateKey: _posedTryOnsHaveNone,
      // A back view of the old front would show the wrong shoes; the new front gets its own.
      backImageUrl: _staleBack,
      backPromptId: _staleBackPrompt,
      backGalleryEntryId: _staleBackEntry,
      ...rest
    } = item;
    void _posedTryOnsHaveNone;
    void _staleBack;
    void _staleBackPrompt;
    void _staleBackEntry;
    return {
      ...rest,
      promptId: next.promptId.trim() || id,
      imageUrl: next.imageUrl,
      ...(next.galleryEntryId ? { galleryEntryId: next.galleryEntryId } : {}),
    };
  });
}

/**
 * Front and back: asked for in the try-on prompt, the two panels came 0 of 2. A second edit of
 * the finished try-on (Image 1 alone, Edit 2511) turned her around with the dress and heels on,
 * 4 of 4 live.
 */
const HEELED_SHOES_RE = /\b(?:heels?|heeled|stilettos?|pumps?|wedges?|platforms?|kitten)\b/i;
const FLAT_SHOES_RE =
  /\b(?:sneakers?|trainers?|running shoes?|flats|ballet|loafers?|slip-ons?|plimsolls?|espadrilles?|flip[- ]?flops?|slides?|moccasins?|boat shoes?)\b/i;

/**
 * True when a back view of this pose (its words seen from behind, customPoseWords) is seated on
 * a seat. Its back view goes without the turned pose map: mirrored, the map keeps her knees where
 * the front had them and the model drew the front of her legs again — knees, shins and the toes
 * of her heels facing the camera under a bare back (sit-2 on Noct-Q, 2026-10-22: 0/1 with the
 * map, 0/1 with the map's legs cut off; words alone sat her on a stool from behind 2 of 3, her
 * calves and heels toward the camera 3 of 3). Kneeling and arms-up keep their map (live, 4/4).
 * Floor sitting is not a seat.
 */
export function fittingBackViewIsSeated(words: string | null | undefined): boolean {
  return fittingPoseSitKind(words) === 'seat';
}

/** Where the hips rest in the stance's first clause: a seat, or the ground itself. */
const GROUND_SIT_RE = /\b(?:floor|ground|grass|sand|beach|rug|carpet|mat|blanket|lawn)\b/i;

/**
 * How a custom pose sits, from its words (customPoseWords, front or back): `seat` on a stool,
 * chair or bench ("seated …", "sitting on a sofa"), `floor` on the ground ("sitting cross-legged
 * on the floor", "sitting on the floor, knees up"), null when not sitting.
 */
export function fittingPoseSitKind(words: string | null | undefined): 'seat' | 'floor' | null {
  const text = words?.trim() ?? '';
  if (!/^(?:seated|sitting)\b/i.test(text)) return null;
  const stance = text.split(/[,;—]/)[0] ?? '';
  return GROUND_SIT_RE.test(stance) ? 'floor' : 'seat';
}

/**
 * The seat a seated try-on sits on: the one the pose names ("sitting on a bench"), else a low
 * stool — no chair back to hide her back in the back view, and low so she sits rather than
 * perches (a plain stool drew a tall bar stool she leaned on, Turbo 2 of 8).
 */
const FITTING_STOOL = 'a low plain light-wood stool';

export function fittingSeatNoun(words: string | null | undefined): string {
  const named = /^sitting on ((?:an?|the) [^,;—]+)/i.exec(words?.trim() ?? '')?.[1]?.trim();
  return named && !GROUND_SIT_RE.test(named) ? named : FITTING_STOOL;
}

/** "stool" for the default seat, the named seat's own noun phrase otherwise. */
function seatThing(seat: string): string {
  return seat === FITTING_STOOL ? 'stool' : seat.replace(/^(?:an?|the) /i, '');
}

/**
 * A seated custom-pose try-on: the seat named in the POSE FIRST line and in a SEAT line right
 * after it, and the plain studio told it holds that seat. The pose map and "hips on a seat" alone
 * drew her sitting on air or standing — sit-2, 4 seeds, 2026-10-22: Turbo-8 0 of 4 on a seat (3
 * on air, 1 standing), Noct-Q 0 of 4 (all on air); with these lines Turbo 8 of 8, Noct-Q 4 of 4,
 * Noct-Q Fast 8 of 8 on a visible stool. Saying only "a stool" drew a tall bar stool Turbo
 * perched against (2 of 8); low, with her thighs along the seat, it sat her 8 of 8.
 * Floor sitting and every other pose: the prompt as it was.
 */
export function withFittingSeat(
  prompt: string,
  words: string | null | undefined,
  pronoun: 'she' | 'he' = 'she'
): string {
  if (fittingPoseSitKind(words) !== 'seat') return prompt;
  const seat = fittingSeatNoun(words);
  const thing = seatThing(seat);
  const possessive = pronoun === 'he' ? 'his' : 'her';
  const object = pronoun === 'he' ? 'him' : 'her';
  const line = `SEAT: ${pronoun} sits on ${seat}, ${possessive} full weight on it: ${possessive} bottom rests on its seat, ${possessive} thighs lie along the seat, ${possessive} knees bent and ${possessive} feet on the floor; the ${thing} and its legs clearly visible under ${object} — never standing, never perched against it, never sitting on air.`;
  const lines = prompt.split('\n');
  const first = lines.findIndex(text => text.startsWith('POSE FIRST:'));
  if (first >= 0) {
    lines[first] = lines[first]!.replace(
      new RegExp(`^POSE FIRST: ${pronoun} is (seated|sitting)\\b(?! on)`),
      `POSE FIRST: ${pronoun} is $1 on ${seat}`
    );
  }
  lines.splice(first >= 0 ? first + 1 : 0, 0, line);
  return lines
    .join('\n')
    .replace(
      /\bbackground: clean plain studio \/ white seamless;/,
      `background: clean plain studio / white seamless, with only the ${thing} ${pronoun} sits on;`
    );
}

/**
 * A seated back view's seat and legs, seen from behind (fittingBackViewIsSeated). The same seat
 * as the front, by name, its legs said to show: "a plain low stool, mostly hidden under her"
 * drew no seat — a half-squat — 7 of 8 from a front on a stool (Turbo-8 and Noct-Q, 4 seeds each,
 * 2026-10-22); "the same stool as in Image 1 … its legs clearly visible" 8 of 8.
 */
function backViewSeatedLine(
  pronouns: {
    subject: string;
    possessive: string;
    object: string;
  },
  words: string
): string {
  const { subject, possessive, object } = pronouns;
  const Subject = subject[0]!.toUpperCase() + subject.slice(1);
  const thing = seatThing(fittingSeatNoun(words));
  return `${Subject} sits on the same ${thing} as in Image 1, ${possessive} hips resting on its seat; its legs stand on the floor under ${object}, clearly visible below ${possessive} hips and between ${possessive} legs — never sitting on air, never squatting. Seen from behind, ${possessive} knees point away from the camera; we see the backs of ${possessive} calves and the heels of ${possessive} shoes — never ${possessive} knees, shins or the toes of ${possessive} shoes facing the camera.`;
}

/**
 * The back view's shoe sentence. Heeled shoes keep their heel shape (stilettos came back as block
 * heels 4/4 without it, 0/4 with it); flat shoes are told they are flat — the heel sentence on
 * sneakers drew kitten heels (user report, 2026-10-08).
 */
function backViewShoeLine(shoes: string, possessive: string): string {
  if (HEELED_SHOES_RE.test(shoes) && !FLAT_SHOES_RE.test(shoes)) {
    return `On ${possessive} feet: ${shoes}, exactly as in Image 1 — the same heel height and the same heel shape (a thin stiletto stays a thin stiletto, a block heel stays a block heel).`;
  }
  if (FLAT_SHOES_RE.test(shoes)) {
    return `On ${possessive} feet: ${shoes}, exactly as in Image 1 — flat soles, no heel.`;
  }
  return `On ${possessive} feet: ${shoes}, exactly as in Image 1.`;
}

export function buildFittingBackViewPrompt(input: {
  subject?: 'she' | 'he';
  /** The picked shoes in words: without them stilettos came back as block heels 4/4; with, 0/4. */
  shoeWords?: string;
  /**
   * The try-on's custom pose: the back view keeps it. `words` is the pose as seen from behind
   * (customPoseWords of the turned pose); `map` when a pose map of it rides as Image 2;
   * `fromFront` when the pose already faced away, so its other side is her front.
   */
  pose?: { words?: string; map?: boolean; fromFront?: boolean; closerShot?: boolean } | null;
}): string {
  const possessive = input.subject === 'he' ? 'his' : 'her';
  const object = input.subject === 'he' ? 'him' : 'her';
  const shoes = input.shoeWords?.trim();
  const shoeLine = shoes ? backViewShoeLine(shoes, possessive) : '';
  if (input.pose) {
    const words = input.pose.words?.trim().replace(/[.\s]+$/, '') ?? '';
    const side = input.pose.fromFront
      ? `seen from the front — the camera has gone around to face ${object}, ${possessive} face and the front of the outfit visible`
      : `seen from directly behind — a back view: the camera has gone around behind ${object}, so we see ${possessive} back, the back of ${possessive} head and hair and the back of the outfit`;
    return [
      `Edit Image 1: the same person in exactly the same outfit and shoes, holding exactly the same pose as in Image 1, ${side}.`,
      words ? `The pose: ${words}.` : '',
      !input.pose.fromFront && fittingBackViewIsSeated(words)
        ? backViewSeatedLine(
            { subject: input.subject === 'he' ? 'he' : 'she', possessive, object },
            words
          )
        : '',
      input.pose.map
        ? `Image 2 is a pose map (a skeleton, not a person) of that pose ${input.pose.fromFront ? 'from the front' : 'from behind'}: the body takes exactly that stance.`
        : '',
      input.pose.closerShot ? 'The same framing as Image 1.' : 'Full body head to feet in frame.',
      'Same body, same proportions, same light and same plain background as Image 1. One person.',
      shoeLine,
    ]
      .filter(Boolean)
      .join(' ');
  }
  return [
    'Edit Image 1: the same person in exactly the same outfit and shoes, seen from directly behind — a back view, standing, full body head to feet,',
    `${possessive} hair and the back of the outfit and the shoes visible.`,
    'Same body, same proportions, same light and same plain background as Image 1. One person.',
    shoeLine,
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Keep of a posed try-on: the same outfit with her standing — the picture Day and Story start
 * from (a sitting or arms-up Keep as Image 1 held that pose into their stills). An edit of the
 * kept picture, so the outfit stays the one she kept. Words alone stood her up (sitting,
 * kneeling: live on Qwen-Image 2.1 Turbo and Noct-Q, 2026-10-22) — no pose map.
 */
export function buildFittingStandingPlatePrompt(input: {
  subject?: 'she' | 'he';
  shoeWords?: string;
}): string {
  const possessive = input.subject === 'he' ? 'his' : 'her';
  const shoes = input.shoeWords?.trim();
  return [
    `Edit Image 1: the same person in exactly the same outfit and shoes, now standing up straight on both feet, facing the camera — a plain front view, full body head to feet, ${possessive} arms relaxed down at ${possessive} sides, feet a little apart, looking at the camera.`,
    'Change only the pose: the face, hair, body, every part of the outfit and the shoes stay exactly as in Image 1. Plain light studio background, even light. One person.',
    shoes ? `On ${possessive} feet: ${shoes}, exactly as in Image 1.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * The back view landed: it goes beside the front on that try-on's card. A card dismissed (or
 * whose front changed) meanwhile is left alone.
 */
export function setFittingCompareTryOnBackImage(
  current: FittingCompareTryOn[],
  frontPromptId: string,
  back: { promptId: string; imageUrl: string; galleryEntryId?: string }
): FittingCompareTryOn[] {
  const id = frontPromptId.trim();
  if (!id || !back.imageUrl.trim() || !current.some(item => item.promptId === id)) return current;
  return current.map(item =>
    item.promptId === id
      ? {
          ...item,
          backImageUrl: back.imageUrl.trim(),
          ...(back.promptId.trim() ? { backPromptId: back.promptId.trim() } : {}),
          ...(back.galleryEntryId ? { backGalleryEntryId: back.galleryEntryId } : {}),
        }
      : item
  );
}

/**
 * Outfit's default engine: Qwen-Image 2.1 Turbo, else Edit 2511 Lightning 8. Klein 9B Distilled led this list for a day
 * (2026-10-08: median 16 s vs 55 s, the picked shoes 12 of 12 vs 2 of 12) but it loses the
 * clothing's detail (user report the same day); it stays a pick in the Engine chip. A player
 * Outfit switched to Klein goes back once (lastApplied was Klein).
 */
export const FITTING_DEFAULT_ENGINES = [
  // Qwen-Image 2.1 Turbo first (2026-10-17, the same try-on graph and four seeds: the dress and
  // its lacing right 4/4 like Edit 2511, the pose held; Turbo is the Day default too).
  'qwen-image-2.1-edit-turbo-8',
  'qwen-image-edit-2511-lightning-8',
] as const;

/**
 * The engine Outfit should switch to, or null: the best installed of FITTING_DEFAULT_ENGINES,
 * once per engine (`lastApplied` — so the player's own pick stays until a better engine is
 * installed). Unknown install state (no model list yet): wait (null).
 */
export function fittingDefaultEngineSwitch(input: {
  currentModel?: string | null;
  installed: ((modelId: string) => boolean) | null;
  lastApplied?: string | null;
}): string | null {
  if (!input.installed) return null;
  const best = FITTING_DEFAULT_ENGINES.find(id => input.installed!(id));
  if (!best || best === input.lastApplied || best === input.currentModel) return null;
  return best;
}

/** The best installed default engine (for recording it), or null. */
export function fittingBestDefaultEngine(
  installed: ((modelId: string) => boolean) | null
): string | null {
  return installed ? (FITTING_DEFAULT_ENGINES.find(id => installed(id)) ?? null) : null;
}

export { resolveFittingPlateFromCharacter, resolveLookPlate } from '../character/plate';
export type { FittingPlate } from '../character/plate';
