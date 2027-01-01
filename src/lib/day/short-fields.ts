/**
 * Which stored fields make a Short what it is, for telling two copies of one Short apart
 * (short-fingerprint.ts). A Short is stored open (the board), put away for its Cast, or set aside;
 * a linked one has its moments' Scenes too. Every field is listed, so a new one needs a decision:
 *
 * - `content`: a different value is a different Short;
 * - `shots`: content while no Shot holds the moment; once one does, the Shot's own value counts;
 * - `out`: not compared (times, job ids, unfinished pictures, page settings, the app's own marks).
 *
 * A value with parts of its own and no table here (a pose photo, an event) is compared whole.
 */
import type { DayToolCache } from '../play/settings';
import type { ParkedDay } from './cast-park';
import type { DayEndPose } from './end-pose';
import type { SetAsideDay } from './episode-snapshot';
import type { DaySlot, DaySlotStill } from './planner';
import type { DayShortLink } from './scene-links';
import type { SavedScene, SceneContinuation, SceneOutfit, ScenePendingEdit } from './scenes';

export type ShortField = 'content' | 'shots' | 'out';
type Table<T> = Record<keyof T, ShortField>;

/** Each of `keys` as `field`; the table's type still checks every key. */
const all = <K extends string>(field: ShortField, keys: readonly K[]) =>
  Object.fromEntries(keys.map(key => [key, field])) as Record<K, ShortField>;

export const SHORT_BOARD_FIELDS: Table<DayToolCache> = {
  ...all('content', [
    'dayMood',
    'dayWeather',
    'intimateMix',
    'intimatePlayful',
    'allowCompanions',
    'dayThread',
    'dayEvent',
    'shortLink',
  ]),
  // A linked Short's order and length are its script's; an empty moment on it says nothing.
  ...all('shots', ['slots', 'slotOrder', 'dayLength', 'stills']),
  ...all('out', [
    // Whose pictures they are: read to leave out another Cast's.
    'stillsCharacterId',
    'shortLinkedFor',
    // Shorts of their own, each read by itself.
    'parkedDays',
    'setAsideDay',
    'outfitHandoffKept',
    'animateAllDraft',
    'notes',
    'lookNotesWaiting',
    'wardrobeCategoryFilter',
    'isolateSubject',
    'autoReviewStills',
    'redoPoseMisses',
    'poseMissRedo',
    'bestOfTwoHardPoses',
    'twoTakesIntimate',
    'bestEnginePerPose',
    'posePriority',
    'identityBoost',
    'faceFinish',
    'checkMarks',
    'widescreenFilm',
    'wideStills',
    'dayClipExtraSeconds',
    'dayTalkTotalSeconds',
    'partnerCharacterId',
    'partnerStandIn',
    'partnerSentFace',
    'referenceIsolated',
    'plateIsolateSourceKey',
    'plateIsolateFailedKey',
    'plateCharacterId',
    'plateImageUrl',
    'plateImageFilename',
    'plateOriginalUrl',
    'plateOriginalFilename',
    'customGarmentImageUrl',
    'customGarmentImageFilename',
    'customGarmentDescription',
    'footwear',
    'footwearImageUrl',
    'footwearImageFilename',
    'hideStickyCutCoach',
  ]),
};

/** What a Short put away or set aside has beside the board's own fields. */
export const SHORT_AWAY_FIELDS: Table<Omit<ParkedDay & SetAsideDay, keyof DayToolCache>> = all(
  'out',
  ['at', 'castId', 'reason', 'ownLink']
);

export const SHORT_LINK_FIELDS: Table<DayShortLink> = {
  ...all('content', ['scriptId']),
  ...all('out', ['castId', 'fingerprint', 'syncedAt']),
};

