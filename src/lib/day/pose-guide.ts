/**
 * Flat mannequin pose guides for Day / Story Image 3.
 * Qwen Edit Plus already encodes image1–4; Image 3 supplies layout without
 * fighting Keep/Cast (Image 1) or the clothing packshot (Image 2).
 *
 * Day keeps canned slot skeletons. Story synthesizes a fresh stance from
 * the beat title/blurb/prompt (stable hash → same beat redraws the same pose).
 * Figures are drawn as filled limb capsules (mannequin mass) so duo overlap and
 * contact read clearly — still face-free / clothing-free.
 */

import { stretchKind } from '@/lib/pose/stretch-words';
import { drawingCanvas, hasOffPageCanvas } from '@/lib/media/off-page-canvas';
import { leadsOwnText } from '@/lib/pose/gesture';
import { DANCE_MOVE_LIMBS, danceMoveFor } from '@/lib/pose/dance-move';
import { normalizePoseLimbs, type PoseLimbsSpec } from '@/lib/pose/limb-presets';
import type { DaySlotId } from '@/lib/day/planner';
import {
  clarifyIntimateImageLanguage,
  intimateTextImpliesCabinetDrawer,
  intimateTextImpliesSurfaceBent,
  intimateTextImpliesStandingRear,
} from '@/lib/adult/intimate-prompt-clarify';
import { stripNegatedClauses } from '@/lib/prompt/negated-clauses';
import { oralReceiverSeated } from '@/lib/pose/rapid-oral-pose';
import {
  cropOpenPosePersonToFraming,
  drawOpenPoseFigures,
  drawOpenPosePeople,
  mirrorPoseFacing,
  poseFiguresRegion,
  poseFramingRegion,
  poseFramingRegionForFigures,
  poseGuideCanvasSize,
  resolvePoseCanvas,
  resolvePoseFraming,
  resolvePoseCameraAngle,
  resolvePoseLeadPosition,
  stickToOpenPosePerson,
  inferPoseFacing,
  DEFAULT_POSE_CANVAS,
  type OpenPosePerson,
  type PoseCameraAngle,
  type PoseFraming,
  type PoseLeadPosition,
} from '@/lib/pose/guide-openpose';
import {
  cameraChoiceSetsAngle,
  normalizePoseCameraChoice,
  type CameraShot,
  type PoseCameraChoice,
} from '@/lib/pose/camera-shot';
import {
  isOpenPoseStyle,
  normalizePoseGuideStylePreference,
  poseGuideStyleDrawsHands,
  usesOutlineGrayPoseGuide,
  type PoseGuideStylePreference,
} from '@/lib/pose/guide-prompt';
import {
  duoSoloFallback,
  everydayFigures,
  isEverydayDuoLayout,
  sportFigure,
} from '@/lib/play/pose-everyday-figures';
import {
  pickPoseLibraryEntry,
  placeLibraryPeople,
  poseLibraryKey,
  type NormalizedBody,
  type PoseLibraryEntry,
} from '@/lib/pose/library';
import { framePhotoPeople } from '@/lib/pose/photo-pose-fit';
import { bodyCentreX, mirrorBodies } from '@/lib/pose/starters';
import {
  loadedPoseReferences,
  loadPoseReferences,
  poseReferenceAsLibraryEntry,
  poseReferenceForVariant,
  poseReferencesFor,
  type PoseReference,
} from '@/lib/pose/references';

type Point = { x: number; y: number };

export type { PhotoPose, StickGaze, StickSkeleton } from '@/lib/pose/types';
import { normalizePoseRig3d } from '@/lib/pose/rig3d';
import { normalizePhotoPosture } from '@/lib/pose/vision-posture';
import type { PhotoPose, StickGaze, StickSkeleton } from '@/lib/pose/types';

const WIDTH = 512;
const HEIGHT = 768;

const POSE_KEYS = ['morning', 'afternoon', 'evening', 'night'] as const;
export type PoseGuideKey = (typeof POSE_KEYS)[number];

export type PoseGuideBase =
  'stand' | 'walk' | 'run' | 'sit' | 'crouch' | 'kneel' | 'reach' | 'lean' | 'lie' | 'jump';

/**
 * Intimate duo/trio/solo layouts (crude wireframe only — no anatomy detail).
 * Distinct silhouettes so Story Image 3 can unlock stance variety for adult beats.
 */
export type IntimateLayout =
  | 'missionary'
  | 'mating_press'
  | 'straddle'
  | 'reverse_straddle'
  | 'bent'
  | 'prone'
  | 'spoon'
  | 'scissors'
  | 'standing'
  | 'wall'
  | 'lift'
  | 'oral'
  | 'sixty_nine'
  | 'facesit'
  | 'kneeling'
  | 'lap'
  | 'afterglow'
  | 'undress'
  | 'solo'
  | 'generic';

const INTIMATE_SOLO_LAYOUTS: ReadonlySet<IntimateLayout> = new Set(['solo']);

/** Two-person sex layouts where the bodies are joined (not oral, kissing or afterglow). */
const PENETRATION_LAYOUTS: ReadonlySet<string> = new Set<IntimateLayout>([
  'missionary',
  'mating_press',
  'straddle',
  'reverse_straddle',
  'bent',
  'prone',
  'spoon',
  'scissors',
  'standing',
  'wall',
  'lift',
  'kneeling',
  'lap',
]);

export function isPenetrationLayout(layout: string | null | undefined): boolean {
  return PENETRATION_LAYOUTS.has(String(layout ?? ''));
}

/** Sex layouts that are one person unless the text names someone else. */
const INTIMATE_ONE_PERSON_LAYOUTS: ReadonlySet<IntimateLayout> = new Set([
  'afterglow',
  'undress',
  'generic',
]);

const INTIMATE_LAYOUT_IDS: ReadonlySet<string> = new Set<IntimateLayout>([
  'missionary',
  'mating_press',
  'straddle',
  'reverse_straddle',
  'bent',
  'prone',
  'spoon',
  'scissors',
  'standing',
  'wall',
  'lift',
  'oral',
  'sixty_nine',
  'facesit',
  'kneeling',
  'lap',
  'afterglow',
  'undress',
  'solo',
  'generic',
]);

const POSE_BASE_IDS: ReadonlySet<string> = new Set<PoseGuideBase>([
  'stand',
  'walk',
  'run',
  'sit',
  'crouch',
  'kneel',
  'reach',
  'lean',
  'lie',
  'jump',
]);

/**
 * Structured pose the scene writer (LLM) states alongside a beat. When present it outranks the
 * regex read of the beat text for body, headcount and sex layout — the text parser is still used
 * for everything it doesn't name (arms, gestures, props).
 */
export type ScenePoseSpec = {
  body?: PoseGuideBase;
  people?: number;
  /** Sex layout, or 'none' to forbid one the text might imply. */
  act?: IntimateLayout | 'none';
  /**
   * Everyday / duo / sport layout (cook, selfie, hold_hands, sport_squat, …) — drawn as named
   * instead of being guessed from the blurb. `body` still sets the posture for hand gestures.
   */
  layout?: SocialLayout;
  /**
   * The limbs described one by one, for a pose that is none of the named layouts — composed
   * into a skeleton (pose-compose.ts). Only used when there is no layout and no act.
   */
  limbs?: PoseLimbsSpec;
};

/** Accept only known values from an LLM `pose` object; undefined when nothing usable. */
export function normalizeScenePoseSpec(raw: unknown): ScenePoseSpec | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const text = (value: unknown) =>
    typeof value === 'string'
      ? value
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, '_')
      : '';
  const body = text(record.body);
  const act = text(record.act);
  const people = Math.round(Number(record.people));
  const layout = text(record.layout);
  const spec: ScenePoseSpec = {
    ...(POSE_BASE_IDS.has(body) ? { body: body as PoseGuideBase } : {}),
    ...(SOCIAL_LAYOUT_ID_SET.has(layout) ? { layout: layout as SocialLayout } : {}),
    ...(Number.isFinite(people) && people >= 1 && people <= 3 ? { people } : {}),
    ...(act === 'none' || INTIMATE_LAYOUT_IDS.has(act)
      ? { act: act as IntimateLayout | 'none' }
      : {}),
  };
  // Small models put a leg beside `limbs` as often as inside it — read both places.
  const limbs = normalizePoseLimbs({
    ...record,
    ...(record.limbs && typeof record.limbs === 'object' ? (record.limbs as object) : {}),
  });
  if (limbs) spec.limbs = limbs;
  return Object.keys(spec).length > 0 ? spec : undefined;
}

/** Layout vocabulary for the scene writer's `pose.act` field. */
export const SCENE_POSE_ACT_IDS: readonly string[] = [...INTIMATE_LAYOUT_IDS, 'none'];
export const SCENE_POSE_BODY_IDS: readonly string[] = [...POSE_BASE_IDS];
/** Everyday, duo and sport layouts the scene writer (and the pose picker) may name. */
export const SCENE_POSE_LAYOUT_IDS: readonly SocialLayout[] = [
  'phone',
  'drink',
  'read',
  'carry',
  'wave',
  'point',
  'pockets',
  'cross_arms',
  'hands_hips',
  'hair_touch',
  'shrug',
  'look_back',
  'stretch',
  'stretch_cross',
  'stretch_one',
  'lean_wall',
  'rail',
  'foot_up',
  'bend_pick',
  'stairs',
  'climb',
  'sit_floor',
  'lounge_elbows',
  'lie_front',
  'lie_side',
  'perch_edge',
  'hands_behind_head',
  'arms_up',
  'selfie',
  'photograph',
  'cook',
  'laptop',
  'eat',
  'hug',
  'dance',
  'fight',
  'hold_hands',
  'piggyback',
  'high_five',
  'toast',
  'head_shoulder',
  'selfie_duo',
  'sport_sprint',
  'sport_yoga_warrior',
  'sport_yoga_dog',
  'sport_cycle',
  'sport_swing',
  'sport_serve',
  'sport_forehand',
  'sport_jump_shot',
  'sport_kick',
  'sport_throw',
  'sport_lunge',
  'sport_handstand',
  'sport_pitch',
  'sport_stick',
  'sport_block',
  'sport_hurdle',
  'sport_slide',
  'sport_dunk',
  'sport_ski',
  'sport_putt',
  'sport_overhead',
  'sport_swim',
  'sport_spike',
  'sport_box',
  'sport_surf',
  'sport_squat',
  'sport_deadlift',
  'sport_pushup',
  'sport_plank',
  'sport_pullup',
  'sport_skate',
];
const SOCIAL_LAYOUT_ID_SET: ReadonlySet<string> = new Set(SCENE_POSE_LAYOUT_IDS);

/**
 * Non-intimate duo/solo layouts that need more than base+arms
 * (close embrace, dance frame, spar, climb, phone, look-back, everyday Day stances,
 * Day Sport mid-action athletic silhouettes).
 */
export type SocialLayout =
  | 'hug'
  | 'dance'
  | 'fight'
  | 'climb'
  | 'phone'
  | 'look_back'
  | 'wave'
  | 'cross_arms'
  | 'pockets'
  | 'stretch'
  | 'stretch_cross'
  | 'stretch_one'
  | 'drink'
  | 'carry'
  | 'read'
  | 'rail'
  | 'point'
  | 'hands_hips'
  | 'bend_pick'
  | 'foot_up'
  | 'lean_wall'
  | 'hair_touch'
  | 'shrug'
  | 'stairs'
  | 'sport_sprint'
  | 'sport_yoga_warrior'
  | 'sport_yoga_dog'
  | 'sport_cycle'
  | 'sport_swing'
  | 'sport_serve'
  | 'sport_forehand'
  | 'sport_jump_shot'
  | 'sport_kick'
  | 'sport_throw'
  | 'sport_lunge'
  | 'sport_handstand'
  | 'sport_pitch'
  | 'sport_stick'
  | 'sport_block'
  | 'sport_hurdle'
  | 'sport_slide'
  | 'sport_dunk'
  | 'sport_ski'
  | 'sport_putt'
  | 'sport_overhead'
  | 'sport_swim'
  | 'sport_spike'
  | 'sport_box'
  | 'sport_surf'
  | 'sport_squat'
  | 'sport_deadlift'
  | 'sport_pushup'
  | 'sport_plank'
  | 'sport_pullup'
  | 'sport_skate'
  // Everyday solo — floor, lounging, lying, perched, and hands-busy stances.
  | 'sit_floor'
  | 'lounge_elbows'
  | 'lie_front'
  | 'lie_side'
  | 'perch_edge'
  | 'hands_behind_head'
  | 'arms_up'
  | 'selfie'
  | 'photograph'
  | 'cook'
  | 'laptop'
  | 'eat'
  // Everyday duo — drawn as two figures only when two people are allowed; solo fallback otherwise.
  | 'hold_hands'
  | 'piggyback'
  | 'high_five'
  | 'toast'
  | 'head_shoulder'
  | 'selfie_duo';

const SPORT_SOLO_LAYOUTS: readonly SocialLayout[] = [
  'sport_sprint',
  'sport_yoga_warrior',
  'sport_yoga_dog',
  'sport_cycle',
  'sport_swing',
  'sport_serve',
  'sport_forehand',
  'sport_jump_shot',
  'sport_kick',
  'sport_throw',
  'sport_lunge',
  'sport_handstand',
  'sport_pitch',
  'sport_stick',
  'sport_block',
  'sport_hurdle',
  'sport_slide',
  'sport_dunk',
  'sport_ski',
  'sport_putt',
  'sport_overhead',
  'sport_swim',
  'sport_spike',
  'sport_box',
  'sport_surf',
  'sport_squat',
  'sport_deadlift',
  'sport_pushup',
  'sport_plank',
  'sport_pullup',
  'sport_skate',
];

const SOCIAL_SOLO_LAYOUTS: ReadonlySet<SocialLayout> = new Set([
  'climb',
  'phone',
  'look_back',
  'wave',
  'cross_arms',
  'pockets',
  'stretch',
  'stretch_cross',
  'stretch_one',
  'drink',
  'carry',
  'read',
  'rail',
  'point',
  'hands_hips',
  'bend_pick',
  'foot_up',
  'lean_wall',
  'hair_touch',
  'shrug',
  'stairs',
  'sit_floor',
  'lounge_elbows',
  'lie_front',
  'lie_side',
  'perch_edge',
  'hands_behind_head',
  'arms_up',
  'selfie',
  'photograph',
  'cook',
  'laptop',
  'eat',
  ...SPORT_SOLO_LAYOUTS,
]);

/** Upright gesture layouts that should follow a stated sit / lie / kneel / crouch posture. */
const POSTURE_ADAPTS: ReadonlySet<SocialLayout> = new Set([
  'phone',
  'drink',
  'point',
  'pockets',
  'cross_arms',
  'look_back',
  'hair_touch',
  'shrug',
  'hands_hips',
  'carry',
  'rail',
  'read',
  'wave',
  'selfie',
  'photograph',
  'arms_up',
  'cook',
]);

/** Layouts that already draw their own seated figure. */
const HAS_SEATED_DRAWING: ReadonlySet<SocialLayout> = new Set(['read', 'wave', 'laptop', 'eat']);

/** Gestures whose hand goes to the face when drawn in another posture. */
const HAND_TO_FACE: ReadonlySet<SocialLayout> = new Set(['phone', 'drink', 'selfie']);

function isSportSocialLayout(layout: SocialLayout): boolean {
  return layout.startsWith('sport_');
}

export type PoseGuideArm = 'down' | 'out' | 'up' | 'forward' | 'hold' | 'crossed';

export type PoseGuideIntent = {
  base: PoseGuideBase;
  armLeft: PoseGuideArm;
  armRight: PoseGuideArm;
  /** -1 left lean … +1 right lean */
  lean: number;
  /** 0 closed stance … 1 wide stride */
  stride: number;
  /** Stable variation seed from scene text. */
  seed: number;
  label: string;
  /** How many stick figures to draw (1–3). */
  people: number;
  /** Sex-scene layout when the beat is intimate. */
  intimate?: IntimateLayout | null;
  /** Non-intimate dedicated layout (hug/dance/everyday Day stances). */
  social?: SocialLayout | null;
  /** Original scene copy for pronoun/role ordering. */
  sceneText?: string;
};

/** Slot-default stick poses — crude but distinct stances for morning→night. */
const SLOT_SKELETONS: Record<PoseGuideKey, StickSkeleton> = {
  morning: {
    // Stretch / reach — arms overhead (not a fashion stand).
    head: { x: 0.5, y: 0.1 },
    neck: { x: 0.5, y: 0.18 },
    pelvis: { x: 0.5, y: 0.48 },
    lShoulder: { x: 0.38, y: 0.22 },
    rShoulder: { x: 0.62, y: 0.22 },
    lElbow: { x: 0.34, y: 0.14 },
    rElbow: { x: 0.66, y: 0.12 },
    lWrist: { x: 0.36, y: 0.06 },
    rWrist: { x: 0.64, y: 0.05 },
    lHip: { x: 0.44, y: 0.48 },
    rHip: { x: 0.56, y: 0.48 },
    lKnee: { x: 0.42, y: 0.66 },
    rKnee: { x: 0.58, y: 0.64 },
    lAnkle: { x: 0.4, y: 0.86 },
    rAnkle: { x: 0.6, y: 0.84 },
  },
  afternoon: {
    // Carry / walk — mid-stride with one arm lower (bag side).
    head: { x: 0.52, y: 0.11 },
    neck: { x: 0.5, y: 0.19 },
    pelvis: { x: 0.48, y: 0.47 },
    lShoulder: { x: 0.4, y: 0.23 },
    rShoulder: { x: 0.62, y: 0.22 },
    lElbow: { x: 0.32, y: 0.38 },
    rElbow: { x: 0.7, y: 0.34 },
    lWrist: { x: 0.28, y: 0.52 },
    rWrist: { x: 0.76, y: 0.44 },
    lHip: { x: 0.44, y: 0.47 },
    rHip: { x: 0.54, y: 0.47 },
    lKnee: { x: 0.36, y: 0.64 },
    rKnee: { x: 0.62, y: 0.66 },
    lAnkle: { x: 0.28, y: 0.84 },
    rAnkle: { x: 0.7, y: 0.86 },
  },
  evening: {
    // Drink / seated lean — higher pelvis, glass toward face.
    head: { x: 0.48, y: 0.22 },
    neck: { x: 0.48, y: 0.3 },
    pelvis: { x: 0.5, y: 0.58 },
    lShoulder: { x: 0.36, y: 0.34 },
    rShoulder: { x: 0.6, y: 0.32 },
    lElbow: { x: 0.3, y: 0.46 },
    rElbow: { x: 0.64, y: 0.4 },
    lWrist: { x: 0.36, y: 0.56 },
    rWrist: { x: 0.58, y: 0.34 },
    lHip: { x: 0.44, y: 0.58 },
    rHip: { x: 0.56, y: 0.58 },
    lKnee: { x: 0.4, y: 0.72 },
    rKnee: { x: 0.68, y: 0.7 },
    lAnkle: { x: 0.38, y: 0.88 },
    rAnkle: { x: 0.74, y: 0.78 },
  },
  night: {
    // Pockets / lean pause — weight on one leg, hands at hip pockets.
    head: { x: 0.54, y: 0.14 },
    neck: { x: 0.52, y: 0.22 },
    pelvis: { x: 0.48, y: 0.5 },
    lShoulder: { x: 0.4, y: 0.26 },
    rShoulder: { x: 0.64, y: 0.24 },
    lElbow: { x: 0.36, y: 0.4 },
    rElbow: { x: 0.68, y: 0.38 },
    lWrist: { x: 0.42, y: 0.5 },
    rWrist: { x: 0.58, y: 0.5 },
    lHip: { x: 0.42, y: 0.5 },
    rHip: { x: 0.54, y: 0.5 },
    lKnee: { x: 0.44, y: 0.68 },
    rKnee: { x: 0.62, y: 0.66 },
    lAnkle: { x: 0.44, y: 0.88 },
    rAnkle: { x: 0.72, y: 0.84 },
  },
};

