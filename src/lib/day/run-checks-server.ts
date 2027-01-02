/**
 * A run's take checked on the server as it lands (FINISHING_PLAN Phase 3, step 7): the page's
 * after-checks (useDayStillAfterChecks) with the server's functions — her outfit (an Everyday
 * day, against the planned kit), her face against the plate (alone in frame), her marks. What
 * they find goes on the take (its gallery entry's playChecks) and the run keeps the best take by
 * it (bestSceneTake).
 *
 * The marks repair (repairServerMarks) runs before the take is filed, as on the page: up to two
 * edit passes, each kept only when no worse; what is still wrong is recorded. Auto-review is
 * run-review-server.ts; Face finish runs in the run service.
 */
import { readSceneScript } from '../sqlite/scene-scripts';
import { runCheckLlmOptions } from './run-check-llm-server';
import type { CharacterRecord } from '@/lib/character/os';
import {
  buildMarksRepairPrompt,
  checkableMarks,
  marksCheckNote,
  marksCheckVerdict,
} from '@/lib/cast/marks-check';
import { readMarksInStill } from '@/lib/cast/marks-check-server';
import { DUO_STILL_MIN_FACE_MATCH, STILL_MIN_FACE_MATCH } from '@/lib/face/match';
import { comfyInputViewUrl } from '@/lib/face/match-client';
import { measureLeadFacesInComfy } from '@/lib/face/finish-server';
import { measureFaceMatchInComfy } from '@/lib/face/match-server';
import type { ReviewCheckNote } from '@/lib/checks/review-set';
import type { GalleryPlayChecks } from '@/lib/gallery/comfyui-gallery-entry';
import { checkNotRun, uncheckedEntry, type CheckNotRun } from '@/lib/gallery/play-checks';
import { llmFailureReason, type LlmFallbackReason } from '@/lib/llm/fallback-tally';
import {
  parseLlmRequestOptions,
  serverOwnLlmOptions,
  sharedLlmRequestBody,
} from '@/lib/llm/request-options';
import type { PictureIo } from '@/lib/media/picture-io';
import { reviewOutfitLabel } from '@/lib/play/slot-quality';
import type { SharedToolSettings } from '@/lib/settings/cache';
import { outfitWearerFor } from '@/lib/still/outfit-check';
import { checkOutfitInStill } from '@/lib/still/outfit-check-server';
import { askSameRoom } from '@/lib/still/room-server';
export { roomReferenceFor, roomReferenceOf } from './room-reference';
import { isDayAdultMood, normalizeDayIntimateMix, normalizeDayMood } from './planner';
import type { RoomScript } from './room-reference';
import type { ServerTakeReport } from './run-take-server';

/** The scripts of `scope` for {@link roomReferenceOf}; one that can't be read is none. */
export const roomScriptsOf =
  (scope: string) =>
  (scriptId: string): RoomScript | null => {
    try {
      const shots = (readSceneScript(scope, scriptId) as RoomScript | null)?.shots;
      return Array.isArray(shots) ? { shots } : null;
    } catch {
      return null;
    }
  };

/** A still's words that put two people in it. */
const TWO_IN_FRAME =
  /\bthe two of them together\b|\btheir two bodies\b|\bthe two people\b|\b(?:a|the) (?:woman|man) and (?:her|his) (?:girlfriend|boyfriend|partner|friend|wife|husband)\b/i;

