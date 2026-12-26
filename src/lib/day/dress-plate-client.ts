/**
 * Browser side of the Day dress plate (day-dress-plate.ts): reuse a cached plate, or queue the
 * try-on, wait for it and stage the result as a ComfyUI input image.
 */

import { madeFrom } from '@/lib/media/file-source';
import { UploadSourceRefused } from '@/lib/comfyui/image-upload';
import { waitForGalleryPromptIds } from '@/lib/best-of-n/vision-queue';
import { galleryEntryPrimaryViewUrl } from '@/lib/gallery/comfyui-gallery';
import {
  buildDayDressPlatePrompt,
  dayDressPlateChange,
  dayDressPlateRequestKey as dressPlateKeyFor,
  type DayDressPlateChange,
  type DayDressPlateEntry,
  type DayDressPlateKeyInput,
} from '@/lib/day/dress-plate';
import { findDressPlate, loadDressPlates, saveDressPlate } from '@/lib/day/dress-plate-store';
import { comfyInputViewUrl } from '@/lib/face/match-client';
import { footwearIsBarefoot, footwearPromptLine, normalizeFootwear } from '@/lib/wardrobe/footwear';
import {
  buildFeetPassPrompt,
  FOOTWEAR_CHECK_VERSION,
  footwearCheckApplies,
  footwearNeedsFeetPass,
  resolveFeetPassModel,
} from '@/lib/wardrobe/footwear-check';
import {
  cachedInstalledModelCheck,
  checkStillFootwear,
  fetchInstalledModelCheck,
  type FootwearCheckShared,
} from '@/lib/wardrobe/footwear-check-client';
import { buildFootwearReferenceImage, hasFootwearImage } from '@/lib/wardrobe/footwear-image';
import { loadImageBlobFromUrls } from '@/lib/edit/isolate-subject';
import { resolveQueueInputImage } from '@/lib/queue/input-image';
import { PAGE_PICTURE_IO, type PictureIo } from '@/lib/media/picture-io';
import type { LlmFallbackReason } from '@/lib/llm/fallback-tally';

export type DayDressPlateRequest = DayDressPlateKeyInput & {
  subject: 'she' | 'he';
  characterName?: string;
  characterId?: string;
  lookId?: string;
};

export type DayDressPlateDeps = {
  sendComfyUi: (
    prompt: string,
    a?: null,
    b?: undefined,
    options?: Record<string, unknown>
  ) => Promise<string | void>;
  /**
   * Called when the plate starts rendering (not on a cache hit), with what changed since this
   * Cast plate's last dressed plate (null: its first).
   */
  onRender?: (info: { change: DayDressPlateChange | null }) => void;
  /** Waits for the queued job (tests replace it; defaults to the gallery poller). */
  waitForPromptIds?: typeof waitForGalleryPromptIds;
  /**
   * LLM settings for the shoe check (footwear-check.ts). With shoes picked, the plate's feet are
   * looked at and, when the shoes are missing or wrong, one feet pass puts them on. Absent: no
   * check, the plate is used as it came.
   */
  visionShared?: FootwearCheckShared;
  /** Called when a feet pass starts on the plate (a second short render). */
  onShoePass?: () => void;
  /** Tests replace the vision check and the installed-engine lookup. */
  checkFootwear?: typeof checkStillFootwear;
  installed?: ((modelId: string) => boolean) | null;
  /**
   * The server's way (FINISHING_PLAN Phase 3): its picture steps (picture-io-server.ts), the run's
   * own plate store (the shared one reaches the page through its patch queue), how a finished
   * job's picture is named, and the ComfyUI it all runs on. The page's when absent.
   */
  io?: PictureIo;
  store?: DressPlateStore;
  resultUrl?: (entry: Parameters<typeof galleryEntryPrimaryViewUrl>[0]) => string | null;
  comfyUrl?: string;
  /**
   * Whose plates these are on the server (the run's user; '' with sign-in off). One process
   * renders every user's runs: a render in flight, a job still waiting, a failure's cool-down and
   * a file seen in ComfyUI are shared only with the same owner, never handed to another user's
   * run (2026-12-20: bob's run joined alice's render, got her plate and was refused it). The page
   * has one user: absent there.
   */
  owner?: string;
};