function px(point: Point): { x: number; y: number } {
  return { x: point.x * WIDTH, y: point.y * HEIGHT };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Deterministic 0..1 from seed + salt (mulberry32-ish). */
function seededUnit(seed: number, salt: number): number {
  let t = (seed + salt * 0x9e3779b9) >>> 0;
  t += 0x6d2b79f5;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * Infer stick-figure count from scene copy. Caps at 3 so the wireframe stays readable.
 * Prefers explicit duo/crowd cues over bare "they" (often singular in Story blurbs).
 */
export function countPoseGuidePeople(
  text: string | null | undefined,
  options?: {
    /**
     * False for clothed scenes (Day's Everyday / Suggestive / Vacation / Sport, SFW Story): sex
     * verbs do not name a partner there. With companions on, "leaning on a balcony railing with a
     * breeze", "lingerie visible underneath", a sprint "with chest thrust forward", "grinding big
     * gears" and "mounting the bike" were all planned as two people.
     */
    sexVocabulary?: boolean;
  }
): number {
  const haystack = text?.trim() || '';
  if (!haystack) {
    return 1;
  }
  const sexVocabulary = options?.sexVocabulary !== false;
  if (
    /\b(threesome|three[- ]way|mmf|ffm|mmm|fff|spit[- ]?roast|double\s+team|crowd|group of|among (?:the )?crowd|three (?:people|persons|figures|friends|strangers|lovers)|a trio)\b/i.test(
      haystack
    ) ||
    // "Lana with two distinct adult partners — three nude bodies on a bed".
    /\b(?:two\s+(?:[\w-]+\s+){0,2}partners|three\s+(?:[\w-]+\s+){0,2}(?:adults|bodies))\b/i.test(
      haystack
    )
  ) {
    return 3;
  }
  if (
    /\b(duo|pair|couple|both of (?:you|them)|the two|two (?:people|persons|figures|strangers|friends|lovers|adults)|both adults|knee[- ]to[- ]knee|face[- ]to[- ]face|side by side|arm in arm|hand in hand|each other|one another)\b/i.test(
      haystack
    )
  ) {
    return 2;
  }
  // "Two consenting adults in a doorway", "two naked adults": the Story opening "Heat at the
  // door" was drawn with one figure.
  if (/\btwo\s+(?:[\w-]+\s+){1,2}adults\b/i.test(haystack)) {
    return 2;
  }
  if (
    /\bwith (?:a |an |the )?(?:stranger|friend|partner|rival|enemy|lover|guest|newcomer|companion|roommate|second person|other (?:person|figure)|someone(?: else)?)\b/i.test(
      haystack
    )
  ) {
    return 2;
  }
  // Bare partner / second adult without requiring "with a …"
  if (
    /\b(?:a |an |the )?(?:partner|lover|stranger|companion|roommate|second (?:person|adult)|other (?:person|figure))\b/i.test(
      haystack
    )
  ) {
    return 2;
  }
  if (
    /\b(?:hug(?:s|ging)?|embrace(?:s|d|ing)?|kiss(?:es|ing)?|argue(?:s|ing)?|talk(?:s|ing)?|speak(?:s|ing)?|dance(?:s|ing)?|fight(?:s|ing)?|chase(?:s|ing)?|confront(?:s|ing)?)\s+(?:with|to|against)\b/i.test(
      haystack
    )
  ) {
    return 2;
  }
  if (
    sexVocabulary &&
    /\b(?:fuck(?:s|ing)?|screw(?:s|ing)?|rail(?:s|ing)?|breed(?:s|ing)?)\s+(?:with|to|against)\b/i.test(
      haystack
    )
  ) {
    return 2;
  }
  if (
    sexVocabulary &&
    /\b(sex|sexual|intercourse|make\s+love|lovemaking|hook(?:ing)?\s+up|get(?:ting)?\s+it\s+on|climax|orgasm|penetrat(?:e|es|ed|ing|ion)?|thrust(?:s|ing)?|grind(?:s|ing)?|mount(?:s|ing|ed)?|straddl(?:e|es|ed|ing)?|cowgirl|missionary|doggy|from\s+behind|on\s+top|underneath|oral|cunnilingus|fellatio|clit|fingering)\b/i.test(
      haystack
    )
  ) {
    return 2;
  }
  // Literary duo: she/her + he/him with intimate contact cues
  if (
    /\b(she|her)\b/i.test(haystack) &&
    /\b(he|him|his)\b/i.test(haystack) &&
    /\b(kneel|tongue|laps?|lick|finger|clit|thigh|beside|bent|barefoot)\b/i.test(haystack)
  ) {
    return 2;
  }
  if (/\band (?:another|a second|someone else)\b/i.test(haystack)) {
    return 2;
  }
  // Contact with a named friend: "piggyback ride on a friend's back", "head resting on a friend's
  // shoulder", "high-fiving a friend". These companion beats were planned and drawn solo. A friend
  // who is only waited for, texted or waved at stays off-frame.
  if (
    /\b(?:on|onto|against|around|over)\s+(?:a|her|his|their|the)\s+(?:best\s+)?(?:friend|mate|sister|brother|bestie)['’]s\s+(?:back|shoulders?|lap|arm|waist|neck)\b/i.test(
      haystack
    ) ||
    /\bhigh[- ]?fiv(?:e|es|ed|ing)\s+(?:with\s+)?(?:a|her|his|their|the)\s+(?:best\s+)?(?:friend|mate|sister|brother|bestie|stranger|teammate)\b/i.test(
      haystack
    ) ||
    // "seated across a brunch table from a friend", "diner booth across from a friend".
    /\bacross\s+(?:[\w’'-]+\s+){0,4}?from\s+(?:a|her|his|their|the)\s+(?:best\s+)?(?:friend|mate|sister|brother|bestie|date|stranger|colleague)\b/i.test(
      haystack
    ) ||
    // "walking a friend's bike alongside them".
    /\balongside\s+(?:them|him|her)\b/i.test(haystack) ||
    // "hugging a friend hello", "arm around a friend on a rooftop": the hug guide drew two while
    // the plan said one person (no partner attached). "her arm around a friend's dog" is not one.
    /\b(?:hug(?:s|ging|ged)?|embrac(?:e|es|ed|ing)|arms?\s+around)\s+(?:a|her|his|their|the)\s+(?:best\s+)?(?:friend|mate|sister|brother|bestie|roommate|date|stranger)\b(?!['’]s)/i.test(
      haystack
    )
  ) {
    return 2;
  }
  // "She and her date lean in for a kiss" — but "her boyfriend's shirt" is wardrobe, not a person.
  if (
    /\b(?:her|his|their)\s+(?:date|boyfriend|girlfriend|husband|wife|fianc[eé]e?|best\s+friend|crush)\b(?!['’]s)/i.test(
      haystack
    )
  ) {
    return 2;
  }
  return 1;
}

/** Standing press against a wall / glass / door (the `wall` layout). */
const WALL_PRESS_RE =
  /\b(against\s+(?:the\s+)?(?:[\w'-]+\s+){0,4}(?:wall|glass|window|door|fridge|refrigerator|mirror|counter)|wall\s+(?:sex|fuck|pin)|rear\s+wall\s+press|wall\s+press|pinned\s+against|press(?:es|ed|ing)?\s+(?:her|him|them)\s+(?:back|against)|lean(?:s|ing)?\s+against.{0,48}wall|elevator\s+(?:sex|fuck|wall)|glass\s+elevator)\b/i;

/** Wording that makes a body fold forward (bent layout) even when a wall is named. */
const BENT_BODY_RE =
  /\b(doggy(?:[- ]style)?|bent\s+over|bend(?:s|ing)?\s+(?:(?:her|him|them)\s+)?over|curled?\s+over|ass[- ]up|all\s+fours|hands\s+and\s+knees|over\s+the\s+(?:desk|table|counter|edge|ledgers?|stack|chair|sofa|couch|bed))\b/i;

/**
 * Map adult scene copy to an intimate wireframe layout.
 * Stick figures stay crude — stance/placement only, no anatomy.
 * More specific cues win; order matters.
 */
export function parseIntimateLayout(text: string | null | undefined): IntimateLayout | null {
  // Negated clauses are prompt boilerplate, not the pose — Day's duo suffix says "never solo Cast"
  // and the solo check (deliberately early) turned every duo beat into solo → missionary.
  const haystack = stripNegatedClauses(text?.trim() || '').trim();
  if (!haystack) {
    return null;
  }

  if (/\b(69|sixty[- ]?nine|mutual\s+oral|head[- ]to[- ]crotch|sixty\s+nine)\b/i.test(haystack)) {
    return 'sixty_nine';
  }
  // "phone glow on her face" / "sun on her face" is light, not a pose (a clothed lying beat was
  // read as face-sitting).
  if (
    /\b(face[- ]?sit(?:ting|s)?|sitting\s+on\s+(?:their|her|his)\s+face|(?<!\b(?:glow|light|lights|sun|sunlight|sunshine|lamplight|moonlight|shadows?|smile|grin|look|expression|tears?|water|spray|rain|steam|makeup|blush|warmth|breeze)\s+)on\s+(?:their|her|his)\s+face)\b/i.test(
      haystack
    )
  ) {
    return 'facesit';
  }
  if (
    /\b(mating\s+press|legs?\s+(?:over|behind)\s+(?:the\s+)?(?:shoulders?|head)|folded\s+in\s+half|piledriver)\b/i.test(
      haystack
    )
  ) {
    return 'mating_press';
  }
  if (
    /\b(reverse\s+cowgirl|reverse\s+straddl\w*|facing\s+away\s+(?:while\s+)?(?:rid|straddl|mount)\w*|back\s+to\s+(?:them|him|her)\s+(?:while\s+)?rid\w*)\b/i.test(
      haystack
    )
  ) {
    // The stems take their endings ("reverse straddle", "facing away riding"): a bare stem before
    // the closing \b never matched, and every Story "reverse straddle" drew the straddle layout.
    return 'reverse_straddle';
  }
  // Solo / masturbation BEFORE missionary — "alone on her back touching herself"
  // used to match "on her back" and paint a duo Image 3 wireframe.
  if (
    /\b(masturbat(?:e|es|ing|ion)?|self[- ]pleasur\w*|self[- ]touch|toy\s+play|vibrator|dildo|magic\s*wand)\b/i.test(
      haystack
    )
  ) {
    return 'solo';
  }
  if (
    /\b(solo|alone)\b/i.test(haystack) &&
    /\b(touch(?:ing)?\s+(?:themselves|herself|himself)|hands?\s+on\s+(?:her|his|their)\s+own|finger(?:ing)?|rub(?:bing)?\s+(?:herself|himself|themselves)|between\s+(?:her|his|their)\s+thighs|sex|sexual|naked|nude|erotic|intimate|climax|orgasm|pleasure|bare\s+skin|self[- ]pleasur\w*|masturbat\w*)\b/i.test(
      haystack
    )
  ) {
    return 'solo';
  }
  if (
    /\b(missionary|pinned\s+(?:down|beneath|under)|underneath|lying\s+under|on\s+top\s+of\s+(?:them|her|him))\b/i.test(
      haystack
    ) ||
    (/\bon\s+(?:their|her|his)\s+back\b/i.test(haystack) &&
      !/\b(solo|alone|masturbat\w*|self[- ]pleasur\w*|touch(?:ing)?\s+(?:herself|himself|themselves))\b/i.test(
        haystack
      ) &&
      /\b(partner|missionary|sex|fuck|mid-sex|lover|thrust)\b/i.test(haystack))
  ) {
    return 'missionary';
  }
  // Straddling furniture ("straddles a bench as he kneels behind her") isn't riding the partner.
  const straddlesObject =
    /\bstraddl(?:e|es|ing)\s+(?:a|an|the)\s+(?:[\w'-]+\s+)?(?:bench|chair|stool|bike|bicycle|motorcycle|saddle|railing|rail|ledge|log|bar|seat|beam|table|desk|sofa|couch|arm)\b/i.test(
      haystack
    );
  if (
    !straddlesObject &&
    /\b(cowgirl|straddl(?:e|es|ing)|rid(?:e|es|ing)\s+(?:them|him|her)|mount(?:s|ing|ed)?)\b/i.test(
      haystack
    )
  ) {
    return 'straddle';
  }
  if (
    /\b(prone\s+bone|face[- ]down\s+(?:sex|fuck|screw)|flat\s+on\s+(?:their|her|his)\s+stomach|lying\s+face[- ]down)\b/i.test(
      haystack
    )
  ) {
    return 'prone';
  }
  // A wall/glass press "from behind" is the standing wall layout (partner behind, both upright);
  // only an explicit bend, all-fours, or surface lean keeps it bent over.
  if (WALL_PRESS_RE.test(haystack) && !BENT_BODY_RE.test(haystack)) {
    return 'wall';
  }
  if (
    // "Rear-entry … on hands and knees, partner kneeling behind" fell through to the two-upright
    // kneeling layout.
    /\b(doggy(?:[- ]style)?|from\s+behind|rear[- ]entry|hands\s+and\s+knees|all\s+fours|kneel(?:s|ing)?\s+behind|bent\s+over|bend(?:s|ing)?\s+(?:(?:her|him|them)\s+)?over|curled?\s+over|ass[- ]up)\b/i.test(
      haystack
    ) ||
    (/\bover\s+the\s+(?:desk|table|counter|edge|ledgers?|stack)\b/i.test(haystack) &&
      /\b(sex|fuck|doggy|from\s+behind|partner|mid-sex|thrust)\b/i.test(haystack))
  ) {
    return 'bent';
  }
  if (/\b(spoon(?:ing|s)?|curled\s+behind|little\s+spoon|big\s+spoon)\b/i.test(haystack)) {
    return 'spoon';
  }
  if (
    /\b(scissor(?:s|ing)?|tribad|side[- ]entry|lying\s+side[- ]by[- ]side\s+(?:sex|fuck)|side[- ]lying\s+sex)\b/i.test(
      haystack
    )
  ) {
    return 'scissors';
  }
  if (WALL_PRESS_RE.test(haystack)) {
    return 'wall';
  }
  if (
    /\b(lift(?:ed|ing)?\s+(?:(?:them|her|him)\s+)?(?:up\s+)?(?:while\s+)?(?:fuck(?:s|ing|ed)?|screw(?:s|ing|ed)?|sex)|carry(?:ing)?\s+(?:(?:them|her|him)\s+)?(?:while\s+)?(?:fuck(?:s|ing|ed)?|screw(?:s|ing|ed)?|sex)|held\s+(?:up|aloft)|legs?\s+wrapped\s+around|picked\s+up\s+(?:and\s+)?(?:fuck|screw)|hangs?\s+suspended|suspend(?:ed|ing)|lower(?:s|ing)\s+(?:her|him|them)\s+(?:slowly\s+)?(?:into|onto)|into\s+a\s+(?:velvet\s+)?chaise|onto\s+a\s+(?:velvet\s+)?chaise)\b/i.test(
      haystack
    )
  ) {
    return 'lift';
  }
  if (
    /\b(oral|blow\s*job|blowjob|go(?:es|ing)\s+down|cunnilingus|fellatio|between\s+(?:their|her|his)(?:\s+(?:partner|boyfriend|girlfriend|lover|husband|wife)'s)?\s+legs|on\s+(?:their|her|his)\s+knees\s+(?:for|in\s+front)|kneeling\s+(?:for|in\s+front|before)|tongue\s+(?:on|at|laps?|lapping|lick(?:s|ing)?)|laps?\s+at|lick(?:s|ing)?\s+(?:her|his|their)\s+(?:inner\s+)?(?:thigh|cock|penis|dick|clit)|fingers?\s+(?:on|around|curl(?:s|ing)?\s+(?:around|into))\s+(?:her|his|their)\s+clit|curl(?:s|ing)?\s+around\s+(?:her|his|their)\s+clit)\b/i.test(
      haystack
    )
  ) {
    return 'oral';
  }
  if (
    /\b(lap\s+sit|on\s+(?:their|her|his)(?:\s+(?:partner|boyfriend|girlfriend|lover|husband|wife)'s)?\s+lap|sitting\s+on\s+(?:a\s+)?(?:lap|partner)|lotus\s+position|face[- ]to[- ]face\s+sit)\b/i.test(
      haystack
    )
  ) {
    return 'lap';
  }
  if (
    /\b(on\s+(?:their|her|his)\s+knees|kneeling)\b/i.test(haystack) &&
    /\b(sex|fuck|lover|naked|nude|intimate|climax|orgasm|thrust|grind|clit|thigh|barefoot|bent)\b/i.test(
      haystack
    ) &&
    !/\b(solo|alone|masturbat\w*|self[- ]pleasur\w*|touch(?:ing)?\s+(?:herself|himself|themselves))\b/i.test(
      haystack
    )
  ) {
    return 'kneeling';
  }
  if (
    /\b(afterglow|tangled\s+sheets|spent\s+together|soft\s+after|post[- ]?coital|lying\s+together\s+(?:naked|after)|cuddle(?:s|ing)?\s+naked)\b/i.test(
      haystack
    ) ||
    /\b(lies?\s+still|eyes?\s+closed).{0,100}\b(withdraw|afterglow|scent of (?:him|her|them))\b/i.test(
      haystack
    ) ||
    /\bwithdraw(?:s|ing)?\s+slowly\b/i.test(haystack) ||
    /^Drawer afterglow:/i.test(haystack)
  ) {
    return 'afterglow';
  }
  if (
    /\b(undress(?:ing|es)?|strip(?:ping|s)?|clothes\s+off|half[- ]undressed|unzip|lingerie\s+coming\s+off|pull(?:ing)?\s+(?:off|down)\s+(?:clothes|shirt|pants))\b/i.test(
      haystack
    ) &&
    /\b(skin|naked|nude|erotic|sex|heat|intimate|lover|bedroom|lingerie)\b/i.test(haystack)
  ) {
    return 'undress';
  }
  if (
    /\b(standing\s+sex|standing\s+(?:fuck|screw)|fuck(?:s|ing)?\s+standing|upright\s+sex|vertical\s+sex)\b/i.test(
      haystack
    )
  ) {
    return 'standing';
  }
  // Residual solo cues (after duo layouts) — keep for blurbs that skip earlier masturbation words.
  if (
    /\b(masturbat(?:e|es|ing|ion)?|self[- ]pleasur\w*|self[- ]touch|toy\s+play|vibrator|dildo|magic\s*wand)\b/i.test(
      haystack
    )
  ) {
    return 'solo';
  }
  if (
    /\b(solo|alone)\b/i.test(haystack) &&
    /\b(touch(?:ing)?\s+(?:themselves|herself|himself)|hands?\s+on\s+(?:her|his|their)\s+own|finger(?:ing)?|between\s+(?:her|his|their)\s+thighs|sex|sexual|naked|nude|erotic|intimate|climax|orgasm|pleasure|bare\s+skin)\b/i.test(
      haystack
    )
  ) {
    return 'solo';
  }
  if (
    /\b(side[- ]lying)\b/i.test(haystack) &&
    /\b(sex|fuck|naked|intimate|lover)\b/i.test(haystack)
  ) {
    return 'spoon';
  }
  if (
    /\b(sex|sexual|intercourse|make\s+love|lovemaking|fuck(?:s|ing|ed)?|screw(?:s|ing|ed)?|rail(?:s|ed|ing)?\s+(?:her|him|them)|breed(?:s|ing|ed)?|hook(?:ing)?\s+up|get(?:ting)?\s+it\s+on|climax|orgasm|penetrat|thrust(?:s|ing)?|grind(?:s|ing)?|naked\s+together|in\s+bed\s+together|threesome|three[- ]way|mid[- ]?fuck|mid[- ]?sex|bodies?\s+(?:joined|close)|explicit\s+pose)\b/i.test(
      haystack
    )
  ) {
    return 'generic';
  }
  return null;
}

function intimateBaseForLayout(layout: IntimateLayout): PoseGuideBase {
  switch (layout) {
    case 'missionary':
    case 'mating_press':
    case 'prone':
    case 'spoon':
    case 'scissors':
    case 'sixty_nine':
    case 'afterglow':
      return 'lie';
    case 'straddle':
    case 'reverse_straddle':
    case 'lap':
    case 'facesit':
      return 'sit';
    case 'kneeling':
    case 'oral':
      return 'kneel';
    case 'bent':
      return 'lean';
    case 'standing':
    case 'wall':
    case 'lift':
    case 'undress':
    case 'solo':
    case 'generic':
    default:
      return 'stand';
  }
}

/**
 * Map Day Sport / athletic beat copy to a dedicated solo mid-action wireframe.
 * Checked before everyday social layouts so "martial arts" does not become duo fight
 * and "golf swing" does not fall through to a standing Keep pin-up.
 */
/**
 * Day Sport beats name their sport ("— ski athletic action"). Settle sports whose action words
 * collide with another sport's first — an "ollie" on skis, "carving" a berm on a bike, "starting
 * blocks" under track and field — or the guide draws a different activity than the beat.
 */
function parseNamedSportLayout(haystack: string): SocialLayout | null {
  const named = (label: string) =>
    new RegExp(`\\b${label}\\s+athletic\\s+action\\b`, 'i').test(haystack);
  if (named('ski')) {
    return 'sport_ski';
  }
  if (
    named(
      '(?:mountain\\s+biking|cyclocross|gravel\\s+cycling|road\\s+cycling|track\\s+cycling|cycling)'
    )
  ) {
    // Cyclocross run-ups carry the bike on foot.
    return /\bshouldering\s+the\s+bike\b/i.test(haystack) ? 'sport_sprint' : 'sport_cycle';
  }
  if (named('triathlon')) {
    if (/\b(swim(?:s|ming)?|freestyle|open\s+water|diving\s+into)\b/i.test(haystack)) {
      return 'sport_swim';
    }
    if (/\b(bike\s+leg|aero\s+tuck|onto\s+the\s+saddle|mounting\s+the\s+bike)\b/i.test(haystack)) {
      return 'sport_cycle';
    }
    return 'sport_sprint';
  }
  if (named('track\\s+and\\s+field')) {
    if (/\b(starting\s+blocks|sprint(?:s|ing)?)\b/i.test(haystack)) {
      return 'sport_sprint';
    }
    if (/\b(high\s+jump|fosbury|pole\s+vault|vault|long[- ]jump)\b/i.test(haystack)) {
      return 'sport_hurdle';
    }
    return 'sport_throw';
  }
  if (named('baseball')) {
    if (/\b(squatting\s+behind\s+the\s+plate|catcher)\b/i.test(haystack)) {
      return 'sport_squat';
    }
    if (/\bthrowing\s+from\b/i.test(haystack)) {
      return 'sport_throw';
    }
    if (/\b(snagging|glove\s+stretched|diving\s+catch)\b/i.test(haystack)) {
      return 'sport_lunge';
    }
    return null;
  }
  if (named('martial\\s+arts') && /\b(reverse\s+punch|punch(?:es|ing)?)\b/i.test(haystack)) {
    return 'sport_box';
  }
  return null;
}

export function parseSportLayout(text: string | null | undefined): SocialLayout | null {
  const haystack = text?.trim() || '';
  if (!haystack) {
    return null;
  }
  const namedSport = parseNamedSportLayout(haystack);
  if (namedSport) {
    return namedSport;
  }

  if (/\b(downward\s+dog|down[- ]dog)\b/i.test(haystack)) {
    return 'sport_yoga_dog';
  }
  if (
    /\b(crow\s+pose|side\s+plank|forward\s+fold|warrior\s+(?:two|2|ii)|tree\s+pose|yoga\s+athletic|pilates)\b/i.test(
      haystack
    )
  ) {
    return 'sport_yoga_warrior';
  }
  if (
    /\b(handstand|tumbling\s+pass|split\s+leap|floor\s+exercise|cartwheel|roundoff|giant\s+on|dismount|gymnastics\s+athletic)\b/i.test(
      haystack
    )
  ) {
    return 'sport_handstand';
  }
  // Gym and skate — checked after yoga so "side plank" stays a yoga pose.
  if (
    // "chin up" with a space is a posture ("hands on hips, chin up"), not the exercise: the
    // photoshoot beat hung her from a bar (night sweep, 2026-10-17).
    /\b(pull[- ]?ups?|chin-ups?|chinups?|chin\s+ups\b|(?:doing|does|did)\s+chin\s+ups?|dead\s+hang|hanging\s+from\s+(?:a|the)\s+(?:pull[- ]?up\s+)?bar)\b/i.test(
      haystack
    )
  ) {
    return 'sport_pullup';
  }
  if (/\b(push[- ]?ups?|press[- ]?ups?)\b/i.test(haystack)) {
    return 'sport_pushup';
  }
  if (
    /\b((?:forearm|elbow|high)\s+plank|plank(?:ing)?\s+(?:hold|position)|holding\s+a\s+plank|planks?\s+on\s+(?:a|the)\s+mat)\b/i.test(
      haystack
    )
  ) {
    return 'sport_plank';
  }
  if (
    /\b(deadlift(?:s|ing)?|romanian\s+deadlift|kettlebell\s+swing(?:s|ing)?|hip\s+hinge\s+with\s+(?:a|the)\s+(?:bar|barbell|kettlebell))\b/i.test(
      haystack
    )
  ) {
    return 'sport_deadlift';
  }
  if (
    /\b((?:back|front|goblet|barbell|dumbbell|kettlebell|air|jump|split)\s+squats?|squat\s+rack|squats?\s+(?:with|under)\s+(?:a|the)\s+(?:barbell|bar|kettlebell|dumbbells?)|squatting\s+(?:the|a)\s+(?:bar|barbell))\b/i.test(
      haystack
    )
  ) {
    return 'sport_squat';
  }
  if (
    /\b(skateboard(?:s|ing|er)?|skate\s*park|skate\s+bowl|ollie(?:s|ing)?|kickflip(?:s|ping)?|grind(?:s|ing)?\s+(?:a|the)\s+(?:rail|ledge|coping)|(?:drops?|dropping)\s+in\s+on\s+(?:a|the)\s+(?:ramp|bowl|half[- ]?pipe)|cruis(?:es|ing)\s+on\s+(?:a|her|his|their)\s+(?:skate)?board)\b/i.test(
      haystack
    )
  ) {
    return 'sport_skate';
  }

  if (/\b(dunk(?:ing)?|two-handed\s+through\s+the\s+rim)\b/i.test(haystack)) {
    return 'sport_dunk';
  }
  if (
    /\b(spik(?:e|ing)|jump[- ]serv(?:e|ing)|jump[- ]set(?:ting)?|digging\s+a\s+hard|blocking\s+at\s+the\s+net|volleyball\s+athletic)\b/i.test(
      haystack
    )
  ) {
    return 'sport_spike';
  }
  if (
    /\b(freestyle\s+stroke|flip\s+turn|starting\s+block|butterfly\s+stroke|backstroke|streamline|swim(?:ming)?\s+athletic|lap\s+swim)\b/i.test(
      haystack
    )
  ) {
    return 'sport_swim';
  }
  if (
    /\b(jab(?:bing)?|uppercut|heavy\s+bag|shadowbox|boxing\s+stance|boxing\s+athletic|rear\s+hook|slip(?:ping)?\s+a\s+punch)\b/i.test(
      haystack
    )
  ) {
    return 'sport_box';
  }
  if (
    /\b(popping\s+up|carving\s+down|paddling\s+out|bottom\s+turn|surf(?:ing)?\s+athletic|drop(?:ping)?\s+in|cut(?:ting)?\s+back)\b/i.test(
      haystack
    )
  ) {
    return 'sport_surf';
  }
  if (
    /\b(jump\s+shot|step-back\s+jumper|elevating\s+into\s+a\s+jump|driving\s+hard\s+to\s+the\s+rim|contested\s+rebound|basketball\s+athletic)\b/i.test(
      haystack
    )
  ) {
    return 'sport_jump_shot';
  }
  if (
    /\b(smashing\s+an\s+overhead|overhead\s+with\s+racket|racket\s+high\s+and\s+torso)\b/i.test(
      haystack
    )
  ) {
    return 'sport_overhead';
  }
  if (
    /\b(tossing\s+into\s+a\s+serve|tennis\s+serve|upward\s+extension|serve\s+with\s+knee)\b/i.test(
      haystack
    )
  ) {
    return 'sport_serve';
  }
  if (
    /\b(forehand|backhand|racket\s+head|volley\s+at\s+the\s+net|tennis\s+athletic)\b/i.test(
      haystack
    )
  ) {
    return 'sport_forehand';
  }
  if (
    /\b(foil|fencing|en\s+garde|parry(?:ing)?|riposte|flech|balestra|piste|fencing\s+athletic)\b/i.test(
      haystack
    )
  ) {
    return 'sport_lunge';
  }
  if (
    /\b(roundhouse|martial\s+arts|blocking\s+a\s+strike|forearm\s+chambered|controlled\s+throw\s+on\s+the\s+tatami|front\s+kick|reverse\s+punch|spinning\s+sweep)\b/i.test(
      haystack
    )
  ) {
    return /\b(block(?:ing)?|chambered|parry)\b/i.test(haystack) ? 'sport_block' : 'sport_kick';
  }
  if (/\b(sliding\s+into|slide\s+tackle|sliding\s+into\s+base|dirt\s+kicking)\b/i.test(haystack)) {
    return 'sport_slide';
  }
  if (
    /\b(striking\s+the\s+ball|soccer\s+athletic|dribbling\s+at\s+pace|header|planted\s+foot|volleying|rugby\s+athletic|fending\s+with|try\s+line|lineout)\b/i.test(
      haystack
    )
  ) {
    return /\b(dribbling|fending|try\s+line|tucked|lineout)\b/i.test(haystack)
      ? 'sport_sprint'
      : 'sport_kick';
  }
  if (
    /\b(javelin|discus|shot\s+put|hurling|high\s+jump|fosbury|pole\s+vault|field\s+event|track\s+and\s+field\s+athletic)\b/i.test(
      haystack
    )
  ) {
    return /\b(high\s+jump|fosbury|pole\s+vault)\b/i.test(haystack)
      ? 'sport_hurdle'
      : 'sport_throw';
  }
  if (/\b(delivering\s+a\s+pitch|windup|leg\s+kick\s+high|pitch\s+from\s+the)\b/i.test(haystack)) {
    return 'sport_pitch';
  }
  if (/\b(rolling\s+a\s+putt|putting\s+green|quiet\s+shoulders)\b/i.test(haystack)) {
    return 'sport_putt';
  }
  if (
    /\b(driver\s+swing|golf\s+athletic|unloading\s+into\s+a\s+swing|baseball\s+swing|bunker\s+shot|iron\s+approach|addressing\s+a\s+tee)\b/i.test(
      haystack
    )
  ) {
    return 'sport_swing';
  }
  if (
    /\b(wrist\s+shot|stickhandling|hockey\s+athletic|back\s+skate|butterfly\s+save|slap\s+shot|hard\s+stop)\b/i.test(
      haystack
    )
  ) {
    return 'sport_stick';
  }
  if (
    /\b(slalom|moguls|ski(?:ing)?\s+athletic|carving\s+through|kicker|GS\s+turn|aero\s+race\s+position|ski\s+athletic)\b/i.test(
      haystack
    )
  ) {
    return 'sport_ski';
  }
  if (
    /\b(out\s+of\s+the\s+saddle|aero\s+tuck|pedal(?:ing|s)?|road\s+bike|racing\s+bicycle|cycling\s+athletic|bike\s+leg|criterium|power\s+climb)\b/i.test(
      haystack
    )
  ) {
    return 'sport_cycle';
  }
  if (
    /\b(dyno(?:ing)?|heel\s+hook(?:ing)?|crimp|climbing\s+athletic|overhang|boulder|campus\s+board|mantling)\b/i.test(
      haystack
    )
  ) {
    return 'climb';
  }
  if (/\b(clearing\s+a\s+hurdle|hurdle\s+with\s+lead|long[- ]jump\s+takeoff)\b/i.test(haystack)) {
    return 'sport_hurdle';
  }
  if (
    /\b(starting\s+blocks|mid[- ]sprint|high\s+knee|pumping\s+arms|running\s+athletic|triathlon\s+athletic|exploding\s+out\s+of|leaning\s+through\s+a\s+curve)\b/i.test(
      haystack
    ) ||
    (/\bmid[- ]stride\b/i.test(haystack) &&
      /\b(sprint|running|athletic|track|kit|mid-play)\b/i.test(haystack))
  ) {
    return 'sport_sprint';
  }

  // Named sport in Day preset format ("— basketball athletic action") without a pose verb.
  if (/\bbasketball\s+athletic\b/i.test(haystack)) {
    return 'sport_jump_shot';
  }
  if (/\b(?:tennis|golf|baseball)\s+athletic\b/i.test(haystack)) {
    return /\bgolf\b/i.test(haystack) || /\bbaseball\b/i.test(haystack)
      ? 'sport_swing'
      : 'sport_forehand';
  }
  if (/\b(?:soccer|rugby)\s+athletic\b/i.test(haystack)) {
    return 'sport_kick';
  }
  if (/\b(?:hockey)\s+athletic\b/i.test(haystack)) {
    return 'sport_stick';
  }
  if (/\b(?:fencing)\s+athletic\b/i.test(haystack)) {
    return 'sport_lunge';
  }
  if (/\b(?:yoga)\s+athletic\b/i.test(haystack)) {
    return 'sport_yoga_warrior';
  }
  if (/\b(?:cycling|triathlon)\s+athletic\b/i.test(haystack)) {
    return 'sport_cycle';
  }
  if (/\b(?:running|track\s+and\s+field)\s+athletic\b/i.test(haystack)) {
    return 'sport_sprint';
  }
  if (/\b(?:gymnastics)\s+athletic\b/i.test(haystack)) {
    return 'sport_handstand';
  }
  if (/\b(?:climbing)\s+athletic\b/i.test(haystack)) {
    return 'climb';
  }
  if (/\b(?:martial\s+arts)\s+athletic\b/i.test(haystack)) {
    return 'sport_kick';
  }
  if (/\b(?:ski)\s+athletic\b/i.test(haystack)) {
    return 'sport_ski';
  }
  if (/\b(?:swimming)\s+athletic\b/i.test(haystack)) {
    return 'sport_swim';
  }
  if (/\b(?:volleyball)\s+athletic\b/i.test(haystack)) {
    return 'sport_spike';
  }
  if (/\b(?:boxing)\s+athletic\b/i.test(haystack)) {
    return 'sport_box';
  }
  if (/\b(?:surfing)\s+athletic\b/i.test(haystack)) {
    return 'sport_surf';
  }

  return null;
}

/**
 * Map non-intimate scene copy to a dedicated social/action wireframe layout.
 * Intimate layouts win first; these catch sport, hug/dance/fight/climb/phone/look-back.
 */
export function parseSocialLayout(text: string | null | undefined): SocialLayout | null {
  // Negated clauses are locks, not the pose: the KICKING directive's "never a yoga tree pose"
  // drew a yoga warrior, and "never a planted fashion stand" is not a stand.
  const haystack = stripNegatedClauses(text?.trim() || '').trim();
  if (!haystack) {
    return null;
  }
  const sport = parseSportLayout(haystack);
  if (sport) {
    return sport;
  }
  // Two-person everyday layouts — before hug, whose "arm around" / "arm-in-arm" would claim them.
  if (
    /\b(head\s+(?:resting\s+)?on\s+(?:a\s+|her\s+|his\s+|their\s+)?(?:friend'?s\s+|partner'?s\s+|companion'?s\s+)?shoulder|rests?\s+(?:her|his|their)\s+head\s+on|lean(?:s|ing)?\s+(?:her|his|their)\s+head\s+on)\b/i.test(
      haystack
    )
  ) {
    return 'head_shoulder';
  }
  if (
    /\b(selfies?\s+together|selfies?\s+with\s+(?:a|an|her|his|their|the)\s+(?:\w+\s+)?(?:friends?|roommate|partner|companion|sister|brother|mum|mom|dad|date|boyfriend|girlfriend|bestie|crew|mates?|pals?|group|cousin)|(?:group|couple|double)\s+selfie|selfie\s+double|crowd(?:s|ing)?\s+into\s+(?:the\s+)?(?:shot|frame)|lean(?:s|ing)?\s+into\s+(?:the\s+)?frame)\b/i.test(
      haystack
    )
  ) {
    return 'selfie_duo';
  }
  if (
    /\b(hand[- ]in[- ]hand|hold(?:s|ing)?\s+hands|fingers\s+(?:laced|interlaced|linked)|hands\s+(?:linked|joined)|(?:leads?|pulls?)\s+(?:her|him|them)\s+by\s+the\s+hand)\b/i.test(
      haystack
    )
  ) {
    return 'hold_hands';
  }
  if (
    /\b(piggy[- ]?back(?:s|ing)?|(?:rides?|riding|carried|carrying\s+her|carrying\s+him)\s+on\s+(?:a\s+|her\s+|his\s+|their\s+)?(?:friend'?s\s+|partner'?s\s+)?back)\b/i.test(
      haystack
    )
  ) {
    return 'piggyback';
  }
  if (/\b(high[- ]fives?|high[- ]fiving|fist[- ]bump(?:s|ing)?)\b/i.test(haystack)) {
    return 'high_five';
  }
  if (
    /\b(clink(?:s|ing)?\s+(?:glasses|drinks|mugs|bottles|cups)|toast(?:s|ing)\s+(?:with|to|each\s+other)|raise(?:s|d)?\s+(?:a\s+toast|their\s+glasses|glasses)|cheers(?:ing)?\s+(?:with|over|to))\b/i.test(
      haystack
    )
  ) {
    return 'toast';
  }
  if (
    // Hugging a thing is one person: "hugging a pillow while standing by the window" drew a pair.
    /\b(hug(?:s|ging|ged)?(?!\s+(?:(?:a|an|the|her|his|their|both)\s+)?(?:\w+\s+)?(?:pillows?|cushions?|blanket|duvet|knees?|legs|shins|mug|book|teddy|bag|coat|jacket|sweater|towel|herself|himself)\b)|embrace(?:s|d|ing)?|hold(?:s|ing)?\s+(?:them|her|him|each other)\s+close|wrapped\s+(?:in\s+)?(?:arms?|an embrace)|bear[- ]hug|arm[-\s]?in[-\s]?arm|arm\s+around\s+(?:a|her|his|their|the)|link(?:s|ing)?\s+arms)\b/i.test(
      haystack
    )
  ) {
    return 'hug';
  }
  if (
    // Twirling a thing is not a dance: "twirling pasta" and "twirling a glass of white wine" at a
    // dinner table were drawn (and cued) as dancing. "twirling her around" still is one.
    /\b(danc(?:e|es|ing)(?!\s*-?\s*(?:studios?|schools?|academy|classes|class|instructors?|teachers?)\b)|waltz(?:es|ing)?|twirl(?:s|ing)?(?!\s+(?:pasta|spaghetti|noodles|linguine|(?:a|an|the|some|her|his|their)\s+(?!around\b|partner\b|date\b|friend\b)\w))|spin(?:s|ning)?\s+(?:together|with)|slow\s+dance)\b/i.test(
      haystack
    ) ||
    (/\bballroom\b/i.test(haystack) &&
      !/\b(chaise|clit|sex|fuck|nude|naked|suspend|lower(?:s|ing)|alcove)\b/i.test(haystack))
  ) {
    return 'dance';
  }
  if (
    /\b(fight(?:s|ing)?|punch(?:es|ing)?|strike(?:s|ing)?|spar(?:s|ring)?|duel(?:s|ing)?|brawl(?:s|ing)?|scuffle|swing(?:s|ing)?\s+(?:a\s+)?(?:fist|punch)|combat|martial)\b/i.test(
      haystack
    )
  ) {
    return 'fight';
  }
  // Stairs read as a walking climb, not a hand-over-hand ladder climb.
  if (
    // A word or two may sit between ("climbing theater steps", "up the library steps"): those
    // went to the hand-over-hand climb below (user's still, 2026-10-17).
    /\b(climb(?:s|ing)?\s+(?:the\s+)?(?:[a-z]+\s+){0,2}(?:stairs|steps|staircase|stairway)|up\s+the\s+(?:[a-z]+\s+){0,2}(?:stairs|steps|staircase)|taking\s+the\s+(?:stairs|steps)|descend(?:s|ing)?\s+the\s+(?:[a-z]+\s+){0,2}(?:stairs|steps)|down\s+the\s+(?:[a-z]+\s+){0,2}(?:stairs|steps))\b/i.test(
      haystack
    )
  ) {
    return 'stairs';
  }
  if (
    /\b(climb(?:s|ing|ed)?|clamber(?:s|ing)?|scale(?:s|ing)?|scrambl(?:e|es|ing)\s+up|up\s+the\s+(?:ladder|rope|wall|cliff|drainpipe)|hand[- ]over[- ]hand)\b/i.test(
      haystack
    )
  ) {
    return 'climb';
  }
  // Body shapes that were drawn as a generic sit / lie — before the phone and gesture matchers,
  // so "lying on her stomach scrolling a phone" keeps the lying shape.
  if (
    /\b((?:lying|lies|lays|laying|stretched\s+out|sprawled|relaxing|reclining|sunbathing|lounging)\s+on\s+(?:her|his|their)\s+(?:stomach|belly|front|tummy)|(?:belly|tummy)[- ]down|(?:feet|heels|ankles)\s+(?:kicked\s+|kicking\s+|swinging\s+|crossed\s+)?up\s+behind)\b/i.test(
      haystack
    )
  ) {
    return 'lie_front';
  }
  if (
    /\b((?:lying|lies|curled|curls|stretched\s+out)\s+on\s+(?:her|his|their)\s+side|side[- ]lying|head\s+propped\s+(?:up\s+)?on\s+(?:a|her|his|one)\s+hand|propped\s+(?:up\s+)?on\s+one\s+elbow)\b/i.test(
      haystack
    )
  ) {
    return 'lie_side';
  }
  if (
    /\b((?:propped|leaning|lying|lies|leans|reclin(?:es|ing))\s+back\s+on\s+(?:her\s+|his\s+|their\s+|both\s+)?elbows|propped\s+on\s+(?:her\s+|his\s+|their\s+|both\s+)elbows)\b/i.test(
      haystack
    )
  ) {
    return 'lounge_elbows';
  }
  if (
    /\b(cross[- ]legged|legs\s+crossed\s+(?:on|under)|lotus\s+(?:pose|position)|legs\s+tucked\s+under|sit(?:s|ting)?\s+on\s+the\s+(?:floor|rug|carpet|mat))\b/i.test(
      haystack
    )
  ) {
    return 'sit_floor';
  }
  if (
    /\b((?:perched|perches|sits|sitting)\s+on\s+(?:the\s+|a\s+)?(?:edge\s+of\s+(?:the\s+|a\s+)?(?:counter|table|desk|dock|pier|pool|fountain|stage|wall|ledge)|(?:kitchen\s+)?counter(?:top)?|table(?:top)?|desk|low\s+wall|stone\s+wall|ledge|railing|tailgate|car\s+hood|hood\s+of\s+(?:the|a)\s+car|dock|pier)|(?:legs|feet)\s+dangling|swinging\s+(?:her|his|their)\s+legs)\b/i.test(
      haystack
    )
  ) {
    return 'perch_edge';
  }
  if (
    /\b(hands?\s+(?:clasped\s+|laced\s+)?behind\s+(?:her\s+|his\s+|their\s+|the\s+)?head|arms?\s+(?:folded\s+|crossed\s+)?behind\s+(?:her\s+|his\s+|their\s+|the\s+)?head)\b/i.test(
      haystack
    )
  ) {
    return 'hands_behind_head';
  }
  if (
    /\b(arms?\s+(?:thrown\s+|flung\s+)?(?:up|raised|high|wide)\s+in\s+(?:victory|triumph|celebration|the\s+air)|throws?\s+(?:both\s+|her\s+|his\s+|their\s+)?arms?\s+(?:up|in\s+the\s+air|wide)|fist[- ]pump(?:s|ing)?|hands\s+(?:up\s+)?in\s+the\s+air|victory\s+pose|celebrat(?:es|ing)\s+with\s+(?:both\s+)?arms)\b/i.test(
      haystack
    )
  ) {
    return 'arms_up';
  }
  // A mirror selfie holds the phone at the chest — that's the phone layout below.
  if (
    !/\bmirror\s+selfie\b/i.test(haystack) &&
    /\b(selfie|arm\s+(?:out|outstretched|extended)\s+(?:with|holding)\s+(?:the|a|her|his)\s+phone|phone\s+held\s+(?:up\s+)?at\s+arm'?s\s+length)\b/i.test(
      haystack
    )
  ) {
    return 'selfie';
  }
  if (
    /\b((?:takes?|taking|snaps?|snapping|shoots?|shooting)\s+(?:a\s+)?(?:photo|picture|pic)s?|photograph(?:s|ing)?|lines?\s+up\s+(?:a|the)\s+shot|camera\s+(?:raised\s+|up\s+)?to\s+(?:her|his|their|one)\s+eye|camera\s+(?:raised|poised|aimed|up)|(?:raises?|lifts?|aims?)\s+(?:her|his|the)\s+camera|film\s+camera|(?:through|into)\s+(?:the|her|his)\s+(?:viewfinder|lens)|polaroid)\b/i.test(
      haystack
    )
  ) {
    return 'photograph';
  }
  if (
    /\b(laptop|keyboard|(?:typing|types)\s+(?:on|at)\s+(?:a|her|his|the)\s+(?:laptop|computer|keyboard)|working\s+on\s+(?:a|her|his|the)\s+(?:laptop|computer))\b/i.test(
      haystack
    ) &&
    // The laptop drawing is seated: "lying on the couch with her laptop on her stomach" keeps
    // her lying (a plain lying figure).
    !/\b(lie|lies|lying|reclin(?:e|es|ed|ing))\b/i.test(haystack)
  ) {
    return 'laptop';
  }
  if (
    /\b(cook(?:s|ing)\b|stir(?:s|ring)?\s+(?:a|the)\s+(?:pot|pan|sauce|risotto|soup)|chop(?:s|ping)?\s+(?:veg|vegetables|onions?|herbs|garlic|tomatoes)|at\s+the\s+stove|flip(?:s|ping)?\s+(?:a\s+)?(?:pancakes?|omelet(?:te)?|eggs?)|whisk(?:s|ing)|knead(?:s|ing)|saut[eé](?:s|ing)?|tast(?:es|ing)\s+from\s+(?:a|the)\s+(?:spoon|pot|pan))/i.test(
      haystack
    )
  ) {
    return 'cook';
  }
  if (
    /\b(eat(?:s|ing)\s+(?:a|an|the|her|his|some|from|with|lunch|breakfast|dinner|noodles|ramen|pasta|pizza|ice\s+cream|cereal|toast)|(?:takes?|taking)\s+(?:a\s+)?bites?|bites?\s+into|mid[- ]bite|forkful|spoonful|chopsticks\s+(?:raised|lifted|to)|slurp(?:s|ing)|lick(?:s|ing)\s+(?:an?\s+)?(?:ice\s+cream|cone))\b/i.test(
      haystack
    )
  ) {
    return 'eat';
  }
  if (
    /\b((?:on\s+(?:the|their|her|his)\s+)?phone|text(?:s|ing)?|selfie|scroll(?:s|ing)?\s+(?:on\s+)?(?:a\s+)?phone|looking\s+at\s+(?:a\s+)?(?:phone|screen)|checks?\s+(?:a\s+)?phone|mobile\s+in\s+hand)\b/i.test(
      haystack
    )
  ) {
    return 'phone';
  }
  // Everyday stances — specific body shapes that would otherwise fall through to a plain stand.
  if (
    /\b(foot\s+(?:up\s+)?(?:propped\s+)?on\s+(?:the\s+|a\s+)?(?:step|stair|ledge|bench|curb|kerb|rail|box|chair(?:\s+rung)?|rung)|propp(?:ed|ing)\s+(?:one\s+)?foot|boot\s+up\s+on)\b/i.test(
      haystack
    )
  ) {
    return 'foot_up';
  }
  if (
    /\b(bend(?:s|ing)?\s+(?:down|over|to\s+pick)|pick(?:s|ing)?\s+up\s+|scoop(?:s|ing)?\s+up|reach(?:es|ing)?\s+down\s+for|stoop(?:s|ed)?\s+(?:down|over|to)|stooping)\b/i.test(
      haystack
    )
  ) {
    return 'bend_pick';
  }
  if (
    /\b(lean(?:s|ing)?\s+(?:back\s+)?(?:against|on)\s+(?:the\s+|a\s+)?(?:\w+\s+)?(?:wall|door|doorway|door\s*frame|jamb|column|post|pillar|counter)|shoulder\s+(?:against|on)\s+the\s+(?:wall|frame|jamb))\b/i.test(
      haystack
    )
  ) {
    return 'lean_wall';
  }
  if (
    /\b(tuck(?:s|ing)?\s+(?:her\s+)?hair|hand\s+through\s+(?:her\s+)?hair|push(?:es|ing)?\s+hair\s+(?:back|behind)|adjust(?:s|ing)?\s+(?:a\s+|her\s+|the\s+)?(?:\w+\s+)?(?:collar|scarf|strap|sleeve|cuff|earring)|fixes?\s+(?:her\s+)?(?:hair|collar|scarf))\b/i.test(
      haystack
    )
  ) {
    return 'hair_touch';
  }
  if (
    /\b(shrug(?:s|ging)?|palms?\s+up|hands?\s+out\s+(?:in\s+)?(?:a\s+)?shrug)\b/i.test(haystack)
  ) {
    return 'shrug';
  }
  if (
    /\b(hands?\s+on\s+(?:her\s+)?hips?|akimbo|one\s+hand\s+on\s+(?:a\s+|her\s+)?hip)\b/i.test(
      haystack
    )
  ) {
    return 'hands_hips';
  }
  if (
    /\b(look(?:s|ing)?\s+(?:back|over\s+(?:an?\s+|the\s+)?shoulder)|over\s+(?:an?\s+|the\s+)?shoulder|glance(?:s|ing)?\s+back|turns?\s+(?:to\s+)?look\s+back|half[- ]turned|twist(?:ing|s)?\s+to\s+zip|zip(?:ping|s|ped)?\s+(?:up\s+)?(?:a\s+)?dress|unzip(?:ping|s|ped)?|back\s+arch(?:ed)?)\b/i.test(
      haystack
    )
  ) {
    return 'look_back';
  }
  if (
    /\b(stretch(?:es|ing)?|arms?\s+overhead|overhead\s+stretch|mid[- ]yawn|yawn(?:s|ing)?)\b/i.test(
      haystack
    ) &&
    // "lying on the rug mid-stretch" is a lying pose — the stretch layout is a standing reach.
    !/\b(lie|lies|lying|laying|sprawl(?:ed|ing)?|reclin(?:e|es|ed|ing)|flat\s+on)\b/i.test(haystack)
  ) {
    return 'stretch';
  }
  if (
    /\b(wave(?:s|ing)?|waving|raises?\s+(?:a\s+)?hand|hello\s+wave|hand\s+raised\s+(?:in\s+)?(?:a\s+)?greeting)\b/i.test(
      haystack
    )
  ) {
    return 'wave';
  }
  if (/\b(arms?\s+crossed|cross(?:ed)?\s+arms?|folded\s+arms)\b/i.test(haystack)) {
    return 'cross_arms';
  }
  if (/\b(hands?\s+in\s+(?:the\s+)?pockets?|both\s+hands\s+in\s+pockets)\b/i.test(haystack)) {
    return 'pockets';
  }
  if (
    /\b(sip(?:s|ping)?|drink(?:s|ing)?\s+(?:coffee|tea|from)|coffee\s+in\s+(?:one\s+)?hand|mug\s+in\s+hand|holding\s+(?:a\s+)?(?:cup|mug|glass)|glass\s+at\s+(?:a\s+)?bar|pour(?:s|ing)?\s+coffee)\b/i.test(
      haystack
    )
  ) {
    return 'drink';
  }
  if (
    /\b(carry(?:ing|ies)?\s+(?:a\s+)?(?:bag|tote|backpack|grocer)|bag\s+over\s+(?:one\s+)?shoulder|tote\s+on\s+(?:one\s+)?arm|backpack\s+strap|holding\s+a\s+(?:shopping\s+)?bag)\b/i.test(
      haystack
    )
  ) {
    return 'carry';
  }
  if (
    /\b(read(?:s|ing)?\s+(?:a\s+)?(?:book|page|paper|menu)|book\s+in\s+hand|browsing\s+a\s+(?:book|shelf)|newspaper\s+open|looking\s+down\s+at\s+(?:a\s+)?(?:book|page|paper|menu))\b/i.test(
      haystack
    )
  ) {
    return 'read';
  }
  if (
    /\b(hands?\s+on\s+(?:the\s+)?rail|leaning\s+on\s+(?:a\s+)?(?:rail|railing|balustrade)|balcony\s+rail|rail(?:ing)?\s+watch|standing\s+at\s+a\s+rail)\b/i.test(
      haystack
    )
  ) {
    return 'rail';
  }
  if (
    /\b(point(?:s|ing)?\s+(?:at|toward|towards|out|ahead)|points?\s+out|gestur(?:e|es|ing)\s+(?:toward|towards|ahead))\b/i.test(
      haystack
    )
  ) {
    return 'point';
  }
  return null;
}

/**
 * Posture stated in the scene text, which must win the mannequin's base over a hand-gesture
 * layout: "lying across the bed scrolling a phone" is a lying figure holding a phone, not a
 * standing one. The gesture still sets the arms.
 */
function posturalBaseFromScene(haystack: string): PoseGuideBase | null {
  // Sprawled in an armchair is a sit, not a lie (as a lie it moved her onto a bed).
  if (/\bsprawl(?:ed|ing|s)?\b[^,]*\b(?:armchair|chair)\b/i.test(haystack)) {
    return 'sit';
  }
  if (
    /\b(lie|lies|lying|laid\s+(?:back|out|down|flat)|supine|sprawl(?:ed|ing)?|reclin(?:e|es|ed|ing)|flat\s+on\s+(?:the|her|his)\s+(?:bed|floor|back)|on\s+(?:her|his|their)\s+back\s+(?:on|in|across|atop))\b/i.test(
      haystack
    )
  ) {
    return 'lie';
  }
  if (/\b(kneel(?:s|ing)?|knelt|on\s+(?:one\s+)?knee)\b/i.test(haystack)) {
    return 'kneel';
  }
  if (
    // "the front stoop" is a step, not a stance — only the verb crouches.
    /\b(crouch(?:es|ing)?|squat(?:s|ting)?|hunker(?:ed|ing)?|stooping|stoop(?:s|ed)?\s+(?:down|over|to))\b/i.test(
      haystack
    )
  ) {
    return 'crouch';
  }
  if (
    /\b(sit(?:s|ting)?|seated|curled|cross-legged|perch(?:ed|ing)?|booth|on\s+(?:a|the)\s+(?:bench|stool|curb|step|stairs)|in\s+(?:a|the)\s+(?:booth|armchair))\b/i.test(
      haystack
    )
  ) {
    return 'sit';
  }
  // Gait counts too: "mid-stride on the sidewalk, coffee in one hand" is a walking figure
  // holding a cup, not someone standing still. Checked last so a seat or a recline wins.
  if (/\b(mid[- ]stride|walk(?:s|ing)?|strid(?:e|es|ing)|heading\s+out|pacing)\b/i.test(haystack)) {
    return 'walk';
  }
  return null;
}

function socialBaseForLayout(layout: SocialLayout): PoseGuideBase {
  switch (layout) {
    case 'climb':
    case 'stretch':
    case 'sport_jump_shot':
    case 'sport_dunk':
    case 'sport_serve':
    case 'sport_throw':
    case 'sport_overhead':
    case 'sport_spike':
      return 'reach';
    case 'sport_sprint':
    case 'sport_kick':
    case 'sport_lunge':
    case 'sport_hurdle':
    case 'sport_box':
      return 'run';
    case 'sport_cycle':
    case 'sport_yoga_dog':
    case 'sport_putt':
    case 'sport_slide':
    case 'sport_surf':
    case 'sport_swim':
      return 'crouch';
    case 'sport_handstand':
      return 'jump';
    case 'fight':
    case 'dance':
    case 'carry':
    case 'sport_forehand':
    case 'sport_swing':
    case 'sport_stick':
    case 'sport_pitch':
    case 'sport_block':
    case 'sport_yoga_warrior':
    case 'sport_ski':
      return 'walk';
    case 'rail':
    case 'lean_wall':
    case 'foot_up':
      return 'lean';
    case 'bend_pick':
      return 'crouch';
    case 'stairs':
      return 'walk';
    case 'sit_floor':
    case 'perch_edge':
    case 'laptop':
    case 'head_shoulder':
      return 'sit';
    case 'lounge_elbows':
    case 'lie_front':
    case 'lie_side':
    case 'sport_pushup':
    case 'sport_plank':
      return 'lie';
    case 'sport_squat':
    case 'sport_deadlift':
      return 'crouch';
    case 'sport_pullup':
      return 'reach';
    case 'hold_hands':
      return 'walk';
    case 'hug':
    case 'phone':
    case 'look_back':
    case 'wave':
    case 'cross_arms':
    case 'pockets':
    case 'drink':
    case 'point':
    case 'read':
    case 'hands_hips':
    case 'hair_touch':
    case 'shrug':
    default:
      return 'stand';
  }
}

function point(x: number, y: number): Point {
  return { x: clamp(x, 0.04, 0.96), y: clamp(y, 0.06, 0.94) };
}

function offset(base: Point, dx: number, dy: number): Point {
  return point(base.x + dx, base.y + dy);
}

function armChain(
  shoulder: Point,
  side: -1 | 1,
  style: PoseGuideArm,
  jitter: number
): { elbow: Point; wrist: Point } {
  const jx = jitter * 0.02 * side;
  const jy = jitter * 0.015;
  switch (style) {
    case 'up':
      return {
        elbow: offset(shoulder, side * 0.04 + jx, -0.08 + jy),
        wrist: offset(shoulder, side * 0.06 + jx, -0.18 + jy),
      };
    case 'out':
      return {
        elbow: offset(shoulder, side * 0.12 + jx, 0.08 + jy),
        wrist: offset(shoulder, side * 0.2 + jx, 0.04 + jy),
      };
    case 'forward':
      return {
        elbow: offset(shoulder, side * 0.02 + jx, 0.12 + jy),
        wrist: offset(shoulder, side * -0.02 + jx, 0.22 + jy),
      };
    case 'hold':
      return {
        elbow: offset(shoulder, side * 0.06 + jx, 0.1 + jy),
        wrist: offset(shoulder, side * 0.02 + jx, 0.18 + jy),
      };
    case 'crossed':
      return {
        elbow: offset(shoulder, side * 0.02 + jx, 0.1 + jy),
        wrist: offset(shoulder, side * -0.1 + jx, 0.14 + jy),
      };
    case 'down':
    default:
      return {
        elbow: offset(shoulder, side * 0.05 + jx, 0.12 + jy),
        wrist: offset(shoulder, side * 0.04 + jx, 0.24 + jy),
      };
  }
}

/**
 * True when the text itself gives a pose: a layout, an act, or a posture word. An unmatched text
 * takes its base from the fallback index, so it reads differently at two indexes.
 */
export function sceneTextStatesPose(
  text: string | null | undefined,
  options?: { clothedUprightOnly?: boolean; allowIntimate?: boolean }
): boolean {
  if (!text?.trim()) {
    return false;
  }
  const first = parsePoseGuideIntent(text, 0, options);
  return Boolean(
    first.intimate || first.social || first.base === parsePoseGuideIntent(text, 1, options).base
  );
}

export const CLOTHED_SPOON_RE =
  /\b(?:spooning|spooned|spoons?\s+(?:her|him|them|each\s+other|with)|(?:little|big)\s+spoon)\b/i;

/**
 * Parse scene/beat text into a pose intent, then synthesize joint positions.
 * Same text (+ fallback index) always yields the same skeleton.
 */
export function parsePoseGuideIntent(
  text: string | null | undefined,
  fallbackIndex = 0,
  options?: { forcePeople?: number; clothedUprightOnly?: boolean; allowIntimate?: boolean }
): PoseGuideIntent {
  const written = text?.trim() || '';
  // The seed stays on the text as written (the same beat keeps its drawing); the pose is read
  // without the negated clauses — "never standing beside the towel" is not a stand.
  const seed = hashString(`${written}::${fallbackIndex}`) || 1;
  const haystack = stripNegatedClauses(written).trim();
  const jitterA = seededUnit(seed, 1);
  const jitterB = seededUnit(seed, 2);

  let base: PoseGuideBase = (['stand', 'walk', 'sit', 'lean'] as const)[
    Math.abs(fallbackIndex) % 4
  ]!;
  let matched = false;
  let armLeft: PoseGuideArm = 'down';
  let armRight: PoseGuideArm = 'down';
  let lean = (jitterA - 0.5) * 0.2;
  let stride = 0.25 + jitterB * 0.2;
  // Sex layouts belong to the adult moods only. Without this gate an everyday beat like
  // "leaning against a brick wall waiting for a friend" draws a two-figure wall-press.
  const intimateAllowed = !options?.clothedUprightOnly && options?.allowIntimate !== false;
  // A clothed spoon is still a spoon: without it an Everyday "spooning with her boyfriend in
  // bed" drew a standing lean pair, and the beat's "him behind her" added a third person (Klein,
  // 8/8 renders). Clothing is gated on the mood, not on this drawing.
  // …but only when a second person is in the picture: a spoon is always drawn as a pair, and a
  // still planned for one (an adult beat played as Everyday, no partner) was told "one woman
  // alone" next to a two-figure map. Alone, she lies down instead.
  const soloForced = options?.forcePeople === 1;
  const soloSpoon =
    soloForced &&
    !intimateAllowed &&
    !options?.clothedUprightOnly &&
    CLOTHED_SPOON_RE.test(haystack);
  let intimate = intimateAllowed
    ? parseIntimateLayout(haystack)
    : !options?.clothedUprightOnly && soloForced !== true && CLOTHED_SPOON_RE.test(haystack)
      ? 'spoon'
      : null;
  let social = intimate ? null : parseSocialLayout(haystack);

  // Vacation pose-class leads (MID-STRIDE, SEATED, RELAXING, …) must win over prop/glance
  // socials — otherwise "half-turned" → look_back→stand and "sipping coffee" → drink→stand.
  // ALL-CAPS only: Sport beats like "mid-stride sprint drive — … athletic action" must keep
  // sport_* layouts and must not be stolen by a case-insensitive MID-STRIDE lead.
  const vacationPoseLead = haystack
    .trim()
    .match(
      /^(SEATED|MID-STRIDE|RECLINING|RELAXING|DANCING|CLIMBING|WAVING|PERCHED|STRETCHING|KICKING|PADDLING|PEDALING|TOSSING|JUMPING|REACHING|SWIMMING)\b/
    );
  if (vacationPoseLead && social) {
    const cls = vacationPoseLead[1]!.toUpperCase();
    const keepSocial =
      (cls === 'WAVING' && social === 'wave') ||
      (cls === 'DANCING' && social === 'dance') ||
      (cls === 'CLIMBING' && social === 'climb') ||
      (cls === 'STRETCHING' && social === 'stretch');
    if (
      !keepSocial &&
      (social === 'look_back' ||
        social === 'carry' ||
        social === 'drink' ||
        social === 'phone' ||
        social === 'read' ||
        social === 'wave' ||
        social === 'point' ||
        social === 'pockets' ||
        social === 'cross_arms' ||
        social === 'rail' ||
        social === 'hug')
    ) {
      social = null;
    }
  }

  // Pose-class lead owns base/arms — beat props like "jog" / "after a run" must not steal walk.
  if (vacationPoseLead) {
    const cls = vacationPoseLead[1]!.toUpperCase();
    if (cls === 'CLIMBING') {
      social = 'climb';
    } else if (cls === 'STRETCHING') {
      social = 'stretch';
    } else if (cls === 'DANCING') {
      social = 'dance';
    } else if (cls === 'WAVING') {
      social = 'wave';
    } else if (cls === 'REACHING') {
      social = null;
      base = 'reach';
      armLeft = 'out';
      armRight = 'up';
      lean = jitterA > 0.5 ? 0.28 : -0.28;
      stride = 0.4;
      matched = true;
    } else if (cls === 'JUMPING') {
      social = null;
      base = 'jump';
      armLeft = 'up';
      armRight = 'up';
      stride = 0.5;
      matched = true;
    } else if (cls === 'KICKING') {
      // Dedicated sport_kick wireframe — nuclear walk-kick still collapses to yoga-tree in Qwen.
      social = 'sport_kick';
      base = 'run';
      armLeft = 'out';
      armRight = 'out';
      stride = 0.95;
      lean = 0.28;
      matched = true;
    } else if (cls === 'TOSSING') {
      // Dedicated sport_throw — cocked arm + weight shift beat arms-at-sides freeze.
      social = 'sport_throw';
      base = 'reach';
      armLeft = 'forward';
      armRight = 'up';
      lean = 0.3;
      stride = 0.55;
      matched = true;
    } else if (cls === 'MID-STRIDE') {
      social = null;
      base = 'walk';
      armLeft = 'forward';
      armRight = 'out';
      stride = 0.75;
      lean = (jitterA - 0.5) * 0.25;
      matched = true;
    }
  }

  if (soloSpoon && !social) {
    base = 'lie';
    matched = true;
  }

  const forcedPeople =
    options?.forcePeople != null && Number.isFinite(options.forcePeople)
      ? Math.min(3, Math.max(1, Math.round(options.forcePeople)))
      : null;
  // Duo chip / forced pair: never a solo masturbation wireframe; default a readable pair stance.
  // Only when sex layouts are allowed — a friendly "Duo · companions" everyday beat such as
  // "diner booth across from a friend" must not be handed a missionary wireframe.
  if (
    forcedPeople != null &&
    forcedPeople >= 2 &&
    !options?.clothedUprightOnly &&
    intimateAllowed
  ) {
    if (intimate && INTIMATE_SOLO_LAYOUTS.has(intimate)) {
      intimate = 'missionary';
    }
    if (!intimate && !social) {
      intimate = 'missionary';
    }
    social = intimate ? null : social;
  }

  // Vacation / Suggestive: no intimate duo wireframes; kneel/lie flatten to sit.
  // Standing look-back / dance / wave stay — those are upright solo travel energy —
  // unless a vacation pose-class lead already cleared social above.
  if (options?.clothedUprightOnly) {
    intimate = null;
    if (social === 'hug' || social === 'fight') {
      social = null;
      base = 'lean';
      matched = true;
      armLeft = 'down';
      armRight = 'hold';
      lean = jitterA > 0.5 ? 0.28 : -0.28;
      stride = 0.22;
    } else if (social === 'look_back' || social === 'dance' || social === 'wave') {
      matched = true;
      base = socialBaseForLayout(social);
      if (social === 'look_back') {
        stride = 0.28;
        armLeft = 'up';
        armRight = 'hold';
        lean = jitterA > 0.5 ? 0.35 : -0.35;
        if (/\b(zip|unzip|twist(?:ing)?)\b/i.test(haystack)) {
          armLeft = 'up';
          armRight = 'up';
          lean = 0.35;
        }
      } else if (social === 'dance') {
        stride = 0.4;
        armLeft = 'out';
        armRight = 'hold';
        lean = jitterA > 0.5 ? 0.15 : -0.15;
      } else {
        stride = 0.22;
        armLeft = 'down';
        armRight = 'up';
        lean = (jitterA - 0.5) * 0.15;
      }
    }
  }

  // Intimate beats win over generic sit/lie/stand so sex scenes get dedicated layouts.
  if (intimate) {
    base = intimateBaseForLayout(intimate);
    matched = true;
    stride = intimate === 'standing' || intimate === 'bent' ? 0.35 : 0.45;
    armLeft = intimate === 'standing' || intimate === 'bent' ? 'hold' : 'forward';
    armRight = 'hold';
    lean = (jitterA - 0.5) * 0.15;
  } else if (social) {
    base = socialBaseForLayout(social);
    matched = true;
    if (social === 'hug') {
      stride = 0.2;
      armLeft = 'hold';
      armRight = 'hold';
      lean = (jitterA - 0.5) * 0.1;
    } else if (social === 'dance') {
      stride = 0.45;
      armLeft = 'out';
      armRight = 'hold';
      lean = jitterA > 0.5 ? 0.2 : -0.2;
    } else if (social === 'fight') {
      stride = 0.55;
      armLeft = 'forward';
      armRight = 'out';
      lean = (jitterA - 0.5) * 0.35;
    } else if (social === 'climb') {
      stride = 0.4;
      armLeft = 'up';
      armRight = 'up';
      lean = 0.1;
    } else if (social === 'phone') {
      stride = 0.22;
      armLeft = 'down';
      armRight = 'forward';
      lean = -0.08;
    } else if (social === 'look_back') {
      stride = 0.28;
      armLeft = 'up';
      armRight = 'hold';
      lean = jitterA > 0.5 ? 0.35 : -0.35;
      if (/\b(zip|unzip|twist(?:ing)?)\b/i.test(haystack)) {
        armLeft = 'up';
        armRight = 'up';
        lean = 0.35;
      }
    } else if (social === 'stretch') {
      stride = 0.35;
      armLeft = 'up';
      armRight = 'up';
      lean = (jitterA - 0.5) * 0.12;
    } else if (social === 'hands_hips') {
      stride = 0.3;
      armLeft = 'hold';
      armRight = 'hold';
      lean = (jitterA - 0.5) * 0.25;
    } else if (social === 'bend_pick') {
      stride = 0.32;
      armLeft = 'forward';
      armRight = 'down';
      lean = 0.3;
    } else if (social === 'foot_up') {
      stride = 0.5;
      armLeft = 'forward';
      armRight = 'hold';
      lean = 0.22;
    } else if (social === 'lean_wall') {
      stride = 0.22;
      armLeft = 'hold';
      armRight = 'down';
      lean = jitterA > 0.5 ? 0.3 : -0.3;
    } else if (social === 'hair_touch') {
      stride = 0.24;
      armLeft = 'up';
      armRight = 'down';
      lean = (jitterA - 0.5) * 0.2;
    } else if (social === 'shrug') {
      stride = 0.3;
      armLeft = 'out';
      armRight = 'out';
      lean = (jitterA - 0.5) * 0.12;
    } else if (social === 'stairs') {
      stride = 0.6;
      armLeft = 'forward';
      armRight = 'down';
      lean = 0.18;
    }
    // A stated posture outranks a stand-based gesture layout: keep the arms, fix the body.
    if (base === 'stand') {
      const posture = posturalBaseFromScene(haystack);
      if (posture) {
        base = posture;
        if (posture === 'sit' || posture === 'lie') {
          stride = Math.min(stride, 0.4);
        }
      }
    }
  } else if (matched) {
    // Vacation pose-class lead already forced base/arms — skip keyword overrides
    // (e.g. REACHING … "jog" must not become walk).
  } else if (/\bsprawl(?:ed|ing|s)?\b[^,]*\b(?:armchair|chair)\b/i.test(haystack)) {
    // Sprawled in an armchair is a sit — as a lie Day put her on a bed.
    base = 'sit';
    stride = 0.4;
    matched = true;
  } else if (
    /\b(lie|lies|lying|prone)\b/i.test(haystack) ||
    // Places and props that suggest lying ("on the bed", "pieces laid around her") only when the
    // beat states no other posture: "sitting on the bed edge" and "kneeling on the floor" were
    // drawn lying (2026-10-17 beat audit).
    (/\b(laid|sprawl(?:ed|ing|s)?|on\s+the\s+(?:floor|ground|bed)|(?:flat\s+)?on\s+(?:her|his|their)\s+back\s+(?:on|in|across|atop))\b/i.test(
      haystack
    ) &&
      !/\b(sit(?:s|ting)?|sat|seated|perch(?:ed|es|ing)?|kneel(?:s|ing)?|knelt|crouch(?:es|ed|ing)?|squat(?:s|ting)?)\b/i.test(
        haystack
      ))
  ) {
    base = 'lie';
    stride = 0.55;
    matched = true;
  } else if (
    // RECLINING lead is always a lounge lie — "upright on elbows" still means on the surface.
    /^RECLINING\b/i.test(haystack.trim()) ||
    (!/\b(upright\s+against|headboard|wine-?bar\s+counter|chin\s+on\s+hand)\b/i.test(haystack) &&
      ((/^(RELAXING)\b/i.test(haystack.trim()) &&
        /\b(towel|lounge|daybed|hammock|float|chaise|cabana|knees?\s+drawn|sunbath|sofa|couch)\b/i.test(
          haystack
        )) ||
        /\b(relax(?:es|ed|ing)?|reclin(?:e|es|ed|ing)?)\b[\s\S]{0,80}\b(towel|lounge|daybed|hammock|float|chaise|cabana|sofa|couch)\b/i.test(
          haystack
        ) ||
        /\b(on\s+a\s+(?:beach\s+)?towel|sunbathing)\b/i.test(haystack) ||
        // "Knees drawn up" lies only when nothing seats her: "sitting on the curb … knees drawn
        // up" went out as a lying figure and Edit 2511 followed the drawing.
        (/\bknees?\s+drawn\s+up\b/i.test(haystack) &&
          !/\b(sit(?:s|ting)?|sat|seated|perch(?:ed|es|ing)?|window\s*seat|windowsill)\b/i.test(
            haystack
          ))))
  ) {
    // Beach-towel / lounge relax must be horizontal — sit silhouettes still read as stand to Edit.
    base = 'lie';
    stride = 0.6;
    armLeft = 'hold';
    armRight = 'hold';
    matched = true;
  } else if (/\b(jump(?:ing|s)?|leap(?:ing|s)?|vault(?:ing)?)\b/i.test(haystack)) {
    base = 'jump';
    stride = 0.45;
    armLeft = 'out';
    armRight = 'out';
    matched = true;
  } else if (/\b(kneel(?:s|ing)?|knelt|on\s+(?:one\s+)?knee|propose|proposal)\b/i.test(haystack)) {
    base = 'kneel';
    stride = 0.35;
    matched = true;
  } else if (/\b(crouch(?:ing|es)?|squat(?:ting)?|duck(?:ing)?|hunker)\b/i.test(haystack)) {
    base = 'crouch';
    stride = 0.4;
    matched = true;
  } else if (
    // At a table is seated (2026-11-11: a script shot "stirs her coffee… stares across the table"
    // was drawn as a standing lean, and 9 of the kitchen's 10 shots missed the pose).
    /\b(sit(?:ting|s)?|seated|(?:across|at)\s+(?:the|a|her|his|their)\s+(?:[\w'-]+\s+)?table|table\s+for\s+(?:one|two|three|four)|couch|sofa|chair|bench|perch(?:ed|ing)?|lounge(?:s|ing)?|cross-legged|reclin(?:e|es|ed|ing)?|relax(?:es|ed|ing)?|on\s+a\s+(?:towel|lounge|stool|hammock|float|chaise|ledge|piling|saddle|gate|daybed)|in\s+a\s+(?:convertible|hammock|cabana|tub)|driv(?:e|es|ing)|drove|behind\s+the\s+wheel)\b/i.test(
      haystack
    )
  ) {
    base = 'sit';
    stride = 0.35;
    armLeft = 'hold';
    armRight = 'hold';
    matched = true;
  } else if (/\b(paddl(?:e|es|ing)|kayak)\b/i.test(haystack)) {
    // Before the swim branch: "PADDLING a kayak mid-stroke" was drawn as a lying swimmer.
    base = 'sit';
    stride = 0.4;
    armLeft = 'forward';
    armRight = 'forward';
    matched = true;
  } else if (
    /\b(swim(?:s|ming)?|freestyle|backstroke|breaststroke|mid[- ]stroke|treading\s+water|swimming\s+a\s+lap)\b/i.test(
      haystack
    )
  ) {
    // Horizontal in the water — the vacation SWIMMING directive says "never dry standing on deck",
    // but without a layout the stance used to come from the slot index.
    base = 'lie';
    stride = 0.6;
    armLeft = 'up';
    armRight = 'forward';
    matched = true;
  } else if (/\b(kick(?:s|ing)?|kicking\s+through)\b/i.test(haystack)) {
    base = 'walk';
    stride = 0.7;
    armLeft = 'out';
    armRight = 'out';
    matched = true;
  } else if (
    /\b(pedal(?:s|ing)?|bik(?:e|es|ing)|bicycl(?:e|es|ing)|cycling)\b/i.test(haystack) &&
    // Walking / pushing / wheeling a bike is on foot ("walking a friend's bike alongside them"
    // was drawn seated on it).
    !/\b(walk(?:s|ing)?|push(?:es|ing)?|wheel(?:s|ing)?)\s+(?:a|an|the|her|his|their|[\w'’-]+['’]s)\s+(?:[\w'’-]+\s+)?(?:bike|bicycle)\b/i.test(
      haystack
    )
  ) {
    base = 'sit';
    stride = 0.55;
    armLeft = 'forward';
    armRight = 'forward';
    matched = true;
  } else if (/\b(toss(?:es|ing)?|throw(?:s|ing)?|frisbee|beach\s+ball)\b/i.test(haystack)) {
    base = 'reach';
    stride = 0.45;
    armRight = 'up';
    armLeft = 'out';
    matched = true;
  } else if (
    /\b(run(?:ning|s)?|jog(?:ging|s)?|sprint(?:ing|s)?|dash(?:ing|es)?|flee(?:ing|s)?|chase(?:s|ing)?)\b/i.test(
      haystack
    )
  ) {
    base = 'run';
    stride = 0.85;
    armLeft = 'forward';
    armRight = 'forward';
    matched = true;
  } else if (
    /\b(walk(?:ing|s|ed)?|mid-?stride|stride(?:s|ing)?|jog(?:ging|s)?|stroll(?:ing|s)?|pace(?:s|ing)?|tiptoe(?:ing)?|hurry(?:ing)?|rush(?:ing|es)?)\b/i.test(
      haystack
    )
  ) {
    base = 'walk';
    // Wide stride + opposite arm swing so Image 3 cannot read as a planted stand.
    stride = 0.72 + jitterA * 0.2;
    armLeft = 'forward';
    armRight = 'out';
    lean = (jitterA - 0.5) * 0.25;
    matched = true;
  } else if (
    !/\b(masturbat\w*|fingering|finger(?:s|ed)?\s+(?:herself|himself|themselves|in|inside|on)|between\s+her\s+thighs|vulva|clit)\b/i.test(
      haystack
    ) &&
    /\b(reach(?:ing|es|ed)?|grab(?:bing|s|bed)?|pour(?:ing|s|ed)?|wave(?:s|ing|d)?|point(?:ing|s|ed)?|gesture(?:s|ing)?|raise(?:s|d|ing)?|arms?\s+(?:up|out|raised)|lift(?:ing|s|ed)?|toss(?:ing|es)?|throw(?:ing|s)?|offer(?:ing|s)?)\b/i.test(
      haystack
    )
  ) {
    base = 'reach';
    stride = 0.3;
    armRight = 'up';
    armLeft = 'out';
    matched = true;
  } else if (
    // "Against" a surface she can lean on, not any "against" (a spoon clinking against the mug).
    /\b(lean(?:ing|s)?|against\s+(?:the\s+|a\s+|an\s+|her\s+|his\s+)?(?:[\w'-]+\s+)?(?:wall|door|doorway|doorframe|door\s*frame|frame|jamb|counter|countertop|railing|rail|pillar|column|post|tree|car|window|fridge|bar|sink|desk|bookshelf|shelf|shelves|lamppost)|doorway|window|slouch(?:ing)?)\b/i.test(
      haystack
    )
  ) {
    base = 'lean';
    lean = jitterA > 0.5 ? 0.35 : -0.35;
    stride = 0.25;
    matched = true;
  } else if (
    /\b(stand(?:ing|s)?|pause(?:s|d|ing)?|wait(?:ing|s)?|watch(?:ing|es)?|pocket(?:s)?|stillness|planted|weight\s+on\s+one\s+leg)\b/i.test(
      haystack
    )
  ) {
    base = 'stand';
    stride = 0.2 + jitterB * 0.15;
    matched = true;
  }

  // No verb cue — keep seeded fallback base (stand/walk/sit/lean by index).
  if (!matched && !haystack) {
    base = (['stand', 'walk', 'sit', 'lean'] as const)[Math.abs(fallbackIndex) % 4]!;
  }

  if (/\b(arms?\s+crossed|cross(?:ed)?\s+arms?)\b/i.test(haystack)) {
    armLeft = 'crossed';
    armRight = 'crossed';
  } else if (/\b(hands?\s+in\s+pockets?|pockets?)\b/i.test(haystack) && base === 'stand') {
    armLeft = 'hold';
    armRight = 'hold';
  } else if (/\b(wave(?:s|ing|d)?)\b/i.test(haystack) && !social) {
    armRight = 'up';
  } else if (/\b(point(?:ing|s|ed)?)\b/i.test(haystack) && !social) {
    armRight = 'forward';
  } else if (/\b(hold(?:ing|s)?|carry(?:ing|ies)?|clutch(?:ing)?)\b/i.test(haystack) && !social) {
    armLeft = 'hold';
    armRight = armRight === 'down' ? 'hold' : armRight;
  }

  if (/\b(left)\b/i.test(haystack) && lean === 0) {
    lean = -0.25;
  } else if (/\b(right)\b/i.test(haystack) && Math.abs(lean) < 0.05) {
    lean = 0.25;
  }

  // Clothed Day moods: flatten kneel/crouch into sit after verb matching.
  // Keep standing look-back / wave / dance — only floor kneel was the doggy prior.
  // Keep lie for RELAXING/RECLINING towel-lounge (horizontal, not all-fours).
  if (options?.clothedUprightOnly) {
    intimate = null;
    if (base === 'kneel' || base === 'crouch') {
      base = 'sit';
      stride = 0.35;
      armLeft = 'hold';
      armRight = 'hold';
      lean = clamp(lean, -0.2, 0.2);
      matched = true;
    } else if (base === 'lie') {
      const keepLounge =
        /^(RELAXING|RECLINING|SWIMMING)\b/i.test(haystack.trim()) ||
        /\b(relax(?:es|ed|ing)?|reclin(?:e|es|ed|ing)?|towel|lounge|hammock|daybed|float|chaise|sunbath|sofa|couch|swim(?:s|ming)?|freestyle|backstroke|mid[- ]stroke|treading\s+water)\b/i.test(
          haystack
        );
      if (!keepLounge) {
        base = 'sit';
        stride = 0.35;
        armLeft = 'hold';
        armRight = 'hold';
        lean = clamp(lean, -0.2, 0.2);
        matched = true;
      }
    }
  }

  // "Leaving after sex" is one person walking out: sex that is over names nobody in the frame.
  const peopleText =
    intimate && INTIMATE_ONE_PERSON_LAYOUTS.has(intimate)
      ? haystack.replace(/\b(?:after|post)[- ](?:the\s+)?sex\b/gi, ' ')
      : haystack;
  let people = countPoseGuidePeople(peopleText, { sexVocabulary: intimateAllowed });
  if (options?.clothedUprightOnly) {
    people = forcedPeople != null && forcedPeople >= 2 ? forcedPeople : 1;
  } else if (intimate && INTIMATE_SOLO_LAYOUTS.has(intimate)) {
    people = 1;
  } else if (intimate && people < 2) {
    // Afterglow, undressing and unspecific heat are one person unless someone else is named:
    // "Tangled sheets and her bare body — empty room" and "Strip the costume" were drawn with
    // a partner. The acts themselves (missionary, straddle…) take two.
    people = INTIMATE_ONE_PERSON_LAYOUTS.has(intimate) ? 1 : 2;
  }
  if (
    !options?.clothedUprightOnly &&
    intimate &&
    !INTIMATE_SOLO_LAYOUTS.has(intimate) &&
    /\b(threesome|three[- ]way|mmf|ffm|spit[- ]?roast)\b/i.test(haystack)
  ) {
    people = 3;
  }
  if (!options?.clothedUprightOnly) {
    if (social && SOCIAL_SOLO_LAYOUTS.has(social)) {
      // Solo action layouts stay solo unless the copy clearly names a duo/crowd.
      if (people < 2) {
        people = 1;
      }
    } else if (
      social &&
      people < 2 &&
      // Where sex layouts are off (SFW Story, clothed Day), a dance or a fight is as many people
      // as the words name: "The dance floor is a stump. You are killing it." and a gargoyle's
      // "Sunrise punch-out" were drawn as a pair because nothing said "alone".
      !(options?.allowIntimate === false && (social === 'dance' || social === 'fight')) &&
      // "She dances alone in the kitchen" — a solo dance, not a ballroom pair.
      !/\b(alone|solo|by\s+(?:herself|himself|themselves)|on\s+(?:her|his|their)\s+own)\b/i.test(
        haystack
      )
    ) {
      people = 2;
    }
  }
  // She stands, and the walk or reach was someone else's ("Lena stands mid-celebration … a man
  // strides through the doorway"): drawn standing, as the still's words have her. The scene opening
  // on her standing settles it unless she goes on to walk ("stands and walks to the door").
  const opensStanding =
    /^\s*(?:[A-Z][\w'’-]*|[Ss]he|[Hh]e|[Tt]hey)\s+(?:(?:\w+ly|still|now|just)\s+)?(?:stands?|stood|is\s+standing)\b/.test(
      haystack
    ) &&
    !/\b(?:stands?|stood|standing)\b[^.—;:]{0,60}\b(?:and|then)\s+(?:walks?|strides?|strolls?|runs?|jogs?|reaches?)\b/i.test(
      haystack
    );
  if (
    !intimate &&
    (base === 'walk' || base === 'run' || base === 'reach') &&
    (opensStanding ||
      (textLeadPosture(haystack) === 'stand' &&
        !leadDoes(
          haystack,
          /\b(?:walks?|walked|strides?|strode|strolls?|runs?|ran|jogs?|reaches?|reached)\b/gi,
          'finite'
        ) &&
        !leadDoes(
          haystack,
          /\b(?:walking|striding|strolling|running|jogging|reaching)\b/gi,
          'participle'
        )))
  ) {
    base = 'stand';
  }
  // The words' own arms win (Story, 2026-10-15): "arms thrown skyward", "arms flung wide" and
  // "arms pressed flat against her chest" were drawn arms-down (or as a dance, a stretch) while
  // the still's prompt said otherwise — and the still followed the words, not the map.
  // Only the lead's own words say what her arms do (a two-shot's partner's sentences aren't hers).
  const arms = intimate ? null : statedArms(leadsOwnText(haystack));
  if (arms) {
    armLeft = arms;
    armRight = arms;
    // Only the layouts that are about the arms give way (a wave, a lean on the wall or a yoga
    // pose draws its own arms and stays).
    if (social && people < 2 && ARM_LAYOUTS.has(social) && !SOCIAL_FITS_ARMS[arms].has(social)) {
      social = null;
    }
  }
  // Caller force wins last (Day Intimate Duo chip → always two Image 3 figures).
  if (forcedPeople != null) {
    people = forcedPeople;
  }
  // One person and a layout that is only ever drawn as a pair: draw her alone instead — lying
  // back after, standing to undress, or the solo figure for an act (Story with People → Solo).
  if (
    people === 1 &&
    intimate &&
    !INTIMATE_SOLO_LAYOUTS.has(intimate) &&
    !options?.clothedUprightOnly
  ) {
    if (intimate === 'afterglow' || intimate === 'undress') {
      if (!matched) {
        base = intimate === 'afterglow' ? 'lie' : 'stand';
        matched = true;
      }
      intimate = null;
    } else {
      intimate = 'solo';
    }
  }

  return {
    base,
    armLeft,
    armRight,
    lean: clamp(lean, -0.45, 0.45),
    stride: clamp(stride, 0.15, 0.95),
    seed,
    people,
    intimate,
    social,
    sceneText: written || undefined,
    label: intimate
      ? `${intimate}-${seed.toString(16).slice(0, 6)}`
      : social
        ? `${social}-${seed.toString(16).slice(0, 6)}`
        : `${base}-${armLeft}-${armRight}-${seed.toString(16).slice(0, 6)}`,
  };
}

/** Layouts that are mostly what the arms do: stated arms that disagree replace them. */
const ARM_LAYOUTS: ReadonlySet<string> = new Set(['dance', 'stretch', 'arms_up', 'cross_arms']);

/** One-person layouts that already draw the stated arms (else the base and arms are drawn). */
const SOCIAL_FITS_ARMS: Record<'up' | 'out' | 'crossed', ReadonlySet<string>> = {
  up: new Set(['arms_up', 'stretch', 'cheer']),
  out: new Set(['balance']),
  crossed: new Set(['cross_arms']),
};

/**
 * What the scene says the lead's arms are doing, in so many words: up ("arms thrown skyward",
 * "raises her arms overhead"), out ("arms flung wide", "outstretched arms") or crossed ("arms
 * folded", "arms pressed flat against her chest"). Null when it doesn't say.
 */
export function statedArms(text: string): 'up' | 'out' | 'crossed' | null {
  const lead = '(?:still\\s+|now\\s+|both\\s+)?';
  const up = new RegExp(
    `\\barms?\\s+${lead}(?:(?:thrown|flung|raised|stretched|held|shot|pumped|lifted|reaching)\\s+)?(?:up(?:ward|wards)?|skyward|overhead|high|aloft|in\\s+the\\s+air|above\\s+(?:her|his|their)\\s+heads?)\\b|\\barms?\\s+${lead}raised\\b|\\b(?:raises?|raising|throws?|throwing|flings?|flinging|lifts?|lifting|pumps?|pumping)\\s+(?:both\\s+)?(?:her|his|their)\\s+arms?\\s+(?:up|skyward|overhead|high|in\\s+the\\s+air|above)`,
    'i'
  );
  const out = new RegExp(
    `\\barms?\\s+${lead}(?:(?:flung|spread|stretched|thrown|held|opened)\\s+)?(?:wide|out(?:\\s+to\\s+(?:the|her|his|their)\\s+sides?)?|outstretched)\\b|\\boutstretched\\s+arms\\b|\\bspread(?:s|ing)?\\s+(?:her|his|their)\\s+arms\\b`,
    'i'
  );
  const crossed = new RegExp(
    `\\barms?\\s+${lead}(?:crossed|folded|pressed\\s+(?:flat\\s+)?(?:against|to)\\s+(?:her|his|their)\\s+chest|wrapped\\s+around\\s+(?:herself|himself|themselves))\\b|\\b(?:cross(?:es|ing)?|fold(?:s|ing)?)\\s+(?:her|his|their)\\s+arms\\b`,
    'i'
  );
  // The first one the text names (a later "a man with arms crossed" is someone else's).
  const found = (
    [
      ['up', text.search(up)],
      ['out', text.search(out)],
      ['crossed', text.search(crossed)],
    ] as const
  ).filter(([, at]) => at >= 0);
  if (!found.length) return null;
  return [...found].sort((a, b) => a[1] - b[1])[0]![0];
}

/** Build a unique stick skeleton from pose intent (procedural, not a canned slot). */
export function synthesizeStickSkeleton(
  intent: PoseGuideIntent,
  options?: { centerX?: number; seedSalt?: number }
): StickSkeleton {
  const seedSalt = options?.seedSalt ?? 0;
  const seed = (intent.seed + seedSalt * 0x85ebca6b) >>> 0;
  const j = (salt: number) => (seededUnit(seed, salt) - 0.5) * 0.04;
  const lean = intent.lean;
  const stride = intent.stride;
  const centerX = options?.centerX ?? 0.5;

  let pelvisY = 0.48;
  let headY = 0.12;
  let torsoScale = 1;
  const scene = intent.sceneText ?? '';
  const reclinedSit =
    intent.base === 'sit' &&
    /\b(relax(?:es|ed|ing)?|reclin(?:e|es|ed|ing)?|lounge(?:s|ing)?|hammock|daybed|towel|float|chaise)\b/i.test(
      scene
    );
  const perchedSit =
    intent.base === 'sit' && /\b(perch(?:ed|ing)?|piling|ledge|stool|wall|gate)\b/i.test(scene);
  const chairSit =
    intent.base === 'sit' &&
    (/^(SEATED|PERCHED)\b/i.test(scene.trim()) ||
      /\b(sit(?:ting|s)?|seated|chair|bench|stool|saddle|steps|carpet|vanity|table)\b/i.test(
        scene
      ));
  // Every upright sit gets the deep hips-on-seat drawing. The shallow generic sit (hips a little
  // lower, legs barely bent) scored 0.8+ against a stand in the pose check — it barely said
  // "sit", and a sit from the scene writer's pose field often has no chair word to route here.
  void chairSit;
  if (intent.base === 'sit' && !reclinedSit) {
    // Deep chair sit — Keep try-ons are standing; Image 3 must read as hips-on-seat, not a short stand.
    const ox = centerX - 0.5;
    const oneKneeUp = /\b(one\s+knee|knee\s+up|cross(?:ed)?-?legged|legs?\s+cross)\b/i.test(scene);
    return {
      head: point(0.5 + ox + lean * 0.04 + j(1), 0.3 + j(2)),
      neck: point(0.5 + ox + j(3), 0.38 + j(4)),
      pelvis: point(0.5 + ox - lean * 0.02 + j(5), 0.72 + j(6)),
      lShoulder: point(0.38 + ox + j(7), 0.4 + j(8)),
      rShoulder: point(0.62 + ox + j(9), 0.39 + j(10)),
      lElbow: point(0.34 + ox + j(11), 0.52 + j(12)),
      rElbow: point(0.66 + ox + j(13), 0.5 + j(14)),
      lWrist: point(0.4 + ox + j(15), 0.62 + j(16)),
      rWrist: point(0.6 + ox + j(17), 0.6 + j(18)),
      lHip: point(0.44 + ox + j(19), 0.72 + j(20)),
      rHip: point(0.56 + ox + j(21), 0.72 + j(22)),
      lKnee: point(0.42 + ox + j(23), oneKneeUp ? 0.58 : 0.72 + j(24)),
      rKnee: point(0.68 + ox + j(25), 0.7 + j(26)),
      lAnkle: point(0.4 + ox + j(27), oneKneeUp ? 0.7 : 0.92 + j(28)),
      rAnkle: point(0.74 + ox + j(29), 0.9 + j(30)),
    };
  }
  if (intent.base === 'sit') {
    // Exaggerate seated silhouette — Keep try-ons are standing; Image 3 must read as sit.
    pelvisY = reclinedSit ? 0.68 : perchedSit ? 0.62 : 0.64;
    headY = reclinedSit ? 0.3 : 0.26;
    torsoScale = reclinedSit ? 0.85 : 0.9;
  } else if (intent.base === 'crouch') {
    // Hips dropped near knee height — the whole body sits low in frame.
    pelvisY = 0.7;
    headY = 0.4;
    torsoScale = 0.82;
  } else if (intent.base === 'kneel') {
    // Upright kneel: thighs vertical down to knees on the floor, so the whole body sits a
    // thigh-length lower than a stand (same limb proportions, not a tall figure on tiptoe).
    pelvisY = 0.68;
    headY = 0.36;
  } else if (intent.base === 'lie') {
    const ox = centerX - 0.5;
    const lounge =
      /^(RELAXING|RECLINING)\b/i.test(scene.trim()) ||
      /\b(relax(?:es|ed|ing)?|reclin(?:e|es|ed|ing)?|towel|lounge|hammock|daybed|float|chaise|knees?\s+drawn|sunbath|sofa|couch)\b/i.test(
        scene
      );
    if (lounge) {
      // Side-view supine — long horizontal body, knees drawn toward chest. Edit must not
      // read this as an upright stand (head≈pelvis Y with short limb span failed before).
      return {
        head: point(0.14 + ox + j(1), 0.58 + j(2)),
        neck: point(0.22 + ox + j(3), 0.56 + j(4)),
        pelvis: point(0.52 + ox + j(5), 0.6 + j(6)),
        lShoulder: point(0.24 + ox + j(7), 0.5 + j(8)),
        rShoulder: point(0.26 + ox + j(9), 0.62 + j(10)),
        lElbow: point(0.34 + ox + j(11), 0.44 + j(12)),
        rElbow: point(0.36 + ox + j(13), 0.66 + j(14)),
        lWrist: point(0.42 + ox + j(15), 0.4 + j(16)),
        rWrist: point(0.44 + ox + j(17), 0.68 + j(18)),
        lHip: point(0.5 + ox + j(19), 0.56 + j(20)),
        rHip: point(0.54 + ox + j(21), 0.62 + j(22)),
        lKnee: point(0.64 + ox + j(23), 0.34 + j(24)),
        rKnee: point(0.7 + ox + j(25), 0.38 + j(26)),
        lAnkle: point(0.58 + ox + j(27), 0.22 + j(28)),
        rAnkle: point(0.64 + ox + j(29), 0.24 + j(30)),
      };
    }
    // Horizontal-ish figure — still readable as a wireframe cue.
    return {
      head: point(0.22 + ox + j(1), 0.42 + j(2)),
      neck: point(0.3 + ox + j(3), 0.44 + j(4)),
      pelvis: point(0.58 + ox + j(5), 0.48 + j(6)),
      lShoulder: point(0.32 + ox + j(7), 0.38 + j(8)),
      rShoulder: point(0.32 + ox + j(9), 0.5 + j(10)),
      lElbow: point(0.4 + ox + j(11), 0.32 + j(12)),
      rElbow: point(0.4 + ox + j(13), 0.56 + j(14)),
      lWrist: point(0.5 + ox + j(15), 0.3 + j(16)),
      rWrist: point(0.5 + ox + j(17), 0.58 + j(18)),
      lHip: point(0.58 + ox + j(19), 0.42 + j(20)),
      rHip: point(0.58 + ox + j(21), 0.54 + j(22)),
      lKnee: point(0.72 + ox + j(23), 0.38 + j(24)),
      rKnee: point(0.72 + ox + j(25), 0.56 + j(26)),
      lAnkle: point(0.86 + ox + j(27), 0.36 + j(28)),
      rAnkle: point(0.86 + ox + j(29), 0.58 + j(30)),
    };
  } else if (intent.base === 'jump') {
    // Nuclear mid-air jump — figure floated high, knees tucked under hips, arms UP (not T-pose).
    // Prior ankles ~0.5 still read as planted beach stands to Qwen Edit.
    const ox = centerX - 0.5;
    const hard: StickSkeleton = {
      head: point(0.5 + ox + j(1), 0.02 + j(2)),
      neck: point(0.5 + ox + j(3), 0.08 + j(4)),
      pelvis: point(0.48 + ox + j(5), 0.22 + j(6)),
      lShoulder: point(0.34 + ox + j(7), 0.1 + j(8)),
      rShoulder: point(0.66 + ox + j(9), 0.1 + j(10)),
      // Arms raised overhead — T-pose outs collapse to fashion stands.
      lElbow: point(0.28 + ox + j(11), 0.02 + j(12)),
      rElbow: point(0.72 + ox + j(13), 0.02 + j(14)),
      lWrist: point(0.24 + ox + j(15), 0.0 + j(16)),
      rWrist: point(0.76 + ox + j(17), 0.0 + j(18)),
      lHip: point(0.4 + ox + j(19), 0.22 + j(20)),
      rHip: point(0.56 + ox + j(21), 0.22 + j(22)),
      // Knees tucked up toward hips — clear mid-air crouch.
      lKnee: point(0.34 + ox + j(23), 0.3 + j(24)),
      rKnee: point(0.64 + ox + j(25), 0.28 + j(26)),
      // Ankles high with empty ground below (~0.35–0.38).
      lAnkle: point(0.3 + ox + j(27), 0.36 + j(28)),
      rAnkle: point(0.68 + ox + j(29), 0.34 + j(30)),
    };
    return seededUnit(seed, 20) > 0.5 ? mirrorStickSkeleton(hard, centerX) : hard;
  } else if (intent.base === 'reach') {
    const tossLead =
      /^TOSSING\b/i.test(scene) ||
      /\b(toss(?:es|ing)?|throw(?:s|ing)?|frisbee|beach\s+ball)\b/i.test(scene);
    const ox = centerX - 0.5;
    if (tossLead) {
      // Nuclear toss — throwing arm cocked behind head, opposite arm forward, staggered stance.
      const hard: StickSkeleton = {
        head: point(0.52 + ox + j(1), 0.1 + j(2)),
        neck: point(0.5 + ox + j(3), 0.18 + j(4)),
        pelvis: point(0.46 + ox + j(5), 0.5 + j(6)),
        lShoulder: point(0.34 + ox + j(7), 0.2 + j(8)),
        rShoulder: point(0.64 + ox + j(9), 0.16 + j(10)),
        // Forward balance arm.
        lElbow: point(0.18 + ox + j(11), 0.32 + j(12)),
        lWrist: point(0.08 + ox + j(13), 0.28 + j(14)),
        // Cocked throw arm — elbow high behind, wrist back with ball.
        rElbow: point(0.78 + ox + j(15), 0.08 + j(16)),
        rWrist: point(0.88 + ox + j(17), 0.14 + j(18)),
        lHip: point(0.38 + ox + j(19), 0.5 + j(20)),
        rHip: point(0.54 + ox + j(21), 0.5 + j(22)),
        lKnee: point(0.28 + ox + j(23), 0.7 + j(24)),
        rKnee: point(0.66 + ox + j(25), 0.66 + j(26)),
        lAnkle: point(0.2 + ox + j(27), 0.9 + j(28)),
        rAnkle: point(0.74 + ox + j(29), 0.82 + j(30)),
      };
      return seededUnit(seed, 20) > 0.5 ? mirrorStickSkeleton(hard, centerX) : hard;
    }
    // Nuclear reach / stretch arm — one wrist overhead + weight shift, not arms-at-sides.
    const bothUp = intent.armLeft === 'up' && intent.armRight === 'up';
    const hard: StickSkeleton = {
      head: point(0.48 + ox + j(1), 0.08 + j(2)),
      neck: point(0.48 + ox + j(3), 0.16 + j(4)),
      pelvis: point(0.46 + ox + j(5), 0.5 + j(6)),
      lShoulder: point(0.34 + ox + j(7), 0.2 + j(8)),
      rShoulder: point(0.62 + ox + j(9), 0.18 + j(10)),
      lElbow: point(
        bothUp ? 0.26 + ox + j(11) : 0.22 + ox + j(11),
        bothUp ? 0.08 + j(12) : 0.36 + j(12)
      ),
      rElbow: point(0.72 + ox + j(13), 0.06 + j(14)),
      lWrist: point(
        bothUp ? 0.22 + ox + j(15) : 0.18 + ox + j(15),
        bothUp ? 0.02 + j(16) : 0.48 + j(16)
      ),
      rWrist: point(0.8 + ox + j(17), 0.02 + j(18)),
      lHip: point(0.38 + ox + j(19), 0.5 + j(20)),
      rHip: point(0.54 + ox + j(21), 0.48 + j(22)),
      lKnee: point(0.3 + ox + j(23), 0.7 + j(24)),
      rKnee: point(0.62 + ox + j(25), 0.62 + j(26)),
      lAnkle: point(0.24 + ox + j(27), 0.9 + j(28)),
      rAnkle: point(0.7 + ox + j(29), 0.78 + j(30)),
    };
    return seededUnit(seed, 20) > 0.5 ? mirrorStickSkeleton(hard, centerX) : hard;
  } else if (intent.base === 'walk' || intent.base === 'run') {
    const kickLead =
      /^KICKING\b/i.test(scene) || /\b(kick(?:s|ing)?|kicking\s+through)\b/i.test(scene);
    if (kickLead && intent.base === 'walk') {
      // Nuclear kick — support leg planted, opposite leg kicked nearly horizontal at hip height.
      const ox = centerX - 0.5;
      const hard: StickSkeleton = {
        head: point(0.46 + ox + j(1), 0.08 + j(2)),
        neck: point(0.46 + ox + j(3), 0.16 + j(4)),
        pelvis: point(0.44 + ox + j(5), 0.46 + j(6)),
        lShoulder: point(0.3 + ox + j(7), 0.18 + j(8)),
        rShoulder: point(0.62 + ox + j(9), 0.16 + j(10)),
        lElbow: point(0.12 + ox + j(11), 0.26 + j(12)),
        rElbow: point(0.82 + ox + j(13), 0.24 + j(14)),
        lWrist: point(0.02 + ox + j(15), 0.3 + j(16)),
        rWrist: point(0.95 + ox + j(17), 0.26 + j(18)),
        lHip: point(0.38 + ox + j(19), 0.46 + j(20)),
        rHip: point(0.52 + ox + j(21), 0.46 + j(22)),
        // Support leg straight down.
        lKnee: point(0.36 + ox + j(23), 0.7 + j(24)),
        lAnkle: point(0.34 + ox + j(25), 0.92 + j(26)),
        // Kicked leg nearly horizontal — ankle at hip height, far out.
        rKnee: point(0.78 + ox + j(27), 0.44 + j(28)),
        rAnkle: point(0.96 + ox + j(29), 0.4 + j(30)),
      };
      return seededUnit(seed, 20) > 0.5 ? mirrorStickSkeleton(hard, centerX) : hard;
    }
    // Nuclear mid-stride — must read as walking even when Keep Edit fights for a stand.
    // Wide ankle span + lifted forward foot + opposite arm swing + optional head-down.
    const ox = centerX - 0.5;
    const lookDown =
      /\b(look(?:ing)?\s+down|at\s+(?:the\s+)?(?:wet\s+)?sand|shells?|collect(?:ing)?|ground|feet|sparkle)\b/i.test(
        scene
      );
    const hard: StickSkeleton = {
      // Head forward/down when collecting — not a camera-facing catalog portrait.
      head: point(0.54 + ox + j(1), lookDown ? 0.22 + j(2) : 0.1 + j(2)),
      neck: point(0.5 + ox + j(3), lookDown ? 0.28 + j(4) : 0.18 + j(4)),
      pelvis: point(0.44 + ox + j(5), intent.base === 'run' ? 0.44 + j(6) : 0.5 + j(6)),
      lShoulder: point(0.34 + ox + j(7), lookDown ? 0.3 + j(8) : 0.22 + j(8)),
      rShoulder: point(0.66 + ox + j(9), lookDown ? 0.28 + j(10) : 0.2 + j(10)),
      // Opposite arm swing — back arm trails low (tote side), forward arm reaches ahead.
      lElbow: point(0.18 + ox + j(11), 0.42 + j(12)),
      rElbow: point(0.8 + ox + j(13), 0.26 + j(14)),
      lWrist: point(0.12 + ox + j(15), 0.58 + j(16)),
      rWrist: point(0.92 + ox + j(17), 0.18 + j(18)),
      lHip: point(0.38 + ox + j(19), 0.5 + j(20)),
      rHip: point(0.52 + ox + j(21), 0.5 + j(22)),
      lKnee: point(0.16 + ox + j(23), 0.68 + j(24)),
      rKnee: point(0.76 + ox + j(25), 0.52 + j(26)),
      // Planted rear foot + forward foot mid-air — never parallel planted stand.
      lAnkle: point(0.06 + ox + j(27), 0.92 + j(28)),
      rAnkle: point(0.9 + ox + j(29), 0.62 + j(30)),
    };
    return seededUnit(seed, 20) > 0.5 ? mirrorStickSkeleton(hard, centerX) : hard;
  }

  const cx = centerX + lean * 0.08;
  const neck = point(cx + j(1), headY + 0.08 * torsoScale + j(2));
  const head = point(cx + lean * 0.02 + j(3), headY + j(4));
  const pelvis = point(cx - lean * 0.02 + j(5), pelvisY + j(6));
  const lShoulder = point(neck.x - 0.12 + j(7), neck.y + 0.04 + j(8));
  const rShoulder = point(neck.x + 0.12 + j(9), neck.y + 0.03 + j(10));

  const leftArm = armChain(lShoulder, -1, intent.armLeft, seededUnit(seed, 11));
  const rightArm = armChain(rShoulder, 1, intent.armRight, seededUnit(seed, 12));

  const hipSpread = 0.06;
  const lHip = point(pelvis.x - hipSpread + j(13), pelvis.y + j(14));
  const rHip = point(pelvis.x + hipSpread + j(15), pelvis.y + j(16));

  const walkPhase = 0.35;
  const front = stride * walkPhase;
  const flip = seededUnit(seed, 20) > 0.5 ? 1 : -1;

  let lKnee: Point;
  let rKnee: Point;
  let lAnkle: Point;
  let rAnkle: Point;

  if (intent.base === 'crouch') {
    // Three-quarter crouch: knees up at hip height and forward, shins vertical, feet flat.
    lKnee = point(lHip.x - 0.05 + j(17), pelvisY - 0.03 + j(18) * 0.5);
    rKnee = point(rHip.x + 0.12 + j(19), pelvisY - 0.05 + j(20) * 0.5);
    lAnkle = point(lKnee.x + 0.01 + j(21), 0.9 + j(22) * 0.2);
    rAnkle = point(rKnee.x - 0.02 + j(23), 0.9 + j(24) * 0.2);
  } else if (intent.base === 'sit') {
    // Chair-like L: knees forward of hips, ankles under/near knees — not a short stand.
    const kneeDrop = reclinedSit ? 0.08 : 0.1;
    const forward = reclinedSit ? 0.16 : perchedSit ? 0.12 : 0.14;
    lKnee = point(lHip.x - 0.02 + forward * 0.4 + j(17), lHip.y + kneeDrop + j(18));
    rKnee = point(rHip.x + forward + j(19), rHip.y + kneeDrop - 0.02 + j(20));
    lAnkle = point(lKnee.x - 0.02 + j(21), reclinedSit ? 0.86 : 0.9 + j(22) * 0.02);
    rAnkle = point(
      rKnee.x + (reclinedSit ? 0.1 : 0.04) + j(23),
      reclinedSit ? 0.82 : 0.88 + j(24) * 0.02
    );
    if (reclinedSit) {
      // One knee raised lounge cue.
      rKnee = point(rHip.x + 0.1 + j(19), rHip.y - 0.02 + j(20));
      rAnkle = point(rKnee.x + 0.06 + j(23), rKnee.y + 0.12 + j(24));
    }
  } else if (intent.base === 'kneel') {
    // Knees on the floor under the hips; shins fold back along the floor (three-quarter view).
    lKnee = point(lHip.x - 0.01 + j(17), 0.88 + j(18) * 0.2);
    rKnee = point(rHip.x + 0.03 + j(19), 0.87 + j(20) * 0.2);
    lAnkle = point(lKnee.x + 0.14 + j(21), 0.92 + j(22) * 0.2);
    rAnkle = point(rKnee.x + 0.16 + j(23), 0.91 + j(24) * 0.2);
  } else {
    // Standing / lean only — jump/reach/walk/run return earlier in this function.
    lKnee = point(lHip.x - front * 0.2 * flip + j(17), lHip.y + 0.18 + j(18));
    rKnee = point(rHip.x + front * 0.22 * flip + j(19), rHip.y + 0.16 + j(20));
    lAnkle = point(lKnee.x - front * 0.18 * flip + j(21), 0.86 + j(22));
    rAnkle = point(rKnee.x + front * 0.2 * flip + j(23), 0.84 + j(24));
  }

  const lElbow = leftArm.elbow;
  const rElbow = rightArm.elbow;
  const lWrist = leftArm.wrist;
  const rWrist = rightArm.wrist;

  return {
    head,
    neck,
    pelvis,
    lShoulder,
    rShoulder,
    lElbow,
    rElbow,
    lWrist,
    rWrist,
    lHip,
    rHip,
    lKnee,
    rKnee,
    lAnkle,
    rAnkle,
  };
}

/** Horizontally mirror L/R joints around a center (for facing a partner). */
export function mirrorStickSkeleton(skeleton: StickSkeleton, centerX = 0.5): StickSkeleton {
  const flip = (p: Point): Point => point(centerX * 2 - p.x, p.y);
  return {
    head: flip(skeleton.head),
    neck: flip(skeleton.neck),
    pelvis: flip(skeleton.pelvis),
    lShoulder: flip(skeleton.rShoulder),
    rShoulder: flip(skeleton.lShoulder),
    lElbow: flip(skeleton.rElbow),
    rElbow: flip(skeleton.lElbow),
    lWrist: flip(skeleton.rWrist),
    rWrist: flip(skeleton.lWrist),
    lHip: flip(skeleton.rHip),
    rHip: flip(skeleton.lHip),
    lKnee: flip(skeleton.rKnee),
    rKnee: flip(skeleton.lKnee),
    lAnkle: flip(skeleton.rAnkle),
    rAnkle: flip(skeleton.lAnkle),
    ...(skeleton.facing ? { facing: mirrorPoseFacing(skeleton.facing) } : {}),
    ...(skeleton.gaze
      ? {
          gaze:
            skeleton.gaze === 'left' ? 'right' : skeleton.gaze === 'right' ? 'left' : skeleton.gaze,
        }
      : {}),
  };
}

const DUO_CENTERS = [0.32, 0.68] as const;
const TRIO_CENTERS = [0.2, 0.5, 0.8] as const;

function lyingFigure(
  seed: number,
  opts: { cx: number; cy: number; facing: 1 | -1; salt: number }
): StickSkeleton {
  const j = (n: number) => (seededUnit(seed, opts.salt + n) - 0.5) * 0.03;
  const f = opts.facing;
  const { cx, cy } = opts;
  return {
    head: point(cx - 0.22 * f + j(1), cy - 0.02 + j(2)),
    neck: point(cx - 0.14 * f + j(3), cy + j(4)),
    pelvis: point(cx + 0.12 * f + j(5), cy + 0.02 + j(6)),
    lShoulder: point(cx - 0.12 * f + j(7), cy - 0.08 + j(8)),
    rShoulder: point(cx - 0.12 * f + j(9), cy + 0.08 + j(10)),
    lElbow: point(cx - 0.02 * f + j(11), cy - 0.12 + j(12)),
    rElbow: point(cx - 0.02 * f + j(13), cy + 0.12 + j(14)),
    lWrist: point(cx + 0.08 * f + j(15), cy - 0.1 + j(16)),
    rWrist: point(cx + 0.08 * f + j(17), cy + 0.1 + j(18)),
    lHip: point(cx + 0.12 * f + j(19), cy - 0.05 + j(20)),
    rHip: point(cx + 0.12 * f + j(21), cy + 0.05 + j(22)),
    lKnee: point(cx + 0.26 * f + j(23), cy - 0.08 + j(24)),
    rKnee: point(cx + 0.26 * f + j(25), cy + 0.08 + j(26)),
    lAnkle: point(cx + 0.38 * f + j(27), cy - 0.06 + j(28)),
    rAnkle: point(cx + 0.38 * f + j(29), cy + 0.06 + j(30)),
  };
}

function uprightFigure(
  seed: number,
  opts: {
    cx: number;
    base?: PoseGuideBase;
    salt: number;
    arms?: PoseGuideArm;
    lean?: number;
  }
): StickSkeleton {
  return synthesizeStickSkeleton(
    {
      base: opts.base ?? 'stand',
      armLeft: opts.arms ?? 'hold',
      armRight: opts.arms ?? 'hold',
      lean: opts.lean ?? 0,
      stride: 0.3,
      seed,
      people: 1,
      label: 'intimate-upright',
    },
    { centerX: opts.cx, seedSalt: opts.salt }
  );
}

function bentForwardFigure(seed: number, cx: number, salt: number): StickSkeleton {
  // Clear all-fours: hands planted forward, knees under hips, torso level.
  const j = (n: number) => (seededUnit(seed, salt + n) - 0.5) * 0.02;
  return {
    head: point(cx - 0.22 + j(1), 0.48 + j(2)),
    neck: point(cx - 0.14 + j(3), 0.46 + j(4)),
    pelvis: point(cx + 0.08 + j(5), 0.48 + j(6)),
    lShoulder: point(cx - 0.12 + j(7), 0.4 + j(8)),
    rShoulder: point(cx - 0.1 + j(9), 0.44 + j(10)),
    lElbow: point(cx - 0.2 + j(11), 0.52 + j(12)),
    rElbow: point(cx - 0.18 + j(13), 0.54 + j(14)),
    lWrist: point(cx - 0.26 + j(15), 0.68 + j(16)),
    rWrist: point(cx - 0.24 + j(17), 0.7 + j(18)),
    lHip: point(cx + 0.06 + j(19), 0.46 + j(20)),
    rHip: point(cx + 0.1 + j(21), 0.5 + j(22)),
    lKnee: point(cx + 0.06 + j(23), 0.68 + j(24)),
    rKnee: point(cx + 0.12 + j(25), 0.7 + j(26)),
    lAnkle: point(cx + 0.04 + j(27), 0.86 + j(28)),
    rAnkle: point(cx + 0.14 + j(29), 0.86 + j(30)),
  };
}

function legsRaisedBottom(seed: number, salt: number): StickSkeleton {
  const base = lyingFigure(seed, { cx: 0.5, cy: 0.58, facing: 1, salt });
  // Both knees up off the pelvis (the lying hips sit on opposite sides of a
  // side view, so folding off each hip left one knee on the hip). Shins come
  // partway back toward the shoulders — all the way there doubled the shin.
  base.lHip = point(base.pelvis.x - 0.03, base.pelvis.y - 0.02);
  base.rHip = point(base.pelvis.x + 0.03, base.pelvis.y + 0.02);
  const shoulderX = (base.lShoulder.x + base.rShoulder.x) / 2;
  const shoulderY = (base.lShoulder.y + base.rShoulder.y) / 2;
  const fold = (dx: number, dy: number) => {
    const knee = point(base.pelvis.x + dx, base.pelvis.y + dy);
    return {
      knee,
      ankle: point(knee.x + (shoulderX - knee.x) * 0.5, knee.y + (shoulderY - knee.y) * 0.5),
    };
  };
  const left = fold(-0.02, -0.2);
  const right = fold(0.08, -0.16);
  base.lKnee = left.knee;
  base.rKnee = right.knee;
  base.lAnkle = left.ankle;
  base.rAnkle = right.ankle;
  return base;
}

/**
 * Closest two pelvises may sit before separateIntimateFigures starts sliding
 * the second one off its own legs. Hip-contact poses aim here and stop.
 */
const INTIMATE_HIP_GAP = 0.2;

/** Move every joint together so a pose stays one connected body. */
function translateStick(fig: StickSkeleton, dx: number, dy: number): StickSkeleton {
  const s = (p: Point) => point(p.x + dx, p.y + dy);
  return {
    ...fig,
    head: s(fig.head),
    neck: s(fig.neck),
    pelvis: s(fig.pelvis),
    lShoulder: s(fig.lShoulder),
    rShoulder: s(fig.rShoulder),
    lElbow: s(fig.lElbow),
    rElbow: s(fig.rElbow),
    lWrist: s(fig.lWrist),
    rWrist: s(fig.rWrist),
    lHip: s(fig.lHip),
    rHip: s(fig.rHip),
    lKnee: s(fig.lKnee),
    rKnee: s(fig.rKnee),
    lAnkle: s(fig.lAnkle),
    rAnkle: s(fig.rAnkle),
  };
}

/** Slide a whole body so its pelvis lands `dx`/`dy` from the partner's pelvis. */
function nestPelvis(
  actor: StickSkeleton,
  target: StickSkeleton,
  dx: number,
  dy: number
): StickSkeleton {
  return translateStick(
    actor,
    target.pelvis.x + dx - actor.pelvis.x,
    target.pelvis.y + dy - actor.pelvis.y
  );
}

function riderOnPelvis(
  seed: number,
  opts: { cx: number; facingAway?: boolean; salt: number }
): StickSkeleton {
  const top = uprightFigure(seed, {
    cx: opts.cx,
    base: 'sit',
    salt: opts.salt,
    arms: 'hold',
  });
  top.pelvis = point(opts.cx, 0.5);
  top.lHip = point(opts.cx - 0.04, 0.5);
  top.rHip = point(opts.cx + 0.04, 0.5);
  if (opts.facingAway) {
    top.head = point(opts.cx + 0.02, 0.18);
    top.neck = point(opts.cx + 0.01, 0.26);
    top.lKnee = point(opts.cx - 0.12, 0.64);
    top.rKnee = point(opts.cx + 0.1, 0.64);
    top.lAnkle = point(opts.cx - 0.14, 0.8);
    top.rAnkle = point(opts.cx + 0.12, 0.8);
  } else {
    top.lKnee = point(opts.cx - 0.1, 0.64);
    top.rKnee = point(opts.cx + 0.1, 0.64);
    top.lAnkle = point(opts.cx - 0.12, 0.78);
    top.rAnkle = point(opts.cx + 0.12, 0.78);
  }
  return top;
}

/**
 * Seat a rider on the bottom partner's hips: her pelvis straight above his (0.19 up — the
 * 0.18 pelvis gap in separateIntimateFigures stays vertical), knees folded beside his hips,
 * shins trailing along his thighs (toward his head when she faces away). The old rider sat
 * 0.17 past his pelvis over his knees with shins hanging below him, and Rapid bridged the gap
 * by growing his penis out of his belly or seating her on his stomach (live Raunchy 01102/01104).
 */
function seatRiderOnHips(
  top: StickSkeleton,
  bottom: StickSkeleton,
  opts: { facingAway?: boolean } = {}
): StickSkeleton {
  const px = bottom.pelvis.x + 0.02;
  const py = bottom.pelvis.y - 0.19;
  const dx = px - top.pelvis.x;
  const dy = py - top.pelvis.y;
  const shift = (p: Point) => point(p.x + dx, p.y + dy);
  const seated: StickSkeleton = {
    ...top,
    head: shift(top.head),
    neck: shift(top.neck),
    lShoulder: shift(top.lShoulder),
    rShoulder: shift(top.rShoulder),
    lElbow: shift(top.lElbow),
    rElbow: shift(top.rElbow),
    lWrist: shift(top.lWrist),
    rWrist: shift(top.rWrist),
    pelvis: shift(top.pelvis),
    lHip: shift(top.lHip),
    rHip: shift(top.rHip),
    lKnee: point(px - 0.07, bottom.pelvis.y + 0.01),
    rKnee: point(px + 0.05, bottom.pelvis.y + 0.02),
    lAnkle: point(px + (opts.facingAway ? -0.2 : 0.14), bottom.pelvis.y + 0.03),
    rAnkle: point(px + (opts.facingAway ? -0.16 : 0.18), bottom.pelvis.y + 0.04),
  };
  return seated;
}

function withThird(pair: StickSkeleton[], seed: number, cx = 0.82): StickSkeleton[] {
  return [...pair, uprightFigure(seed, { cx, base: 'stand', salt: 3, lean: -0.15 })];
}

/**
 * Nudge overlapping intimate figures so heads AND torsos stay readable as separate people.
 * Contact wrists may reach toward a partner, but pelvis/head centers must not collapse.
 */
function separateIntimateFigures(figures: StickSkeleton[]): StickSkeleton[] {
  if (figures.length < 2) {
    return figures;
  }
  const next = figures.map(fig => ({
    ...fig,
    head: { ...fig.head },
    neck: { ...fig.neck },
    pelvis: { ...fig.pelvis },
    lShoulder: { ...fig.lShoulder },
    rShoulder: { ...fig.rShoulder },
    lHip: { ...fig.lHip },
    rHip: { ...fig.rHip },
  }));
  const pushPair = (
    a: StickSkeleton,
    b: StickSkeleton,
    minDist: number,
    axis: 'head' | 'pelvis'
  ) => {
    const pa = axis === 'head' ? a.head : a.pelvis;
    const pb = axis === 'head' ? b.head : b.pelvis;
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const dist = Math.hypot(dx, dy);
    if (dist >= minDist) {
      return;
    }
    const pushX = (dx === 0 ? 0.08 : (dx / Math.max(dist, 0.01)) * 0.06) || 0.06;
    const pushY = dy === 0 ? 0.04 : (dy / Math.max(dist, 0.01)) * 0.04;
    const scale = dist < 0.02 ? 1 : (minDist - dist) / Math.max(dist, 0.01);
    const sx = pushX * Math.max(scale, 0.55);
    const sy = pushY * Math.max(scale, 0.55);
    if (axis === 'head') {
      b.head = point(b.head.x + sx, b.head.y + sy);
      b.neck = point(b.neck.x + sx * 0.7, b.neck.y + sy * 0.5);
    } else {
      b.pelvis = point(b.pelvis.x + sx, b.pelvis.y + sy * 0.5);
      b.lHip = point(b.lHip.x + sx, b.lHip.y + sy * 0.5);
      b.rHip = point(b.rHip.x + sx, b.rHip.y + sy * 0.5);
      b.lShoulder = point(b.lShoulder.x + sx * 0.5, b.lShoulder.y);
      b.rShoulder = point(b.rShoulder.x + sx * 0.5, b.rShoulder.y);
    }
  };
  for (let i = 1; i < next.length; i += 1) {
    // Wider gaps — tight pelvis/head spacing still collapses into flesh blobs on Edit.
    pushPair(next[i - 1]!, next[i]!, 0.22, 'head');
    pushPair(next[i - 1]!, next[i]!, 0.18, 'pelvis');
  }
  // Third figure: pull farther right so they don't sit on the pair.
  if (next.length >= 3) {
    const third = next[2]!;
    third.head = point(Math.max(third.head.x, 0.78), third.head.y);
    third.neck = point(Math.max(third.neck.x, 0.78), third.neck.y);
    third.pelvis = point(Math.max(third.pelvis.x, 0.76), third.pelvis.y);
  }
  return next;
}

/**
 * Reach wrists toward a partner contact zone without collapsing onto their pelvis
 * (overlapping sticks made Qwen merge people).
 */
function plantHandsOnPartner(
  actor: StickSkeleton,
  target: StickSkeleton,
  options?: { toward?: 'hips' | 'chest' | 'pelvis' }
): StickSkeleton {
  const zone = options?.toward ?? 'hips';
  const targetPoint =
    zone === 'chest'
      ? point((target.lShoulder.x + target.rShoulder.x) / 2, (target.neck.y + target.pelvis.y) / 2)
      : zone === 'pelvis'
        ? point(target.pelvis.x, target.pelvis.y)
        : point((target.lHip.x + target.rHip.x) / 2, (target.lHip.y + target.rHip.y) / 2);
  // Stop short of the target body (~72% of the way) so torsos stay two separate people.
  const reach = (from: Point, side: number) =>
    point(
      from.x + (targetPoint.x - from.x) * 0.72 + side * 0.02,
      from.y + (targetPoint.y - from.y) * 0.72
    );
  const lWrist = reach(actor.lShoulder, -1);
  const rWrist = reach(actor.rShoulder, 1);
  return {
    ...actor,
    lElbow: point((actor.lShoulder.x + lWrist.x) / 2, (actor.lShoulder.y + lWrist.y) / 2),
    rElbow: point((actor.rShoulder.x + rWrist.x) / 2, (actor.rShoulder.y + rWrist.y) / 2),
    lWrist,
    rWrist,
  };
}

/**
 * Default pair order is [leadRole, partnerRole]. Return true when the Cast lead
 * should instead take the second slot (giver / rear / bottom / carrier…).
 */
export function intimateLeadPrefersSecondRole(
  text: string | null | undefined,
  layout: IntimateLayout | null | undefined
): boolean {
  const hay = text?.trim() || '';
  if (!hay || !layout) {
    return false;
  }
  // Subject pronouns only — avoid matching object "him/her" mid-clause.
  const sheGivesOral =
    /\bshe\b.{0,48}\b(licks?|laps?|sucks?|goes?\s+down\s+on|blow\s*jobs?|oral)\b/i.test(hay);
  const heGivesOral = /\bhe\b.{0,48}\b(licks?|laps?|sucks?|goes?\s+down\s+on|tongue)\b/i.test(hay);
  const sheFromBehind = /\bshe\b.{0,48}\b(from\s+behind|doggy|takes?\s+him|fucks?\s+him)\b/i.test(
    hay
  );
  const heFromBehind = /\bhe\b.{0,48}\b(from\s+behind|doggy|takes?\s+her|fucks?\s+her)\b/i.test(
    hay
  );
  const sheRides = /\bshe\b.{0,40}\b(straddl|rid(?:es|ing)|cowgirl|on\s+top)\b/i.test(hay);
  const heRides = /\bhe\b.{0,40}\b(straddl|rid(?:es|ing)|on\s+top)\b/i.test(hay);
  const shePinned = /\bshe\b.{0,40}\b(pinned|against\s+the\s+wall|pressed)\b/i.test(hay);
  const sheLifted = /\bshe\b.{0,40}\b(lifted|picked\s+up|held\s+up|legs?\s+wrapped)\b/i.test(hay);
  const sheCarries = /\bshe\b.{0,40}\b(lifts?|carrying|holds?\s+him)\b/i.test(hay);

  switch (layout) {
    case 'oral':
      // Default [receiver, giver] — swap when lead is the giver.
      if (sheGivesOral && !heGivesOral) {
        return true;
      }
      return false;
    case 'bent':
    case 'prone':
      // Default [bent/front, rear] — swap when lead is the one behind.
      if (sheFromBehind && !heFromBehind) {
        return true;
      }
      return false;
    case 'straddle':
    case 'reverse_straddle':
      // Default [rider/top, bottom] — swap when lead is underneath.
      if (heRides && !sheRides) {
        return true;
      }
      return false;
    case 'missionary':
    case 'mating_press':
      // Default [bottom, top] — swap when lead is clearly on top.
      if (sheRides) {
        return true;
      }
      return false;
    case 'wall':
      // Default [against, press] — swap when lead is the one pressing in.
      if (!shePinned && /\bshe\b.{0,40}\b(pins?|presses?|fucks?)\b/i.test(hay)) {
        return true;
      }
      return false;
    case 'lift':
      // Default [lifted, carrier] — swap when lead is carrying.
      if (sheCarries && !sheLifted) {
        return true;
      }
      return false;
    case 'lap':
      // Default [on the lap, seated] — swap when the lead is the one holding the lap.
      if (/\bhe\b.{0,40}\b(?:sits?|sitting)\s+on\s+her\s+lap\b/i.test(hay)) {
        return true;
      }
      return false;
    case 'facesit':
      return false;
    default:
      return false;
  }
}

function withLeadFirst(pair: [StickSkeleton, StickSkeleton], swap: boolean): StickSkeleton[] {
  return swap ? [pair[1], pair[0]] : [pair[0], pair[1]];
}

/**
 * Lowering onto a chaise: partner stands holding her mid-air (legs dangling) —
 * wrapped-leg lift silhouettes read as cowgirl couch straddles.
 */
function chaiseLowerFigures(): StickSkeleton[] {
  // Side carry-lower: both facing right toward the chaise — not a face-to-face kiss cling.
  const carrier: StickSkeleton = {
    head: point(0.32, 0.1),
    neck: point(0.34, 0.18),
    pelvis: point(0.36, 0.5),
    lShoulder: point(0.28, 0.22),
    rShoulder: point(0.4, 0.2),
    lElbow: point(0.34, 0.36),
    rElbow: point(0.46, 0.34),
    lWrist: point(0.42, 0.48),
    rWrist: point(0.5, 0.44),
    lHip: point(0.33, 0.5),
    rHip: point(0.39, 0.5),
    lKnee: point(0.34, 0.7),
    rKnee: point(0.4, 0.7),
    lAnkle: point(0.34, 0.92),
    rAnkle: point(0.4, 0.92),
  };
  const lifted: StickSkeleton = {
    // Head at his shoulder height, offset forward — cheek to shoulder, not lip-aligned.
    head: point(0.44, 0.14),
    neck: point(0.46, 0.22),
    pelvis: point(0.52, 0.48),
    lShoulder: point(0.42, 0.24),
    rShoulder: point(0.54, 0.26),
    // Arms around his neck from the side.
    lElbow: point(0.38, 0.18),
    rElbow: point(0.4, 0.16),
    lWrist: point(0.34, 0.12),
    rWrist: point(0.36, 0.1),
    lHip: point(0.48, 0.48),
    rHip: point(0.56, 0.48),
    // Legs dangling toward the chaise — not a third limb between his.
    lKnee: point(0.5, 0.66),
    rKnee: point(0.6, 0.64),
    lAnkle: point(0.52, 0.84),
    rAnkle: point(0.64, 0.82),
  };
  // Hips at his waist. Separating in here and again in pairOrTrio walked his pelvis off his legs.
  return [lifted, nestPelvis(carrier, lifted, -INTIMATE_HIP_GAP, 0)];
}

/**
 * Standing bent over chair back: hands plant forward on the chair (like desk bent).
 * Arms-reaching-back-to-neck mannequins made Edit sit + twist 180°.
 */
function chairBentFigures(): StickSkeleton[] {
  const bent: StickSkeleton = {
    head: point(0.18, 0.34),
    neck: point(0.24, 0.36),
    pelvis: point(0.44, 0.46),
    lShoulder: point(0.26, 0.38),
    rShoulder: point(0.32, 0.4),
    // Hands planted forward on chair — not reaching back to partner neck.
    lElbow: point(0.16, 0.44),
    rElbow: point(0.18, 0.46),
    lWrist: point(0.1, 0.5),
    rWrist: point(0.12, 0.52),
    lHip: point(0.41, 0.46),
    rHip: point(0.47, 0.46),
    lKnee: point(0.42, 0.7),
    rKnee: point(0.48, 0.7),
    lAnkle: point(0.42, 0.92),
    rAnkle: point(0.48, 0.92),
    facing: 'left',
  };
  const rear: StickSkeleton = {
    facing: 'left',
    head: point(0.62, 0.12),
    neck: point(0.62, 0.2),
    pelvis: point(0.58, 0.5),
    lShoulder: point(0.52, 0.24),
    rShoulder: point(0.7, 0.24),
    lElbow: point(0.5, 0.38),
    rElbow: point(0.52, 0.42),
    lWrist: point(0.48, 0.48),
    rWrist: point(0.44, 0.54),
    lHip: point(0.55, 0.5),
    rHip: point(0.61, 0.5),
    lKnee: point(0.56, 0.7),
    rKnee: point(0.62, 0.7),
    lAnkle: point(0.56, 0.92),
    rAnkle: point(0.62, 0.92),
  };
  return [bent, nestPelvis(rear, bent, INTIMATE_HIP_GAP, 0)];
}

/**
 * Desk / ledger / table bent: standing lean over a surface — not carpet all-fours.
 * Optional throat+core hands when the beat names a throat grab.
 */
function deskBentFigures(options?: { throatGrab?: boolean }): StickSkeleton[] {
  const bent: StickSkeleton = {
    head: point(0.22, 0.32),
    neck: point(0.28, 0.34),
    pelvis: point(0.44, 0.48),
    lShoulder: point(0.26, 0.36),
    rShoulder: point(0.32, 0.38),
    // Hands planted on desk surface ahead.
    lElbow: point(0.18, 0.42),
    rElbow: point(0.2, 0.44),
    lWrist: point(0.12, 0.46),
    rWrist: point(0.14, 0.48),
    lHip: point(0.41, 0.48),
    rHip: point(0.47, 0.48),
    lKnee: point(0.42, 0.7),
    rKnee: point(0.48, 0.7),
    lAnkle: point(0.42, 0.92),
    rAnkle: point(0.48, 0.92),
    facing: 'left',
  };
  const rear: StickSkeleton = {
    facing: 'left',
    head: point(0.6, 0.12),
    neck: point(0.6, 0.2),
    pelvis: point(0.58, 0.5),
    lShoulder: point(0.52, 0.24),
    rShoulder: point(0.68, 0.24),
    lElbow: point(0.48, 0.38),
    rElbow: point(0.54, 0.36),
    // Default: both hands on hips.
    lWrist: point(0.46, 0.48),
    rWrist: point(0.5, 0.46),
    lHip: point(0.55, 0.5),
    rHip: point(0.61, 0.5),
    lKnee: point(0.56, 0.7),
    rKnee: point(0.62, 0.7),
    lAnkle: point(0.56, 0.92),
    rAnkle: point(0.62, 0.92),
  };
  const placed = nestPelvis(rear, bent, INTIMATE_HIP_GAP, 0);
  if (options?.throatGrab) {
    // Upper hand on her throat, lower on her hip — pinned after the body moves.
    placed.lWrist = point(bent.neck.x + 0.02, bent.neck.y);
    placed.rWrist = point(bent.pelvis.x, bent.pelvis.y + 0.02);
    placed.lElbow = point(
      (placed.lShoulder.x + placed.lWrist.x) / 2,
      (placed.lShoulder.y + placed.lWrist.y) / 2
    );
    placed.rElbow = point(
      (placed.rShoulder.x + placed.rWrist.x) / 2,
      (placed.rShoulder.y + placed.rWrist.y) / 2
    );
  }
  return [bent, placed];
}

/**
 * Filing-cabinet open drawer: lead slumped sideways at drawer height;
 * partner stands behind — not desk lean, not carpet all-fours.
 */
function cabinetDrawerFigures(): StickSkeleton[] {
  // Sideways collapse into a low open drawer (hips mid-height, torso along the drawer).
  const slumped: StickSkeleton = {
    head: point(0.16, 0.42),
    neck: point(0.22, 0.44),
    pelvis: point(0.4, 0.56),
    lShoulder: point(0.22, 0.48),
    rShoulder: point(0.28, 0.46),
    // Arms bracing the drawer / cabinet face.
    lElbow: point(0.14, 0.54),
    rElbow: point(0.18, 0.52),
    lWrist: point(0.08, 0.58),
    rWrist: point(0.12, 0.56),
    lHip: point(0.37, 0.56),
    rHip: point(0.43, 0.56),
    // Thighs parted — one leg forward, one back.
    lKnee: point(0.36, 0.74),
    rKnee: point(0.5, 0.72),
    lAnkle: point(0.34, 0.92),
    rAnkle: point(0.54, 0.9),
    facing: 'left',
  };
  const rear: StickSkeleton = {
    facing: 'left',
    head: point(0.66, 0.1),
    neck: point(0.66, 0.18),
    pelvis: point(0.58, 0.52),
    lShoulder: point(0.56, 0.22),
    rShoulder: point(0.74, 0.22),
    lElbow: point(0.5, 0.38),
    rElbow: point(0.54, 0.4),
    // Waist + between-thighs reach.
    lWrist: point(0.44, 0.52),
    rWrist: point(0.42, 0.58),
    lHip: point(0.55, 0.52),
    rHip: point(0.61, 0.52),
    lKnee: point(0.56, 0.72),
    rKnee: point(0.64, 0.72),
    lAnkle: point(0.56, 0.92),
    rAnkle: point(0.64, 0.92),
  };
  return [slumped, nestPelvis(rear, slumped, INTIMATE_HIP_GAP, 0)];
}

/**
 * Seated oral, three-quarter side view: the receiver sits on an edge (hips at seat height, thighs
 * forward and spread, shins down, torso leaning back on straight arms); the giver kneels on the
 * floor between her knees, facing her, head at her pelvis, hands on her thighs. The upright
 * kneel-up map under the recipe's "sits on the edge of the couch" read as two standing figures,
 * and Rapid laid the man upside down on his back under her (live 2026-10-03).
 */
/**
 * Lap as the recipe says it: he sits, she straddles his lap facing him, knees on the seat either
 * side of his hips, arms around his neck; side view. (The old map stood both upright.)
 */
function lapSeatedFigures(): StickSkeleton[] {
  const lead: StickSkeleton = {
    facing: 'left',
    head: point(0.5, 0.22),
    neck: point(0.52, 0.3),
    pelvis: point(0.52, 0.56),
    lShoulder: point(0.49, 0.32),
    rShoulder: point(0.55, 0.31),
    lElbow: point(0.44, 0.38),
    rElbow: point(0.47, 0.41),
    lWrist: point(0.4, 0.33),
    rWrist: point(0.42, 0.37),
    lHip: point(0.5, 0.56),
    rHip: point(0.54, 0.57),
    lKnee: point(0.4, 0.64),
    rKnee: point(0.42, 0.66),
    lAnkle: point(0.28, 0.7),
    rAnkle: point(0.3, 0.72),
  };
  const seat: StickSkeleton = {
    facing: 'right',
    head: point(0.4, 0.26),
    neck: point(0.4, 0.34),
    pelvis: point(0.42, 0.6),
    lShoulder: point(0.37, 0.36),
    rShoulder: point(0.43, 0.35),
    lElbow: point(0.47, 0.46),
    rElbow: point(0.49, 0.5),
    lWrist: point(0.53, 0.5),
    rWrist: point(0.55, 0.55),
    lHip: point(0.4, 0.6),
    rHip: point(0.44, 0.61),
    lKnee: point(0.58, 0.62),
    rKnee: point(0.6, 0.6),
    lAnkle: point(0.6, 0.88),
    rAnkle: point(0.62, 0.88),
  };
  return [lead, seat];
}

/** Wall, face to face: her back to the wall, one foot down, the other knee raised to his hip. */
function wallFaceToFaceFigures(): StickSkeleton[] {
  const lead: StickSkeleton = {
    facing: 'right',
    head: point(0.36, 0.22),
    neck: point(0.36, 0.3),
    pelvis: point(0.38, 0.56),
    lShoulder: point(0.33, 0.32),
    rShoulder: point(0.39, 0.31),
    lElbow: point(0.44, 0.32),
    rElbow: point(0.46, 0.3),
    lWrist: point(0.49, 0.28),
    rWrist: point(0.51, 0.26),
    lHip: point(0.36, 0.56),
    rHip: point(0.4, 0.57),
    lKnee: point(0.52, 0.52),
    rKnee: point(0.38, 0.74),
    lAnkle: point(0.5, 0.7),
    rAnkle: point(0.38, 0.92),
  };
  const partner: StickSkeleton = {
    facing: 'left',
    head: point(0.49, 0.21),
    neck: point(0.5, 0.3),
    pelvis: point(0.5, 0.56),
    lShoulder: point(0.47, 0.32),
    rShoulder: point(0.53, 0.31),
    lElbow: point(0.44, 0.42),
    rElbow: point(0.56, 0.44),
    lWrist: point(0.4, 0.52),
    rWrist: point(0.52, 0.53),
    lHip: point(0.48, 0.56),
    rHip: point(0.52, 0.57),
    lKnee: point(0.52, 0.74),
    rKnee: point(0.56, 0.74),
    lAnkle: point(0.53, 0.92),
    rAnkle: point(0.58, 0.92),
  };
  return [lead, partner];
}

/**
 * From behind, standing: she leans forward, hands braced on the wall in front, hips back; the
 * partner stands close behind her, hands on her hips (wall from behind / glass, and standing).
 */
function standingFromBehindFigures(): StickSkeleton[] {
  const lead: StickSkeleton = {
    facing: 'left',
    head: point(0.31, 0.23),
    neck: point(0.34, 0.3),
    pelvis: point(0.42, 0.56),
    lShoulder: point(0.32, 0.32),
    rShoulder: point(0.37, 0.32),
    lElbow: point(0.27, 0.31),
    rElbow: point(0.28, 0.34),
    lWrist: point(0.22, 0.3),
    rWrist: point(0.22, 0.34),
    lHip: point(0.4, 0.56),
    rHip: point(0.44, 0.57),
    lKnee: point(0.42, 0.74),
    rKnee: point(0.45, 0.74),
    lAnkle: point(0.41, 0.92),
    rAnkle: point(0.46, 0.92),
  };
  const partner: StickSkeleton = {
    facing: 'left',
    head: point(0.5, 0.22),
    neck: point(0.52, 0.3),
    pelvis: point(0.56, 0.56),
    lShoulder: point(0.5, 0.32),
    rShoulder: point(0.55, 0.31),
    lElbow: point(0.47, 0.44),
    rElbow: point(0.5, 0.45),
    lWrist: point(0.44, 0.54),
    rWrist: point(0.45, 0.56),
    lHip: point(0.54, 0.56),
    rHip: point(0.58, 0.57),
    lKnee: point(0.56, 0.74),
    rKnee: point(0.59, 0.74),
    lAnkle: point(0.57, 0.92),
    rAnkle: point(0.61, 0.92),
  };
  return [lead, partner];
}

/** Kneeling face to face: both kneel upright, side view, chests close, arms around each other. */
function kneelingFaceToFaceFigures(): StickSkeleton[] {
  const lead: StickSkeleton = {
    facing: 'right',
    head: point(0.44, 0.24),
    neck: point(0.43, 0.32),
    pelvis: point(0.42, 0.58),
    lShoulder: point(0.41, 0.34),
    rShoulder: point(0.46, 0.33),
    lElbow: point(0.5, 0.38),
    rElbow: point(0.52, 0.36),
    lWrist: point(0.56, 0.36),
    rWrist: point(0.57, 0.33),
    lHip: point(0.4, 0.58),
    rHip: point(0.44, 0.59),
    lKnee: point(0.44, 0.74),
    rKnee: point(0.46, 0.75),
    lAnkle: point(0.3, 0.76),
    rAnkle: point(0.32, 0.77),
  };
  const partner: StickSkeleton = {
    facing: 'left',
    head: point(0.56, 0.24),
    neck: point(0.57, 0.32),
    pelvis: point(0.58, 0.58),
    lShoulder: point(0.54, 0.33),
    rShoulder: point(0.59, 0.34),
    lElbow: point(0.48, 0.38),
    rElbow: point(0.5, 0.4),
    lWrist: point(0.44, 0.4),
    rWrist: point(0.45, 0.43),
    lHip: point(0.56, 0.59),
    rHip: point(0.6, 0.58),
    lKnee: point(0.54, 0.75),
    rKnee: point(0.56, 0.74),
    lAnkle: point(0.68, 0.77),
    rAnkle: point(0.7, 0.76),
  };
  return [lead, partner];
}

/** On all fours on the bed: her hands and knees down, back level; he kneels upright behind. */
function allFoursFigures(): StickSkeleton[] {
  const lead: StickSkeleton = {
    // facing left by inference (pose-guide-openpose infers profile from the level back)

    head: point(0.22, 0.46),
    neck: point(0.28, 0.5),
    pelvis: point(0.5, 0.52),
    lShoulder: point(0.27, 0.51),
    rShoulder: point(0.3, 0.5),
    lElbow: point(0.27, 0.62),
    rElbow: point(0.3, 0.61),
    lWrist: point(0.27, 0.72),
    rWrist: point(0.3, 0.72),
    lHip: point(0.48, 0.52),
    rHip: point(0.52, 0.53),
    lKnee: point(0.52, 0.72),
    rKnee: point(0.55, 0.73),
    lAnkle: point(0.66, 0.74),
    rAnkle: point(0.68, 0.75),
  };
  const rear: StickSkeleton = {
    facing: 'left',
    head: point(0.71, 0.2),
    neck: point(0.7, 0.28),
    pelvis: point(0.7, 0.54),
    lShoulder: point(0.67, 0.3),
    rShoulder: point(0.73, 0.29),
    lElbow: point(0.62, 0.42),
    rElbow: point(0.66, 0.44),
    lWrist: point(0.53, 0.52),
    rWrist: point(0.55, 0.54),
    lHip: point(0.68, 0.54),
    rHip: point(0.72, 0.55),
    lKnee: point(0.72, 0.74),
    rKnee: point(0.75, 0.75),
    lAnkle: point(0.86, 0.76),
    rAnkle: point(0.88, 0.77),
  };
  return [lead, rear];
}

function seatedOralFigures(): StickSkeleton[] {
  const receiver: StickSkeleton = {
    facing: 'left',
    // Torso leans back from the seat toward the image right.
    head: point(0.78, 0.2),
    neck: point(0.75, 0.29),
    pelvis: point(0.66, 0.55),
    lShoulder: point(0.7, 0.3),
    rShoulder: point(0.8, 0.31),
    // Straight arms planted behind her on the seat.
    lElbow: point(0.75, 0.43),
    rElbow: point(0.85, 0.43),
    lWrist: point(0.8, 0.56),
    rWrist: point(0.9, 0.55),
    lHip: point(0.63, 0.55),
    rHip: point(0.69, 0.56),
    // Thighs forward and spread (far knee up, near knee low), shins down.
    // Knees used to sit almost on the hips, so the shins read as the whole leg.
    lKnee: point(0.42, 0.5),
    rKnee: point(0.44, 0.63),
    lAnkle: point(0.4, 0.68),
    rAnkle: point(0.42, 0.82),
  };
  const giver: StickSkeleton = {
    facing: 'right',
    // Head between her knees at her pelvis height.
    head: point(0.58, 0.55),
    neck: point(0.5, 0.57),
    pelvis: point(0.33, 0.71),
    lShoulder: point(0.46, 0.55),
    rShoulder: point(0.52, 0.6),
    // Hands on her outer thighs — clear of his own mouth.
    lElbow: point(0.5, 0.47),
    rElbow: point(0.53, 0.68),
    lWrist: point(0.56, 0.45),
    rWrist: point(0.58, 0.64),
    lHip: point(0.31, 0.71),
    rHip: point(0.35, 0.72),
    // Knees on the floor line, shins back along it.
    lKnee: point(0.33, 0.9),
    rKnee: point(0.39, 0.91),
    lAnkle: point(0.17, 0.92),
    rAnkle: point(0.23, 0.93),
  };
  return [receiver, giver];
}

/** Solo masturbation Image 3 stance kinds — one adult, hand toward pelvis. */
export type SoloMasturbationPoseKind =
  'on_back' | 'side_lying' | 'prone' | 'kneeling' | 'all_fours' | 'standing' | 'lean' | 'seated';

/**
 * Classify solo self-touch stance from beat/scene text.
 * Used for Image 3 wireframes so every common masturbation pose has a dedicated layout.
 */
export function resolveSoloMasturbationPoseKind(
  sceneText: string | null | undefined
): SoloMasturbationPoseKind {
  const text = sceneText?.trim() || '';
  if (
    /\b(all\s+fours|on\s+(?:her|his|their)\s+hands\s+and\s+knees|bent\s+over|ass[- ]up|hips\s+high|looking\s+back)\b/i.test(
      text
    )
  ) {
    return 'all_fours';
  }
  if (
    /\b(face[- ]down|prone|on\s+(?:her|his|their)\s+stomach|lying\s+on\s+(?:her|his|their)\s+front|grinding\s+into\s+the\s+mattress)\b/i.test(
      text
    )
  ) {
    return 'prone';
  }
  if (
    /\b(side[- ]lying|on\s+(?:her|his|their)\s+side|curled\s+on\s+(?:her|his|their)\s+side|top\s+knee)\b/i.test(
      text
    )
  ) {
    return 'side_lying';
  }
  if (
    (/\bon\s+(?:her|his|their)\s+back\b|\blying\b|\breclin|\bsupine\b|\bankles?\s+near\s+(?:her|his|their)\s+shoulders\b/i.test(
      text
    ) ||
      /\bknees\s+pulled\s+up\b/i.test(text)) &&
    !/\bkneel|sit(?:ting)?\s+on\s+the\s+(?:bed\s+)?edge|lean|side|stomach|prone|all\s+fours|windowsill|pillow/i.test(
      text
    )
  ) {
    return 'on_back';
  }
  if (/\bkneel|riding\s+her\s+own\s+hand\b/i.test(text)) {
    return 'kneeling';
  }
  if (
    /\b(sink|counter|lean(?:ing)?\s+(?:on|against)|against\s+the\s+(?:sink|counter|wall)|windowsill|straddl(?:e|ing)\s+(?:a\s+)?(?:bathroom\s+)?sink|minibar)\b/i.test(
      text
    )
  ) {
    return 'lean';
  }
  if (
    /\b(standing|shower|pressed\s+to\s+the\s+wall|hallway\s+wall|upright)\b/i.test(text) &&
    !/\bsit|kneel|couch|chair|bed\s+edge|pillow|windowsill\b/i.test(text)
  ) {
    return 'standing';
  }
  if (
    /\b(astride|straddl(?:e|ing)\s+(?:a\s+)?pillow|bed\s+edge|couch|reclining|stool)\b/i.test(text)
  ) {
    return 'seated';
  }
  return 'seated';
}

function plantSoloSelfTouchHands(body: StickSkeleton): StickSkeleton {
  // One fingering wrist on the vulva midline; the other rests low on the hip with
  // a clear shoulder→elbow→wrist chain. Two mid-vulva wrists often spawn a ghost
  // covering pair on the chest in Rapid Edit (four-hand softcore).
  // Elbows sit on that chain. Parking them on the pelvis made the upper arm
  // as long as the whole torso.
  body.rWrist = point(body.pelvis.x + 0.01, body.pelvis.y + 0.15);
  body.lWrist = point(body.pelvis.x - 0.14, body.pelvis.y + 0.06);
  body.rElbow = point(
    body.rShoulder.x + (body.rWrist.x - body.rShoulder.x) * 0.55,
    body.rShoulder.y + (body.rWrist.y - body.rShoulder.y) * 0.55
  );
  body.lElbow = point(
    body.lShoulder.x + (body.lWrist.x - body.lShoulder.x) * 0.55,
    body.lShoulder.y + (body.lWrist.y - body.lShoulder.y) * 0.55
  );
  body.lShoulder = point(body.lShoulder.x, Math.min(body.lShoulder.y + 0.03, body.pelvis.y - 0.06));
  body.rShoulder = point(body.rShoulder.x, Math.min(body.rShoulder.y + 0.03, body.pelvis.y - 0.06));
  return body;
}

/**
 * Where the recipe's words put her second hand (rapid-duo-recipe.ts soloHands): on her raised knee
 * on her back, on her breast kneeling or standing; elsewhere (braced, under her head, on a toy, in
 * the sheets) the pose's own drawing stands. Kept in step with soloHands.
 */
export function soloSecondHand(
  kind: SoloMasturbationPoseKind,
  text: string
): 'breast' | 'knee' | null {
  if (
    /\b(?:dildo|vibrator|toy|wand)\b|\bfist\s+in\s+the\s+sheets\b|\breach(?:es|ing)?\s+back\b/i.test(
      text
    )
  ) {
    return null;
  }
  if (kind === 'on_back') return 'knee';
  if (kind === 'kneeling' || kind === 'standing' || kind === 'lean') return 'breast';
  return null;
}

/**
 * Her second wrist on her breast (upper torso), the elbow bent out beside her ribs. The drawing
 * used to rest it on her hip while the words said breast, and Rapid drew both: a third hand.
 */
function secondHandOnBreast(body: StickSkeleton): StickSkeleton {
  const tx = body.pelvis.x - body.neck.x;
  const ty = body.pelvis.y - body.neck.y;
  const lying = Math.abs(ty) < Math.abs(tx);
  // Lying (side view): the breast is on top of the torso line; upright: to her left of centre.
  const off = lying
    ? { x: 0, y: -0.03 }
    : { x: body.lShoulder.x < body.neck.x ? -0.04 : 0.04, y: 0 };
  body.lWrist = point(body.neck.x + tx * 0.3 + off.x, body.neck.y + ty * 0.3 + off.y);
  body.lElbow = point(
    body.lShoulder.x + tx * 0.38 + off.x * 1.8,
    body.lShoulder.y + ty * 0.38 + (lying ? 0.04 : 0)
  );
  return body;
}

/** Her second wrist on her raised (left) knee, the elbow halfway — on her back, as the words say. */
function secondHandOnKnee(body: StickSkeleton): StickSkeleton {
  body.lWrist = point(body.lKnee.x + 0.01, body.lKnee.y + 0.02);
  body.lElbow = point(
    (body.lShoulder.x + body.lWrist.x) / 2,
    (body.lShoulder.y + body.lWrist.y) / 2 - 0.03
  );
  return body;
}

/** One-adult self-touch wireframes — expressive stances, not polite pin-ups. */
function synthesizeSoloMasturbationFigure(
  seed: number,
  sceneText: string | null | undefined
): StickSkeleton {
  const body = synthesizeSoloMasturbationBody(seed, sceneText);
  const hand = soloSecondHand(resolveSoloMasturbationPoseKind(sceneText), sceneText?.trim() || '');
  return hand === 'breast'
    ? secondHandOnBreast(body)
    : hand === 'knee'
      ? secondHandOnKnee(body)
      : body;
}

function synthesizeSoloMasturbationBody(
  seed: number,
  sceneText: string | null | undefined
): StickSkeleton {
  const kind = resolveSoloMasturbationPoseKind(sceneText);
  const text = sceneText?.trim() || '';

  if (kind === 'on_back') {
    const body = lyingFigure(seed, { cx: 0.5, cy: 0.54, facing: 1, salt: 11 });
    // Knees up / ankles high so Edit reads open thighs, not a flat nap.
    const legsHigh = /\bankles?\s+near|knees\s+pulled\s+up|shoulders\b/i.test(text);
    body.lKnee = point(body.pelvis.x - 0.12, body.pelvis.y - (legsHigh ? 0.22 : 0.14));
    body.rKnee = point(body.pelvis.x + 0.14, body.pelvis.y - (legsHigh ? 0.2 : 0.12));
    body.lAnkle = point(body.pelvis.x - 0.08, body.pelvis.y - (legsHigh ? 0.32 : 0.18));
    body.rAnkle = point(body.pelvis.x + 0.16, body.pelvis.y - (legsHigh ? 0.3 : 0.16));
    body.head = point(body.head.x, body.head.y + 0.03);
    return plantSoloSelfTouchHands(body);
  }

  if (kind === 'side_lying') {
    const body = lyingFigure(seed, { cx: 0.48, cy: 0.5, facing: 1, salt: 51 });
    body.lKnee = point(body.pelvis.x + 0.14, body.pelvis.y - 0.08);
    body.rKnee = point(body.pelvis.x + 0.22, body.pelvis.y + 0.06);
    body.lAnkle = point(body.pelvis.x + 0.28, body.pelvis.y - 0.06);
    body.rAnkle = point(body.pelvis.x + 0.34, body.pelvis.y + 0.08);
    body.head = point(body.head.x - 0.02, body.head.y + 0.02);
    return plantSoloSelfTouchHands(body);
  }

  if (kind === 'prone') {
    const body = lyingFigure(seed, { cx: 0.5, cy: 0.48, facing: -1, salt: 61 });
    body.head = point(body.head.x + 0.04, body.head.y + 0.02);
    body.pelvis = point(body.pelvis.x, body.pelvis.y - 0.04);
    body.lHip = point(body.pelvis.x - 0.04, body.pelvis.y);
    body.rHip = point(body.pelvis.x + 0.04, body.pelvis.y);
    body.lKnee = point(body.pelvis.x - 0.06, body.pelvis.y + 0.12);
    body.rKnee = point(body.pelvis.x + 0.08, body.pelvis.y + 0.12);
    // Keep the shins when the knees come in. Leaving the ankles out made a shin the whole leg.
    body.lAnkle = point(body.lKnee.x - 0.02, body.lKnee.y + 0.12);
    body.rAnkle = point(body.rKnee.x + 0.02, body.rKnee.y + 0.12);
    return plantSoloSelfTouchHands(body);
  }

  if (kind === 'kneeling') {
    const body = uprightFigure(seed, {
      cx: 0.5,
      base: 'kneel',
      salt: 21,
      // Forward/down arms before plant — 'hold' leaves shoulders reading as a raised gesture.
      arms: 'forward',
      lean: 0.18,
    });
    // Head tipped back / down — never a polite camera-facing pin-up with raised hands.
    body.head = point(body.head.x + 0.05, body.head.y - 0.08);
    body.neck = point(body.neck.x + 0.03, body.neck.y - 0.03);
    body.lKnee = point(body.lKnee.x - 0.1, body.lKnee.y);
    body.rKnee = point(body.rKnee.x + 0.1, body.rKnee.y);
    body.pelvis = point(body.pelvis.x, body.pelvis.y + 0.03);
    // One fingering wrist deep on the vulva; other on the hip (clear arm chains).
    const planted = plantSoloSelfTouchHands(body);
    planted.lShoulder = point(
      planted.lShoulder.x,
      Math.min(planted.lShoulder.y + 0.04, planted.pelvis.y - 0.08)
    );
    planted.rShoulder = point(
      planted.rShoulder.x,
      Math.min(planted.rShoulder.y + 0.04, planted.pelvis.y - 0.08)
    );
    planted.rWrist = point(planted.pelvis.x + 0.01, planted.pelvis.y + 0.17);
    planted.lWrist = point(planted.pelvis.x - 0.15, planted.pelvis.y + 0.07);
    planted.rElbow = point(planted.pelvis.x + 0.06, planted.pelvis.y + 0.07);
    planted.lElbow = point(planted.pelvis.x - 0.13, planted.pelvis.y - 0.01);
    return planted;
  }

  if (kind === 'all_fours') {
    const body = bentForwardFigure(seed, 0.5, 71);
    body.head = point(body.head.x - 0.04, body.head.y - 0.02);
    body.pelvis = point(body.pelvis.x + 0.02, body.pelvis.y - 0.04);
    return plantSoloSelfTouchHands(body);
  }

  if (kind === 'lean') {
    return plantSoloSelfTouchHands(
      uprightFigure(seed, {
        cx: 0.48,
        base: 'stand',
        salt: 31,
        arms: 'forward',
        lean: 0.28,
      })
    );
  }

  if (kind === 'standing') {
    const body = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 81,
      arms: 'forward',
      lean: 0.1,
    });
    body.lKnee = point(body.lKnee.x - 0.06, body.lKnee.y - 0.04);
    body.lAnkle = point(body.lAnkle.x - 0.04, body.lAnkle.y);
    return plantSoloSelfTouchHands(body);
  }

  // Seated / couch / bed edge / windowsill / pillow — open thighs, lean back.
  const bedEdge =
    /\bbed\s+edge|edge\s+of\s+the\s+bed|sitting\s+on\s+the\s+edge|leaning\s+back\b/i.test(text);
  const body = uprightFigure(seed, {
    cx: 0.5,
    base: 'sit',
    salt: bedEdge ? 41 : 1,
    arms: 'forward',
    lean: bedEdge ? -0.12 : 0.08,
  });
  body.lKnee = point(body.lKnee.x - 0.07, body.lKnee.y);
  body.rKnee = point(body.rKnee.x + 0.08, body.rKnee.y);
  body.lAnkle = point(body.lAnkle.x - 0.05, body.lAnkle.y);
  body.rAnkle = point(body.rAnkle.x + 0.06, body.rAnkle.y);
  // Tip the head back / away from the lens — seated softcore defaults to camera stare.
  body.head = point(body.head.x + 0.03, body.head.y - (bedEdge ? 0.04 : 0.05));
  body.neck = point(body.neck.x + 0.01, body.neck.y - 0.02);
  return plantSoloSelfTouchHands(body);
}

/**
 * Rider kneels astride the partner's head with a real torso. Dropping a kneel's
 * pelvis onto its own neck made every limb many times the torso.
 */
function facesitFigures(seed: number): StickSkeleton[] {
  const rider: StickSkeleton = {
    head: point(0.42, 0.1),
    neck: point(0.42, 0.18),
    pelvis: point(0.42, 0.4),
    lShoulder: point(0.34, 0.22),
    rShoulder: point(0.5, 0.22),
    lElbow: point(0.32, 0.32),
    rElbow: point(0.52, 0.32),
    lWrist: point(0.34, 0.4),
    rWrist: point(0.5, 0.4),
    lHip: point(0.38, 0.4),
    rHip: point(0.46, 0.4),
    lKnee: point(0.28, 0.56),
    rKnee: point(0.56, 0.56),
    lAnkle: point(0.24, 0.72),
    rAnkle: point(0.6, 0.72),
  };
  const lying = lyingFigure(seed, { cx: 0.58, cy: 0.62, facing: 1, salt: 40 });
  const bottom = translateStick(lying, 0.34 - lying.head.x, 0.56 - lying.head.y);
  return [rider, bottom];
}

export function synthesizeIntimateStickFigures(intent: PoseGuideIntent): StickSkeleton[] {
  const layout = intent.intimate ?? 'generic';
  const seed = intent.seed;
  const wantTrio = intent.people >= 3;
  const swapLead = intimateLeadPrefersSecondRole(intent.sceneText, layout);
  const pairOrTrio = (pair: StickSkeleton[]) => {
    const ordered = pair.length >= 2 ? withLeadFirst([pair[0]!, pair[1]!], swapLead) : pair;
    const rest = pair.length > 2 ? pair.slice(2) : [];
    return separateIntimateFigures(
      wantTrio ? withThird([...ordered, ...rest], seed) : [...ordered, ...rest]
    );
  };

  if (layout === 'solo') {
    return [synthesizeSoloMasturbationFigure(seed, intent.sceneText)];
  }

  if (layout === 'missionary') {
    // Hips stacked, a small step apart so the two bodies stay readable.
    // The old centers were shifted along the bed, so his hips sat on her thighs.
    const bottom = lyingFigure(seed, { cx: 0.46, cy: 0.58, facing: 1, salt: 40 });
    let top = lyingFigure(seed, { cx: 0.46, cy: 0.36, facing: 1, salt: 80 });
    top = nestPelvis(top, bottom, 0.03, -INTIMATE_HIP_GAP);
    top = plantHandsOnPartner(top, bottom, { toward: 'hips' });
    return pairOrTrio([bottom, top]);
  }

  if (layout === 'mating_press') {
    const bottom = legsRaisedBottom(seed, 40);
    let top = lyingFigure(seed, { cx: 0.5, cy: 0.4, facing: 1, salt: 80 });
    // Hips meet; head stays toward her shoulders. Fixed knees on the old
    // lying figure crossed her torso instead of falling between her thighs.
    // As close as the separator allows. 0.26 left his hips up at her knees.
    top = nestPelvis(top, bottom, -0.02, -INTIMATE_HIP_GAP);
    top.lHip = point(top.pelvis.x - 0.03, top.pelvis.y);
    top.rHip = point(top.pelvis.x + 0.03, top.pelvis.y);
    top.lKnee = point(top.pelvis.x - 0.04, top.pelvis.y + 0.16);
    top.rKnee = point(top.pelvis.x + 0.06, top.pelvis.y + 0.18);
    top.lAnkle = point(top.lKnee.x - 0.02, top.lKnee.y + 0.12);
    top.rAnkle = point(top.rKnee.x + 0.02, top.rKnee.y + 0.12);
    // One hand on her chest, the other on his hip. Reaching both wrists to the
    // chest put an elbow on the other shoulder in this side view.
    const chest = point(
      (bottom.neck.x + bottom.pelvis.x) / 2,
      (bottom.neck.y + bottom.pelvis.y) / 2
    );
    top.lWrist = point(top.lHip.x - 0.04, top.lHip.y + 0.05);
    top.rWrist = chest;
    top.lElbow = point(top.lShoulder.x - 0.06, (top.lShoulder.y + top.lWrist.y) / 2);
    top.rElbow = point(top.rShoulder.x + 0.08, (top.rShoulder.y + top.rWrist.y) / 2);
    return pairOrTrio([bottom, top]);
  }

  if (layout === 'straddle') {
    // Lead (black / Image 1) is the rider when the beat is "name straddles partner".
    // Keep pelvis centers farther apart so Edit doesn't fuse into one hip mass.
    // One contact wrist only — two planted wrists often become ghost hands on Edit.
    const bottom = lyingFigure(seed, { cx: 0.34, cy: 0.64, facing: 1, salt: 40 });
    const rider = riderOnPelvis(seed, { cx: 0.64, salt: 2 });
    rider.head = point(0.66, 0.12);
    rider.neck = point(0.64, 0.2);
    const top = seatRiderOnHips(rider, bottom);
    // One hand on his chest.
    top.rWrist = point(
      (bottom.neck.x + bottom.pelvis.x) / 2,
      (bottom.neck.y + bottom.pelvis.y) / 2 - 0.02
    );
    top.lWrist = point(top.lHip.x - 0.05, top.lHip.y - 0.02);
    top.rElbow = point((top.rShoulder.x + top.rWrist.x) / 2, (top.rShoulder.y + top.rWrist.y) / 2);
    top.lElbow = point((top.lShoulder.x + top.lWrist.x) / 2, (top.lShoulder.y + top.lWrist.y) / 2);
    return pairOrTrio([top, bottom]);
  }

  if (layout === 'reverse_straddle') {
    const bottom = lyingFigure(seed, { cx: 0.34, cy: 0.64, facing: 1, salt: 40 });
    const rider = riderOnPelvis(seed, { cx: 0.64, facingAway: true, salt: 2 });
    rider.head = point(0.68, 0.12);
    rider.neck = point(0.66, 0.2);
    const top = seatRiderOnHips(rider, bottom, { facingAway: true });
    top.facing = 'back';
    // One contact wrist only (same ghost-hand risk as face-to-face straddle).
    top.lWrist = point(bottom.pelvis.x + 0.02, bottom.pelvis.y - 0.04);
    top.rWrist = point(top.rHip.x + 0.05, top.rHip.y - 0.02);
    top.lElbow = point((top.lShoulder.x + top.lWrist.x) / 2, (top.lShoulder.y + top.lWrist.y) / 2);
    top.rElbow = point((top.rShoulder.x + top.rWrist.x) / 2, (top.rShoulder.y + top.rWrist.y) / 2);
    return pairOrTrio([top, bottom]);
  }

  if (layout === 'prone') {
    const bottom = lyingFigure(seed, { cx: 0.42, cy: 0.58, facing: 1, salt: 40 });
    bottom.head = point(0.24, 0.54);
    bottom.neck = point(0.32, 0.56);
    let top = lyingFigure(seed, { cx: 0.42, cy: 0.36, facing: 1, salt: 90 });
    // Along her back, hips over hips. The old top was shifted toward her knees.
    top = nestPelvis(top, bottom, 0.02, -INTIMATE_HIP_GAP);
    // Face-down, seen from above: back-of-head keypoints, not two faces up at the camera.
    bottom.facing = 'back';
    top.facing = 'back';
    return pairOrTrio([bottom, top]);
  }

  if (layout === 'spoon') {
    // Parallel, hips in line. Shifting the front body toward the feet put their face on the back hips.
    const back = lyingFigure(seed, { cx: 0.42, cy: 0.4, facing: 1, salt: 40 });
    let front = lyingFigure(seed, { cx: 0.42, cy: 0.62, facing: 1, salt: 90 });
    front = nestPelvis(front, back, 0.02, INTIMATE_HIP_GAP);
    return pairOrTrio([back, front]);
  }

  if (layout === 'scissors') {
    // Rapid can't draw scissoring, so the recipe renders scissors as missionary
    // (rapid-duo-recipe.ts) — draw that, so words and map agree.
    return synthesizeIntimateStickFigures({ ...intent, intimate: 'missionary' });
  }

  if (layout === 'sixty_nine') {
    // Offset so each head lies at the other's hips. The old centers met
    // pelvis-to-pelvis, which is head-to-feet.
    const top = lyingFigure(seed, { cx: 0.52, cy: 0.44, facing: 1, salt: 40 });
    const bottom = lyingFigure(seed, { cx: 0.46, cy: 0.56, facing: -1, salt: 90 });
    return pairOrTrio([top, bottom]);
  }

  if (layout === 'afterglow') {
    const a = lyingFigure(seed, { cx: 0.38, cy: 0.5, facing: 1, salt: 40 });
    const b = lyingFigure(seed, { cx: 0.6, cy: 0.46, facing: -1, salt: 80 });
    a.lWrist = point(0.48, 0.44);
    b.rWrist = point(0.5, 0.46);
    return pairOrTrio([a, b]);
  }

  if (layout === 'bent') {
    const scene = intent.sceneText || '';
    if (
      /\b(chair|ergonomic)\b/i.test(scene) &&
      /\b(hunch(?:ed|ing)?|bent\s+over|lean(?:s|ing)?\s+over|over\s+the|arms?\s+locked\s+around)\b/i.test(
        scene
      )
    ) {
      return pairOrTrio(chairBentFigures());
    }
    if (intimateTextImpliesCabinetDrawer(scene)) {
      return pairOrTrio(cabinetDrawerFigures());
    }
    // Standing rear-entry (railing, ledge, pier) is a standing bend, not all fours — same as the
    // prompt recipe, so the guide and the words agree.
    if (intimateTextImpliesSurfaceBent(scene) || intimateTextImpliesStandingRear(scene)) {
      return pairOrTrio(
        deskBentFigures({
          throatGrab: /\bthroat\b/i.test(scene),
        })
      );
    }
    // On all fours (the recipe's bed / rug rear entry): the old map stood her bent over.
    return pairOrTrio(allFoursFigures());
  }

  if (layout === 'facesit') {
    // Lead kneels astride; partner lies under (black stick = Image 1).
    return pairOrTrio(facesitFigures(seed));
  }

  if (layout === 'oral') {
    const scene = intent.sceneText || '';
    // Receiver seated on the edge, giver kneeling between her knees — what the Rapid recipe says
    // for a couch / bed (and every 69 / face-sit fallback).
    if (oralReceiverSeated(scene)) {
      return pairOrTrio(seatedOralFigures());
    }
    // Both kneeling: receiver upright on knees (optionally elevated on a bench);
    // giver kneeling lower BESIDE toward pelvis — never behind bent-over.
    const onBench = /\b(piano\s+bench|piano\s+stool|bench)\b/i.test(scene);
    const receiver = uprightFigure(seed, {
      cx: 0.58,
      base: 'kneel',
      salt: 1,
      arms: 'hold',
      lean: -0.08,
    });
    if (onBench) {
      // Knees up on cushion height; torso stays upright (not draped over a lid).
      receiver.head = point(0.58, 0.22);
      receiver.neck = point(0.58, 0.28);
      receiver.pelvis = point(0.58, 0.48);
      receiver.lHip = point(0.52, 0.48);
      receiver.rHip = point(0.64, 0.48);
      receiver.lKnee = point(0.5, 0.58);
      receiver.rKnee = point(0.66, 0.58);
      receiver.lAnkle = point(0.48, 0.7);
      receiver.rAnkle = point(0.68, 0.7);
    } else {
      // Knees a step below the hips this kneel actually drew. A fixed height of
      // 0.72 sat on those hips and collapsed a thigh.
      receiver.lKnee = point(receiver.lHip.x, receiver.lHip.y + 0.14);
      receiver.rKnee = point(receiver.rHip.x, receiver.rHip.y + 0.14);
      receiver.lAnkle = point(receiver.lKnee.x, Math.min(receiver.lKnee.y + 0.14, 0.94));
      receiver.rAnkle = point(receiver.rKnee.x, Math.min(receiver.rKnee.y + 0.14, 0.94));
    }
    const giver = uprightFigure(seed, {
      cx: 0.36,
      base: 'kneel',
      salt: 2,
      arms: 'forward',
      lean: 0.4,
    });
    // Mouth on the receiver's pelvis. A fixed head height landed on the stomach,
    // and the separator then pushed it toward the face.
    const mouth = point(receiver.pelvis.x - 0.06, receiver.pelvis.y + 0.02);
    giver.head = mouth;
    giver.pelvis = point(mouth.x - 0.26, Math.min(mouth.y + 0.14, 0.74));
    const along = (t: number) =>
      point(
        giver.pelvis.x + (mouth.x - giver.pelvis.x) * t,
        giver.pelvis.y + (mouth.y - giver.pelvis.y) * t
      );
    // Neck near the mouth so the torso is the body. Shoulders sit back on that torso —
    // at the neck they landed on the hands, which are on her thighs.
    giver.neck = along(0.72);
    const shoulder = along(0.48);
    giver.lShoulder = point(shoulder.x - 0.08, shoulder.y + 0.06);
    giver.rShoulder = point(shoulder.x + 0.06, shoulder.y - 0.02);
    giver.lHip = point(giver.pelvis.x - 0.04, giver.pelvis.y);
    giver.rHip = point(giver.pelvis.x + 0.04, giver.pelvis.y);
    giver.lKnee = point(giver.lHip.x - 0.02, giver.lHip.y + 0.12);
    giver.rKnee = point(giver.rHip.x + 0.02, giver.rHip.y + 0.12);
    giver.lAnkle = point(giver.lKnee.x, Math.min(giver.lKnee.y + 0.12, 0.94));
    giver.rAnkle = point(giver.rKnee.x, Math.min(giver.rKnee.y + 0.12, 0.94));
    // Wrists on outer thighs — never near the giver's own mouth (Edit reads that as hand-in-mouth).
    const thighY = receiver.pelvis.y + 0.06;
    giver.lWrist = point(receiver.lHip.x - 0.05, thighY);
    giver.rWrist = point(receiver.rHip.x + 0.05, thighY);
    giver.lElbow = point(
      (giver.lShoulder.x + giver.lWrist.x) / 2,
      (giver.lShoulder.y + giver.lWrist.y) / 2
    );
    giver.rElbow = point(
      (giver.rShoulder.x + giver.rWrist.x) / 2,
      (giver.rShoulder.y + giver.rWrist.y) / 2
    );
    giver.facing = 'right';
    return pairOrTrio([receiver, giver]);
  }

  if (layout === 'kneeling') {
    // The recipe kneels them face to face; the old map stood them side by side facing the camera.
    return pairOrTrio(kneelingFaceToFaceFigures());
  }

  if (layout === 'lap') {
    // Lead (Image 1) is the one on the lap — "sitting on his lap" is the Cast's pose.
    // Built as two whole seated bodies. Moving only the lap pelvis and the seat knees
    // left a stub torso, a thigh of length zero, and a head pulled off the neck.
    return pairOrTrio(lapSeatedFigures());
  }

  if (layout === 'wall') {
    // Hard-coded full-height standing wall press — uprightFigure reads too soft/crouched
    // and face-close heads were getting interpreted as a floor kneel kiss.
    const scene = intent.sceneText || '';
    return pairOrTrio(
      /\b(?:partner\s+behind|from\s+behind|window|glass)\b/i.test(scene)
        ? standingFromBehindFigures()
        : wallFaceToFaceFigures()
    );
  }

  if (layout === 'lift') {
    const scene = intent.sceneText || '';
    if (/\b(chaise|daybed|fainting\s+couch)\b/i.test(scene)) {
      return pairOrTrio(chaiseLowerFigures());
    }
    const carrier = uprightFigure(seed, {
      cx: 0.48,
      base: 'stand',
      salt: 1,
      arms: 'hold',
      lean: 0.05,
    });
    const lifted = uprightFigure(seed, {
      cx: 0.52,
      base: 'stand',
      salt: 2,
      arms: 'hold',
      lean: -0.1,
    });
    // Elevate and wrap legs around carrier; arms around his neck.
    lifted.head = point(0.54, 0.1);
    lifted.neck = point(0.53, 0.18);
    lifted.pelvis = point(0.52, 0.4);
    lifted.lHip = point(0.48, 0.4);
    lifted.rHip = point(0.56, 0.4);
    lifted.lKnee = point(0.42, 0.48);
    lifted.rKnee = point(0.62, 0.48);
    lifted.lAnkle = point(0.4, 0.38);
    lifted.rAnkle = point(0.64, 0.38);
    lifted.lWrist = point(0.5, 0.14);
    lifted.rWrist = point(0.56, 0.14);
    lifted.lElbow = point(0.48, 0.22);
    lifted.rElbow = point(0.58, 0.22);
    // Carrier: hip grip + clit/hand at her front pelvis — not parked on chair arms.
    carrier.lWrist = point(0.5, 0.44);
    carrier.rWrist = point(0.54, 0.36);
    carrier.lElbow = point(0.46, 0.36);
    carrier.rElbow = point(0.54, 0.3);
    // Lead is the lifted body (black / Image 1) when the beat lifts the named character.
    return pairOrTrio([lifted, carrier]);
  }

  if (layout === 'standing') {
    // The recipe: she leans forward, hands braced, hips back; the partner close behind her.
    return pairOrTrio(standingFromBehindFigures());
  }

  if (layout === 'undress') {
    const a = uprightFigure(seed, {
      cx: 0.4,
      base: 'stand',
      salt: 1,
      arms: 'up',
      lean: 0.15,
    });
    if (intent.people <= 1) {
      return [a];
    }
    const b = uprightFigure(seed, {
      cx: 0.58,
      base: 'stand',
      salt: 2,
      arms: 'forward',
      lean: -0.15,
    });
    return pairOrTrio([a, b]);
  }

  // generic intimate — close facing pair (or trio cluster)
  if (intent.base === 'lie') {
    return pairOrTrio([
      lyingFigure(seed, { cx: 0.4, cy: 0.5, facing: 1, salt: 40 }),
      lyingFigure(seed, { cx: 0.58, cy: 0.48, facing: -1, salt: 80 }),
    ]);
  }
  const a = uprightFigure(seed, {
    cx: 0.38,
    base: intent.base === 'sit' ? 'sit' : 'stand',
    salt: 1,
    arms: 'hold',
    lean: 0.2,
  });
  const b = uprightFigure(seed, {
    cx: 0.58,
    base: intent.base === 'sit' ? 'sit' : 'stand',
    salt: 2,
    arms: 'hold',
    lean: -0.2,
  });
  return pairOrTrio([a, b]);
}

/**
 * Solo mid-action athletic silhouettes for Day Sport Image 3.
 * Joints are exaggerated so Edit reads sprint / swing / kick — not a standing pin-up.
 */
function synthesizeSportStickFigure(layout: SocialLayout, seed: number): StickSkeleton {
  const gymOrSkate = sportFigure(layout, seed);
  if (gymOrSkate) {
    return gymOrSkate;
  }
  switch (layout) {
    case 'sport_sprint': {
      const fig = uprightFigure(seed, {
        cx: 0.48,
        base: 'run',
        salt: 1,
        arms: 'forward',
        lean: 0.28,
      });
      fig.head = point(0.56, 0.12);
      fig.neck = point(0.52, 0.2);
      fig.lShoulder = point(0.4, 0.26);
      fig.rShoulder = point(0.58, 0.24);
      fig.lElbow = point(0.62, 0.3);
      fig.lWrist = point(0.7, 0.28);
      fig.rElbow = point(0.36, 0.36);
      fig.rWrist = point(0.3, 0.42);
      fig.pelvis = point(0.46, 0.48);
      fig.lHip = point(0.42, 0.48);
      fig.rHip = point(0.5, 0.48);
      fig.lKnee = point(0.34, 0.6);
      fig.rKnee = point(0.62, 0.58);
      fig.lAnkle = point(0.22, 0.84);
      fig.rAnkle = point(0.74, 0.8);
      return fig;
    }
    case 'sport_yoga_warrior': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'stand',
        salt: 2,
        arms: 'out',
        lean: 0,
      });
      fig.lAnkle = point(0.22, 0.88);
      fig.rAnkle = point(0.78, 0.88);
      fig.lKnee = point(0.3, 0.68);
      fig.rKnee = point(0.7, 0.66);
      fig.lElbow = point(0.22, 0.34);
      fig.lWrist = point(0.1, 0.34);
      fig.rElbow = point(0.78, 0.34);
      fig.rWrist = point(0.9, 0.34);
      return fig;
    }
    case 'sport_yoga_dog': {
      // Inverted-V: hips high, hands and feet planted.
      return {
        head: point(0.28, 0.58),
        neck: point(0.32, 0.52),
        pelvis: point(0.55, 0.28),
        lShoulder: point(0.34, 0.48),
        rShoulder: point(0.38, 0.5),
        lElbow: point(0.28, 0.62),
        rElbow: point(0.32, 0.64),
        lWrist: point(0.22, 0.82),
        rWrist: point(0.28, 0.84),
        lHip: point(0.52, 0.3),
        rHip: point(0.58, 0.3),
        lKnee: point(0.62, 0.52),
        rKnee: point(0.68, 0.54),
        lAnkle: point(0.7, 0.86),
        rAnkle: point(0.78, 0.86),
      };
    }
    case 'sport_cycle': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'sit',
        salt: 3,
        arms: 'forward',
        lean: 0.35,
      });
      fig.head = point(0.62, 0.18);
      fig.neck = point(0.56, 0.26);
      fig.pelvis = point(0.42, 0.52);
      fig.lShoulder = point(0.48, 0.3);
      fig.rShoulder = point(0.58, 0.32);
      fig.lElbow = point(0.62, 0.4);
      fig.rElbow = point(0.68, 0.42);
      fig.lWrist = point(0.72, 0.48);
      fig.rWrist = point(0.76, 0.5);
      fig.lKnee = point(0.36, 0.68);
      fig.rKnee = point(0.52, 0.7);
      fig.lAnkle = point(0.28, 0.86);
      fig.rAnkle = point(0.58, 0.88);
      return fig;
    }
    case 'sport_swing': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'walk',
        salt: 4,
        arms: 'out',
        lean: -0.15,
      });
      fig.lAnkle = point(0.38, 0.88);
      fig.rAnkle = point(0.62, 0.86);
      fig.lKnee = point(0.42, 0.66);
      fig.rKnee = point(0.58, 0.64);
      // Follow-through: arms across body high → low.
      fig.lElbow = point(0.58, 0.28);
      fig.lWrist = point(0.78, 0.22);
      fig.rElbow = point(0.52, 0.4);
      fig.rWrist = point(0.68, 0.48);
      return fig;
    }
    case 'sport_serve': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'reach',
        salt: 5,
        arms: 'up',
        lean: -0.08,
      });
      fig.lAnkle = point(0.4, 0.88);
      fig.rAnkle = point(0.6, 0.86);
      fig.lKnee = point(0.42, 0.7);
      fig.rKnee = point(0.58, 0.62);
      fig.rElbow = point(0.62, 0.18);
      fig.rWrist = point(0.64, 0.06);
      fig.lElbow = point(0.36, 0.36);
      fig.lWrist = point(0.32, 0.48);
      return fig;
    }
    case 'sport_forehand': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'walk',
        salt: 6,
        arms: 'out',
        lean: 0.2,
      });
      fig.lAnkle = point(0.32, 0.86);
      fig.rAnkle = point(0.64, 0.88);
      fig.lKnee = point(0.36, 0.64);
      fig.rKnee = point(0.58, 0.68);
      fig.rElbow = point(0.72, 0.32);
      fig.rWrist = point(0.88, 0.28);
      fig.lElbow = point(0.4, 0.4);
      fig.lWrist = point(0.36, 0.52);
      return fig;
    }
    case 'sport_jump_shot': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'jump',
        salt: 7,
        arms: 'up',
        lean: -0.05,
      });
      fig.pelvis = point(0.5, 0.42);
      fig.lAnkle = point(0.42, 0.72);
      fig.rAnkle = point(0.58, 0.7);
      fig.lKnee = point(0.44, 0.56);
      fig.rKnee = point(0.56, 0.54);
      fig.rElbow = point(0.58, 0.16);
      fig.rWrist = point(0.6, 0.04);
      fig.lElbow = point(0.42, 0.22);
      fig.lWrist = point(0.44, 0.12);
      return fig;
    }
    case 'sport_kick': {
      const fig = uprightFigure(seed, {
        cx: 0.42,
        base: 'run',
        salt: 8,
        arms: 'out',
        lean: -0.18,
      });
      // Support leg planted; kicking leg locked nearly horizontal — never a yoga-tree tuck.
      fig.lHip = point(0.36, 0.48);
      fig.lKnee = point(0.34, 0.7);
      fig.lAnkle = point(0.32, 0.92);
      fig.rHip = point(0.48, 0.46);
      fig.rKnee = point(0.78, 0.4);
      fig.rAnkle = point(0.98, 0.32);
      // Arms flung wide for balance — not resting on the bent knee.
      fig.lElbow = point(0.14, 0.28);
      fig.lWrist = point(0.02, 0.22);
      fig.rElbow = point(0.72, 0.22);
      fig.rWrist = point(0.9, 0.16);
      return fig;
    }
    case 'sport_throw': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'reach',
        salt: 9,
        arms: 'up',
        lean: 0.22,
      });
      fig.lAnkle = point(0.34, 0.88);
      fig.rAnkle = point(0.62, 0.84);
      fig.lKnee = point(0.38, 0.66);
      fig.rKnee = point(0.56, 0.6);
      fig.rElbow = point(0.7, 0.2);
      fig.rWrist = point(0.84, 0.1);
      fig.lElbow = point(0.36, 0.4);
      fig.lWrist = point(0.28, 0.5);
      return fig;
    }
    case 'sport_lunge': {
      const fig = uprightFigure(seed, {
        cx: 0.48,
        base: 'run',
        salt: 10,
        arms: 'forward',
        lean: 0.3,
      });
      fig.lAnkle = point(0.28, 0.88);
      fig.rAnkle = point(0.72, 0.86);
      fig.lKnee = point(0.34, 0.62);
      fig.rKnee = point(0.64, 0.7);
      // Blade arm extended long.
      fig.rElbow = point(0.7, 0.32);
      fig.rWrist = point(0.92, 0.3);
      fig.lElbow = point(0.36, 0.36);
      fig.lWrist = point(0.3, 0.28);
      return fig;
    }
    case 'sport_handstand': {
      // Vertical inversion: hands down, feet up.
      return {
        head: point(0.5, 0.72),
        neck: point(0.5, 0.64),
        pelvis: point(0.5, 0.32),
        lShoulder: point(0.42, 0.58),
        rShoulder: point(0.58, 0.58),
        lElbow: point(0.4, 0.72),
        rElbow: point(0.6, 0.72),
        lWrist: point(0.38, 0.88),
        rWrist: point(0.62, 0.88),
        lHip: point(0.46, 0.34),
        rHip: point(0.54, 0.34),
        lKnee: point(0.44, 0.18),
        rKnee: point(0.56, 0.18),
        lAnkle: point(0.42, 0.06),
        rAnkle: point(0.58, 0.06),
      };
    }
    case 'sport_pitch': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'walk',
        salt: 11,
        arms: 'up',
        lean: 0.18,
      });
      fig.lAnkle = point(0.4, 0.88);
      fig.rAnkle = point(0.58, 0.7);
      fig.rKnee = point(0.6, 0.48);
      fig.lKnee = point(0.42, 0.66);
      fig.rElbow = point(0.62, 0.2);
      fig.rWrist = point(0.66, 0.08);
      fig.lElbow = point(0.34, 0.42);
      fig.lWrist = point(0.28, 0.52);
      return fig;
    }
    case 'sport_stick': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'walk',
        salt: 12,
        arms: 'hold',
        lean: 0.15,
      });
      fig.lAnkle = point(0.36, 0.88);
      fig.rAnkle = point(0.64, 0.86);
      fig.lKnee = point(0.4, 0.68);
      fig.rKnee = point(0.6, 0.66);
      fig.lElbow = point(0.42, 0.4);
      fig.lWrist = point(0.48, 0.52);
      fig.rElbow = point(0.6, 0.38);
      fig.rWrist = point(0.7, 0.55);
      return fig;
    }
    case 'sport_block': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'walk',
        salt: 13,
        arms: 'forward',
        lean: -0.1,
      });
      fig.lAnkle = point(0.34, 0.88);
      fig.rAnkle = point(0.66, 0.88);
      fig.lKnee = point(0.38, 0.66);
      fig.rKnee = point(0.62, 0.66);
      fig.lElbow = point(0.36, 0.34);
      fig.lWrist = point(0.32, 0.26);
      fig.rElbow = point(0.58, 0.36);
      fig.rWrist = point(0.54, 0.28);
      return fig;
    }
    case 'sport_hurdle': {
      const fig = uprightFigure(seed, {
        cx: 0.48,
        base: 'run',
        salt: 14,
        arms: 'forward',
        lean: 0.22,
      });
      fig.lAnkle = point(0.28, 0.88);
      fig.lKnee = point(0.34, 0.66);
      // Lead leg high over the bar.
      fig.rHip = point(0.52, 0.44);
      fig.rKnee = point(0.7, 0.36);
      fig.rAnkle = point(0.86, 0.28);
      fig.lElbow = point(0.58, 0.3);
      fig.lWrist = point(0.68, 0.24);
      fig.rElbow = point(0.34, 0.38);
      fig.rWrist = point(0.28, 0.46);
      return fig;
    }
    case 'sport_slide': {
      // Low sideways slide — torso near ground, lead leg extended.
      return {
        head: point(0.62, 0.42),
        neck: point(0.56, 0.48),
        pelvis: point(0.4, 0.62),
        lShoulder: point(0.5, 0.5),
        rShoulder: point(0.58, 0.52),
        lElbow: point(0.42, 0.6),
        rElbow: point(0.64, 0.58),
        lWrist: point(0.36, 0.72),
        rWrist: point(0.72, 0.62),
        lHip: point(0.38, 0.62),
        rHip: point(0.44, 0.62),
        lKnee: point(0.28, 0.72),
        rKnee: point(0.62, 0.7),
        lAnkle: point(0.18, 0.86),
        rAnkle: point(0.84, 0.78),
      };
    }
    case 'sport_dunk': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'jump',
        salt: 15,
        arms: 'up',
        lean: -0.08,
      });
      fig.pelvis = point(0.5, 0.38);
      fig.lAnkle = point(0.44, 0.68);
      fig.rAnkle = point(0.56, 0.66);
      fig.lKnee = point(0.46, 0.52);
      fig.rKnee = point(0.54, 0.5);
      // Both arms fully overhead at the rim.
      fig.lElbow = point(0.44, 0.12);
      fig.lWrist = point(0.46, 0.02);
      fig.rElbow = point(0.56, 0.12);
      fig.rWrist = point(0.58, 0.02);
      return fig;
    }
    case 'sport_ski': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'walk',
        salt: 16,
        arms: 'out',
        lean: 0.35,
      });
      fig.lAnkle = point(0.3, 0.88);
      fig.rAnkle = point(0.58, 0.86);
      fig.lKnee = point(0.36, 0.68);
      fig.rKnee = point(0.52, 0.64);
      fig.pelvis = point(0.44, 0.5);
      fig.lElbow = point(0.32, 0.4);
      fig.lWrist = point(0.22, 0.52);
      fig.rElbow = point(0.62, 0.36);
      fig.rWrist = point(0.74, 0.44);
      return fig;
    }
    case 'sport_putt': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'crouch',
        salt: 17,
        arms: 'hold',
        lean: 0.12,
      });
      fig.lAnkle = point(0.4, 0.88);
      fig.rAnkle = point(0.6, 0.88);
      fig.lKnee = point(0.42, 0.7);
      fig.rKnee = point(0.58, 0.7);
      fig.pelvis = point(0.5, 0.56);
      fig.lElbow = point(0.44, 0.48);
      fig.lWrist = point(0.46, 0.58);
      fig.rElbow = point(0.56, 0.48);
      fig.rWrist = point(0.54, 0.58);
      return fig;
    }
    case 'sport_overhead': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'reach',
        salt: 18,
        arms: 'up',
        lean: -0.15,
      });
      fig.lAnkle = point(0.38, 0.88);
      fig.rAnkle = point(0.62, 0.86);
      fig.lKnee = point(0.4, 0.68);
      fig.rKnee = point(0.58, 0.64);
      fig.rElbow = point(0.58, 0.14);
      fig.rWrist = point(0.6, 0.02);
      fig.lElbow = point(0.36, 0.28);
      fig.lWrist = point(0.3, 0.2);
      return fig;
    }
    case 'sport_swim': {
      // Horizontal freestyle: head low, leading arm extended, trail arm recovering.
      return {
        head: point(0.72, 0.36),
        neck: point(0.66, 0.4),
        pelvis: point(0.38, 0.48),
        lShoulder: point(0.58, 0.38),
        rShoulder: point(0.62, 0.42),
        lElbow: point(0.78, 0.34),
        rElbow: point(0.48, 0.28),
        lWrist: point(0.9, 0.36),
        rWrist: point(0.4, 0.18),
        lHip: point(0.36, 0.46),
        rHip: point(0.4, 0.5),
        lKnee: point(0.28, 0.52),
        rKnee: point(0.24, 0.58),
        lAnkle: point(0.16, 0.5),
        rAnkle: point(0.12, 0.62),
      };
    }
    case 'sport_spike': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'jump',
        salt: 19,
        arms: 'up',
        lean: -0.1,
      });
      fig.pelvis = point(0.5, 0.4);
      fig.lAnkle = point(0.44, 0.7);
      fig.rAnkle = point(0.56, 0.68);
      fig.lKnee = point(0.46, 0.54);
      fig.rKnee = point(0.54, 0.52);
      // Hitting arm cocked high; guide hand out front.
      fig.rElbow = point(0.62, 0.12);
      fig.rWrist = point(0.68, 0.02);
      fig.lElbow = point(0.4, 0.22);
      fig.lWrist = point(0.36, 0.14);
      return fig;
    }
    case 'sport_box': {
      const fig = uprightFigure(seed, {
        cx: 0.48,
        base: 'run',
        salt: 20,
        arms: 'forward',
        lean: 0.12,
      });
      fig.lAnkle = point(0.36, 0.88);
      fig.rAnkle = point(0.58, 0.86);
      fig.lKnee = point(0.4, 0.68);
      fig.rKnee = point(0.54, 0.66);
      // Guard up — fists near chin/cheek.
      fig.lElbow = point(0.4, 0.36);
      fig.lWrist = point(0.46, 0.28);
      fig.rElbow = point(0.58, 0.34);
      fig.rWrist = point(0.62, 0.26);
      return fig;
    }
    case 'sport_surf': {
      const fig = uprightFigure(seed, {
        cx: 0.5,
        base: 'crouch',
        salt: 21,
        arms: 'out',
        lean: 0.28,
      });
      fig.pelvis = point(0.48, 0.52);
      fig.lAnkle = point(0.34, 0.86);
      fig.rAnkle = point(0.62, 0.84);
      fig.lKnee = point(0.4, 0.66);
      fig.rKnee = point(0.56, 0.64);
      fig.lElbow = point(0.32, 0.4);
      fig.lWrist = point(0.22, 0.46);
      fig.rElbow = point(0.68, 0.38);
      fig.rWrist = point(0.8, 0.42);
      return fig;
    }
    default: {
      return uprightFigure(seed, { cx: 0.5, base: 'run', salt: 1, arms: 'forward', lean: 0.2 });
    }
  }
}