export const SHORT_MOMENT_FIELDS: Table<DaySlot> = {
  // The board's own on a linked moment too: a Scene doesn't hold them (isSlimSlot).
  ...all('content', ['id', 'eventMove', 'sceneHintsDay']),
  ...all('shots', [
    'label',
    'timeOfDay',
    'wardrobeId',
    'wardrobeAuto',
    'location',
    'sceneHints',
    'sceneHintsTyped',
    'poseLayout',
    'poseVariant',
    'posePhoto',
    'poseCamera',
    'lighting',
    'poseLead',
    'poseLook',
    'poseLookSide',
    'lookId',
    'engine',
    'outfitByHand',
    'locationId',
    'state',
    'line',
    'lineFullFrame',
    'lineTone',
    'replyLine',
    'partnerLine',
    'thirdCastId',
    'fourthCastId',
    'lineLanguage',
    'lineOriginal',
    'replyOriginal',
    'narration',
    'placeOnly',
  ]),
  ...all('out', ['lineClearedByApp']),
};

export const SHORT_STILL_FIELDS: Table<DaySlotStill> = {
  ...all('content', ['slotId', 'narrationUrl', 'endPose']),
  // A finished picture or clip, by its job: a face finish of the same one isn't another picture. A
  // fixed area is: then the file shown counts too, `finishedUrl` or `imageUrl`.
  ...all('shots', ['promptId', 'imageUrl', 'status', 'clipPromptId', 'clipUrl', 'clipStatus']),
  ...all('out', [
    'finishedUrl',
    'finishedFor',
    'framedUrl',
    'restoredFor',
    'clipRenderPromptId',
    'clipChain',
    'clipLine',
    'extendJobId',
    'pendingDialogue',
    'angles',
    'wideUrl',
    'wideFor',
    'narrationFor',
    'dressedPlateUrl',
    'promptCheck',
    'beatKey',
    'previousTake',
    'fixHistory',
    'twoTakes',
    'redoReason',
    'bestOfTwo',
    'bestOfTwoJob',
    'adultHold',
    'adultHoldCause',
    'adultGated',
    'engineNote',
    'referenceNote',
    'madeFrom',
  ]),
};

export const SHORT_END_POSE_FIELDS: Table<DayEndPose> = {
  ...all('content', ['imageUrl', 'source', 'fromSlotId', 'poseWords']),
  ...all('out', ['filename', 'forTake']),
};

const SHOT_FIELDS = [
  'slot',
  'outfit',
  'dayMood',
  'intimatePlayful',
  'intimateMix',
  'allowCompanions',
  'dayWeather',
  'partnerCharacterId',
] as const;

export const SHORT_SCENE_FIELDS: Table<SavedScene> = {
  ...all('content', [
    ...SHOT_FIELDS,
    'name',
    'continuousTake',
    'continuesFrom',
    'pendingEdit',
    // Not a take a run kept.
    'keptTakeId',
    'keptBy',
  ]),
  ...all('out', [
    'id',
    'castId',
    'fromDaySlot',
    'fromScript',
    // Two copies' takes are joined, never chosen between.
    'takes',
    'moodByHand',
    'shortSynced',
    'checkingTakeIds',
    'renderingTakeIds',
    'removedTakeIds',
    'rev',
    'createdAt',
    'updatedAt',
  ]),
};

export const SHORT_CONTINUES_FIELDS: Table<SceneContinuation> = {
  ...all('content', ['sceneId', 'takeId']),
  ...all('out', ['clipUrl', 'frame', 'fps', 'startTakeId']),
};

/** A Scene's edit waiting for a choice on Shot. */
export const SHORT_PENDING_FIELDS: Table<ScenePendingEdit> = {
  ...all('content', SHOT_FIELDS),
  ...all('out', ['moodByHand', 'baseRev', 'at', 'from']),
};

export const SHORT_OUTFIT_FIELDS: Table<SceneOutfit> = {
  ...all('content', [
    'customGarmentImageUrl',
    'customGarmentImageFilename',
    'customGarmentDescription',
    'footwear',
    'footwearImageUrl',
    'footwearImageFilename',
    'plateImageUrl',
    'plateImageFilename',
    'plateOriginalUrl',
    'plateOriginalFilename',
    'plateCharacterId',
  ]),
  ...all('out', ['plateIsolateSourceKey', 'plateIsolateFailedKey']),
};