/** Where dressed plates are kept and looked up (dress-plate-store.ts on the page). */
export type DressPlateStore = {
  all: () => DayDressPlateEntry[];
  find: (key: string) => DayDressPlateEntry | null;
  save: (entry: DayDressPlateEntry) => void;
};

const PAGE_DRESS_PLATE_STORE: DressPlateStore = {
  all: loadDressPlates,
  find: findDressPlate,
  save: entry => {
    saveDressPlate(entry);
  },
};

const ioOf = (deps: DayDressPlateDeps) => deps.io ?? PAGE_PICTURE_IO;
/** A plate request's key in this module's shared maps: per owner (DayDressPlateDeps.owner). */
const heldKey = (deps: Pick<DayDressPlateDeps, 'owner'> | null, key: string) =>
  `${deps?.owner ?? ''}\u0000${key}`;
const storeOf = (deps: DayDressPlateDeps) => deps.store ?? PAGE_DRESS_PLATE_STORE;
const resultUrlOf = (
  deps: DayDressPlateDeps,
  entry: Parameters<typeof galleryEntryPrimaryViewUrl>[0]
) => (deps.resultUrl ?? galleryEntryPrimaryViewUrl)(entry)?.trim() || '';

/** The store key of a plate request (day-dress-plate.ts); the who-is-it fields do not count. */
export function dayDressPlateRequestKey(
  request: DayDressPlateKeyInput & { subject?: string }
): string {
  return dressPlateKeyFor(request);
}

/** Cached plates checked this session — a cleaned-out ComfyUI input folder makes one stale. */
const verified = new Set<string>();
const inFlight = new Map<string, Promise<DayDressPlateEntry>>();
/**
 * A plate job that was queued but had not finished when its wait ran out (a busy ComfyUI queue).
 * The next still re-attaches to it instead of queueing another, and only looks briefly: without
 * this each still of a Queue day queued its own plate and waited the full time again.
 */
const pendingJobs = new Map<string, { promptId: string; gaveUpAt: number | null }>();
const FIRST_WAIT_MS = 8 * 60_000;
const RECHECK_WAIT_MS = 6_000;
/** After a failed render, later stills skip the plate for this long. */
const FAILURE_COOLDOWN_MS = 5 * 60_000;
const failedAt = new Map<string, number>();
/** A stored plate whose shoe check could not run (no vision model): not asked again for a while. */
const shoeCheckSkippedAt = new Map<string, number>();

/** Shoes picked for the plate (words or a picture) — not barefoot, not left to the outfit. */
function plateWantsShoes(request: DayDressPlateRequest): boolean {
  return (
    !footwearIsBarefoot(request.footwear) &&
    footwearCheckApplies({
      footwear: normalizeFootwear(request.footwear),
      hasShoeImage: Boolean(request.footwearImage && hasFootwearImage(request.footwearImage)),
    })
  );
}

const FEET_PASS_WAIT_MS = 6 * 60_000;

/**
 * Look at the plate's feet; when the shoes are missing or wrong (barefoot, flats for heels, the
 * pair set down beside her), one feet pass on Edit 2511 puts them on — Image 1 the plate, Image 2
 * the shoe picture alone. Returns the image to keep (the pass's, or the plate as it was), whether
 * the check ran and, when it couldn't (2026-12-06), why — a plate whose feet were never looked at
 * is not stamped checked. Never throws: a failed check or pass keeps the plate.
 */