/** Dedicated non-intimate social/action layouts — wireframe silhouettes only. */
export function synthesizeSocialStickFigures(intent: PoseGuideIntent): StickSkeleton[] {
  const layout = intent.social ?? 'hug';
  const seed = intent.seed;
  if (isSportSocialLayout(layout)) {
    return [synthesizeSportStickFigure(layout, seed)];
  }
  const companion = () =>
    uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.08 });

  // A two-person layout with one person allowed (Duo off, clothed moods) draws its solo cousin.
  if (isEverydayDuoLayout(layout) && intent.people <= 1) {
    const fallback = duoSoloFallback(layout);
    if (fallback && POSE_BASE_IDS.has(fallback)) {
      return [
        synthesizeStickSkeleton({ ...intent, base: fallback as PoseGuideBase, social: null }),
      ];
    }
    if (fallback) {
      return synthesizeSocialStickFigures({ ...intent, social: fallback as SocialLayout });
    }
  }

  // Upright gesture layouts keep a stated posture: "lying across the bed scrolling a phone" is a
  // lying figure, not a standing one with a phone. The gesture's hand goes to the face.
  if (
    intent.people <= 1 &&
    POSTURE_ADAPTS.has(layout) &&
    (intent.base === 'lie' ||
      intent.base === 'kneel' ||
      intent.base === 'crouch' ||
      (intent.base === 'sit' && !HAS_SEATED_DRAWING.has(layout)))
  ) {
    const body = synthesizeStickSkeleton({ ...intent, social: null });
    if (HAND_TO_FACE.has(layout)) {
      body.rWrist = point(body.head.x + 0.06, body.head.y + 0.05);
      body.rElbow = point(
        (body.rShoulder.x + body.rWrist.x) / 2 + 0.05,
        (body.rShoulder.y + body.rWrist.y) / 2 + 0.06
      );
    }
    return [body];
  }

  const drawn = everydayFigures({
    layout,
    people: intent.people,
    seed,
    base: intent.base,
    companion,
  });
  if (drawn) {
    return drawn;
  }
  const wantTrio = intent.people >= 3;
  const pairOrTrio = (pair: StickSkeleton[]) =>
    wantTrio
      ? [...pair, uprightFigure(seed, { cx: 0.82, base: 'stand', salt: 3, lean: -0.1 })]
      : pair;

  if (layout === 'climb') {
    // Nuclear climb — one foot up on a step, both hands high on rail.
    if (intent.people <= 1) {
      return [
        {
          head: point(0.5, 0.08),
          neck: point(0.48, 0.16),
          pelvis: point(0.46, 0.48),
          lShoulder: point(0.34, 0.2),
          rShoulder: point(0.62, 0.18),
          lElbow: point(0.3, 0.12),
          rElbow: point(0.68, 0.1),
          lWrist: point(0.28, 0.04),
          rWrist: point(0.72, 0.04),
          lHip: point(0.4, 0.48),
          rHip: point(0.54, 0.48),
          lKnee: point(0.42, 0.58),
          rKnee: point(0.6, 0.7),
          lAnkle: point(0.4, 0.68),
          rAnkle: point(0.62, 0.9),
        },
      ];
    }
    const climber = uprightFigure(seed, {
      cx: 0.5,
      base: 'reach',
      salt: 1,
      arms: 'up',
      lean: 0.08,
    });
    climber.lWrist = point(0.42, 0.14);
    climber.rWrist = point(0.58, 0.1);
    climber.lElbow = point(0.4, 0.26);
    climber.rElbow = point(0.56, 0.22);
    climber.lKnee = point(0.44, 0.58);
    climber.rKnee = point(0.58, 0.62);
    climber.lAnkle = point(0.42, 0.72);
    climber.rAnkle = point(0.6, 0.86);
    return pairOrTrio([
      climber,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'up', lean: -0.1 }),
    ]);
  }

  if (layout === 'phone') {
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 1,
      arms: 'forward',
      lean: -0.08,
    });
    // Phone hand raised toward face.
    figure.rElbow = point(0.58, 0.34);
    figure.rWrist = point(0.56, 0.26);
    figure.lElbow = point(0.4, 0.42);
    figure.lWrist = point(0.38, 0.52);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.7, base: 'stand', salt: 2, arms: 'down', lean: -0.05 }),
    ]);
  }

  if (layout === 'look_back') {
    const scene = intent.sceneText || '';
    const zipping = /\b(zip|unzip|twist(?:ing)?)\b/i.test(scene);
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 1,
      arms: zipping ? 'up' : 'hold',
      lean: 0.32,
    });
    // Twist: head toward camera over near shoulder; torso angled away from square-on.
    figure.head = point(0.4, 0.11);
    figure.neck = point(0.46, 0.2);
    figure.pelvis = point(0.54, 0.5);
    figure.lHip = point(0.48, 0.5);
    figure.rHip = point(0.58, 0.48);
    figure.lShoulder = point(0.36, 0.26);
    figure.rShoulder = point(0.58, 0.22);
    figure.lKnee = point(0.44, 0.66);
    figure.rKnee = point(0.6, 0.64);
    figure.lAnkle = point(0.4, 0.86);
    figure.rAnkle = point(0.66, 0.84);
    if (zipping) {
      // Both hands at mid-back zipper — not arms hanging at sides.
      figure.lElbow = point(0.42, 0.34);
      figure.rElbow = point(0.54, 0.32);
      figure.lWrist = point(0.46, 0.4);
      figure.rWrist = point(0.52, 0.38);
    } else {
      figure.lElbow = point(0.34, 0.38);
      figure.rElbow = point(0.62, 0.36);
      figure.lWrist = point(0.36, 0.48);
      figure.rWrist = point(0.6, 0.44);
    }
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.1 }),
    ]);
  }

  if (layout === 'stretch') {
    // Nuclear stretch — both wrists overhead + clear weight shift (narrow ankles read as stand).
    if (intent.people <= 1) {
      return [
        {
          head: point(0.5, 0.08),
          neck: point(0.48, 0.16),
          pelvis: point(0.46, 0.5),
          lShoulder: point(0.34, 0.2),
          rShoulder: point(0.62, 0.18),
          lElbow: point(0.26, 0.08),
          rElbow: point(0.72, 0.06),
          lWrist: point(0.22, 0.02),
          rWrist: point(0.78, 0.02),
          lHip: point(0.38, 0.5),
          rHip: point(0.54, 0.48),
          lKnee: point(0.3, 0.7),
          rKnee: point(0.64, 0.62),
          lAnkle: point(0.24, 0.9),
          rAnkle: point(0.72, 0.78),
        },
      ];
    }
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'reach',
      salt: 1,
      arms: 'up',
      lean: -0.04,
    });
    figure.lWrist = point(0.4, 0.08);
    figure.rWrist = point(0.6, 0.06);
    figure.lElbow = point(0.38, 0.2);
    figure.rElbow = point(0.62, 0.18);
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'wave') {
    // Nuclear solo wave — mild arm-raise on a stand still reads as Keep fashion plate.
    // High overhead wave + stepped weight + torso twist so Edit cannot freeze arms-at-sides.
    if (intent.people <= 1) {
      // A seat is drawn above (everydayFigures); these words put her on a ledge.
      const seatedWave = /\b(rail\s+ledge|hip\s+against)\b/i.test(intent.sceneText || '');
      if (seatedWave) {
        return [
          {
            head: point(0.52, 0.28),
            neck: point(0.5, 0.36),
            pelvis: point(0.48, 0.7),
            lShoulder: point(0.38, 0.38),
            rShoulder: point(0.62, 0.36),
            lElbow: point(0.34, 0.5),
            rElbow: point(0.72, 0.18),
            lWrist: point(0.4, 0.6),
            rWrist: point(0.8, 0.04),
            lHip: point(0.42, 0.7),
            rHip: point(0.54, 0.7),
            lKnee: point(0.4, 0.82),
            rKnee: point(0.66, 0.78),
            lAnkle: point(0.38, 0.92),
            rAnkle: point(0.72, 0.9),
          },
        ];
      }
      return [
        {
          head: point(0.5, 0.1),
          neck: point(0.48, 0.18),
          pelvis: point(0.46, 0.5),
          lShoulder: point(0.34, 0.22),
          rShoulder: point(0.62, 0.2),
          lElbow: point(0.28, 0.4),
          rElbow: point(0.74, 0.08),
          lWrist: point(0.32, 0.54),
          rWrist: point(0.82, 0.02),
          lHip: point(0.4, 0.5),
          rHip: point(0.54, 0.5),
          lKnee: point(0.34, 0.7),
          rKnee: point(0.64, 0.62),
          lAnkle: point(0.28, 0.9),
          rAnkle: point(0.72, 0.78),
        },
      ];
    }
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 1,
      arms: 'up',
      lean: 0.06,
    });
    figure.rElbow = point(0.66, 0.22);
    figure.rWrist = point(0.72, 0.1);
    figure.lElbow = point(0.4, 0.4);
    figure.lWrist = point(0.38, 0.52);
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'cross_arms') {
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 1,
      arms: 'crossed',
      lean: 0.04,
    });
    figure.lElbow = point(0.42, 0.36);
    figure.rElbow = point(0.58, 0.36);
    figure.lWrist = point(0.56, 0.4);
    figure.rWrist = point(0.44, 0.4);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'pockets') {
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 1,
      arms: 'hold',
      lean: 0.12,
    });
    figure.lElbow = point(0.4, 0.4);
    figure.rElbow = point(0.6, 0.4);
    figure.lWrist = point(0.44, 0.5);
    figure.rWrist = point(0.56, 0.5);
    figure.rAnkle = point(0.62, 0.86);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'drink') {
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 1,
      arms: 'hold',
      lean: -0.06,
    });
    // Mug / glass raised toward face.
    figure.rElbow = point(0.6, 0.34);
    figure.rWrist = point(0.56, 0.24);
    figure.lElbow = point(0.4, 0.42);
    figure.lWrist = point(0.38, 0.52);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'carry') {
    const figure = uprightFigure(seed, {
      cx: 0.48,
      base: 'walk',
      salt: 1,
      arms: 'hold',
      lean: 0.1,
    });
    // Bag on one side / shoulder strap pull.
    figure.lElbow = point(0.34, 0.4);
    figure.lWrist = point(0.32, 0.54);
    figure.rElbow = point(0.62, 0.36);
    figure.rWrist = point(0.66, 0.48);
    figure.lAnkle = point(0.34, 0.86);
    figure.rAnkle = point(0.6, 0.84);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.74, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'read') {
    // Seated is drawn above (everydayFigures), from the words' posture (withLayoutAsWritten).
    const figure = uprightFigure(seed, {
      cx: 0.5,
      base: 'stand',
      salt: 1,
      arms: 'hold',
      lean: 0.08,
    });
    // Head down toward book/page in hands.
    figure.head = point(0.48, 0.16);
    figure.neck = point(0.49, 0.24);
    figure.lElbow = point(0.4, 0.4);
    figure.rElbow = point(0.6, 0.4);
    figure.lWrist = point(0.46, 0.46);
    figure.rWrist = point(0.54, 0.46);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.72, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'rail') {
    const figure = uprightFigure(seed, {
      cx: 0.48,
      base: 'lean',
      salt: 1,
      arms: 'forward',
      lean: 0.18,
    });
    figure.lElbow = point(0.36, 0.36);
    figure.rElbow = point(0.58, 0.34);
    figure.lWrist = point(0.28, 0.4);
    figure.rWrist = point(0.7, 0.38);
    figure.rAnkle = point(0.58, 0.86);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.74, base: 'stand', salt: 2, arms: 'down', lean: -0.1 }),
    ]);
  }

  if (layout === 'point') {
    const figure = uprightFigure(seed, {
      cx: 0.48,
      base: 'stand',
      salt: 1,
      arms: 'forward',
      lean: 0.1,
    });
    figure.rElbow = point(0.62, 0.32);
    figure.rWrist = point(0.74, 0.26);
    figure.lElbow = point(0.4, 0.42);
    figure.lWrist = point(0.38, 0.52);
    if (intent.people <= 1) {
      return [figure];
    }
    return pairOrTrio([
      figure,
      uprightFigure(seed, { cx: 0.74, base: 'stand', salt: 2, arms: 'down', lean: -0.08 }),
    ]);
  }

  if (layout === 'hug') {
    const left = uprightFigure(seed, {
      cx: 0.44,
      base: 'stand',
      salt: 1,
      arms: 'hold',
      lean: 0.22,
    });
    const right = uprightFigure(seed, {
      cx: 0.56,
      base: 'stand',
      salt: 2,
      arms: 'hold',
      lean: -0.22,
    });
    // Arms wrap toward partner midsection.
    left.rElbow = point(0.5, 0.36);
    left.rWrist = point(0.56, 0.4);
    left.lElbow = point(0.42, 0.4);
    left.lWrist = point(0.5, 0.44);
    right.lElbow = point(0.5, 0.36);
    right.lWrist = point(0.44, 0.4);
    right.rElbow = point(0.58, 0.4);
    right.rWrist = point(0.5, 0.44);
    return pairOrTrio([left, right]);
  }

  if (layout === 'dance') {
    // Solo suggestive/vacation "dancing alone" must NOT draw a ballroom pair —
    // a second stick figure fights SOLO LOCK and Edit collapses to the Keep stand.
    if (intent.people <= 1) {
      // One of a few dance moves, the same one the prompt names (dance-move.ts). Gravity-defying
      // kicks (ankle above hip) make Qwen Edit abandon Image 3 and freeze the Outfit Keep
      // fashion stand; lifts stay readable but human.
      return [
        {
          head: point(0.5, 0.08),
          neck: point(0.48, 0.16),
          pelvis: point(0.44, 0.5),
          lShoulder: point(0.34, 0.2),
          rShoulder: point(0.62, 0.18),
          lHip: point(0.38, 0.5),
          rHip: point(0.52, 0.48),
          ...Object.fromEntries(
            Object.entries(DANCE_MOVE_LIMBS[danceMoveFor(intent.sceneText)]).map(([joint, at]) => [
              joint,
              point(at.x, at.y),
            ])
          ),
        } as StickSkeleton,
      ];
    }
    const lead = uprightFigure(seed, {
      cx: 0.42,
      base: 'walk',
      salt: 1,
      arms: 'out',
      lean: 0.15,
    });
    const follow = uprightFigure(seed, {
      cx: 0.58,
      base: 'walk',
      salt: 2,
      arms: 'hold',
      lean: -0.15,
    });
    // Ballroom frame: one arm out, one joined at mid.
    lead.lElbow = point(0.3, 0.34);
    lead.lWrist = point(0.22, 0.3);
    lead.rElbow = point(0.5, 0.36);
    lead.rWrist = point(0.54, 0.4);
    follow.rElbow = point(0.7, 0.34);
    follow.rWrist = point(0.78, 0.3);
    follow.lElbow = point(0.52, 0.36);
    follow.lWrist = point(0.48, 0.4);
    // Stagger feet for motion.
    lead.lAnkle = point(0.36, 0.86);
    lead.rAnkle = point(0.48, 0.84);
    follow.lAnkle = point(0.54, 0.84);
    follow.rAnkle = point(0.66, 0.86);
    return pairOrTrio([lead, follow]);
  }

  // fight / spar — opposed wide stance
  const left = uprightFigure(seed, {
    cx: 0.36,
    base: 'walk',
    salt: 1,
    arms: 'forward',
    lean: 0.25,
  });
  const right = uprightFigure(seed, {
    cx: 0.64,
    base: 'walk',
    salt: 2,
    arms: 'forward',
    lean: -0.25,
  });
  left.rElbow = point(0.46, 0.34);
  left.rWrist = point(0.52, 0.3);
  left.lElbow = point(0.3, 0.4);
  left.lWrist = point(0.28, 0.5);
  right.lElbow = point(0.54, 0.34);
  right.lWrist = point(0.48, 0.3);
  right.rElbow = point(0.7, 0.4);
  right.rWrist = point(0.72, 0.5);
  left.lAnkle = point(0.28, 0.86);
  left.rAnkle = point(0.42, 0.84);
  right.lAnkle = point(0.58, 0.84);
  right.rAnkle = point(0.72, 0.86);
  return pairOrTrio([left, right]);
}

