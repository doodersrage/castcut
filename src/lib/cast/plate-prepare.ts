/**
 * Cast home "Prepare plate": one edit that turns the look plate into the simplest picture to pose
 * from — standing upright facing the camera, in the plain base layer every Cast plate is meant to
 * wear (see buildLookCastPlatePrompt), on plain white. Each part can be left out (keep the outfit,
 * keep the scene). Replaces "Remove clothing", which was the base-layer part alone.
 */

import { waitForGalleryPromptIds } from '@/lib/best-of-n/vision-queue';
import { galleryEntryPrimaryViewUrl } from '@/lib/gallery/comfyui-gallery';
import { IDENTITY_MEDIA_URL } from '@/lib/gallery/media-client';
import { loadComfyUiSettings } from '@/lib/comfyui/settings';
import { getCharacter, setLookPlateStance, type CharacterRecord } from '@/lib/character/os';
import { castMarkEditPhrases } from '@/lib/cast/marks';
import type { DayPartnerNoun } from '@/lib/day/partner';
import { STILL_MIN_FACE_MATCH } from '@/lib/face/match';
import { measureStillFaceMatch } from '@/lib/face/match-client';
import { resolveFittingGarmentPackshotModel } from '@/lib/fitting/kit-previews';
import { resolveFittingPlateFromCharacter, type FittingPlate } from '@/lib/fitting/room';
import type { ComfyImageModel } from '@/lib/comfy-models/client';
import { collectIsolateSourceUrls, loadImageBlobFromUrls } from '@/lib/edit/isolate-subject';
import { applyCastLookPlateFromSource } from '@/lib/look/outfit-plate';
import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import { plateStanceKey } from '@/lib/plate/stance';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { isSystemWorkflowSupportedModel } from '@/lib/workflow/system-workflow-runtime';
import {
  fetchComfyObjectInfoModelsCached,
  readAnyCachedComfyObjectInfoModels,
  readCachedComfyObjectInfoModels,
} from '@/lib/comfyui/object-info-cache';
import type { ComfyUiModelLists } from '@/lib/comfyui/object-info';
import type { ModelCheckpointMap } from '@/lib/model/checkpoint-map';
import { installedComfyModels } from '@/lib/model/picker';
import { COMFY_IMAGE_MODELS } from '@/lib/comfy-models/client';
import type { SendComfyUiOptions } from '@/hooks/prompt-result/comfy-ui-types';

export type CastPlatePrepareOptions = {
  /** Standing upright, facing the camera, full body head to feet. */
  stand: boolean;
  /** The plain base layer instead of the photo's outfit (barefoot). */
  baseLayer: boolean;
  /** Plain white instead of the photo's scene. */
  whiteBackground: boolean;
  /** Paint the Cast's marks on (cast-marks.ts): the plate carries them into every still. */
  marks?: boolean;
  /**
   * Shave him clean (the Cast's facial hair trait is Clean-shaven). UltraReal draws stubble on
   * men whatever the words say (0 of 9 clean across three wordings and the lead line); this edit
   * on Edit 2511 shaved 2 of 2 and kept the rest (2026-10-14).
   */
  shave?: boolean;
  /**
   * Look traits changed on Cast home (plateTraitEdit): one sentence each, so the plate matches the
   * new description. `hair` / `body` say the edit changes them (not kept).
   */
  traits?: { changes: string[]; hair: boolean; body: boolean };
};

export const DEFAULT_CAST_PLATE_PREPARE_OPTIONS: CastPlatePrepareOptions = {
  stand: true,
  baseLayer: true,
  whiteBackground: true,
};

export function hasCastPlatePrepareStep(options: CastPlatePrepareOptions): boolean {
  return (
    options.stand ||
    options.baseLayer ||
    options.whiteBackground ||
    options.marks === true ||
    options.shave === true ||
    Boolean(options.traits?.changes.length)
  );
}

/** The base layer, said for who wears it (a man's plate isn't put in a bra). */
function baseLayerWords(noun: DayPartnerNoun): string {
  if (noun === 'man') {
    return 'plain light-grey fitted boxer briefs and a plain white fitted tank top, no pattern, no logo';
  }
  if (noun === 'woman') {
    return 'plain light-beige fitted underwear — a simple bra and briefs, no pattern, no logo';
  }
  return 'plain light-beige fitted underwear, no pattern, no logo';
}