/** Whose clothes and face to check: the lead alone, or beside someone else (the page's plan). */
export function serverChecksPlan(report: ServerTakeReport, autoReview: boolean) {
  const { toolSettings, slot } = report;
  const mood = normalizeDayMood(toolSettings.dayMood);
  const companionsPossible =
    toolSettings.allowCompanions === true ||
    (isDayAdultMood(mood) && normalizeDayIntimateMix(toolSettings.intimateMix) !== 'solo');
  // No pose guide drawn: the still's own words say two (a script two-shot, "their two bodies"),
  // else the day's setting. Read as alone beside another woman, the outfit check described her
  // (15 false outfit flags with the Librarian, 427-shot episode, 2026-11-21).
  const solo =
    report.drawnPeople != null
      ? report.drawnPeople === 1
      : !companionsPossible && !TWO_IN_FRAME.test(report.prompt ?? slot.sceneHints ?? '');
  // The outfit: planned on an Everyday day, and not already checked by Auto-review.
  const outfit =
    mood === 'everyday' && !autoReview
      ? reviewOutfitLabel({
          customDescription: toolSettings.customGarmentDescription,
          wardrobeId: slot.wardrobeId,
          wardrobeLabel: report.wardrobeLabel(slot.wardrobeId),
        })
      : undefined;
  const wearer = outfit
    ? outfitWearerFor({ lead: report.leadNoun, solo, prompt: report.prompt })
    : null;
  return { solo, outfit, wearer, mood };
}

/** A check that couldn't run, on the take's checks (one per kind). */
function unchecked(checks: GalleryPlayChecks, entry: ReturnType<typeof uncheckedEntry>) {
  checks.unchecked = [
    ...(checks.unchecked ?? []).filter(item => item.check !== entry.check),
    entry,
  ];
}

async function dataUrlOf(io: Pick<PictureIo, 'loadBlob'>, url: string): Promise<string> {
  const blob = await io.loadBlob([url]);
  const bytes = Buffer.from(await blob.arrayBuffer());
  return `data:${blob.type || 'image/png'};base64,${bytes.toString('base64')}`;
}