/** Synthesize 1–3 stick figures laid out for the scene. */
export type SceneStickOptions = {
  forcePeople?: number;
  clothedUprightOnly?: boolean;
  allowIntimate?: boolean;
  /** Scene writer's structured pose; outranks the text read where it speaks. */
  pose?: ScenePoseSpec;
  /**
   * Reroll variant: 0 is the stable drawing; higher values reseed the layout and mirror it on
   * odd variants, so a retry tries a different body arrangement instead of the same one.
   */
  variant?: number;
  /** Draw the plain posture only — no everyday/sport layout (a layout Edit keeps ignoring). */
  plainPosture?: boolean;
  /**
   * When a layout is routed around, draw this base instead of the beat's. FLUX.2 Klein copies
   * the walk stride literally (a leg lifted sideways; a routed hug drew two people kicking knee
   * to knee 8/8), while a plain standing pair under the same "walking arm-in-arm" text walked
   * naturally with two people 8/8.
   */
  plainPostureBase?: 'stand';
  /** Two or more people: which side of the frame the lead (Cast) figure stands on. */
  leadSide?: 'left' | 'right';
  /** Where the lead looks (turns only the face keypoints). */
  look?: PoseLookChoice;
  /** Alone, looking at someone off frame (`look: partner`): past which edge (screen direction). */
  lookSide?: 'left' | 'right';
};