/**
 * Short on purpose — distilled edit stacks (Lightning, CFG 1) drift on long briefs.
 * Live (2026-10-03, Edit 2511 Lightning-8 at 1104×1472, lying / kneeling / seated Day stills):
 * all three steps 8 of 8 (standing, beige bra + briefs, barefoot, clean white — no isolate pass
 * needed); outfit kept 8 of 8 (same dress and shoes, a held bag dropped by "no props"). Faces
 * scored 0.33–0.56 distance from a frontal source; a profile source scores ~0.8 (InsightFace
 * can't compare a side face), so the drift warning is a hint, not a verdict. "Keep the
 * background" let a white cutout drift grey on the base-layer-only edit (Rapid AIO,
 * 2026-09-27), so white is named whenever it is wanted.
 */
export function buildCastPlatePreparePrompt(input: {
  options: CastPlatePrepareOptions;
  noun?: DayPartnerNoun;
  /** The plate is already a cutout on white. */
  onWhite?: boolean;
  /** Her marks for the edit (castMarkEditPhrases), when options.marks. */
  marks?: string[];
}): string {
  const { stand, baseLayer, whiteBackground } = input.options;
  const marks = input.options.marks ? (input.marks ?? []).filter(Boolean) : [];
  const noun = input.noun ?? 'woman';
  const possessive = noun === 'man' ? 'his' : noun === 'woman' ? 'her' : 'their';
  const white = whiteBackground || input.onWhite === true;
  const traitChanges = (input.options.traits?.changes ?? []).filter(Boolean);
  const parts: string[] = ['Edit Image 1:'];
  if (stand) {
    parts.push(
      baseLayer
        ? 'the same person, now standing upright facing the camera, relaxed arms, full body head to feet in frame.'
        : 'the same person in exactly the same clothes and shoes, now standing upright facing the camera, relaxed arms, full body head to feet in frame.'
    );
  } else if (baseLayer) {
    parts.push(
      whiteBackground && !input.onWhite
        ? 'change the clothing and the background.'
        : 'change only the clothing.'
    );
  } else if (whiteBackground) {
    parts.push('change only the background.');
  } else if (traitChanges.length) {
    parts.push('change only these details.');
  } else if (input.options.shave && !marks.length) {
    parts.push(`make ${noun === 'woman' ? 'her' : noun === 'man' ? 'him' : 'them'} clean-shaven.`);
  } else {
    parts.push(`add only ${input.noun === 'man' ? 'his' : 'her'} marks.`);
  }
  if (input.options.shave) {
    parts.push(
      // Live (2026-10-14): the face-only wording also took his chest hair and toned his body
      // once — the face is the only thing shaved.
      `Shave off all ${possessive} stubble and beard so ${possessive} cheeks, jaw, chin and upper lip are smooth bare skin. Shave only the face: keep ${possessive} chest hair, body hair and body exactly as they are.`
    );
  }
  parts.push(...traitChanges);
  if (baseLayer) {
    parts.push(
      `Replace every garment, shoe and accessory with ${baseLayerWords(noun)} — barefoot.`
    );
  }
  if (white) {
    parts.push('Plain pure white background, no props.');
  }
  if (marks.length) {
    // Live (2026-10-14, Edit 2511 Lightning-8): glasses, a mole and a forearm rose added with the
    // rest kept; "left" alone put the tattoo on the wrong arm 1 of 2, so the side is said as the
    // picture shows it (castMarkEditPhrases).
    parts.push(`Add ${possessive} marks, clearly visible: ${joinAnd(marks)}.`);
  }
  if (stand) {
    parts.push(
      `Keep ${possessive} face, hair, skin tone and body shape${baseLayer ? '' : ' and the outfit'} exactly.${white ? '' : ' Same place and light as Image 1.'}`
    );
  } else {
    const keepHair = input.options.traits?.hair ? '' : ' hair,';
    const keepBody = input.options.traits?.body ? ' build,' : ' body shape,';
    parts.push(
      `Keep the exact same person, face,${keepHair} skin tone,${keepBody} pose, framing${baseLayer ? '' : ', clothing'} and lighting${white ? '' : ' and background'}.`
    );
  }
  parts.push('One person. Photoreal.');
  return parts.join(' ');
}

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join('; ')} and ${items.at(-1)}`;
}

export function buildCastPlatePrepareNegative(
  options: CastPlatePrepareOptions,
  noun: DayPartnerNoun = 'woman'
): string {
  return [
    options.traits?.hair
      ? 'different person, different face, extra people'
      : 'different person, different face, changed hairstyle, extra people',
    options.stand
      ? 'sitting, kneeling, lying down, crouching, cropped body, cut-off feet'
      : 'changed pose, cropped body',
    options.baseLayer
      ? // A man's base layer is a tank top — "top" can't be negative for him.
        `original outfit, dress, shirt, ${noun === 'man' ? '' : 'top, '}jacket, coat, pants, jeans, skirt, shorts, shoes, boots, heels, socks, jewelry, bag, hat, lace, busy pattern, nude, bare breasts, nipples, genitals`
      : 'different outfit, changed clothes, nude',
    options.whiteBackground ? 'scenery, room, furniture, props, grey backdrop' : null,
    options.shave ? "beard, stubble, moustache, goatee, five o'clock shadow" : null,
    'text, logo, blurry',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Qwen-Image 2.1 Turbo when installed, then Edit 2511; else whatever the Outfit packshot edits use. */
const PREPARE_MODEL_CANDIDATES: ComfyImageModel[] = [
  'qwen-image-2.1-edit-turbo-8',
  'qwen-image-edit-2511-lightning-8',
  'qwen-image-edit-2511-lightning-4',
  'qwen-image-edit-2511',
];

/**
 * Qwen-Image 2.1 Turbo leads when ComfyUI has it (2026-10-17, the prepare edit on two photos ×
 * two seeds: standing, base layer and white 4/4 on both engines, the face much closer to the
 * source — distance 0.11–0.23 vs 0.28–0.54 on Edit 2511; marks 2/2 on both). It is skipped when
 * it isn't installed or the model list isn't known yet.
 */
export function resolveCastPlatePrepareModel(
  preferredModel?: string,
  installed: ((modelId: string) => boolean) | null = cachedInstalled()
): ComfyImageModel | undefined {
  const preferred = String(preferredModel ?? '').trim();
  const candidates = PREPARE_MODEL_CANDIDATES.filter(
    id => id !== 'qwen-image-2.1-edit-turbo-8' || installed?.(id) === true
  );
  if (preferred && candidates.includes(preferred as ComfyImageModel)) {
    return preferred as ComfyImageModel;
  }
  for (const id of candidates) {
    if (isSystemWorkflowSupportedModel(id)) {
      return id;
    }
  }
  return resolveFittingGarmentPackshotModel(preferredModel);
}

/**
 * Which engines ComfyUI has, from an inventory (a server run's, or the page's cached one), or null
 * while it is unknown.
 */
export function installedModelCheckFrom(
  inventory: ComfyUiModelLists | null | undefined,
  checkpointMap?: ModelCheckpointMap
): ((modelId: string) => boolean) | null {
  if (!inventory) return null;
  const installed = installedComfyModels(COMFY_IMAGE_MODELS, inventory, checkpointMap);
  return installed ? (modelId: string) => installed.has(modelId) : null;
}

/**
 * The page's cached inventory. With no ComfyUI address saved in the browser (the server's own
 * ComfyUI) the cache is kept under "default", which the address-keyed read never finds: every
 * answer was "unknown" and Turbo was skipped (2026-12-14: reference sheets rendered on Edit 2511
 * with Turbo picked and installed). The any-address read covers it.
 */
function cachedInstalled(): ((modelId: string) => boolean) | null {
  return installedModelCheckFrom(
    readCachedComfyObjectInfoModels() ?? readAnyCachedComfyObjectInfoModels()
  );
}

/**
 * {@link resolveCastPlatePrepareModel}, asking ComfyUI for its inventory first when none is cached
 * (the cache lasts five minutes and a reload empties it). Unknown after that: as before, Edit 2511.
 */
export async function resolveCastPlatePrepareModelFetched(
  preferredModel?: string
): Promise<ComfyImageModel | undefined> {
  let installed = cachedInstalled();
  if (!installed) {
    installed = installedModelCheckFrom(await fetchComfyObjectInfoModelsCached().catch(() => null));
  }
  return resolveCastPlatePrepareModel(preferredModel, installed);
}

/**
 * A standing plate renders on the 3:4 portrait canvas Play plates use — a seated or lying
 * photo's own (often landscape) shape has no room for her head to feet.
 */
export const CAST_PLATE_PREPARE_STANDING_CANVAS = { width: 1104, height: 1472 } as const;

export type CastPlateSnapshot = {
  filename: string;
  imageUrl: string;
  isolated: boolean;
  /** Pixel size, so the edit renders at the plate's shape (null when the browser can't read it). */
  size?: { width: number; height: number } | null;
};

type SendComfyUi = (
  prompt: string,
  sport?: null,
  historyId?: undefined,
  options?: SendComfyUiOptions
) => Promise<string | undefined | void>;

/** The picture a plate names couldn't be loaded: nothing was copied or made. */
class PlatePictureNotLoaded extends Error {}

/** Upload the current plate to Comfy input so the edit (and Undo) have a stable filename. */
export async function snapshotPlate(
  plate: FittingPlate,
  model: string | undefined
): Promise<CastPlateSnapshot> {
  const comfyUrl = loadComfyUiSettings().apiUrl?.trim() || undefined;
  // The address it was really read from (it may be a fallback): the server links the copy to it.
  let sourceUrl: string | undefined;
  // A picture that is named is the one meant: when it can't be loaded, nothing is made from the
  // stored lock photo in its place. (A blob: address names nothing once its page is gone.)
  const named = plate.filename?.trim() || plate.imageUrl?.trim().replace(/^blob:.*/i, '');
  const urls = collectIsolateSourceUrls({
    imageUrl: plate.imageUrl,
    filename: plate.filename,
    comfyUrl,
  }).filter(url => !named || url !== IDENTITY_MEDIA_URL || url === named);
  const blob = await loadImageBlobFromUrls(urls, url => {
    sourceUrl = url;
  }).catch((error: unknown) => {
    if (!named) throw error;
    const why = /\(HTTP \d+\)/.exec(error instanceof Error ? error.message : '')?.[0];
    throw new PlatePictureNotLoaded(
      `The picture couldn’t be loaded${why ? ` ${why}` : ''}, so nothing was made from it.`
    );
  });
  const name = `cast-plate-before-prepare-${Date.now()}.png`;
  const uploaded = await resolveQueueInputImage({
    file: new File([blob], name, { type: blob.type || 'image/png', lastModified: Date.now() }),
    filename: name,
    sourceUrl,
    model,
  });
  const filename = uploaded?.filename?.trim();
  if (!filename) {
    throw new Error('Could not upload the plate to ComfyUI.');
  }
  const imageUrl =
    collectIsolateSourceUrls({ filename, comfyUrl }).find(url =>
      url.includes('/api/comfyui/view?')
    ) ?? '';
  let size: CastPlateSnapshot['size'] = null;
  try {
    const bitmap = await createImageBitmap(blob);
    size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
  } catch {
    size = null;
  }
  return { filename, imageUrl, isolated: plate.isolated === true, size };
}

/**
 * Face similarity of the prepared plate to the one before (null when it can't be measured —
 * no face-match nodes, no face found, ComfyUI busy). Best-effort.
 */
async function measurePrepareFaceMatch(before: string, after: string): Promise<number | null> {
  if (!before || !after.includes('/api/comfyui/view?')) {
    return null;
  }
  try {
    const measured = await measureStillFaceMatch({ referenceUrl: before, imageUrl: after });
    return measured?.available ? measured.similarity : null;
  } catch {
    return null;
  }
}

export async function prepareCastPlate(input: {
  characterId: string;
  lookId?: string;
  plate: FittingPlate;
  options: CastPlatePrepareOptions;
  noun?: DayPartnerNoun;
  model?: string;
  sendComfyUi: SendComfyUi;
  onStatus?: (message: string) => void;
}): Promise<{ character: CharacterRecord; before: CastPlateSnapshot; faceDrift: boolean }> {
  if (!hasCastPlatePrepareStep(input.options)) {
    throw new Error('Pick at least one change.');
  }
  input.onStatus?.('Preparing the plate…');
  let before: CastPlateSnapshot;
  try {
    before = await snapshotPlate(input.plate, input.model);
  } catch (err) {
    if (err instanceof UploadSourceRefused || err instanceof PlatePictureNotLoaded) throw err;
    const detail =
      err instanceof Error && err.message !== 'fetch failed' ? ` (${err.message})` : '';
    throw new Error(`Could not send the plate to ComfyUI — is it running?${detail}`);
  }

  input.onStatus?.('Editing the plate…');
  const { stand, whiteBackground } = input.options;
  const prompt = buildCastPlatePreparePrompt({
    options: input.options,
    noun: input.noun,
    onWhite: before.isolated,
    marks: castMarkEditPhrases(getCharacter(input.characterId)?.marks),
  });
  const canvas = stand ? CAST_PLATE_PREPARE_STANDING_CANVAS : before.size;
  const promptId = await input.sendComfyUi(prompt, null, undefined, {
    inputImageFilename: before.filename,
    inputImageUrl: before.imageUrl,
    identityLock: false,
    queueModel: await resolveCastPlatePrepareModelFetched(input.model),
    queueTool: 'fitting',
    // "Edit Image 1: … Keep facial identity and camera framing." — strong's opener lets the
    // wardrobe change, which the keep-outfit edit must not.
    turboEditStrength: 'balanced',
    preserveInputAspect: true,
    // Render at a fitted shape: the sidebar's square latent padded tall plates with white side
    // bars that then stayed in the new plate (live, 1104×1472 → 1328²).
    ...(canvas ? { castPlateReference: true, figurePixelSize: { ...canvas } } : {}),
    explicitNegative: buildCastPlatePrepareNegative(input.options, input.noun),
    queueHints: '',
    characterId: input.characterId,
    lookId: input.lookId,
    sourceImageUrl: before.imageUrl,
  });
  const id = typeof promptId === 'string' ? promptId.trim() : '';
  if (!id) {
    throw new Error('ComfyUI did not accept the edit — is it running?');
  }
  const [entry] = await waitForGalleryPromptIds([id], { timeoutMs: 4 * 60_000, pollMs: 2_500 });
  const resultUrl = entry ? galleryEntryPrimaryViewUrl(entry)?.trim() : '';
  if (!resultUrl) {
    throw new Error('The edit did not finish — the plate is unchanged.');
  }

  input.onStatus?.('Checking the face…');
  const similarity = await measurePrepareFaceMatch(before.imageUrl, resultUrl);
  const faceDrift = similarity !== null && similarity < STILL_MIN_FACE_MATCH;

  input.onStatus?.('Saving the new plate…');
  const blob = await loadImageBlobFromUrls([resultUrl]);
  const file = new File([blob], `cast-plate-prepared-${Date.now()}.png`, {
    type: blob.type || 'image/png',
    lastModified: Date.now(),
  });
  // The edit paints the white itself (6 of 6 live) — no second cut-out.
  const onWhite = whiteBackground || before.isolated;
  const result = await applyCastLookPlateFromSource({
    characterId: input.characterId,
    file,
    sourceUrl: resultUrl,
    isolate: false,
    alreadyIsolated: onWhite,
    model: input.model,
  });
  let character = result.character;
  if (stand) {
    const key = plateStanceKey(resolveFittingPlateFromCharacter(character));
    character =
      setLookPlateStance(input.characterId, character.activeLookId ?? input.lookId ?? '', {
        standing: true,
        reason: 'prepared',
        checkedAt: Date.now(),
        ...(key ? { plate: key } : {}),
      }) ?? character;
  }
  return { character, before, faceDrift };
}

/** Put the pre-edit plate back (Undo). */
export async function restoreCastPlateSnapshot(input: {
  characterId: string;
  snapshot: CastPlateSnapshot;
  model?: string;
}): Promise<CharacterRecord> {
  const result = await applyCastLookPlateFromSource({
    characterId: input.characterId,
    imageUrl: input.snapshot.imageUrl,
    filename: input.snapshot.filename,
    isolate: false,
    alreadyIsolated: input.snapshot.isolated,
    model: input.model,
  });
  return result.character;
}