async function fixDressPlateFeet(
  request: DayDressPlateRequest,
  deps: DayDressPlateDeps,
  imageUrl: string,
  /**
   * With no verdict, put the shoes on anyway (a plate's first look). False for a plate that
   * already had that blind pass: only a check that sees them wrong passes it again.
   */
  blindPass = true
): Promise<{
  imageUrl: string;
  checked: boolean;
  passed: boolean;
  uncheckedReason?: LlmFallbackReason;
}> {
  if (!plateWantsShoes(request)) return { imageUrl, checked: false, passed: false };
  const shoeWords = normalizeFootwear(request.footwear);
  // No vision model, or the check failed (LM Studio could not load it while ComfyUI held the
  // card): pass anyway — picked shoes land ~1 of 10 without it, the pass puts them on 9 of 9 —
  // but the plate is unchecked, with why, and checked again when next used.
  let uncheckedReason: LlmFallbackReason | undefined;
  const verdict =
    !deps.visionShared && !deps.checkFootwear
      ? null
      : await (deps.checkFootwear ?? checkStillFootwear)(
          {
            imageUrl,
            shoeWords,
            shared: deps.visionShared,
          },
          { onUnchecked: reason => (uncheckedReason ??= reason) }
        );
  const checked = Boolean(verdict);
  if (!checked) uncheckedReason ??= !deps.visionShared && !deps.checkFootwear ? 'off' : 'other';
  const kept = {
    imageUrl,
    checked,
    passed: false,
    ...(checked ? {} : { uncheckedReason }),
  };
  if (!footwearNeedsFeetPass(verdict, blindPass)) return kept;
  const passModel = resolveFeetPassModel(
    request.model,
    deps.installed !== undefined ? deps.installed : cachedInstalledModelCheck()
  );
  if (!passModel) return kept;
  try {
    deps.onShoePass?.();
    const blob = await ioOf(deps).loadBlob([imageUrl]);
    const name = `day-dress-plate-feet-${Date.now()}.png`;
    const staged = await ioOf(deps).upload(
      madeFrom(
        new File([blob], name, { type: blob.type || 'image/png', lastModified: Date.now() }),
        blob
      ),
      passModel
    );
    const stagedName = staged?.filename?.trim();
    if (!stagedName) throw new Error('the plate could not be staged');
    let shoeImage: string | null = null;
    if (request.footwearImage && hasFootwearImage(request.footwearImage)) {
      try {
        const alone = await buildFootwearReferenceImage({
          garment: null,
          footwear: request.footwearImage,
          model: passModel,
          ...(deps.io ? { io: deps.io, comfyUrl: deps.comfyUrl } : {}),
        });
        shoeImage = alone?.filename ?? null;
      } catch (error) {
        if (error instanceof UploadSourceRefused) throw error;
        console.warn('Dress plate shoe pass: the shoe picture could not be attached:', error);
      }
    }
    const promptId = await deps.sendComfyUi(
      buildFeetPassPrompt({
        shoeWords,
        imagePlacement: shoeImage ? 'alone' : null,
        subject: request.subject,
      }),
      undefined,
      undefined,
      {
        inputImageFilename: stagedName,
        ...(shoeImage ? { inputImageFilenames: ['', shoeImage] } : {}),
        queueTool: 'image-prompt',
        queueModel: passModel,
        castPlateReference: true,
        identityLock: true,
        // "Change nothing else": the strong opener says wardrobe may change.
        turboEditStrength: 'balanced',
        queueHints: '',
        characterId: request.characterId,
        lookId: request.lookId,
      }
    );
    const id = typeof promptId === 'string' ? promptId.trim() : '';
    if (!id) throw new Error('the shoe pass was not queued');
    const wait = deps.waitForPromptIds ?? waitForGalleryPromptIds;
    const [entry] = await wait([id], { timeoutMs: FEET_PASS_WAIT_MS, pollMs: 2_500 });
    const passUrl = entry?.status === 'completed' ? resultUrlOf(deps, entry) : undefined;
    if (!passUrl) throw new Error('the shoe pass did not finish');
    return { ...kept, imageUrl: passUrl, passed: true };
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    console.warn('Dress plate shoe pass skipped:', error);
    return kept;
  }
}

/**
 * The engine a dress plate renders on: Edit 2511 Lightning 8 when it is installed, else the
 * still's. Klein 9B Distilled was tried (2026-10-08: plate 10–24 s vs ~80 s, wedges kept more
 * often) but it loses the picked clothing's detail (user report the same day) — the plate is the
 * outfit every still copies, so detail wins. Klein-made plates are re-made (dress-plate-cache.ts).
 */
export const DRESS_PLATE_ENGINE = 'qwen-image-edit-2511-lightning-8';
/**
 * Qwen-Image 2.1 Turbo first (2026-10-17, the app's plate graph on three seeds each: the dress
 * and the picked sneakers right 3/3 on both, Turbo closer to the packshot's criss-cross front
 * straps). Edit 2511 when Turbo isn't installed.
 */