export type PoseLookChoice = 'camera' | 'away' | 'down' | 'partner';
export const POSE_LOOK_CHOICES: readonly PoseLookChoice[] = ['camera', 'away', 'down', 'partner'];

export function normalizePoseLookChoice(raw: unknown): PoseLookChoice | undefined {
  return typeof raw === 'string' && (POSE_LOOK_CHOICES as readonly string[]).includes(raw)
    ? (raw as PoseLookChoice)
    : undefined;
}

/**
 * The lead's face direction for a Look choice: away turns toward the nearer frame edge (off
 * camera), partner toward the other figure (away when solo).
 */
function leadGaze(
  figures: StickSkeleton[],
  look: PoseLookChoice,
  side?: 'left' | 'right'
): StickGaze {
  if (look === 'camera' || look === 'down') return look;
  const lead = figures[0]!;
  if (look === 'partner' && figures.length > 1) {
    return figures[1]!.pelvis.x < lead.pelvis.x ? 'left' : 'right';
  }
  // Alone, the one she talks to past the frame's edge the scene keeps them on (screen-sides.ts).
  if (look === 'partner' && side) return side;
  return lead.pelvis.x < 0.5 ? 'left' : 'right';
}

function applyLook(
  figures: StickSkeleton[],
  look: PoseLookChoice | undefined,
  side?: 'left' | 'right'
): StickSkeleton[] {
  if (!look || figures.length === 0) return figures;
  if (look === 'partner' && figures.length > 1) return turnTowardEachOther(figures);
  // Alone, talking to someone just off frame: turned their way (a single in a conversation).
  if (look === 'partner')
    return [turnToward(figures[0]!, leadGaze(figures, look, side)), ...figures.slice(1)];
  return [{ ...figures[0]!, gaze: leadGaze(figures, look) }, ...figures.slice(1)];
}