export async function checkServerTake(input: {
  imageUrl: string;
  report: ServerTakeReport;
  shared: SharedToolSettings;
  comfyUrl: string;
  io: Pick<PictureIo, 'loadBlob'>;
  /** The scene's reference to hold the take against (roomReferenceFor): the same-room check. */
  roomReferenceUrl?: string | null;
  /** The marks were checked (and repaired) already, before the take was filed. */
  skipMarks?: boolean;
  /** The scene's kept side for her (screen-sides.ts): her face on the other one crosses the line. */
  screenSide?: 'left' | 'right';
  /** Tests replace the vision checks and the face match. */
  sameRoom?: typeof askSameRoom;
  outfitCheck?: typeof checkOutfitInStill;
  readMarks?: typeof readMarksInStill;
  /** Also the run's face match (run-face-match-server.ts), shared with its Auto-review. */
  faceMatch?: typeof measureFaceMatchInComfy;
  leadFaceMatch?: typeof measureLeadFacesInComfy;
  /**
   * The review-set harness (CASTCUT_REVIEW_LOG, review-log-server.ts): told what the checks saw
   * that the take doesn't keep. Set, an Auto-review day's outfit is also described by the outfit
   * check for the record only — its verdict never reaches the take. Unset: nothing extra is asked.
   */
  record?: (note: ReviewCheckNote) => void;
}): Promise<GalleryPlayChecks | undefined> {
  const { report, shared } = input;
  const record = input.record;
  if (report.slot.placeOnly) return undefined;
  // The same room as the scene's reference (still/room.ts; advisory) — two shots of one scene in
  // two kitchens went unseen. Asked whoever is in frame.
  const roomCheck = async (checks: GalleryPlayChecks) => {
    const reference = input.roomReferenceUrl?.trim();
    if (!reference || reference === input.imageUrl) return;
    const verdict = await (input.sameRoom ?? askSameRoom)({
      io: input.io as PictureIo,
      referenceUrl: reference,
      imageUrl: input.imageUrl,
      llm: runCheckLlmOptions(shared),
    }).catch((error: unknown): CheckNotRun => ({ unchecked: llmFailureReason(error) }));
    // Couldn't look: unchecked, with why — never read as the same room.
    if (checkNotRun(verdict)) {
      unchecked(checks, uncheckedEntry('room', verdict.unchecked, verdict.detail));
    } else if (verdict) {
      checks.roomMiss = verdict.same ? '' : verdict.note || 'another room';
    }
  };
  const autoReview = report.toolSettings.autoReviewStills === true;
  const { solo, outfit, wearer, mood } = serverChecksPlan(report, autoReview);
  const checks: GalleryPlayChecks = { at: Date.now() };
  await roomCheck(checks);
  const llm = runCheckLlmOptions(shared);
  let image: string | null = null;
  const still = async () => (image ??= await dataUrlOf(input.io, input.imageUrl));
  // What she wears, in the outfit check's words (each garment and its colour): the take keeps it
  // only on a miss, so the harness is told on every take (#111).
  const askOutfit = async (
    planned: string,
    asWearer: NonNullable<typeof wearer>,
    source: 'after-check' | 'record-only'
  ) => {
    const verdict = await (input.outfitCheck ?? checkOutfitInStill)({
      imageDataUrl: await still(),
      outfit: planned,
      wearer: asWearer,
      llm,
    }).catch(() => null);
    record?.({
      outfit: verdict
        ? { planned, state: verdict.match ? 'pass' : 'miss', seen: verdict.seen, source }
        : { planned, state: 'could-not-check', source },
    });
    return verdict;
  };
  if (record && autoReview) {
    // Auto-review judges the outfit and keeps no description on a pass: described for the record.
    const asked = serverChecksPlan(report, false);
    if (asked.outfit && asked.wearer) await askOutfit(asked.outfit, asked.wearer, 'record-only');
  }
  if (!solo && !wearer && !report.slot.poseLead)
    return Object.keys(checks).length > 1 ? checks : undefined;

  if (outfit && wearer) {
    const verdict = await askOutfit(outfit, wearer, 'after-check');
    if (verdict) {
      checks.outfitMiss = verdict.match ? '' : verdict.seen;
      checks.outfitChecked = true;
    }
  }
  const found = () => (Object.keys(checks).length > 1 ? checks : undefined);
  // Face match against the plate (the Likeness chart and the keep-best read it).
  const plate = report.plate;
  const plateUrl = plate?.imageUrl?.includes('/api/comfyui/view?')
    ? plate.imageUrl
    : comfyInputViewUrl(plate?.filename);
  if (!solo) {
    // Two in frame, she on her side (script-shots.ts poseLead): her face there. A scene's master
    // that drew someone else in her place gave every shot cut from it that face (the flagship's
    // hardware store, 2026-11-18) — and the check above only looks at her alone.
    const side = report.slot.poseLead;
    if (plateUrl && side) {
      // Both sides from one probe: the other side, below, is read from the same reading.
      const sides = await (input.leadFaceMatch ?? measureLeadFacesInComfy)({
        imageUrl: input.imageUrl,
        referenceUrl: plateUrl,
        comfyUrl: input.comfyUrl,
      }).catch(() => null);
      const measure = (at: 'left' | 'right') =>
        sides ? sides[at === 'left' ? 'leftmost' : 'rightmost'] : null;
      const measured = measure(side);
      if (!measured) record?.({ face: 'could-not-check' });
      if (measured) {
        checks.face = measured.similarity;
        checks.faceMiss = measured.similarity < DUO_STILL_MIN_FACE_MATCH;
        if (!checks.faceMiss) checks.faceSide = side;
      }
      // Not her on her side: is she on the other one? Then it is her, on the wrong side of the
      // line — a note when the scene has its side (screen-sides.ts), not a face that doesn't match.
      if (measured && checks.faceMiss) {
        const across = side === 'left' ? 'right' : 'left';
        const there = measure(across);
        if (there && there.similarity >= DUO_STILL_MIN_FACE_MATCH) {
          checks.face = there.similarity;
          checks.faceMiss = false;
          checks.faceSide = across;
          if (input.screenSide && input.screenSide !== across) checks.crossesLine = true;
        }
      }
    }
    return found();
  }

  if (plateUrl) {
    const measured = await (input.faceMatch ?? measureFaceMatchInComfy)({
      referenceUrl: plateUrl,
      imageUrl: input.imageUrl,
      comfyUrl: input.comfyUrl,
    }).catch(() => null);
    if (measured?.available) {
      checks.face = measured.similarity;
      checks.faceMiss = measured.similarity < STILL_MIN_FACE_MATCH;
    } else {
      record?.({ face: 'could-not-check' });
    }
  }

  // Her marks (glasses, tattoos that should show).
  const character: CharacterRecord | undefined = report.character;
  const marks = character?.marks;
  const expected = checkableMarks(marks, {
    outfit: report.prompt ?? report.slot.sceneHints,
    beat: report.slot.sceneHints,
    undressed: isDayAdultMood(mood),
  });
  if (expected.length && report.toolSettings.checkMarks !== false && !input.skipMarks) {
    const reading = await (input.readMarks ?? readMarksInStill)({
      imageDataUrl: await still(),
      llm,
    }).catch((error: unknown): CheckNotRun => ({ unchecked: llmFailureReason(error) }));
    if (checkNotRun(reading)) {
      // Couldn't read her: unchecked, with why — never "her marks look right".
      unchecked(checks, uncheckedEntry('marks', reading.unchecked, reading.detail));
      record?.({ marks: 'could-not-check' });
    } else {
      const issues = marksCheckVerdict(reading, expected, marks).issues;
      if (issues.length) checks.marksMissing = marksCheckNote(issues);
      record?.({ marks: issues.length ? 'miss' : 'pass' });
    }
  }
  return found();
}