export const DRESS_PLATE_ENGINES = ['qwen-image-2.1-edit-turbo-8', DRESS_PLATE_ENGINE] as const;
const KLEIN_ENGINE = 'flux-2-klein-9b-distilled';

export function dressPlateEngine(
  stillModel: string,
  installed: ((modelId: string) => boolean) | null | undefined
): string {
  return DRESS_PLATE_ENGINES.find(engine => installed?.(engine)) ?? stillModel;
}

async function renderDayDressPlate(
  request: DayDressPlateRequest,
  deps: DayDressPlateDeps,
  key: string
): Promise<DayDressPlateEntry> {
  const installed =
    deps.installed !== undefined ? deps.installed : await fetchInstalledModelCheck();
  const plateModel = dressPlateEngine(request.model, installed);
  const onKlein = plateModel === KLEIN_ENGINE;
  const pending = pendingJobs.get(heldKey(deps, key));
  if (pending) {
    return finishDressPlateJob(request, deps, key, pending.promptId, RECHECK_WAIT_MS, plateModel);
  }
  const failed = failedAt.get(heldKey(deps, key));
  if (failed && Date.now() - failed < FAILURE_COOLDOWN_MS) {
    throw new Error('the last attempt failed a moment ago');
  }
  deps.onRender?.({ change: dayDressPlateChange(storeOf(deps).all(), key) });
  const barefoot = footwearIsBarefoot(request.footwear);
  const hasClothingImage = Boolean(
    request.clothing?.imageUrl?.trim() || request.clothing?.imageFilename?.trim()
  );
  // Image 2: the clothing with the shoes under it, the clothing alone, or the shoes alone.
  let image2: { filename?: string; url?: string } | null = hasClothingImage
    ? { filename: request.clothing?.imageFilename?.trim(), url: request.clothing?.imageUrl?.trim() }
    : null;
  let footwearImage: 'combined' | 'alone' | null = null;
  // The shoe picture rides along on every engine here, unlike in a Day still (where on Rapid the
  // smaller clothing image let the dress drift): the try-on on white is a plainer job — the
  // plates rendered on Rapid AIO and Qwen-Image 2.1 came out with the exact dress and shoes.
  if (!barefoot && request.footwearImage && hasFootwearImage(request.footwearImage)) {
    try {
      const reference = await buildFootwearReferenceImage({
        garment: hasClothingImage ? request.clothing : null,
        footwear: request.footwearImage,
        model: plateModel,
        ...(deps.io ? { io: deps.io, comfyUrl: deps.comfyUrl } : {}),
      });
      if (reference) {
        image2 = { filename: reference.filename };
        footwearImage = reference.combined ? 'combined' : 'alone';
      }
    } catch (error) {
      if (error instanceof UploadSourceRefused) throw error;
      // The shoes still go out in words.
      console.warn('Dress plate: the shoe picture could not be attached:', error);
    }
  }
  const prompt = buildDayDressPlatePrompt({
    outfitLabel: request.clothingLabel,
    characterName: request.characterName,
    hasGarmentReference: hasClothingImage,
    garmentDescription: request.clothingDescription,
    footwearLine: footwearPromptLine(request.footwear, request.subject, footwearImage),
    footwearImage,
  });
  const promptId = await deps.sendComfyUi(prompt, undefined, undefined, {
    inputImageFilename: request.plate.filename?.trim() || undefined,
    inputImageUrl: request.plate.imageUrl?.trim() || undefined,
    ...(image2?.filename
      ? { inputImageFilenames: ['', image2.filename] }
      : image2?.url
        ? { inputImageUrls: [undefined, image2.url] }
        : {}),
    queueTool: 'image-prompt',
    queueModel: plateModel,
    castPlateReference: true,
    identityLock: true,
    turboEditStrength: 'strong',
    ...(onKlein ? { resolutionOrientation: 'portrait-34' as const, kleinColorAnchorMax: 0.1 } : {}),
    queueHints: '',
    characterId: request.characterId,
    lookId: request.lookId,
  });
  const id = typeof promptId === 'string' ? promptId.trim() : '';
  if (!id) {
    throw new Error('The dress plate could not be queued.');
  }
  pendingJobs.set(heldKey(deps, key), { promptId: id, gaveUpAt: null });
  return finishDressPlateJob(request, deps, key, id, FIRST_WAIT_MS, plateModel);
}