/** How much of its width a front-on body keeps turned three-quarters to the side. */
const THREE_QUARTER_WIDTH = 0.8;

/** An upright front-on figure turned three-quarters toward `gaze` (narrower, face that way). */
function turnToward(figure: StickSkeleton, gaze: StickGaze): StickSkeleton {
  const facing = figure.facing ?? inferPoseFacing(figure);
  const upright =
    Math.abs(figure.pelvis.y - figure.neck.y) > Math.abs(figure.pelvis.x - figure.neck.x);
  if (gaze !== 'left' && gaze !== 'right') return { ...figure, gaze };
  if (facing !== 'front' || !upright) return { ...figure, gaze };
  const narrow = (joint: StickSkeleton['lShoulder'], center: number) => ({
    ...joint,
    x: center + (joint.x - center) * THREE_QUARTER_WIDTH,
  });
  return {
    ...figure,
    facing: 'front' as const,
    gaze,
    lShoulder: narrow(figure.lShoulder, figure.neck.x),
    rShoulder: narrow(figure.rShoulder, figure.neck.x),
    lHip: narrow(figure.lHip, figure.pelvis.x),
    rHip: narrow(figure.rHip, figure.pelvis.x),
  };
}

/**
 * Two people talking: each face turned to the nearest other person, and each upright body that
 * stands apart from them turned a little their way (narrower shoulders and hips, still drawn
 * front-on). Drawn square to the lens with faces front, the flagship's two-shots were two people
 * addressing the audience (2026-11-16). Figures in contact (a hug, holding hands) keep their bodies.
 */