/** The marks the still should show (and the Cast's), or none to check. */
function expectedMarks(report: ServerTakeReport) {
  const marks = report.character?.marks;
  const mood = normalizeDayMood(report.toolSettings.dayMood);
  const expected = checkableMarks(marks, {
    outfit: report.prompt ?? report.slot.sceneHints,
    beat: report.slot.sceneHints,
    undressed: isDayAdultMood(mood),
  });
  return report.toolSettings.checkMarks === false ? { marks, expected: [] } : { marks, expected };
}

/**
 * Her marks read on a kept take, nothing repaired (the re-check after the run,
 * run-recheck-server.ts — the take is kept; no edit is queued on it now): what is missing ('' when
 * right), why it couldn't read her, or null when there is nothing to check.
 */
export async function readServerMarks(input: {
  imageUrl: string;
  report: ServerTakeReport;
  shared: SharedToolSettings;
  io: Pick<PictureIo, 'loadBlob'>;
  readMarks?: typeof readMarksInStill;
}): Promise<{ marksMissing: string } | CheckNotRun | null> {
  const { marks, expected } = expectedMarks(input.report);
  if (!expected.length) return null;
  const reading = await (input.readMarks ?? readMarksInStill)({
    imageDataUrl: await dataUrlOf(input.io, input.imageUrl),
    llm: runCheckLlmOptions(input.shared),
  }).catch((error: unknown): CheckNotRun => ({ unchecked: llmFailureReason(error) }));
  if (checkNotRun(reading)) return reading;
  const issues = marksCheckVerdict(reading, expected, marks).issues;
  return { marksMissing: issues.length ? marksCheckNote(issues) : '' };
}

export type MarksRepairOutcome =
  | {
      /** The repaired still, when a pass was kept. */
      imageUrl?: string;
      /** What is still wrong ('' when right). */
      marksMissing: string;
      /** For the run's log. */
      note: string;
    }
  /** Her marks couldn't be read (the LLM busy, off, no vision model): unchecked, with why. */
  | {
      unchecked: LlmFallbackReason;
      detail?: string;
      note: string;
      imageUrl?: undefined;
      marksMissing?: undefined;
    }
  | null;

/**
 * Her marks on a landed take (glasses, the tattoos that should show), as the page's after-checks
 * do them (useDayStillAfterChecks): read; on a miss, up to two edit passes on the take's own
 * queue, each kept only when it is no worse; then what is still wrong. Null: nothing to check
 * (no marks that show, the check off, two in frame). `unchecked`: the vision model gave no
 * reading of the take (why).
 */