/** Wait for a queued plate job, then stage its image as a ComfyUI input. */
async function finishDressPlateJob(
  request: DayDressPlateRequest,
  deps: DayDressPlateDeps,
  key: string,
  promptId: string,
  timeoutMs: number,
  /** The engine it renders on (recorded on the plate). */
  engine: string
): Promise<DayDressPlateEntry> {
  const wait = deps.waitForPromptIds ?? waitForGalleryPromptIds;
  const [entry] = await wait([promptId], { timeoutMs, pollMs: 2_500 });
  if (!entry || (entry.status !== 'completed' && entry.status !== 'error')) {
    // Still queued or rendering: keep the job so the next still picks it up.
    pendingJobs.set(heldKey(deps, key), { promptId, gaveUpAt: Date.now() });
    throw new Error('it is still waiting in the ComfyUI queue');
  }
  pendingJobs.delete(heldKey(deps, key));
  const resultUrl = entry.status === 'completed' ? resultUrlOf(deps, entry) : '';
  if (!resultUrl) {
    failedAt.set(heldKey(deps, key), Date.now());
    throw new Error('The dress plate did not render.');
  }
  const feet = await fixDressPlateFeet(request, deps, resultUrl);
  const blob = await ioOf(deps).loadBlob([feet.imageUrl]);
  const name = `day-dress-plate-${Date.now()}.png`;
  const uploaded = await ioOf(deps).upload(
    madeFrom(
      new File([blob], name, { type: blob.type || 'image/png', lastModified: Date.now() }),
      blob
    ),
    request.model
  );
  const filename = uploaded?.filename?.trim();
  if (!filename) {
    failedAt.set(heldKey(deps, key), Date.now());
    throw new Error('The dress plate upload did not return a filename.');
  }
  failedAt.delete(heldKey(deps, key));
  verified.add(`${heldKey(deps, key)}::${filename}`);
  return {
    key,
    filename,
    imageUrl: comfyInputViewUrl(filename) ?? feet.imageUrl,
    at: Date.now(),
    engine,
    ...shoeMark(feet),
  };
}

/** What a plate's entry says of its shoe check: checked (this version), or unchecked with why. */
function shoeMark(feet: {
  checked: boolean;
  uncheckedReason?: LlmFallbackReason;
}): Pick<DayDressPlateEntry, 'shoesChecked' | 'shoesUnchecked'> {
  if (feet.checked) return { shoesChecked: FOOTWEAR_CHECK_VERSION };
  return feet.uncheckedReason ? { shoesUnchecked: feet.uncheckedReason } : {};
}

/**
 * A stored plate made before the shoe check (or while it could not run): check it once, and
 * when the feet pass fixes it, store the fixed plate under the same key.
 */
async function recheckStoredPlateFeet(
  request: DayDressPlateRequest,
  deps: DayDressPlateDeps,
  cached: DayDressPlateEntry
): Promise<DayDressPlateEntry> {
  const url = cached.imageUrl?.trim() || comfyInputViewUrl(cached.filename);
  if (!url) return cached;
  // A plate already marked unchecked had its blind pass when it was made: only a verdict that
  // sees the shoes wrong passes it again (else each check the LLM couldn't answer re-rendered).
  const feet = await fixDressPlateFeet(request, deps, url, !cached.shoesUnchecked);
  // Couldn't check: not asked again for a while; the plate stays unchecked, with why.
  if (!feet.checked) shoeCheckSkippedAt.set(heldKey(deps, cached.key), Date.now());
  const marked: DayDressPlateEntry = { ...cached, ...shoeMark(feet) };
  // A check that ran clears the plate's earlier "couldn't check".
  if (feet.checked) delete marked.shoesUnchecked;
  if (!feet.passed) return marked;
  try {
    const blob = await ioOf(deps).loadBlob([feet.imageUrl]);
    const name = `day-dress-plate-${Date.now()}.png`;
    const uploaded = await ioOf(deps).upload(
      madeFrom(
        new File([blob], name, { type: blob.type || 'image/png', lastModified: Date.now() }),
        blob
      ),
      request.model
    );
    const filename = uploaded?.filename?.trim();
    if (!filename) return marked;
    verified.add(`${heldKey(deps, cached.key)}::${filename}`);
    return {
      key: cached.key,
      filename,
      imageUrl: comfyInputViewUrl(filename) ?? feet.imageUrl,
      at: Date.now(),
      ...(cached.engine ? { engine: cached.engine } : {}),
      ...shoeMark(feet),
    };
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    return marked;
  }
}