export function turnTowardEachOther(figures: StickSkeleton[]): StickSkeleton[] {
  return figures.map((figure, index) => {
    const others = figures.filter((_, other) => other !== index);
    const nearest = others.reduce((best, other) =>
      Math.abs(other.pelvis.x - figure.pelvis.x) < Math.abs(best.pelvis.x - figure.pelvis.x)
        ? other
        : best
    );
    const gap = nearest.pelvis.x - figure.pelvis.x;
    if (Math.abs(gap) < 0.04) return figure;
    const gaze: StickGaze = gap < 0 ? 'left' : 'right';
    const facing = figure.facing ?? inferPoseFacing(figure);
    const upright =
      Math.abs(figure.pelvis.y - figure.neck.y) > Math.abs(figure.pelvis.x - figure.neck.x);
    if (facing !== 'front' || !upright || Math.abs(gap) < 0.18) return { ...figure, gaze };
    const narrow = (joint: StickSkeleton['lShoulder'], center: number) => ({
      ...joint,
      x: center + (joint.x - center) * THREE_QUARTER_WIDTH,
    });
    const cx = figure.neck.x;
    const hx = figure.pelvis.x;
    return {
      ...figure,
      facing: 'front' as const,
      gaze,
      lShoulder: narrow(figure.lShoulder, cx),
      rShoulder: narrow(figure.rShoulder, cx),
      lHip: narrow(figure.lHip, hx),
      rHip: narrow(figure.rHip, hx),
    };
  });
}

/** Mirror a multi-person drawing when the lead stands on the other side from `side`. */
function placeLeadSide(
  figures: StickSkeleton[],
  side: 'left' | 'right' | undefined
): StickSkeleton[] {
  if (!side || figures.length < 2) return figures;
  const leadX = figures[0]!.pelvis.x;
  const othersX =
    figures.slice(1).reduce((sum, figure) => sum + figure.pelvis.x, 0) / (figures.length - 1);
  if (Math.abs(leadX - othersX) < 0.04) return figures;
  const leadIsLeft = leadX < othersX;
  return leadIsLeft === (side === 'left')
    ? figures
    : figures.map(figure => mirrorStickSkeleton(figure));
}

export function synthesizeSceneStickFigures(
  text: string | null | undefined,
  fallbackIndex = 0,
  options?: SceneStickOptions
): { intent: PoseGuideIntent; figures: StickSkeleton[] } {
  const variant = Math.max(0, Math.round(options?.variant ?? 0));
  const result = synthesizeSceneStickFiguresBase(text, fallbackIndex, options, variant);
  const figures =
    variant % 2 === 1 ? result.figures.map(figure => mirrorStickSkeleton(figure)) : result.figures;
  return {
    ...result,
    figures: applyLook(placeLeadSide(figures, options?.leadSide), options?.look, options?.lookSide),
  };
}

type LeadPosture = 'stand' | 'lie' | 'sit' | 'kneel';

/**
 * The lead's posture when the beat states exactly one — "balances on one foot", "lies still",
 * "straddles a bench", "on her hands and knees". Null when unstated or mixed. A partner who
 * "kneels behind her" doesn't count.
 */