export async function repairServerMarks(input: {
  imageUrl: string;
  report: ServerTakeReport;
  shared: SharedToolSettings;
  io: Pick<PictureIo, 'loadBlob'>;
  /** The edit's engine (the Cast plate's prepare model). */
  model?: string;
  readMarks?: typeof readMarksInStill;
  /** Tests. */
  passes?: number;
  /**
   * The take is held for the adult check (it comes next): read on the server's own LLM only,
   * never a provider the run's page picked (held-picture-llm-server.ts).
   */
  serverLlmOnly?: boolean;
}): Promise<MarksRepairOutcome> {
  const { report, shared } = input;
  if (report.slot.placeOnly) return null;
  const { solo, mood } = serverChecksPlan(report, report.toolSettings.autoReviewStills === true);
  if (!solo) return null;
  const { marks, expected } = expectedMarks(report);
  if (!expected.length) return null;
  const pageLlm = parseLlmRequestOptions(sharedLlmRequestBody(shared));
  // Held for the adult check: the server's own LLM, as before. Otherwise the run's check options
  // (run-check-llm-server.ts: the server's LLM in a hosted provider's place).
  const llm = input.serverLlmOnly ? serverOwnLlmOptions(pageLlm) : runCheckLlmOptions(shared);
  let failed: LlmFallbackReason = 'other';
  const judge = async (url: string) => {
    const reading = await (input.readMarks ?? readMarksInStill)({
      imageDataUrl: await dataUrlOf(input.io, url),
      llm,
    }).catch((error: unknown) => {
      failed = llmFailureReason(error);
      return null;
    });
    return reading ? marksCheckVerdict(reading, expected, marks).issues : null;
  };
  let issues = await judge(input.imageUrl);
  // Couldn't read her on the take as it landed: unchecked — never "her marks look right".
  if (!issues) return { unchecked: failed, note: 'her marks couldn’t be checked' };
  if (!issues.length) return { marksMissing: '', note: 'her marks look right' };
  const edit = report.edit;
  let current = input.imageUrl;
  let fixed: string | null = null;
  const subject = report.leadNoun === 'man' ? 'he' : 'she';
  for (let pass = 1; edit && pass <= (input.passes ?? 2) && issues?.length; pass += 1) {
    const id = await edit
      .send(buildMarksRepairPrompt(issues, marks ?? [], subject), null, undefined, {
        inputImageUrl: current,
        identityLock: false,
        ...(input.model ? { queueModel: input.model } : {}),
        queueTool: 'fitting',
        turboEditStrength: 'balanced',
        preserveInputAspect: true,
        explicitNegative:
          'different person, different face, changed pose, changed clothes, extra people, text, logo, blurry',
        queueHints: '',
        ...(report.character?.id ? { characterId: report.character.id } : {}),
        sourceImageUrl: current,
        rating: mood,
      })
      .catch(() => undefined);
    const promptId = typeof id === 'string' ? id.trim() : '';
    if (!promptId) break;
    const [done] = await edit.wait([promptId], { timeoutMs: 4 * 60_000, pollMs: 2_500 });
    const url = done ? edit.resultUrl(done)?.trim() : '';
    if (!url) break;
    const next = await judge(url);
    if (!next) break;
    // Kept only when it is better than what it replaces.
    if (next.length <= issues.length) {
      fixed = url;
      current = url;
    }
    issues = next;
  }
  const still = issues?.length ? marksCheckNote(issues) : '';
  if (!fixed) {
    return {
      marksMissing: still || 'not as set',
      note: `${still || 'her marks'} — the repair didn't take; the still is unchanged`,
    };
  }
  return {
    imageUrl: fixed,
    marksMissing: still,
    note: still ? `marks repaired, still ${still}` : 'marks repaired',
  };
}