/**
 * The dress plate for this plate + clothing + shoes: the shared store's (dress-plate-store.ts)
 * when its file is still in ComfyUI, else a fresh render, stored for Day, Story and Outfit alike.
 * Concurrent callers share one render.
 */
export async function ensureDayDressPlate(
  request: DayDressPlateRequest,
  deps: DayDressPlateDeps
): Promise<{ entry: DayDressPlateEntry; fresh: boolean }> {
  const key = dayDressPlateRequestKey(request);
  const held = heldKey(deps, key);
  const cached = storeOf(deps).find(key);
  if (cached) {
    const mark = `${held}::${cached.filename}`;
    if (verified.has(mark) || (await ioOf(deps).inputExists(cached.filename))) {
      verified.add(mark);
      if (
        (cached.shoesChecked ?? 0) >= FOOTWEAR_CHECK_VERSION ||
        !plateWantsShoes(request) ||
        Date.now() - (shoeCheckSkippedAt.get(held) ?? 0) < FAILURE_COOLDOWN_MS ||
        (!deps.visionShared && !deps.checkFootwear)
      ) {
        return { entry: cached, fresh: false };
      }
      const checking = inFlight.get(held);
      if (checking) return { entry: await checking, fresh: false };
      const job = recheckStoredPlateFeet(request, deps, cached)
        .then(entry => {
          storeOf(deps).save(entry);
          return entry;
        })
        .finally(() => inFlight.delete(held));
      inFlight.set(held, job);
      return { entry: await job, fresh: false };
    }
  }
  const running = inFlight.get(held);
  if (running) {
    return { entry: await running, fresh: false };
  }
  const job = renderDayDressPlate(request, deps, key)
    .then(entry => {
      storeOf(deps).save(entry);
      return entry;
    })
    .finally(() => inFlight.delete(held));
  inFlight.set(held, job);
  return { entry: await job, fresh: true };
}

/**
 * Outfit → Keep: the kept try-on is a dressed plate. Stage it as an input image and store it
 * under the same key Day and Story look up, so they start from it instead of rendering their own.
 * Best-effort: a failure only means the plate is rendered when a tool first needs it. Refused
 * because of the picture itself: thrown, for the caller to say.
 */
export async function registerDressPlateFromImage(
  request: { key: string; model: string },
  imageUrl: string
): Promise<DayDressPlateEntry | null> {
  const url = imageUrl.trim();
  if (!url) return null;
  try {
    const key = request.key;
    const blob = await loadImageBlobFromUrls([url]);
    const name = `day-dress-plate-${Date.now()}.png`;
    const uploaded = await resolveQueueInputImage({
      tool: 'day',
      file: madeFrom(
        new File([blob], name, { type: blob.type || 'image/png', lastModified: Date.now() }),
        blob
      ),
      filename: name,
      model: request.model,
    });
    const filename = uploaded?.filename?.trim();
    if (!filename) return null;
    const entry: DayDressPlateEntry = {
      key,
      filename,
      imageUrl: comfyInputViewUrl(filename) ?? url,
      at: Date.now(),
      engine: request.model,
    };
    verified.add(`${heldKey(null, key)}::${filename}`);
    saveDressPlate(entry);
    return entry;
  } catch (error) {
    if (error instanceof UploadSourceRefused) throw error;
    console.warn('Kept try-on could not be stored as the dressed plate:', error);
    return null;
  }
}