export function textLeadPosture(text: string | null | undefined): LeadPosture | null {
  // Negated clauses are prompt boilerplate ("not a standing fashion portrait"), not the pose.
  const sample = stripNegatedClauses(text?.trim() || '').replace(/\bwithout\b[^.,;:—\n]*/gi, ' ');
  if (!sample.trim()) return null;
  const found = new Set<LeadPosture>();
  if (
    leadDoes(sample, /\b(?:stands?|stood)\b/gi, 'finite') ||
    leadDoes(
      sample,
      /\bstanding\b(?!\s+(?:on\s+end|ovation|orders?|room|stones?))/gi,
      'participle'
    ) ||
    /\b(standing\s+sex|on\s+(?:her|his|their)\s+feet|balanc(?:e|es|ing)\s+on\s+one\s+foot|(?:on|at)\s+(?:a|the)\s+(?:[\w'-]+\s+){0,3}(?:ledge|railing|pier|plank|balcony)|gripping\s+the\s+(?:railing|rail|ledge)|(?:up\s+)?against\s+(?:the\s+)?(?:[\w'-]+\s+){0,3}(?:wall|railing|door|glass|window))\b/i.test(
      sample
    )
  ) {
    found.add('stand');
  }
  if (
    leadDoes(sample, /\b(?:lies|reclines|lay\s+(?:on|in|across|back|down))\b/gi, 'finite') ||
    leadDoes(sample, /\b(?:lying|reclining)\b/gi, 'participle') ||
    /\b(lays?\s+(?:back|down)|on\s+(?:her|his|their)\s+back|supine|prone|face[- ]down|sprawl(?:s|ed|ing)|(?:into|onto)\s+her\s+from\s+above|on\s+top\s+of\s+her)\b/i.test(
      sample
    )
  ) {
    found.add('lie');
  }
  if (
    leadDoes(sample, /\b(?:sits?|sat|perches)\b/gi, 'finite') ||
    leadDoes(sample, /\b(?:sitting|seated|perched|perching)\b/gi, 'participle') ||
    /\bstraddl(?:e|es|ing)\s+(?:a|an|the)\s+(?:[\w'-]+\s+)?(?:bench|chair|stool|seat|sofa|couch|bike|saddle)\b/i.test(
      sample
    )
  ) {
    found.add('sit');
  }
  if (
    leadDoes(sample, /\b(?:kneels|knelt|crouches|squats)\b/gi, 'finite') ||
    leadDoes(sample, /\b(?:kneeling|crouching|crouched|squatting)\b/gi, 'participle') ||
    /\b(hands\s+and\s+knees|all\s+fours)\b/i.test(sample)
  ) {
    found.add('kneel');
  }
  return found.size === 1 ? [...found][0]! : null;
}

/**
 * Who a posture word belongs to. The lead's name is not known here, so: a finite verb needs a
 * personal subject right before it ("she sits", "Lana stood", "you stand" — not "the statue
 * stands"); a participle needs one too ("she is lying", "her kneeling"), or to open its clause
 * ("Sitting on the stairs…", "…, standing at the window"). A spoon "standing at attention" and
 * hair "standing on end" in a Part's look were read as the lead standing.
 */
const LEAD_SUBJECT =
  "(?:\\b(?:[Ss]he|[Hh]e|[Tt]hey|[Yy]ou|[Ww]e|I|who|woman|man|girl|boy|lady)|\\b[A-Z][\\w'’-]*[\"”’']?)";
const LEAD_BEFORE_FINITE = new RegExp(
  `(?:${LEAD_SUBJECT}(?:\\s+(?:\\w+ly|just|still|now|then|also|both|all|each))?|\\b(?:and|then))\\s+$`
);
/** "…as he kneels behind her": with a "she" in the scene, "he" is the partner. */
const PARTNER_BEFORE = /\b[Hh]e(?:['’]s)?(?:\s+(?:is|was|\w+ly|just|still|now|then))?\s+$/;
const LEAD_BEFORE_PARTICIPLE = new RegExp(
  `(?:^|[.,;:!?—–(]\\s*|\\b(?:and|while|then|but|still|now|her)\\s+|${LEAD_SUBJECT}(?:['’](?:s|re|m)|\\s+(?:is|are|was|were|am|stays?|remains?|keeps?))?(?:\\s+(?:\\w+ly|just|still|now))?\\s+)$`
);

function leadDoes(sample: string, word: RegExp, form: 'finite' | 'participle'): boolean {
  const context = form === 'finite' ? LEAD_BEFORE_FINITE : LEAD_BEFORE_PARTICIPLE;
  const leadIsShe = /\b(?:she|her)\b/i.test(sample);
  for (const match of sample.matchAll(word)) {
    const before = sample.slice(0, match.index ?? 0);
    if (leadIsShe && PARTNER_BEFORE.test(before)) continue;
    if (context.test(before)) return true;
  }
  return false;
}

const POSTURE_FREE_LAYOUTS: ReadonlySet<IntimateLayout> = new Set(['undress', 'solo', 'generic']);
const POSTURE_DEFAULT_LAYOUT: Record<LeadPosture, IntimateLayout> = {
  stand: 'standing',
  lie: 'missionary',
  sit: 'lap',
  kneel: 'bent',
};

function layoutFitsPosture(layout: IntimateLayout, posture: LeadPosture): boolean {
  if (POSTURE_FREE_LAYOUTS.has(layout)) return true;
  // Oral is drawn seated on an edge too (receiver sits, giver kneels — oralReceiverSeated).
  if (layout === 'oral' && posture === 'sit') return true;
  const base = intimateBaseForLayout(layout);
  // Bent covers a standing bend, all fours, and leaning forward astride a seat.
  return base === posture || (base === 'lean' && posture !== 'lie');
}

/** How a posture base stands: on the feet, on a seat, low (kneel / crouch), or lying. */
function postureGroup(base: PoseGuideBase): 'upright' | 'sit' | 'low' | 'lie' {
  if (base === 'lie') return 'lie';
  if (base === 'sit') return 'sit';
  if (base === 'kneel' || base === 'crouch') return 'low';
  return 'upright';
}

function baseFitsPosture(base: PoseGuideBase, posture: LeadPosture): boolean {
  const group = postureGroup(base);
  if (posture === 'lie') return group === 'lie';
  if (posture === 'stand') return group === 'upright' || group === 'low';
  // Seated or kneeling: anything but upright full-body poses and lying.
  return group === 'sit' || group === 'low';
}

/** Hand and arm gestures: they sit on whatever posture the scene states. */
const GESTURE_LAYOUTS: ReadonlySet<string> = new Set([
  'phone',
  'drink',
  'read',
  'wave',
  'point',
  'cross_arms',
  'hands_hips',
  'hair_touch',
  'shrug',
  'selfie',
  'photograph',
  'eat',
  'toast',
  'hands_behind_head',
  'arms_up',
]);

/**
 * Words a scene must contain for a named layout to be what it shows. Generous on purpose —
 * paraphrases count — but a layout with no support at all in the words is the writer guessing:
 * a local 8B model named "hands on hips" for "lifts her lantern high above her head" and
 * "leaning on a rail" for "balances on one leg on a wall" (2026-10-02).
 */
const LAYOUT_EVIDENCE: Record<string, RegExp> = {
  phone: /\b(phone|text(s|ing)?|scroll\w*|call(s|ing)?|screen|messag\w*)\b/i,
  drink:
    /\b(drink\w*|sip\w*|cup|mug|glass|coffee|tea|wine|cocktail|beer|bottle|espresso|juice|water)\b/i,
  read: /\b(read\w*|book|novel|pages?|magazine|newspaper|letter|map|menu|note|script)\b/i,
  carry:
    /\b(carr\w*|bags?|tote|suitcase|box|basket|groceries|luggage|backpack|crate|haul\w*|lug\w*)\b/i,
  wave: /\b(wav(e|es|ed|ing)|hail\w*|flag(s|ging)?\s+down|greet\w*|beckon\w*)\b/i,
  point: /\bpoint\w*\b/i,
  pockets: /\bpockets?\b/i,
  cross_arms:
    /\b((arms|forearms)\s+(crossed|folded)|(cross|fold)(es|ing|ed|s)?\s+(her|his|their)\s+arms)\b/i,
  hands_hips: /\b(hands?\s+on\s+(her|his|their|the)?\s*hips?|akimbo)\b/i,
  hair_touch: /\b(hair|behind\s+(her|his)\s+ear|ponytail|braid|curls?)\b/i,
  shrug: /\bshrug\w*\b/i,
  look_back:
    /\b((look|glanc|peer|star)\w*\s+(back|behind|over)|over\s+(her|his|their)\s+shoulder)\b/i,
  stretch_one: /\b(stretch\w*|one\s+arm\s+(?:\w+\s+){0,2}overhead)\b/i,
  stretch_cross: /\b(stretch\w*|across\s+(?:the|her|his|their)\s+(?:chest|body))\b/i,
  stretch: /\b(stretch\w*|yawn\w*|arch(es|ing)?\s+(her|his)\s+back)\b/i,
  lean_wall:
    /\b(lean\w*|against\s+(a|the)\s+(\w+\s+)?(wall|door|pillar|tree|post|car|doorframe|counter))\b/i,
  rail: /\b(rail\w*|balustrade|banister|fence|parapet|bridge|balcony|gate)\b/i,
  foot_up: /\b(foot|boot|heel|sneaker)\s+(up|on|onto|propped|planted)\b/i,
  bend_pick: /\b(bend\w*|bent|stoop\w*|pick\w*\s+up|crouch\w*|reach\w*\s+down|scoop\w*)\b/i,
  stairs: /\b(stairs?|steps|staircase|stairwell|escalator)\b/i,
  climb: /\b(climb\w*|ladder|scal(e|es|ing)|clamber\w*|haul\w*\s+(herself|himself)\s+up)\b/i,
  sit_floor: /\b((on|onto)\s+the\s+(floor|ground|rug|carpet|grass|sand|deck|mat)|cross-legged)\b/i,
  lounge_elbows: /\b(elbows|loung\w*|reclin\w*|leans?\s+back)\b/i,
  lie_front: /\b((on|onto)\s+(her|his)\s+(stomach|front|belly)|face[- ]down|prone)\b/i,
  lie_side: /\bon\s+(her|his|one)\s+side\b/i,
  perch_edge:
    /\b(perch\w*|edge|dangl\w*|sits?\s+on\s+(a|the)\s+(counter|ledge|wall|table|desk|windowsill|hood|tailgate|dock))\b/i,
  hands_behind_head: /\bbehind\s+(her|his|their)\s+head\b/i,
  arms_up:
    /\b(arms?\s+(up|raised|overhead|above|in\s+the\s+air|aloft|high|outstretched)|(rais|lift|throw|fling)\w*\s+(both\s+)?(her\s+|his\s+)?(arms?|hands?|fists?)|cheer\w*|triumph\w*|aloft|overhead)\b/i,
  selfie: /\bselfie\b/i,
  photograph:
    /\b(photograph\w*|camera|viewfinder|lens|snap\w*|takes?\s+a\s+(photo|picture|shot))\b/i,
  cook: /\b(cook\w*|stir\w*|chop\w*|fr(y|ies|ying)|stove|pan|pot|bak\w*|knead\w*|whisk\w*|grill\w*)\b/i,
  laptop: /\b(laptop|typ(e|es|ing)|keyboard|computer)\b/i,
  eat: /\b(eat\w*|bit(e|es|ing)|fork|spoon|chopsticks|noodles|sandwich|meal|breakfast|lunch|dinner|snack\w*|tast\w*)\b/i,
  hug: /\b(hug\w*|embrac\w*|arms\s+around)\b/i,
  dance: /\b(danc\w*|waltz\w*|twirl\w*|sway\w*|spin\w*)\b/i,
  fight: /\b(fight\w*|spar\w*|punch\w*|duel\w*|brawl\w*|struggl\w*|wrestl\w*)\b/i,
  hold_hands: /\b(hand\s+in\s+hand|hold\w*\s+hands|holding\s+(her|his)\s+hand|by\s+the\s+hand)\b/i,
  piggyback: /\b(piggyback|on\s+(her|his)\s+back|carr\w*\s+(her|him))\b/i,
  high_five: /\bhigh[- ]fiv\w*\b/i,
  toast: /\b(toast\w*|clink\w*|cheers|rais\w*\s+(a|their|her|his)\s+glass)\b/i,
  head_shoulder: /\bshoulder\b/i,
  selfie_duo: /\bselfie\b/i,
};
const SPORT_EVIDENCE =
  /\b(sprint\w*|run\w*|yoga|pose|bik\w*|cycl\w*|golf|tennis|racket|serve\w*|ball|kick\w*|throw\w*|lunge\w*|handstand|pitch\w*|hockey|block\w*|hurdl\w*|slid\w*|dunk\w*|ski\w*|putt\w*|swim\w*|spik\w*|box\w*|surf\w*|squat\w*|deadlift\w*|barbell|push-?ups?|plank\w*|pull-?ups?|skat\w*|gym|court|field|track|pool|workout|training|match|game)\b/i;

/** Layouts that are two people by definition. */
const TWO_PERSON_ONLY_LAYOUTS: ReadonlySet<string> = new Set([
  'hug',
  'hold_hands',
  'piggyback',
  'high_five',
  'head_shoulder',
  'selfie_duo',
  'fight',
]);

/**
 * Check the scene writer's pose against the scene's own words, and keep only what agrees.
 *
 * The writer is a language model: its `pose` is restricted to known names
 * (normalizeScenePoseSpec), but nothing stopped it naming a pose the scene contradicts — a
 * "dance" for "she sits at the bar", a lying layout for a scene on her feet, a two-person hug in
 * a scene with one person. The still's prompt carries the words, the guide carried the pose, and
 * the model was pulled both ways. When the scene plainly states one posture, the words win: a
 * full-body layout or posture that contradicts it is dropped (the text is read instead), and a
 * hand gesture is kept on the stated posture. Sex acts have their own check in
 * applyScenePoseSpec. Returns the spec to draw and what was changed, for the tests and the log.
 */
export function reconcileWrittenPose(
  spec: ScenePoseSpec | null | undefined,
  sceneText: string | null | undefined,
  options?: { people?: number }
): { spec: ScenePoseSpec | undefined; changed: string[] } {
  if (!spec) return { spec: undefined, changed: [] };
  const changed: string[] = [];
  let next: ScenePoseSpec = { ...spec };
  const posture = textLeadPosture(sceneText);
  const people = options?.people ?? next.people;

  if (next.layout && TWO_PERSON_ONLY_LAYOUTS.has(next.layout) && people === 1) {
    changed.push(`layout ${next.layout} needs two people; the scene has one`);
    const { layout: _dropped, ...rest } = next;
    next = rest;
  }

  if (next.layout && sceneText?.trim()) {
    const evidence = next.layout.startsWith('sport_')
      ? SPORT_EVIDENCE
      : LAYOUT_EVIDENCE[next.layout];
    if (evidence && !evidence.test(sceneText)) {
      changed.push(`layout ${next.layout} is not what the scene says`);
      const { layout: _dropped, ...rest } = next;
      next = rest;
    }
  }

  // Sport layouts too: a "sport_pushup" on "you stand like a tiny lighthouse" was drawn lying.
  // (A seat on a bike survives — sport_cycle is drawn low, which fits a seat.)
  if (posture && next.layout) {
    const base = socialBaseForLayout(next.layout);
    if (!baseFitsPosture(base, posture)) {
      if (GESTURE_LAYOUTS.has(next.layout)) {
        changed.push(`gesture ${next.layout} kept on the stated posture (${posture})`);
        next = { ...next, body: posture };
      } else {
        changed.push(`layout ${next.layout} contradicts the stated posture (${posture})`);
        const { layout: _dropped, ...rest } = next;
        next = { ...rest, body: posture };
      }
    }
  }

  if (posture && next.body && !next.layout && !baseFitsPosture(next.body, posture)) {
    changed.push(`posture ${next.body} contradicts the stated posture (${posture})`);
    next = { ...next, body: posture };
  }

  return { spec: Object.keys(next).length > 0 ? next : undefined, changed };
}

function relabel(intent: PoseGuideIntent, layout: string): string {
  return intent.label.replace(/^[^-]+/, layout);
}

function applyScenePoseSpec(
  intent: PoseGuideIntent,
  spec: ScenePoseSpec | undefined,
  options: SceneStickOptions | undefined
): PoseGuideIntent {
  if (!spec) {
    return intent;
  }
  let next = intent;
  if (spec.act === 'none') {
    next = { ...next, intimate: null };
  } else if (spec.act && options?.allowIntimate !== false) {
    // The writer's act outranks the text read — unless the beat plainly puts her in another
    // posture ("balances on one foot" vs a kneeling act): then the words win, since the prompt
    // carries them and the model follows the prompt over a contradicting guide.
    const posture = textLeadPosture(intent.sceneText);
    if (posture && !layoutFitsPosture(spec.act, posture)) {
      const layout =
        intent.intimate &&
        !POSTURE_FREE_LAYOUTS.has(intent.intimate) &&
        layoutFitsPosture(intent.intimate, posture)
          ? intent.intimate
          : POSTURE_DEFAULT_LAYOUT[posture];
      return {
        ...next,
        intimate: layout,
        social: null,
        base: intimateBaseForLayout(layout),
        label: relabel(next, layout),
        ...(spec.people && options?.forcePeople == null ? { people: spec.people } : {}),
      };
    }
    next = {
      ...next,
      intimate: spec.act,
      social: null,
      base: intimateBaseForLayout(spec.act),
      label: relabel(next, spec.act),
    };
  }
  // A named layout replaces the text read (and any sex layout the words suggested).
  if (spec.layout && (!spec.act || spec.act === 'none')) {
    const layout = spec.layout;
    const people = SOCIAL_SOLO_LAYOUTS.has(layout) ? Math.min(next.people, 1) || 1 : next.people;
    next = {
      ...next,
      intimate: null,
      social: layout,
      base: socialBaseForLayout(layout),
      people,
      label: `${layout}-${next.seed.toString(16).slice(0, 6)}`,
    };
  }
  if (spec.body && !next.intimate) {
    next = { ...next, base: spec.body };
  }
  if (spec.people && options?.forcePeople == null) {
    next = { ...next, people: spec.people };
  }
  return next;
}

/** Words that put two people's hands together: their hands stay where the pose drew them. */
const HANDS_MEET_RE =
  /\b(hand in hand|holding hands|hold(?:s|ing)? (?:her|his|their|each other's) hands?|shak(?:e|es|ing) hands|handshake|hands? (?:clasped|joined|linked)|link(?:s|ing)? arms|arm in arm|high[- ]five|dance|dancing|waltz|hug|embrace|pass(?:es|ing)? (?:her|him) (?:the|a))\b/i;

/**
 * The figure's arm on `side` ('l' / 'r') hanging by its own body: the wrist just outside its hip,
 * the elbow between — for the arm nearest the other person, so their hands don't meet.
 */
function withHandBySide(figure: StickSkeleton, side: 'l' | 'r'): StickSkeleton {
  const shoulder = side === 'l' ? figure.lShoulder : figure.rShoulder;
  const hip = side === 'l' ? figure.lHip : figure.rHip;
  const wrist = side === 'l' ? figure.lWrist : figure.rWrist;
  const elbow = side === 'l' ? figure.lElbow : figure.rElbow;
  if (!shoulder || !hip || !wrist || !elbow) return figure;
  // Only an arm reaching out past its hip toward the other person is brought in.
  const outward = side === 'l' ? -1 : 1;
  if ((wrist.x - hip.x) * outward <= 0.03) return figure;
  const nextWrist = point(hip.x + outward * 0.03, Math.max(wrist.y, hip.y + 0.02));
  const nextElbow = point(
    (shoulder.x + nextWrist.x) / 2 + outward * 0.01,
    (shoulder.y + nextWrist.y) / 2
  );
  return side === 'l'
    ? { ...figure, lWrist: nextWrist, lElbow: nextElbow }
    : { ...figure, rWrist: nextWrist, rElbow: nextElbow };
}

/** Sitting: the verb, or in / on something to sit on. */
const SEATED_WORDS_RE =
  /\b(?:sit(?:s|ting)?|sat|seated|curl(?:s|ed) up|perch(?:es|ed|ing)?)\b|\b(?:in|on)\s+(?:a|an|the|her|his|their)\s+(?:[\w-]+\s+)?(?:arm)?(?:bench|couch|sofa|chair|booth|stool)\b/i;
const STANDING_WORDS_RE = /\b(?:stands?|standing|stood)\b/i;

/**
 * Layouts drawn as their words say, picked or read from the text (2026-11-29):
 * - `stretch` draws both arms overhead, as its cue and its references do. A beat with one arm
 *   across the chest went out with that drawing, and 18 of 36 stills had the arms wrong; so did
 *   one arm overhead. Each is its own layout, so no both-arms pose kept in the library or the
 *   references stands in for it.
 * - A picked gesture took its layout's own standing base, whatever the words said: "sits on the
 *   sofa scrolling her phone" was drawn standing. A stated seat is kept; standing words win.
 */
function withLayoutAsWritten(intent: PoseGuideIntent): PoseGuideIntent {
  const text = intent.sceneText ?? '';
  const layout = intent.social;
  if (intent.intimate || !layout || intent.people > 1) return intent;
  if (layout === 'stretch') {
    const kind = stretchKind(text);
    if (kind !== 'across' && kind !== 'one-arm') return intent;
    const written = kind === 'across' ? 'stretch_cross' : 'stretch_one';
    return {
      ...intent,
      social: written,
      base: socialBaseForLayout(written),
      label: relabel(intent, written),
    };
  }
  if (!POSTURE_ADAPTS.has(layout) && layout !== 'eat') return intent;
  if (STANDING_WORDS_RE.test(text)) {
    return intent.base === 'sit' ? { ...intent, base: 'stand' } : intent;
  }
  const upright = intent.base === 'stand' || intent.base === 'lean' || intent.base === 'reach';
  return upright && SEATED_WORDS_RE.test(text) ? { ...intent, base: 'sit' } : intent;
}

function synthesizeSceneStickFiguresBase(
  text: string | null | undefined,
  fallbackIndex: number,
  options: SceneStickOptions | undefined,
  variant: number
): { intent: PoseGuideIntent; figures: StickSkeleton[] } {
  const parsed = withLayoutAsWritten(
    applyScenePoseSpec(parsePoseGuideIntent(text, fallbackIndex, options), options?.pose, options)
  );
  const reseeded =
    variant > 0
      ? { ...parsed, seed: (parsed.seed ^ Math.imul(variant, 0x9e3779b1)) >>> 0 }
      : parsed;
  const plainBase = options?.plainPostureBase ?? reseeded.base;
  const intent =
    options?.plainPosture && reseeded.social
      ? {
          ...reseeded,
          social: null,
          base: plainBase,
          label: `${plainBase}-plain-${reseeded.label}`,
        }
      : reseeded;
  if (intent.intimate) {
    const figures = synthesizeIntimateStickFigures(intent);
    return {
      intent: {
        ...intent,
        people: figures.length,
        label: `${intent.label}-x${figures.length}`,
      },
      figures,
    };
  }
  if (intent.social) {
    const figures = synthesizeSocialStickFigures(intent);
    return {
      intent: {
        ...intent,
        people: figures.length,
        label: `${intent.label}-x${figures.length}`,
      },
      figures,
    };
  }

  const people = clamp(intent.people, 1, 3);
  const centers = people === 3 ? TRIO_CENTERS : people === 2 ? DUO_CENTERS : ([0.5] as const);
  // Turned to each other: a kiss, a talk — or a line said in the beat ("Rob says: “…”", a
  // script's dialogue shot). Drawn square to the camera, a talking pair came out shaking hands
  // (three of four episode two-shots, 2026-11-07).
  const facePartner =
    people >= 2 &&
    (/\b(kiss|argue|talk|speak|face[- ]to[- ]face|each other|knee[- ]to[- ]knee|confront)\b/i.test(
      text?.trim() || ''
    ) ||
      /\b(?:says|asks|replies|answers|tells|whispers|murmurs)\b[^.]{0,30}[:,]\s*[“"]/i.test(
        text?.trim() || ''
      ));

  const figures = centers.map((centerX, index) => {
    const personIntent: PoseGuideIntent = {
      ...intent,
      lean:
        people === 1
          ? intent.lean
          : index === 0
            ? Math.abs(intent.lean) + (facePartner ? 0.12 : -0.05)
            : index === people - 1
              ? -Math.abs(intent.lean) - (facePartner ? 0.12 : -0.05)
              : intent.lean * 0.3,
      seed: intent.seed,
      label: `${intent.label}-p${index + 1}`,
    };
    let skeleton = synthesizeStickSkeleton(personIntent, {
      centerX,
      seedSalt: index + 1,
    });
    if (facePartner && index === people - 1) {
      skeleton = mirrorStickSkeleton(skeleton, centerX);
    }
    return skeleton;
  });
  // Two people standing with nothing between their hands: the near arms hang by their own sides.
  // Drawn as they came, the near wrists met in the middle (0.03 apart) and the still made a
  // handshake of it — three of four episode two-shots, whatever the scene (2026-11-07).
  if (people === 2 && !HANDS_MEET_RE.test(text?.trim() || '')) {
    const [left, right] = figures as [StickSkeleton, StickSkeleton];
    if (left && right) {
      figures[0] = withHandBySide(left, 'r');
      figures[1] = withHandBySide(right, 'l');
    }
  }

  return {
    intent: {
      ...intent,
      people,
      label: people > 1 ? `${intent.label}-x${people}` : intent.label,
    },
    figures,
  };
}

function normalizePoseKey(key: string | undefined): PoseGuideKey {
  const trimmed = key?.trim().toLowerCase() || '';
  if ((POSE_KEYS as readonly string[]).includes(trimmed)) {
    return trimmed as PoseGuideKey;
  }
  // Longer Days add a second slot per daypart (`morning-2`): same daypart, same fallback pose.
  const daypart = trimmed.replace(/-\d+$/, '');
  if ((POSE_KEYS as readonly string[]).includes(daypart)) {
    return daypart as PoseGuideKey;
  }
  if (/(^|-)(reach|wave|point|grab)$/.test(trimmed) || trimmed === 'reach') {
    return 'morning';
  }
  if (/(^|-)(walk|run|stride|jog)$/.test(trimmed) || trimmed === 'walk') {
    return 'afternoon';
  }
  if (/(^|-)(sit|seated|crouch|kneel)$/.test(trimmed) || trimmed === 'sit') {
    return 'evening';
  }
  if (/(^|-)(stand|lean|pause|wait)$/.test(trimmed) || trimmed === 'stand') {
    return 'night';
  }
  return 'afternoon';
}

/** Cycle four distinct stances across Story beats so consecutive stills don't freeze. */
export function resolveStoryPoseGuideKey(storyIndex: number): PoseGuideKey {
  const index = Number.isFinite(storyIndex) ? Math.max(0, Math.floor(storyIndex)) : 0;
  return POSE_KEYS[index % POSE_KEYS.length]!;
}

/**
 * Map scene text to a Day-slot key (compat). Prefer {@link parsePoseGuideIntent}
 * + {@link synthesizeStickSkeleton} for Story.
 */
export function resolvePoseGuideKeyFromScene(
  text: string | null | undefined,
  fallbackIndex = 0
): PoseGuideKey {
  if (!text?.trim()) {
    return resolveStoryPoseGuideKey(fallbackIndex);
  }
  const intent = parsePoseGuideIntent(text, fallbackIndex);
  if (intent.intimate) {
    return 'evening';
  }
  if (intent.social === 'climb' || intent.social === 'fight') {
    return 'morning';
  }
  if (intent.social === 'dance') {
    return 'afternoon';
  }
  if (intent.social === 'hug' || intent.social === 'phone' || intent.social === 'look_back') {
    return 'night';
  }
  // Unmatched bland copy still maps through synthesized base (stand/walk/sit/lean).
  switch (intent.base) {
    case 'sit':
    case 'crouch':
    case 'kneel':
    case 'lie':
      return 'evening';
    case 'walk':
    case 'run':
    case 'jump':
      return 'afternoon';
    case 'reach':
      return 'morning';
    case 'lean':
      return 'night';
    case 'stand':
    default:
      return intent.base === 'stand' ? 'night' : resolveStoryPoseGuideKey(fallbackIndex);
  }
}

function drawCapsule(
  ctx: CanvasRenderingContext2D,
  a: Point,
  b: Point,
  radius: number,
  fill: string
): void {
  const from = px(a);
  const to = px(b);
  ctx.strokeStyle = fill;
  ctx.lineWidth = Math.max(4, radius * 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

function drawJointBlob(
  ctx: CanvasRenderingContext2D,
  joint: Point,
  radius: number,
  fill: string
): void {
  const at = px(joint);
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(at.x, at.y, Math.max(3, radius), 0, Math.PI * 2);
  ctx.fill();
}

/** Distinct schematic fills — never near-black (Edit paints black capsules as morphsuits).
 * Index 0 (magenta) is always the Cast lead — Image 1 identity maps to this figure.
 * Index 1 (cyan) / 2 (orange) are partners with different faces.
 */
const MULTI_FIGURE_PALETTE = [
  { fill: '#c026d3', stroke: '#86198f' },
  { fill: '#0891b2', stroke: '#155e75' },
  { fill: '#ea580c', stroke: '#9a3412' },
] as const;

/**
 * Rapid AIO + Edit-2511: muted gray outlines (no neon fills).
 * Filled magenta/cyan capsules leak into the finished still on these stacks
 * (Rapid glass reflections; Edit-2511 Lightning paints purple squiggles into the scene).
 */
/** Mid slate outlines on white — dark charcoal paper was copying into Lightning stills. */
const RAPID_AIO_OUTLINE_PALETTE = [
  { stroke: '#64748b', lineWidth: 4.6 },
  { stroke: '#788396', lineWidth: 4.0 },
  { stroke: '#8b95a5', lineWidth: 3.6 },
] as const;

const OUTLINE_GRAY_PAPER = '#ffffff';

export type PoseGuideVisualStyle = 'filled' | 'outline-gray' | 'openpose';

export { usesOutlineGrayPoseGuide };

/**
 * OpenPose unless Settings asks for the legacy art; legacy picks gray outlines on Rapid AIO /
 * Edit-2511 and filled capsules elsewhere.
 */
export function resolvePoseGuideVisualStyle(
  model?: string | null,
  preference?: PoseGuideStylePreference | null
): PoseGuideVisualStyle {
  if (isOpenPoseStyle(preference)) {
    return 'openpose';
  }
  return usesOutlineGrayPoseGuide(model) ? 'outline-gray' : 'filled';
}

function drawStickLimbStroke(
  ctx: CanvasRenderingContext2D,
  a: Point,
  b: Point,
  lineWidth: number,
  stroke: string
): void {
  const from = px(a);
  const to = px(b);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(1.5, lineWidth);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

/** Draw a filled mannequin from skeleton joints — body mass, no face/clothes. */
export function drawStickSkeleton(
  ctx: CanvasRenderingContext2D,
  skeleton: StickSkeleton,
  options?: {
    clear?: boolean;
    strokeStyle?: string;
    fillStyle?: string;
    headRadius?: number;
    lineWidth?: number;
    /** Rapid AIO: outline-only gray limbs (no neon capsule fills). */
    visualStyle?: PoseGuideVisualStyle;
  }
): void {
  const visualStyle = options?.visualStyle ?? 'filled';
  if (options?.clear !== false) {
    // White paper — charcoal plates leaked as a dark color overlay on Lightning.
    ctx.fillStyle = visualStyle === 'outline-gray' ? OUTLINE_GRAY_PAPER : '#ffffff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
  }

  if (visualStyle === 'outline-gray') {
    const stroke = options?.strokeStyle ?? '#9ca3af';
    const lineWidth = options?.lineWidth ?? 3;
    const headRadius = options?.headRadius ?? 22;
    const limb = (a: Point, b: Point, width = lineWidth) =>
      drawStickLimbStroke(ctx, a, b, width, stroke);
    limb(skeleton.lShoulder, skeleton.rShoulder);
    limb(skeleton.neck, skeleton.pelvis, lineWidth * 1.15);
    limb(skeleton.lHip, skeleton.rHip);
    limb(skeleton.lShoulder, skeleton.lElbow);
    limb(skeleton.lElbow, skeleton.lWrist);
    limb(skeleton.rShoulder, skeleton.rElbow);
    limb(skeleton.rElbow, skeleton.rWrist);
    limb(skeleton.lHip, skeleton.lKnee);
    limb(skeleton.lKnee, skeleton.lAnkle);
    limb(skeleton.rHip, skeleton.rKnee);
    limb(skeleton.rKnee, skeleton.rAnkle);
    limb(skeleton.head, skeleton.neck, lineWidth * 0.9);
    limb(skeleton.neck, skeleton.lShoulder, lineWidth * 0.85);
    limb(skeleton.neck, skeleton.rShoulder, lineWidth * 0.85);
    const headPx = px(skeleton.head);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.5, lineWidth * 0.9);
    ctx.beginPath();
    ctx.arc(headPx.x, headPx.y, headRadius, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }

  const scale = (options?.lineWidth ?? 5) / 5;
  const r = (n: number) => Math.max(3, Math.round(n * scale));
  const fill = options?.fillStyle ?? options?.strokeStyle ?? '#c026d3';
  const outline = options?.strokeStyle ?? '#86198f';
  const headRadius = options?.headRadius ?? 30;

  // Thin outline so overlapping duo figures stay separable without blob joints.
  const outlineBoost = 1.08;
  const drawOutlineLimb = (a: Point, b: Point, radius: number) =>
    drawCapsule(ctx, a, b, radius * outlineBoost, outline);
  drawOutlineLimb(skeleton.lShoulder, skeleton.rShoulder, r(11));
  drawOutlineLimb(skeleton.neck, skeleton.pelvis, r(15));
  drawOutlineLimb(skeleton.lHip, skeleton.rHip, r(12));
  drawOutlineLimb(skeleton.lShoulder, skeleton.lElbow, r(9));
  drawOutlineLimb(skeleton.lElbow, skeleton.lWrist, r(8));
  drawOutlineLimb(skeleton.rShoulder, skeleton.rElbow, r(9));
  drawOutlineLimb(skeleton.rElbow, skeleton.rWrist, r(8));
  drawOutlineLimb(skeleton.lHip, skeleton.lKnee, r(10));
  drawOutlineLimb(skeleton.lKnee, skeleton.lAnkle, r(8));
  drawOutlineLimb(skeleton.rHip, skeleton.rKnee, r(10));
  drawOutlineLimb(skeleton.rKnee, skeleton.rAnkle, r(8));

  // Body-mass fill — tapered limbs; avoid oversized chest/hand blobs (those bleed as ball joints).
  drawCapsule(ctx, skeleton.lShoulder, skeleton.rShoulder, r(11), fill);
  drawCapsule(ctx, skeleton.neck, skeleton.pelvis, r(15), fill);
  drawCapsule(ctx, skeleton.lHip, skeleton.rHip, r(12), fill);
  drawCapsule(ctx, skeleton.pelvis, skeleton.lHip, r(9), fill);
  drawCapsule(ctx, skeleton.pelvis, skeleton.rHip, r(9), fill);
  drawCapsule(ctx, skeleton.neck, skeleton.lShoulder, r(8), fill);
  drawCapsule(ctx, skeleton.neck, skeleton.rShoulder, r(8), fill);
  drawCapsule(ctx, skeleton.head, skeleton.neck, r(7), fill);

  drawCapsule(ctx, skeleton.lShoulder, skeleton.lElbow, r(9), fill);
  drawCapsule(ctx, skeleton.lElbow, skeleton.lWrist, r(8), fill);
  drawCapsule(ctx, skeleton.rShoulder, skeleton.rElbow, r(9), fill);
  drawCapsule(ctx, skeleton.rElbow, skeleton.rWrist, r(8), fill);
  drawCapsule(ctx, skeleton.lHip, skeleton.lKnee, r(10), fill);
  drawCapsule(ctx, skeleton.lKnee, skeleton.lAnkle, r(8), fill);
  drawCapsule(ctx, skeleton.rHip, skeleton.rKnee, r(10), fill);
  drawCapsule(ctx, skeleton.rKnee, skeleton.rAnkle, r(8), fill);

  // Head only (no face). Small wrist/ankle tips — not sphere joints.
  drawJointBlob(ctx, skeleton.head, headRadius, fill);
  const headPx = px(skeleton.head);
  ctx.strokeStyle = outline;
  ctx.lineWidth = Math.max(2, r(2));
  ctx.beginPath();
  ctx.arc(headPx.x, headPx.y, headRadius, 0, Math.PI * 2);
  ctx.stroke();

  drawJointBlob(ctx, skeleton.lWrist, r(5), fill);
  drawJointBlob(ctx, skeleton.rWrist, r(5), fill);
  drawJointBlob(ctx, skeleton.lAnkle, r(6), fill);
  drawJointBlob(ctx, skeleton.rAnkle, r(6), fill);
}

/** Draw a Day slot mannequin on white. */
export function drawDayPoseGuide(
  ctx: CanvasRenderingContext2D,
  slotId: DaySlotId | PoseGuideKey | string,
  visualStyle: PoseGuideVisualStyle = 'filled'
): void {
  const skeleton = SLOT_SKELETONS[normalizePoseKey(slotId)] ?? SLOT_SKELETONS.afternoon;
  if (visualStyle === 'openpose') {
    drawOpenPoseFigures(ctx, [skeleton]);
    return;
  }
  const outline = RAPID_AIO_OUTLINE_PALETTE[0]!;
  drawStickSkeleton(ctx, skeleton, {
    visualStyle,
    strokeStyle: visualStyle === 'outline-gray' ? outline.stroke : undefined,
    lineWidth: visualStyle === 'outline-gray' ? outline.lineWidth : undefined,
    headRadius: visualStyle === 'outline-gray' ? 24 : undefined,
  });
}

/** Draw freshly synthesized mannequin stance(s) from scene text (1–3 figures). */
export function drawPoseGuideFromScene(
  ctx: CanvasRenderingContext2D,
  text: string | null | undefined,
  fallbackIndex = 0,
  visualStyle: PoseGuideVisualStyle = 'filled',
  options?: { forcePeople?: number; clothedUprightOnly?: boolean; allowIntimate?: boolean }
): PoseGuideIntent {
  return drawPoseGuideFiguresFromScene(ctx, text, fallbackIndex, visualStyle, options).intent;
}

function drawPoseGuideFiguresFromScene(
  ctx: CanvasRenderingContext2D,
  text: string | null | undefined,
  fallbackIndex: number,
  visualStyle: PoseGuideVisualStyle,
  options?: SceneStickOptions
): { intent: PoseGuideIntent; figures: StickSkeleton[] } {
  const { intent, figures } = synthesizeSceneStickFigures(text, fallbackIndex, options);
  if (visualStyle === 'openpose') {
    // Pure keypoint map — no wall/chaise props: gray blocks are not part of the format the
    // model learned, and the beat text already names the furniture.
    drawOpenPoseFigures(ctx, figures);
    return { intent, figures };
  }
  if (intent.intimate === 'wall') {
    // Visual wall cue so Edit doesn't invent a center-floor kneel.
    ctx.fillStyle = visualStyle === 'outline-gray' ? OUTLINE_GRAY_PAPER : '#ffffff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.fillStyle = '#d0d0d0';
    ctx.fillRect(0, 0, Math.round(WIDTH * 0.1), HEIGHT);
    ctx.strokeStyle = '#555555';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(Math.round(WIDTH * 0.1), 0);
    ctx.lineTo(Math.round(WIDTH * 0.1), HEIGHT);
    ctx.stroke();
  } else if (
    intent.intimate === 'lift' &&
    /\b(chaise|daybed|fainting\s+couch)\b/i.test(text || '')
  ) {
    // Long chaise silhouette so Edit doesn't invent a short couch lap-sit.
    ctx.fillStyle = visualStyle === 'outline-gray' ? OUTLINE_GRAY_PAPER : '#ffffff';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.fillStyle = '#c8c8c8';
    const chaiseY = Math.round(HEIGHT * 0.62);
    ctx.fillRect(
      Math.round(WIDTH * 0.2),
      chaiseY,
      Math.round(WIDTH * 0.65),
      Math.round(HEIGHT * 0.12)
    );
    ctx.fillRect(
      Math.round(WIDTH * 0.72),
      Math.round(HEIGHT * 0.48),
      Math.round(WIDTH * 0.1),
      Math.round(HEIGHT * 0.26)
    );
  }
  figures.forEach((figure, index) => {
    const isLead = index === 0;
    if (visualStyle === 'outline-gray') {
      const outline = RAPID_AIO_OUTLINE_PALETTE[index % RAPID_AIO_OUTLINE_PALETTE.length]!;
      // Duo+: keep partner nearly as thick as lead — thin partner outlines get dropped by Edit.
      const duoBoost = figures.length > 1;
      drawStickSkeleton(ctx, figure, {
        clear:
          intent.intimate === 'wall' ||
          (intent.intimate === 'lift' && /\bchaise\b/i.test(text || ''))
            ? false
            : index === 0,
        visualStyle: 'outline-gray',
        strokeStyle: outline.stroke,
        lineWidth: duoBoost ? (isLead ? 3.8 : 3.5) : outline.lineWidth,
        headRadius: duoBoost ? (isLead ? 28 : 25) : 24,
      });
      return;
    }
    const palette = MULTI_FIGURE_PALETTE[index % MULTI_FIGURE_PALETTE.length]!;
    drawStickSkeleton(ctx, figure, {
      clear:
        intent.intimate === 'wall' || (intent.intimate === 'lift' && /\bchaise\b/i.test(text || ''))
          ? false
          : index === 0,
      fillStyle: palette.fill,
      strokeStyle: palette.stroke,
      // Larger lead so models can tell which body gets Image 1 identity.
      headRadius: figures.length > 1 ? (isLead ? 36 : 30) : 30,
      lineWidth: figures.length > 1 ? (isLead ? 5.5 : 5) : 5,
    });
  });
  return { intent, figures };
}

export function dayPoseGuideSize(): { width: number; height: number } {
  return { width: WIDTH, height: HEIGHT };
}

/** A rasterized Image 3 guide plus what the prompt (and pose check) need to know about it. */
export type PoseGuideBuild = {
  file: File;
  style: PoseGuideVisualStyle;
  /** Effective Settings style (OpenPose, OpenPose + hands, or legacy) for the prompt cue. */
  stylePreference: PoseGuideStylePreference;
  /** Figures actually drawn (1–3). */
  figureCount: number;
  /** OpenPose multi-figure only: where the lead (Image 1) skeleton sits. */
  leadPosition: PoseLeadPosition | null;
  /** OpenPose only: camera angle the flat skeleton implies (overhead / side), for the prompt. */
  camera: PoseCameraAngle | null;
  /** Layout label, for logs and the file name. */
  label: string;
  /** Pose-library key for this layout (`bent:2`, `sit:1`, …). */
  poseKey: string;
  /** Guide canvas size — matches the Image 1 aspect when it was known. */
  canvas: { width: number; height: number };
  /** Lead-first body keypoints, normalized 0–1 of the canvas — what the pose check compares. */
  keypoints: NormalizedBody[];
  /** Library entry id when the guide reused a harvested pose. */
  libraryEntryId?: string;
  /** Real-world reference pose drawn (a variant of a named pose, see pose-references.ts). */
  referenceId?: string;
  /** Layout drawn as its plain posture because Edit kept missing it. */
  routedAround?: SocialLayout;
};

export type PoseGuideBuildOptions = SceneStickOptions & {
  /**
   * Layouts with a poor pose-match record (see `weakPoseLayouts`): drawn as their plain posture
   * unless the pose library has a real pose for them.
   */
  avoidLayouts?: ReadonlySet<string>;
  stylePreference?: PoseGuideStylePreference | null;
  /** Image 1 pixel size — the still renders at this aspect, so the guide should too. */
  aspect?: { width: number; height: number } | null;
  /** Harvested poses to draw from (see `pose-library.ts`). */
  library?: PoseLibraryEntry[];
  /**
   * Real-world reference poses (pose-references.ts); variant N ≥ 1 of a pose draws reference N.
   * Defaults to the references loaded so far.
   */
  references?: readonly PoseReference[];
  /** A pose read from the player's own photo — drawn exactly (OpenPose styles only). */
  photoPose?: PhotoPose | null;
  /**
   * Camera the player picked (pose/camera-shot.ts). A height or direction drops the inferred
   * angle (the picked line says it instead); a shot size crops a drawn solo figure to match.
   * Unset = inferred.
   */
  camera?: PoseCameraChoice | null;
};

export type { PoseCameraChoice };
export { normalizePoseCameraChoice };

/** Pose-library key for a photo pose (its stats are logged as the `photo` layout). */
export function photoPoseKey(people: number): string {
  return `photo:${Math.max(1, Math.min(3, Math.round(people)))}`;
}

/**
 * The custom pose (photo / joint editor / My poses) a still draws. A two-figure pose is a duo:
 * lead first, then the partner, each where it was posed, so the map and the prompt's "lead on the
 * left / right" follow it. On a solo still (`people` 1) only the lead figure is drawn.
 */
export function photoPoseForStill(
  photo: PhotoPose | null | undefined,
  people: number | null | undefined
): PhotoPose | null {
  if (!photo?.people.length) return null;
  if (people === 1 && photo.people.length > 1) {
    return { ...photo, people: photo.people.slice(0, 1) };
  }
  return photo;
}

/**
 * The guide's file tag for a custom pose: the headcount suffix (`-x2`) says how many figures are
 * drawn, not how many the beat asked for — the Qwen-Image 2.1 graph keeps or drops a map by it.
 */
export function photoPoseGuideLabel(label: string, people: number): string {
  const base = label.replace(/-x\d+$/, '');
  return `${people > 1 ? `${base}-x${people}` : base}-photo`;
}

export function normalizePhotoPose(raw: unknown): PhotoPose | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const record = raw as { aspect?: unknown; people?: unknown; source?: unknown };
  const aspect =
    typeof record.aspect === 'number' && record.aspect > 0.1 && record.aspect < 10
      ? record.aspect
      : null;
  if (!aspect || !Array.isArray(record.people)) return undefined;
  const people = record.people
    .slice(0, 3)
    .filter(Array.isArray)
    .map(body =>
      (body as unknown[]).slice(0, 18).map(p => {
        const pt = p as { x?: unknown; y?: unknown } | null;
        return pt &&
          typeof pt.x === 'number' &&
          typeof pt.y === 'number' &&
          Number.isFinite(pt.x) &&
          Number.isFinite(pt.y)
          ? { x: pt.x, y: pt.y }
          : null;
      })
    );
  if (people.length === 0) return undefined;
  // A named pose's own words and the photo's posture read are part of the pose: dropping them
  // here re-described a picked or reference pose from its joints after every reload.
  const words =
    typeof (record as { words?: unknown }).words === 'string'
      ? (record as { words: string }).words.trim().slice(0, 400) || undefined
      : undefined;
  const posture = normalizePhotoPosture((record as { posture?: unknown }).posture);
  // The 3D editor's rig: dropping it here reopened a saved 3D pose as a guess from its points.
  const rig3d = normalizePoseRig3d((record as { rig3d?: unknown }).rig3d, people.length);
  return {
    aspect,
    people,
    ...(record.source === 'edited' ? { source: 'edited' as const } : {}),
    ...(words ? { words } : {}),
    ...(posture ? { posture } : {}),
    ...(rig3d ? { rig3d } : {}),
  };
}

/**
 * The angle the guide's own camera line names. A player's pick that sets the height or the
 * direction wins: its own line (cameraChoiceLine) says where the camera is, so the inferred one
 * is dropped rather than contradict it. A pick of only the shot or lens keeps the inferred angle.
 */
export function resolvePoseCamera(
  inferred: PoseCameraAngle | null,
  choice: PoseCameraChoice | null | undefined
): PoseCameraAngle | null {
  return cameraChoiceSetsAngle(choice) ? null : inferred;
}

/** The guide framing a picked shot size draws (a solo drawn figure is cropped to it). */
export function poseFramingForShot(shot: CameraShot | null | undefined): PoseFraming | null {
  return shot === 'full'
    ? 'full'
    : shot === 'knees'
      ? 'three-quarter'
      : shot === 'waist'
        ? 'waist-up'
        : shot === 'head'
          ? 'close-up'
          : null;
}

async function canvasToPoseGuideFile(
  draw: (ctx: CanvasRenderingContext2D) => string,
  filenamePrefix: string,
  size: { width: number; height: number } = { width: WIDTH, height: HEIGHT }
): Promise<File> {
  // The page's canvas, or the server's (off-page-canvas.ts: the same drawing calls).
  if (typeof document === 'undefined' && !hasOffPageCanvas()) {
    throw new Error('Pose guide needs a browser canvas.');
  }
  const { ctx, toPng } = drawingCanvas('draw the pose guide').canvas(size.width, size.height);
  const tag = draw(ctx);
  const png = await toPng();
  return new File([png as BlobPart], `${filenamePrefix}-${tag}-${Date.now()}.png`, {
    type: 'image/png',
    lastModified: Date.now(),
  });
}

function normalizePeople(
  people: OpenPosePerson[],
  width: number,
  height: number
): NormalizedBody[] {
  return people.map(person =>
    person.body.map(p => (p ? { x: p.x / width, y: p.y / height } : null))
  );
}

/**
 * Everything about an OpenPose guide except the rasterizing: canvas (aspect + framing), people
 * (synthesized or from the library), lead position and normalized keypoints. Pure, so it is
 * testable without a browser canvas.
 */
export function planOpenPoseGuide(input: {
  intent: PoseGuideIntent;
  figures: StickSkeleton[];
  sceneText?: string | null;
  aspect?: { width: number; height: number } | null;
  hands?: boolean;
  library?: PoseLibraryEntry[];
  variant?: number;
  photoPose?: PhotoPose | null;
  references?: readonly PoseReference[];
  /** Two people: the side the lead stands on (a reference pose is mirrored to match). */
  leadSide?: 'left' | 'right';
  /** A shot size the player picked: wins over the one the beat names. */
  framing?: PoseFraming | null;
}): {
  canvas: { width: number; height: number };
  people: OpenPosePerson[];
  leadPosition: PoseLeadPosition | null;
  camera: PoseCameraAngle | null;
  keypoints: NormalizedBody[];
  poseKey: string;
  libraryEntryId?: string;
  referenceId?: string;
} {
  const size = poseGuideCanvasSize(input.aspect);
  const photo = input.photoPose?.people.length ? input.photoPose : null;
  const poseKey = photo
    ? photoPoseKey(photo.people.length)
    : poseLibraryKey({
        intimate: input.intent.intimate,
        social: input.intent.social,
        base: input.intent.base,
        people: input.figures.length,
      });
  const reference = photo
    ? null
    : poseReferenceForIntent(input.intent, input.figures.length, input.variant, input.references);
  // A photo's people cropped to fill the guide as a reference does; a pose shaped in the joint
  // editor (or a Day pose) is drawn where it was posed.
  const placed = photo && photo.source !== 'edited' ? framePhotoPeople(photo) : photo;
  const entry: PoseLibraryEntry | null = placed
    ? {
        id: 'photo',
        key: poseKey,
        aspect: placed.aspect,
        people: placed.people,
        score: 1,
        createdAt: 0,
      }
    : reference
      ? poseReferenceAsLibraryEntry(
          { ...reference, people: referencePeopleForLead(reference.people, input.leadSide) },
          poseKey
        )
      : pickPoseLibraryEntry(input.library ?? [], poseKey, input.intent.seed, input.variant ?? 0);
  let people: OpenPosePerson[];
  if (entry) {
    people = placeLibraryPeople(entry, size.width, size.height);
  } else {
    // Solo beats that name a shot size get a cropped guide. Duos are cropped only to a framing
    // asked for (a script shot's camera), around both of them; otherwise everyone in frame.
    // Portrait guides keep the authored placement; square/landscape ones frame the people.
    const framed =
      input.figures.length === 1
        ? poseFramingRegion(input.figures[0]!, input.framing ?? resolvePoseFraming(input.sceneText))
        : input.framing
          ? poseFramingRegionForFigures(input.figures, input.framing)
          : null;
    const portrait = Math.abs(size.width / size.height - WIDTH / HEIGHT) < 0.02;
    const region = framed ?? (portrait ? null : poseFiguresRegion(input.figures));
    const canvas = resolvePoseCanvas({ ...size, region });
    people = input.figures.map(figure =>
      stickToOpenPosePerson(figure, canvas, { hands: input.hands })
    );
  }
  // A shot size asked for (a script shot's camera): nothing below the frame's cut is drawn.
  if (input.framing === 'waist-up' || input.framing === 'close-up') {
    people = people.map(person => cropOpenPosePersonToFraming(person, input.framing));
  }
  return {
    canvas: size,
    people,
    leadPosition: resolvePoseLeadPosition(people.map(person => person.body)),
    camera: resolvePoseCameraAngle(input.figures[0]),
    keypoints: normalizePeople(people, size.width, size.height),
    poseKey,
    ...(reference ? { referenceId: reference.id } : {}),
    ...(entry && !photo && !reference ? { libraryEntryId: entry.id } : {}),
  };
}

/** A two-person reference mirrored when its lead stands on the other side from the one picked. */
function referencePeopleForLead(
  people: NormalizedBody[],
  leadSide: 'left' | 'right' | undefined
): NormalizedBody[] {
  if (!leadSide || people.length < 2) return people;
  const [leadX, partnerX] = people.slice(0, 2).map(bodyCentreX);
  if (leadX == null || partnerX == null) return people;
  return (leadSide === 'left') === leadX < partnerX ? people : mirrorBodies(people);
}

/**
 * The real-world reference a guide draws for this variant, or null for the hand-drawn figure:
 * named everyday / sport / duo layouts and plain postures (never a sex layout), the same
 * headcount, and only on the posture the reference was harvested for.
 */
export function poseReferenceForIntent(
  intent: Pick<PoseGuideIntent, 'intimate' | 'social' | 'base'>,
  people: number,
  variant: number | null | undefined,
  references: readonly PoseReference[] = loadedPoseReferences()
): PoseReference | null {
  if (intent.intimate || !variant) return null;
  const pose = intent.social ?? intent.base;
  return poseReferenceForVariant(poseReferencesFor(references, pose, people, intent.base), variant);
}

/**
 * The drawing a scene guide will use, before rasterizing: the synthesized figures (after
 * weak-layout routing) and, for OpenPose styles, the placed keypoints (library / photo pose).
 * Pure — the slot and beat pose previews draw from this, so they show what gets queued.
 */
export function resolveSceneGuidePlan(
  sceneText: string | null | undefined,
  fallbackIndex: number,
  options?: PoseGuideBuildOptions & { hands?: boolean; openPose?: boolean }
): {
  intent: PoseGuideIntent;
  figures: StickSkeleton[];
  routedAround?: SocialLayout;
  openPose: ReturnType<typeof planOpenPoseGuide>;
} {
  let { intent, figures } = synthesizeSceneStickFigures(sceneText, fallbackIndex, options);
  const photo =
    options?.openPose !== false
      ? photoPoseForStill(options?.photoPose, options?.forcePeople)
      : null;
  // A layout Edit keeps ignoring: use a harvested real pose if there is one, else the plain
  // posture (a sit / stand / lie it does follow) rather than the same failing drawing.
  let routedAround: SocialLayout | undefined;
  if (!photo && intent.social && options?.avoidLayouts?.has(intent.social)) {
    const key = poseLibraryKey({
      intimate: null,
      social: intent.social,
      base: intent.base,
      people: figures.length,
    });
    const libraryHasIt = Boolean(
      options.openPose !== false &&
      (pickPoseLibraryEntry(options.library ?? [], key, intent.seed, options.variant ?? 0) ||
        poseReferenceForIntent(intent, figures.length, options.variant, options.references))
    );
    if (!libraryHasIt) {
      routedAround = intent.social;
      ({ intent, figures } = synthesizeSceneStickFigures(sceneText, fallbackIndex, {
        ...options,
        plainPosture: true,
      }));
    }
  }
  const openPose = planOpenPoseGuide({
    intent,
    figures,
    sceneText,
    aspect: options?.aspect,
    hands: options?.hands,
    library: options?.openPose === false ? [] : options?.library,
    variant: options?.variant,
    photoPose: photo,
    references: options?.openPose === false ? [] : options?.references,
    leadSide: options?.leadSide,
    framing: poseFramingForShot(options?.camera?.shot),
  });
  return {
    intent,
    figures,
    ...(routedAround ? { routedAround } : {}),
    openPose: {
      ...openPose,
      camera: resolvePoseCamera(photo ? null : openPose.camera, options?.camera),
    },
  };
}

async function buildSceneGuide(
  sceneText: string,
  fallbackIndex: number,
  style: PoseGuideVisualStyle,
  stylePreference: PoseGuideStylePreference,
  filenamePrefix: string,
  options?: PoseGuideBuildOptions
): Promise<PoseGuideBuild> {
  // The real-world references load on demand; have them before planning so a variant that draws
  // one draws it on the first queue too.
  if (style === 'openpose' && !options?.references) {
    await loadPoseReferences();
  }
  const resolved = resolveSceneGuidePlan(sceneText, fallbackIndex, {
    ...options,
    hands: poseGuideStyleDrawsHands(stylePreference),
    openPose: style === 'openpose',
  });
  const { intent, figures, routedAround } = resolved;
  if (style === 'openpose') {
    const plan = resolved.openPose;
    const file = await canvasToPoseGuideFile(
      ctx => {
        drawOpenPosePeople(ctx, plan.people, plan.canvas.width, plan.canvas.height);
        return options?.photoPose?.people.length
          ? photoPoseGuideLabel(intent.label, plan.people.length)
          : plan.referenceId
            ? `${intent.label}-ref`
            : plan.libraryEntryId
              ? `${intent.label}-lib`
              : intent.label;
      },
      filenamePrefix,
      plan.canvas
    );
    return {
      file,
      style,
      stylePreference,
      figureCount: plan.people.length,
      leadPosition: plan.leadPosition,
      camera: plan.camera,
      label: intent.label,
      poseKey: plan.poseKey,
      canvas: plan.canvas,
      keypoints: plan.keypoints,
      ...(plan.libraryEntryId ? { libraryEntryId: plan.libraryEntryId } : {}),
      ...(plan.referenceId ? { referenceId: plan.referenceId } : {}),
      ...(routedAround ? { routedAround } : {}),
    };
  }
  // Legacy art stays on the fixed 512×768 design canvas (and can't draw a photo pose).
  const drawOptions = routedAround ? { ...options, plainPosture: true } : options;
  const file = await canvasToPoseGuideFile(ctx => {
    drawPoseGuideFiguresFromScene(ctx, sceneText, fallbackIndex, style, drawOptions);
    return intent.label;
  }, filenamePrefix);
  const people = figures.map(figure => stickToOpenPosePerson(figure, DEFAULT_POSE_CANVAS));
  return {
    file,
    style,
    stylePreference,
    figureCount: figures.length,
    leadPosition: null,
    camera: resolvePoseCamera(null, options?.camera),
    label: intent.label,
    poseKey: poseLibraryKey({
      intimate: intent.intimate,
      social: intent.social,
      base: intent.base,
      people: figures.length,
    }),
    canvas: { width: WIDTH, height: HEIGHT },
    keypoints: normalizePeople(people, WIDTH, HEIGHT),
    ...(routedAround ? { routedAround } : {}),
  };
}

async function buildSlotGuide(
  poseKey: PoseGuideKey,
  style: PoseGuideVisualStyle,
  stylePreference: PoseGuideStylePreference,
  filenamePrefix: string
): Promise<PoseGuideBuild> {
  const skeleton = SLOT_SKELETONS[poseKey] ?? SLOT_SKELETONS.afternoon;
  const file = await canvasToPoseGuideFile(ctx => {
    drawDayPoseGuide(ctx, poseKey, style);
    return poseKey;
  }, filenamePrefix);
  return {
    file,
    style,
    stylePreference,
    figureCount: 1,
    leadPosition: null,
    camera: null,
    label: poseKey,
    poseKey: `slot-${poseKey}:1`,
    canvas: { width: WIDTH, height: HEIGHT },
    keypoints: normalizePeople(
      [stickToOpenPosePerson(skeleton, DEFAULT_POSE_CANVAS)],
      WIDTH,
      HEIGHT
    ),
  };
}

/** Browser-only: rasterize the Day slot pose guide to a PNG for Comfy Image 3. */
/** Stance cycle index a Day slot's guide falls back to when its beat has no stance cue. */
export function dayPoseGuideFallbackIndex(slotId: DaySlotId): number {
  return Math.max(0, POSE_KEYS.indexOf(normalizePoseKey(slotId)));
}

export async function buildDayPoseGuide(
  slotId: DaySlotId,
  sceneText?: string | null,
  model?: string | null,
  options?: PoseGuideBuildOptions
): Promise<PoseGuideBuild> {
  const stylePreference = normalizePoseGuideStylePreference(options?.stylePreference);
  const style = resolvePoseGuideVisualStyle(model, stylePreference);
  const trimmed = sceneText?.trim() || '';
  // A photo pose is drawn even when the slot has no beat text yet.
  if (trimmed || options?.photoPose?.people.length) {
    return buildSceneGuide(
      trimmed,
      dayPoseGuideFallbackIndex(slotId),
      style,
      stylePreference,
      'day-pose-guide',
      {
        ...options,
        ...(options?.clothedUprightOnly ? { clothedUprightOnly: true } : {}),
      }
    );
  }
  return buildSlotGuide(normalizePoseKey(slotId), style, stylePreference, 'day-pose-guide');
}

export type StoryPoseGuideInput = PoseGuideBuildOptions & {
  title?: string | null;
  blurb?: string | null;
  /** The stored still prompt — not pose text; read only when title and blurb are both empty. */
  prompt?: string | null;
  /** Titles of the story's other beats: a blurb that quotes one does not take its pose from it. */
  quotedTitles?: readonly string[];
  /** Fallback cycle index when the scene text has no stance cue. */
  storyIndex?: number;
  /** Active Comfy model — legacy style gives Rapid AIO / Edit-2511 outline-gray guides. */
  model?: string | null;
};

/** Prefer scene text stance; otherwise cycle by story index. */
export function resolveStoryPoseGuideKeyFromBeat(input: StoryPoseGuideInput): PoseGuideKey {
  return resolvePoseGuideKeyFromScene(sceneTextFromStoryPoseInput(input), input.storyIndex ?? 0);
}

/** Titles as plain words, longest first, for removal from a blurb that quotes them. */
function withoutQuotedTitles(text: string, titles: readonly string[] | undefined): string {
  let next = text;
  for (const title of [...(titles ?? [])].sort((a, b) => b.length - a.length)) {
    const words = title.trim();
    if (words.length < 3) continue;
    const pattern = words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    next = next.replace(new RegExp(`["“”']?(?<![\\w-])${pattern}(?![\\w-])["“”']?`, 'gi'), ' ');
  }
  return next.replace(/\s{2,}/g, ' ').trim();
}

/**
 * The text a Story beat's pose is read from: the scene — its blurb, and its title when the blurb
 * gives no pose. The same on the first take and on a retry.
 *
 * - Not the stored still prompt: it carries the Setting, the Part's look and the queue's locks.
 *   A retry read "photorealistic live-action photograph" as the photograph layout (camera to
 *   one eye, 1,461 of 1,644 retries in the Story sweep), "sprawling city" as lying and
 *   "climbing vines" as a climb. It is only read for a legacy beat with no title and no blurb.
 * - A title is a label: "Sunrise punch-out — You freeze mid-stretch because that is the job"
 *   is a stretch, not a punch.
 * - A title the blurb quotes from an earlier beat is a label too: "Walk away — Doppio leaves
 *   milk pitcher duel for good" was drawn as a two-person fight.
 */
export function sceneTextFromStoryPoseInput(input: StoryPoseGuideInput): string {
  const title = input.title?.trim() || '';
  const blurb = withoutQuotedTitles(input.blurb?.trim() || '', input.quotedTitles);
  const parts =
    blurb && sceneTextStatesPose(blurb, { allowIntimate: input.allowIntimate })
      ? [blurb]
      : [title, blurb].filter(Boolean);
  if (parts.length === 0 && input.prompt?.trim()) {
    parts.push(input.prompt.trim());
  }
  // Clarify so legacy "taken from behind / bent over" meta still maps to the bent layout.
  const whole = parts.join(' · ');
  // …on adult stories only: a clean scene has nothing to clarify.
  if (input.allowIntimate === false) {
    return whole;
  }
  return parts.map(part => clarifyIntimateImageLanguage(part, whole)).join(' · ');
}

/** Browser-only: synthesize a stance from the beat scene text for Story Image 3. */
export async function buildStoryPoseGuide(input: StoryPoseGuideInput): Promise<PoseGuideBuild> {
  const stylePreference = normalizePoseGuideStylePreference(input.stylePreference);
  const style = resolvePoseGuideVisualStyle(input.model, stylePreference);
  const sceneText = sceneTextFromStoryPoseInput(input);
  const fallbackIndex = input.storyIndex ?? 0;
  if (!sceneText && !input.photoPose?.people.length) {
    return buildSlotGuide(
      resolveStoryPoseGuideKey(fallbackIndex),
      style,
      stylePreference,
      'story-pose-guide'
    );
  }
  return buildSceneGuide(
    sceneText,
    fallbackIndex,
    style,
    stylePreference,
    'story-pose-guide',
    input
  );
}
