/**
 * Single Play transition graph: Cast → Look → Outfit → Day → (optional) Story.
 * Day micro-phases: queue → animate → cut → save.
 * Campaign stepIndex is a cache; artifacts (look pack, keeps, stills, cut) win when ahead.
 */

import type { LookPack } from '../look/pack';
import { retiredLookHref } from '../app/retired-look';
import { lookPackDayHref, lookPackFittingHref, lookPackRoleplayHref } from '../look/pack';
import {
  cachedDayLength,
  countCachedCompletedDayClips,
  countCachedCompletedDayStills,
} from './day-cache';
import { normalizeDayThemeId } from './remix';

/** Deep link for same-look / new-Day remix (clears stills on Day mount). */
export function remixDayFilmHref(
  characterId: string,
  options?: { autoQueue?: boolean; theme?: string | null }
): string {
  const id = characterId.trim();
  const params = new URLSearchParams();
  if (id) {
    params.set('character', id);
  }
  params.set('from', 'look');
  params.set('remix', '1');
  const theme = normalizeDayThemeId(options?.theme);
  if (theme) {
    params.set('theme', theme);
  }
  if (options?.autoQueue !== false) {
    params.set('autoqueue', '1');
  }
  return `/day?${params.toString()}`;
}

/** Minimal metrics shape — avoids importing play-metrics (circular). */
export type PlayMetricsLike = {
  version?: 1;
  firstPlayCampaignAt?: number;
  firstFilmCutAt?: number;
  lastFilmCutAt?: number;
  firstFullDayAt?: number;
};

export type PlayCampaignStepId = 'character' | 'moodboard' | 'fitting' | 'day' | 'roleplay';

/** Funnel chips / stall ids — `cut` is Day's cut micro-phase. */
export type PlayFunnelStepId = PlayCampaignStepId | 'cut';

export type PlayDayPhaseId = 'queue' | 'animate' | 'cut' | 'save';

/**
 * Stills a full Day is expected to produce (morning → night). Threaded through the phase and
 * resume helpers as `slotCount` so a future variable-length Day only has to pass a number here
 * instead of hunting hardcoded 4s.
 */
export const DEFAULT_DAY_SLOT_COUNT = 4;

/** Story micro-funnel (no Save chip — Save lives on Cut celebrate / Cast). */
export type PlayStoryPhaseId = 'queue' | 'animate' | 'cut';

export type PlayCampaignStep = {
  id: PlayCampaignStepId;
  label: string;
  description: string;
  /** Story stays optional after the first Short is cut. */
  optional?: boolean;
  next?: PlayCampaignStepId;
  href: (input: { characterId: string; pack?: LookPack | null }) => string;
};

export const PLAY_CAMPAIGN_STEPS: PlayCampaignStep[] = [
  {
    id: 'character',
    label: 'Cast',
    description: 'Create or pick the lead for this film.',
    // Straight to Day: Look and Outfit are optional (Day plans the scenes and dresses the Cast).
    next: 'day',
    href: ({ characterId }) => `/characters/${encodeURIComponent(characterId)}`,
  },
  {
    // Retired Look page (retired-look.ts). Kept so saved films' stepIndex values still line up;
    // never offered as a step — a film that saved here resumes at Short (so it reads as Short).
    id: 'moodboard',
    label: 'Short',
    description: "Retired — the Cast's looks live on Cast home.",
    optional: true,
    next: 'day',
    href: ({ characterId }) => retiredLookHref(characterId),
  },
  {
    id: 'fitting',
    label: 'Outfit',
    description:
      'Optional — try clothes on and Keep one before the Short (Short can dress your Cast too).',
    optional: true,
    next: 'day',
    href: ({ characterId, pack }) =>
      pack ? lookPackFittingHref(pack) : `/fitting?character=${encodeURIComponent(characterId)}`,
  },
  {
    id: 'day',
    label: 'Short',
    description: 'Queue the moments’ stills, animate clips, then Cut film.',
    next: 'roleplay',
    href: ({ characterId, pack }) =>
      pack ? lookPackDayHref(pack) : `/day?character=${encodeURIComponent(characterId)}`,
  },
  {
    id: 'roleplay',
    label: 'Story',
    description: 'Optional — story beats after your first Short is cut.',
    optional: true,
    href: ({ characterId, pack }) =>
      pack ? lookPackRoleplayHref(pack) : `/story?character=${encodeURIComponent(characterId)}`,
  },
];

/** Core film steps shown before the first cut (Roleplay stays optional / unlocked later). */
export const PLAY_CORE_STEP_IDS: PlayCampaignStepId[] = ['character', 'day'];

export const PLAY_DAY_PHASES: Array<{
  id: PlayDayPhaseId;
  label: string;
  description: string;
}> = [
  {
    id: 'queue',
    // Named as Film's steps and the header name them (2026-11-04: "Queue", "Cut", "Save").
    label: 'Stills',
    description: 'Generate morning → night stills.',
  },
  {
    id: 'animate',
    label: 'Animate',
    description: 'Turn stills into motion clips (preferred before Cut).',
  },
  {
    id: 'cut',
    label: 'Cut',
    description: 'Assemble the Short.',
  },
  {
    id: 'save',
    label: 'Save film',
    description: 'Stamp the reel into Cast / Gallery.',
  },
];

export const PLAY_STORY_PHASES: Array<{
  id: PlayStoryPhaseId;
  label: string;
  description: string;
}> = [
  {
    id: 'queue',
    label: 'Stills',
    description: 'Roll scenes and queue stills.',
  },
  {
    id: 'animate',
    label: 'Animate',
    description: 'Turn stills into motion clips (preferred before Cut).',
  },
  {
    id: 'cut',
    label: 'Cut',
    description: 'Assemble the Story reel.',
  },
];

const STEP_INDEX: Record<PlayCampaignStepId, number> = {
  character: 0,
  moodboard: 1,
  fitting: 2,
  day: 3,
  roleplay: 4,
};

const FUNNEL_STEP_LABELS: Record<PlayFunnelStepId, string> = {
  character: 'Cast',
  // The retired Look step resumes at Short (retired-look.ts), so a stall there reads as Short.
  moodboard: 'Short',
  fitting: 'Outfit',
  day: 'Short',
  roleplay: 'Story',
  // The step is named as its page and dock tab; "Cut film" is only Cut's encode button.
  cut: 'Cut',
};

export type PlayFunnelLike = {
  firstPlayCampaign?: number;
  firstFilmCut?: number;
  keepTryOn?: number;
  saveToCast?: number;
  campaignMaxStep?: number;
  /** Story reels cut (local-observability) — Story shows as done once one was. */
  filmCutRoleplay?: number;
};

export type PlayCampaignLike = {
  characterId: string;
  lookPackId?: string;
  stepIndex: number;
  completedAt?: number;
} | null;

export type PlayArtifacts = {
  metrics?: PlayMetricsLike;
  funnel?: PlayFunnelLike | null;
  campaign?: PlayCampaignLike;
  lookPack?: LookPack | null;
  watchedFirstFilm?: boolean;
  /** Override cache reads (tests). */
  completedStills?: number;
  completedClips?: number;
  /** Explicit Save-needed flag from Day UI; else inferred from funnel. */
  filmNeedsCast?: boolean;
  /** Stills that count as a complete Day (defaults to the standard four dayparts). */
  slotCount?: number;
  /** The Cast picked now — with no saved film for them, their film starts at Day (journey). */
  activeCharacterId?: string | null;
  /**
   * The film's script and its run (film-script.ts `filmScriptOf`): set, the steps are the
   * script's (Cast, Outfit, Script, Run, Cut); unset or null, the Short's (Film item 3).
   */
  filmScript?: PlayFilmScript | null;
  /** The scripts or the run could not be read: the row is the Short's, and says so. */
  filmScriptUnread?: boolean;
};

/** A run's state as scene-run.ts names it (kept here so this file needs no Scene imports). */
export type PlayFilmRunState = 'prepared' | 'running' | 'paused' | 'handed' | 'done' | 'cancelled';

/** The film's script's run, as scene-run.ts `scriptRunProgress` reads it. */
export type PlayFilmScriptRun = {
  state: PlayFilmRunState;
  /** Shots it has done of those in it. */
  done: number;
  of: number;
  /** Takes flagged to check. */
  flagged: number;
  failed: number;
  /** The server renders it (the page can be closed). */
  onServer: boolean;
};

/**
 * What the film's script has made so far (film-script.ts builds it from the stored script, its
 * Scenes and the run): the steps row's states and each card's "made" line read it.
 */
export type PlayFilmScript = {
  scriptId: string;
  /** The Cast the script is for. */
  castId: string;
  name: string;
  /** Scenes written (script/parse.ts). */
  scenes: number;
  /** Shots planned on Script. */
  shotsPlanned: number;
  /** Planned shots made into Shots (their Scene exists). */
  shotsMade: number;
  /** Planned shots whose Shot has a kept take. */
  shotsKept: number;
  /** This script's run, or null when the install's run is not this script's (or there is none). */
  run: PlayFilmScriptRun | null;
  /** The install's one run, going on another script or Cast: its label (null: none going). */
  otherRun: { label: string; state: PlayFilmRunState } | null;
  /**
   * Who's who: the lead and each speaking part's Cast member (ids, lead first), how many of them
   * keep an outfit on their active look, and the parts with no Cast member.
   */
  people: { ids: string[]; total: number; dressed: number; notInCast: number };
};

export type DerivedPlayProgress = {
  characterId: string;
  firstFilmDone: boolean;
  storyLocked: boolean;
  /** Max of durable stepIndex and artifact-derived progress. */
  effectiveStepIndex: number;
  resumeStepId: PlayCampaignStepId;
  /** When resume is Day (or cut stall), which micro-phase to push. */
  dayPhase: PlayDayPhaseId | null;
  pack: LookPack | null;
  completedStills: number;
  completedClips: number;
};

export type PlayGateResult = {
  ok: boolean;
  reason?: string;
};

export type PlaySoftAdvanceSpec = {
  href: string;
  label: string;
  message?: string;
};

export type PlayNextAction = {
  label: string;
  href: string;
  reason: string;
};

export type PlayFunnelStall = {
  stepId: PlayFunnelStepId;
  stepLabel: string;
  reason: string;
  daysSinceCampaignStart: number | null;
};

export function playStepById(id: PlayCampaignStepId): PlayCampaignStep | undefined {
  return PLAY_CAMPAIGN_STEPS.find(step => step.id === id);
}

export function playStepIndex(id: PlayCampaignStepId): number {
  return STEP_INDEX[id] ?? -1;
}

export function playFunnelStepLabel(stepId: PlayFunnelStepId): string {
  return FUNNEL_STEP_LABELS[stepId];
}

/** True once the user has cut at least one Play film. */
export function playFirstFilmDone(
  metrics?: PlayMetricsLike | null,
  funnel?: PlayFunnelLike | null
): boolean {
  if (typeof metrics?.firstFilmCutAt === 'number' && metrics.firstFilmCutAt > 0) {
    return true;
  }
  return (funnel?.firstFilmCut ?? 0) > 0;
}

/** Story opens after the first cut film, or once a whole Day of stills has rendered. */
export function isPlayStoryLocked(
  metrics?: PlayMetricsLike | null,
  funnel?: PlayFunnelLike | null
): boolean {
  const fullDay = typeof metrics?.firstFullDayAt === 'number' && metrics.firstFullDayAt > 0;
  return !playFirstFilmDone(metrics, funnel) && !fullDay;
}

function stagePack(characterId: string, pack?: LookPack | null): LookPack | null {
  if (!pack) {
    return null;
  }
  const id = characterId.trim() || pack.characterId?.trim() || '';
  if (!id) {
    return pack;
  }
  return { ...pack, characterId: pack.characterId || id };
}

/** Deep-link for a Play step chip, soft-advance, or stall CTA. */
export function resolvePlayStepHref(
  stepId: PlayFunnelStepId | PlayDayPhaseId,
  characterId?: string,
  pack?: LookPack | null
): string {
  const id = characterId?.trim() || pack?.characterId?.trim() || '';
  const staged = stagePack(id, pack);

  // Cut is its own page (cut-room.ts); its Cast comes from the Day / Story it cuts.
  if (stepId === 'cut') {
    return id ? `/cut?character=${encodeURIComponent(id)}` : '/cut';
  }
  if (stepId === 'queue' || stepId === 'animate' || stepId === 'save') {
    if (staged) {
      return lookPackDayHref(staged);
    }
    return id ? `/day?character=${encodeURIComponent(id)}` : '/day';
  }

  if (stepId === 'character') {
    return id ? `/characters/${encodeURIComponent(id)}` : '/characters';
  }

  // Day phases (`cut`, `queue`, …) already returned above — remaining ids are campaign steps.
  const campaignId = stepId as PlayCampaignStepId;
  const campaignStep = playStepById(campaignId);
  if (!campaignStep) {
    return '/play';
  }
  if (!id) {
    // Bare tool roots when no Cast lead is selected.
    if (campaignId === 'moodboard') {
      return retiredLookHref();
    }
    if (campaignId === 'fitting') {
      return '/fitting';
    }
    if (campaignId === 'day') {
      return '/day';
    }
    if (campaignId === 'roleplay') {
      return '/story';
    }
    return '/play';
  }
  return campaignStep.href({ characterId: id, pack: staged });
}

function readCompletedStills(artifacts: PlayArtifacts): number {
  if (typeof artifacts.completedStills === 'number') {
    return Math.max(0, artifacts.completedStills);
  }
  if (typeof window === 'undefined') {
    return 0;
  }
  return countCachedCompletedDayStills();
}

/** Stills in a full Day: explicit override, else the Day board's current length. */
function readSlotCount(artifacts: PlayArtifacts): number | undefined {
  if (typeof artifacts.slotCount === 'number') {
    return artifacts.slotCount;
  }
  return typeof window === 'undefined' ? undefined : cachedDayLength();
}

function readCompletedClips(artifacts: PlayArtifacts): number {
  if (typeof artifacts.completedClips === 'number') {
    return Math.max(0, artifacts.completedClips);
  }
  if (typeof window === 'undefined') {
    return 0;
  }
  return countCachedCompletedDayClips();
}

/**
 * Derive Day micro-phase from stills / clips / cut / save artifacts.
 * Animate is preferred but never blocks Cut.
 */
export function deriveDayPhase(input: {
  completedStills: number;
  completedClips: number;
  firstFilmDone: boolean;
  filmNeedsCast?: boolean;
  saves?: number;
  campaignCompleted?: boolean;
  /** Stills that count as a complete Day (defaults to the standard four dayparts). */
  slotCount?: number;
}): PlayDayPhaseId | null {
  const stills = input.completedStills;
  const clips = input.completedClips;
  const slotCount = Math.max(1, input.slotCount ?? DEFAULT_DAY_SLOT_COUNT);
  const needsSave =
    input.filmNeedsCast === true ||
    (input.firstFilmDone &&
      (input.campaignCompleted || stills > 0) &&
      (input.saves ?? 0) === 0 &&
      input.filmNeedsCast !== false);

  if (input.firstFilmDone && needsSave) {
    return 'save';
  }
  if (stills <= 0) {
    return 'queue';
  }
  if (stills >= slotCount) {
    // Prefer animate when stills are done but clips lag.
    if (clips < stills) {
      return 'animate';
    }
    return 'cut';
  }
  if (clips > 0 && clips < stills) {
    return 'animate';
  }
  return 'queue';
}

/** Story micro-phase from stills / clips (Animate preferred, never blocks Cut). */
export function deriveStoryPhase(input: {
  completedStills: number;
  completedClips: number;
  beatCount?: number;
}): PlayStoryPhaseId {
  const stills = input.completedStills;
  const clips = input.completedClips;
  if (stills <= 0) {
    return 'queue';
  }
  if (clips < stills) {
    return 'animate';
  }
  return 'cut';
}

/**
 * Merge durable campaign index with artifact progress (look pack, keeps, stills).
 * stepIndex is treated as a cache — artifacts can only advance it.
 */
export function derivePlayProgress(artifacts: PlayArtifacts = {}): DerivedPlayProgress {
  const funnel = artifacts.funnel ?? {};
  const campaign = artifacts.campaign ?? null;
  const characterId =
    campaign?.characterId?.trim() || artifacts.lookPack?.characterId?.trim() || '';
  const pack = stagePack(characterId, artifacts.lookPack ?? null);
  const firstFilmDone = playFirstFilmDone(artifacts.metrics, funnel);
  const storyLocked = isPlayStoryLocked(artifacts.metrics, funnel);
  const completedStills = readCompletedStills(artifacts);
  const completedClips = readCompletedClips(artifacts);

  let effectiveStepIndex = Math.max(
    0,
    campaign?.stepIndex ?? -1,
    (funnel.campaignMaxStep ?? 0) > 0 ? (funnel.campaignMaxStep ?? 1) - 1 : -1
  );

  const campaignCharacterId = campaign?.characterId?.trim() || '';
  const packCharacterId = pack?.characterId?.trim() || '';
  const packMatchesCampaign =
    Boolean(pack) &&
    (!campaignCharacterId || !packCharacterId || campaignCharacterId === packCharacterId);

  // Look pack present → Look done → resume Day (Outfit is optional: Day dresses the Cast).
  if (packMatchesCampaign && effectiveStepIndex < STEP_INDEX.day) {
    effectiveStepIndex = STEP_INDEX.day;
  }
  // Keep try-on or Day stills → Day (index 3).
  if ((funnel.keepTryOn ?? 0) > 0 || completedStills > 0) {
    effectiveStepIndex = Math.max(effectiveStepIndex, STEP_INDEX.day);
  }
  if (firstFilmDone) {
    effectiveStepIndex = Math.max(effectiveStepIndex, STEP_INDEX.day);
  }

  effectiveStepIndex = Math.min(effectiveStepIndex, PLAY_CAMPAIGN_STEPS.length - 1);

  let resumeStepId =
    PLAY_CAMPAIGN_STEPS[effectiveStepIndex]?.id ?? (characterId ? 'day' : 'character');

  // Look is retired: a film saved at Look resumes at Day.
  if (resumeStepId === 'moodboard' && characterId) {
    resumeStepId = 'day';
    effectiveStepIndex = STEP_INDEX.day;
  }

  // Before first film, never resume on optional Story — steer to Day.
  if (resumeStepId === 'roleplay' && storyLocked) {
    resumeStepId = 'day';
    effectiveStepIndex = STEP_INDEX.day;
  }

  const filmNeedsCast =
    artifacts.filmNeedsCast ?? (firstFilmDone && (funnel.saveToCast ?? 0) === 0 ? true : undefined);

  const dayPhase =
    resumeStepId === 'day' || completedStills > 0 || Boolean(campaign?.completedAt)
      ? deriveDayPhase({
          completedStills,
          completedClips,
          firstFilmDone,
          filmNeedsCast,
          slotCount: readSlotCount(artifacts),
          saves: funnel.saveToCast ?? 0,
          campaignCompleted: Boolean(campaign?.completedAt),
        })
      : null;

  return {
    characterId,
    firstFilmDone,
    storyLocked,
    effectiveStepIndex,
    resumeStepId,
    dayPhase,
    pack,
    completedStills,
    completedClips,
  };
}

/** Gate entry to a campaign step (Story lock + Cast required for post-Cast tools). */
export function canEnterPlayStep(
  stepId: PlayCampaignStepId,
  artifacts: PlayArtifacts = {}
): PlayGateResult {
  const progress = derivePlayProgress(artifacts);
  if (stepId === 'roleplay' && progress.storyLocked) {
    return {
      ok: false,
      reason: 'Finish a short — every still rendered — before opening Story.',
    };
  }
  // Story can open without a Cast lead after unlock; other desks need a character.
  if (stepId !== 'character' && stepId !== 'roleplay') {
    if (!progress.characterId && !artifacts.campaign?.characterId) {
      const fromPack = artifacts.lookPack?.characterId?.trim();
      if (!fromPack) {
        return { ok: false, reason: 'Pick a Cast lead before continuing.' };
      }
    }
  }
  return { ok: true };
}

/** Soft-advance payload for a target step (caller adds nonce + setState). */
export function buildPlaySoftAdvance(
  stepId: PlayCampaignStepId | 'watch',
  input: {
    characterId?: string;
    pack?: LookPack | null;
    message?: string;
  } = {}
): PlaySoftAdvanceSpec {
  const characterId = input.characterId?.trim() || input.pack?.characterId?.trim() || '';
  if (stepId === 'watch') {
    return {
      href: characterId
        ? `/characters/${encodeURIComponent(characterId)}?media=films`
        : '/characters',
      label: 'Watch',
      message: input.message?.trim() || 'Opening your film on Cast',
    };
  }
  const step = playStepById(stepId);
  const href = resolvePlayStepHref(stepId, characterId || undefined, input.pack);
  return {
    href,
    label: step?.label ?? stepId,
    message: input.message,
  };
}

/**
 * Next CTA for Dashboard / Continue chip — prefers live campaign + artifacts, then habit loop.
 */
export function resumePlayAction(artifacts: PlayArtifacts = {}): PlayNextAction {
  const funnel = artifacts.funnel ?? {};
  const campaign = artifacts.campaign ?? null;
  const progress = derivePlayProgress(artifacts);
  const { characterId, pack, firstFilmDone, completedStills, completedClips, dayPhase } = progress;
  const cuts = funnel.firstFilmCut || 0;
  const saves = funnel.saveToCast || 0;
  const starts = funnel.firstPlayCampaign || 0;
  const keeps = funnel.keepTryOn || 0;
  const watched = artifacts.watchedFirstFilm === true;

  if (campaign?.completedAt && cuts > 0 && saves === 0 && characterId) {
    return {
      label: 'Save film to Cast',
      href: resolvePlayStepHref('save', characterId, pack),
      reason: 'The film is cut — keep a copy with the Cast (on Short).',
    };
  }

  if (campaign?.completedAt && cuts > 0 && characterId) {
    if (!watched) {
      return {
        label: 'Watch film on Cast',
        href: `/characters/${encodeURIComponent(characterId)}?media=films`,
        reason: 'Rewatch the cut on Cast, then queue another short.',
      };
    }
    return {
      label: 'Cut another short',
      href: remixDayFilmHref(characterId),
      reason: 'Same look, new short — clear stills and queue a fresh reel.',
    };
  }

  if (campaign && !campaign.completedAt && characterId) {
    if (progress.resumeStepId === 'day' && dayPhase) {
      return dayPhaseAction({
        dayPhase,
        characterId,
        pack,
        completedStills,
        completedClips,
        slotCount: readSlotCount(artifacts),
      });
    }
    const step = playStepById(progress.resumeStepId);
    const labels: Record<PlayCampaignStepId, string> = {
      character: 'Continue to Cast',
      moodboard: 'Continue to Short',
      fitting: 'Continue to Outfit',
      day: 'Continue to Short',
      roleplay: 'Continue to Story',
    };
    return {
      label: labels[progress.resumeStepId],
      href: resolvePlayStepHref(progress.resumeStepId, characterId, pack),
      reason: step ? `Resume your film at ${step.label}.` : 'Resume your film at the current step.',
    };
  }

  if ((starts > 0 || keeps > 0) && cuts === 0) {
    const dayHref = resolvePlayStepHref('day', characterId || undefined, pack);
    if (completedStills > 0 || keeps > 0 || starts > 0) {
      if (dayPhase && (completedStills > 0 || keeps > 0)) {
        return dayPhaseAction({
          dayPhase,
          characterId,
          pack,
          completedStills,
          completedClips,
          fallbackHref: dayHref,
          keepReason: keeps > 0 && completedStills === 0,
          slotCount: readSlotCount(artifacts),
        });
      }
      return {
        label: 'Continue to Short',
        href: dayHref,
        reason:
          keeps > 0
            ? 'Outfit kept — queue Short stills and Cut film.'
            : 'Film started — queue Short stills and Cut film.',
      };
    }
  }

  if (cuts > 0 && saves === 0) {
    return {
      label: 'Open Cast films',
      href: characterId
        ? `/characters/${encodeURIComponent(characterId)}?media=films`
        : '/characters',
      reason: 'The film is cut — keep a copy with the Cast.',
    };
  }

  if (cuts > 0 && saves > 0) {
    return {
      label: watched ? 'Cut another short' : 'Watch film on Cast',
      href: watched
        ? characterId
          ? remixDayFilmHref(characterId)
          : '/day'
        : characterId
          ? `/characters/${encodeURIComponent(characterId)}?media=films`
          : '/characters',
      reason: watched
        ? 'Same look, new short — queue a fresh reel.'
        : 'Film saved — open Cast to watch, then cut another.',
    };
  }

  // Unused firstFilmDone keeps TS + call sites aligned when campaign is absent.
  void firstFilmDone;

  return {
    label: 'Start a film',
    href: '/play',
    reason: 'Create a Cast lead, pick a look, plan a day, Cut film.',
  };
}

function dayPhaseAction(input: {
  dayPhase: PlayDayPhaseId;
  characterId: string;
  pack: LookPack | null;
  completedStills: number;
  completedClips: number;
  fallbackHref?: string;
  keepReason?: boolean;
  /** Stills that count as a complete Day (defaults to the standard four dayparts). */
  slotCount?: number;
}): PlayNextAction {
  const slotCount = Math.max(1, input.slotCount ?? DEFAULT_DAY_SLOT_COUNT);
  const href =
    input.fallbackHref ??
    resolvePlayStepHref(input.dayPhase, input.characterId || undefined, input.pack);
  if (input.dayPhase === 'save') {
    return {
      label: 'Save film to Cast',
      href,
      reason: 'The film is cut — keep a copy with the Cast.',
    };
  }
  if (input.dayPhase === 'cut') {
    return {
      label:
        input.completedStills >= slotCount
          ? `Open Cut · ${slotCount} of ${slotCount}`
          : `Open Cut · ${input.completedStills} stills`,
      href,
      reason:
        input.completedClips > 0
          ? 'Clips ready — Cut film.'
          : 'All Short stills ready — Cut film (Animate first for a motion reel).',
    };
  }
  if (input.dayPhase === 'animate') {
    return {
      label: `Animate · ${input.completedClips} of ${input.completedStills} clips`,
      href,
      reason: 'Stills ready — Animate into clips before Cut for a motion reel.',
    };
  }
  if (input.completedStills > 0 && input.completedStills < slotCount) {
    return {
      label: `Finish the short · ${input.completedStills} of ${slotCount}`,
      href,
      reason: `${input.completedStills} stills ready — queue the rest or Cut film.`,
    };
  }
  return {
    label: 'Continue to Short',
    href,
    reason: input.keepReason
      ? 'Outfit kept — queue Short stills and Cut film.'
      : 'Film started — queue Short stills and Cut film.',
  };
}

/**
 * Where the Play funnel is stuck before the first film cut.
 * Uses artifact-derived progress so missed bumps still stall on the right desk.
 */
export function resolvePlayStall(artifacts: PlayArtifacts = {}): PlayFunnelStall | null {
  const metrics = artifacts.metrics ?? { version: 1 };
  const funnel = artifacts.funnel ?? {};
  const progress = derivePlayProgress(artifacts);

  if (progress.firstFilmDone) {
    return null;
  }

  const started = Boolean(metrics.firstPlayCampaignAt) || (funnel.firstPlayCampaign ?? 0) > 0;
  if (!started) {
    return null;
  }

  const daysSinceCampaignStart =
    typeof metrics.firstPlayCampaignAt === 'number'
      ? Math.max(0, (Date.now() - metrics.firstPlayCampaignAt) / (1000 * 60 * 60 * 24))
      : null;

  if (
    (funnel.keepTryOn ?? 0) > 0 ||
    progress.effectiveStepIndex >= STEP_INDEX.day ||
    progress.completedStills > 0
  ) {
    return {
      stepId: 'cut',
      stepLabel: FUNNEL_STEP_LABELS.cut,
      reason: 'Try-ons saved — Cut film in Short to close the loop (Story is optional).',
      daysSinceCampaignStart,
    };
  }

  const stepId = progress.resumeStepId;
  const reasons: Record<PlayCampaignStepId, string> = {
    character: 'Pick a Cast character and start the short.',
    moodboard: 'Plan the moments in Short and queue stills before Cut film.',
    fitting: 'Queue try-ons in Outfit and Keep a plate before Short.',
    day: 'Plan the moments in Short and queue stills before Cut film.',
    roleplay: 'Optional — cut in Short instead, or run a Story beat then Cut film.',
  };

  return {
    stepId,
    stepLabel: FUNNEL_STEP_LABELS[stepId],
    reason: reasons[stepId],
    daysSinceCampaignStart,
  };
}

/**
 * The film's steps as every reader shows them: Cast → Short → Cut with no script, Cast → Script →
 * Run → Cut with one (Film item 3), with optional extras.
 */
export type PlayJourneyStepId = PlayCampaignStepId | 'cut' | 'script' | 'run';

export type PlayJourneyStep = {
  id: PlayJourneyStepId;
  label: string;
  optional: boolean;
  /** 1–3 (1–4 with a script) for the core steps; null for the optional ones (never numbered). */
  number: number | null;
  state: 'done' | 'current' | 'todo' | 'locked';
};

export type PlayJourney = {
  /** Which row: the Short's (no script) or the film's script's. */
  row: 'short' | 'script';
  /** The film's script the row follows (null: the Short's row). */
  film: PlayFilmScript | null;
  /** The scripts could not be read, so whether the film has one is not known. */
  filmUnread?: boolean;
  /** What the Short's row read: its cards say it (film-step-cards.ts). */
  short: {
    completedStills: number;
    completedClips: number;
    slotCount: number;
    storyLocked: boolean;
  };
  steps: PlayJourneyStep[];
  /** The step the film is at (null before a Cast exists, or once the film is complete). */
  current: PlayJourneyStepId | null;
  /** "Film · 2 of 3 · Day" — the header, the Play status line and the strip agree. */
  label: string;
};

const PLAY_JOURNEY_ORDER: Array<{ id: PlayJourneyStepId; label: string; optional: boolean }> = [
  { id: 'character', label: 'Cast', optional: false },
  { id: 'fitting', label: 'Outfit', optional: true },
  { id: 'day', label: 'Short', optional: false },
  // Named as the dock tab that opens it (film-step-names.test.ts checks the three agree).
  { id: 'cut', label: 'Cut', optional: false },
  { id: 'roleplay', label: 'Story', optional: true },
];

export const PLAY_JOURNEY_CORE_COUNT = PLAY_JOURNEY_ORDER.filter(step => !step.optional).length;

/**
 * The steps of a film with a script (Film item 3, owner 2026-12-10): Who's who, the wardrobe,
 * the script written and its shots planned, the run that makes them, the cut. Story is the
 * Short's follow-on and has no place here. "Run" is not a dock tab: it opens Script's run panel.
 */
const PLAY_SCRIPT_JOURNEY_ORDER: Array<{
  id: PlayJourneyStepId;
  label: string;
  optional: boolean;
}> = [
  { id: 'character', label: 'Cast', optional: false },
  { id: 'fitting', label: 'Outfit', optional: true },
  { id: 'script', label: 'Script', optional: false },
  { id: 'run', label: 'Run', optional: false },
  { id: 'cut', label: 'Cut', optional: false },
];

export const PLAY_SCRIPT_JOURNEY_CORE_COUNT = PLAY_SCRIPT_JOURNEY_ORDER.filter(
  step => !step.optional
).length;

/** The script's run has finished making its shots: it ended, or every planned shot is kept. */
export function filmScriptRunDone(film: PlayFilmScript): boolean {
  if (film.run?.state === 'done') return true;
  return film.shotsPlanned > 0 && film.shotsKept >= film.shotsPlanned;
}

/**
 * The script row's steps. Cast is done (the script is this Cast's); Script is done once shots are
 * planned; Run once it has made them; Cut is never marked done — nothing records that a script
 * was cut, so it stays the current step after the run rather than claim a cut that may not exist.
 * Outfit is optional: done once everyone in Who's who keeps an outfit (the wardrobe plan is
 * Outfit item 2's).
 */
function derivePlayScriptJourney(film: PlayFilmScript, short: PlayJourney['short']): PlayJourney {
  const scriptDone = film.shotsPlanned > 0;
  const runDone = scriptDone && filmScriptRunDone(film);
  const current: PlayJourneyStepId = !scriptDone ? 'script' : !runDone ? 'run' : 'cut';
  const done: Partial<Record<PlayJourneyStepId, boolean>> = {
    character: true,
    fitting: film.people.total > 0 && film.people.dressed >= film.people.total,
    script: scriptDone,
    run: runDone,
    cut: false,
  };
  let number = 0;
  const steps = PLAY_SCRIPT_JOURNEY_ORDER.map((step): PlayJourneyStep => {
    if (!step.optional) number += 1;
    return {
      id: step.id,
      label: step.label,
      optional: step.optional,
      number: step.optional ? null : number,
      state: step.id === current ? 'current' : done[step.id] ? 'done' : 'todo',
    };
  });
  const at = steps.find(step => step.id === current)!;
  return {
    row: 'script',
    film,
    short,
    steps,
    current,
    label: `Film · ${at.number} of ${PLAY_SCRIPT_JOURNEY_CORE_COUNT} · ${at.label}`,
  };
}

/**
 * One progress model for the header label, the step strip, the Play Steps list and the next
 * action. UI audit (2026-10-11): the header said "Film · 2 of 2 · Day", the strip numbered five
 * steps with Story but no Cut, and the Steps list counted a third way — the film's end (Cut)
 * was not a step anywhere. Core steps are Cast, Short and Cut; Outfit and Story are named
 * as optional and never counted (Look is retired, retired-look.ts).
 */
export function derivePlayJourney(artifacts: PlayArtifacts = {}): PlayJourney {
  const funnel = artifacts.funnel ?? {};
  const campaign = artifacts.campaign ?? null;
  const progress = derivePlayProgress(artifacts);
  const slotCount = readSlotCount(artifacts) ?? DEFAULT_DAY_SLOT_COUNT;
  const short = {
    completedStills: progress.completedStills,
    completedClips: progress.completedClips,
    slotCount,
    storyLocked: progress.storyLocked,
  };
  if (artifacts.filmScript) {
    return derivePlayScriptJourney(artifacts.filmScript, short);
  }
  const complete = Boolean(campaign?.completedAt);
  const hasFilm = Boolean(campaign?.characterId?.trim());
  // A Cast is picked but has no saved film yet: their film is at Day (Cast is done).
  const castOnly = !hasFilm && Boolean(artifacts.activeCharacterId?.trim());

  let current: PlayJourneyStepId | null;
  if (complete) {
    current = null;
  } else if (!hasFilm && !castOnly) {
    current = 'character';
  } else if (castOnly || progress.resumeStepId === 'day') {
    current = progress.dayPhase === 'cut' || progress.dayPhase === 'save' ? 'cut' : 'day';
  } else {
    current = progress.resumeStepId;
  }

  const done: Partial<Record<PlayJourneyStepId, boolean>> = {
    character: (Boolean(progress.characterId) || castOnly) && current !== 'character',
    moodboard: Boolean(progress.pack),
    fitting: (funnel.keepTryOn ?? 0) > 0,
    day: complete || progress.completedStills >= slotCount || current === 'cut',
    // Lifetime cuts are not this film's: only a saved film's first cut counts.
    cut: complete || (hasFilm && progress.firstFilmDone),
    roleplay: (funnel.filmCutRoleplay ?? 0) > 0,
  };

  let number = 0;
  const steps = PLAY_JOURNEY_ORDER.map((step): PlayJourneyStep => {
    if (!step.optional) number += 1;
    const state: PlayJourneyStep['state'] =
      step.id === current
        ? 'current'
        : done[step.id]
          ? 'done'
          : step.id === 'roleplay' && progress.storyLocked
            ? 'locked'
            : 'todo';
    return {
      id: step.id,
      label: step.label,
      optional: step.optional,
      number: step.optional ? null : number,
      state,
    };
  });

  const at = steps.find(step => step.id === current);
  const label = complete
    ? 'Film · done'
    : !hasFilm && !castOnly
      ? 'Film · start'
      : !at
        ? 'Film'
        : at.number == null
          ? `Film · ${at.label} (optional)`
          : `Film · ${at.number} of ${PLAY_JOURNEY_CORE_COUNT} · ${at.label}`;
  return {
    row: 'short',
    film: null,
    ...(artifacts.filmScriptUnread ? { filmUnread: true } : {}),
    short,
    steps,
    current,
    label,
  };
}

/**
 * Where a step of the film's row opens (Film item 3): the Short's row opens each step's page (Cut
 * opens Cut, not Short); the script's row opens that script — Cast on its Who's who, Script on
 * the script, Run on its run panel, Cut on its shots in Cut. Desk paths: the phone maps them
 * (mobile-studio.ts toMobileStudioHref: Script and Run land on /m/scene, Cut on /m/cut).
 */
export function filmStepHref(
  stepId: PlayJourneyStepId,
  input: { characterId?: string | null; pack?: LookPack | null; film?: PlayFilmScript | null }
): string {
  const castId = input.characterId?.trim() || input.film?.castId || '';
  const film = input.film;
  if (film) {
    const query = (extra: Record<string, string> = {}) =>
      new URLSearchParams({ ...(castId ? { character: castId } : {}), ...extra }).toString();
    const script = `/script?${query({ script: film.scriptId })}`;
    switch (stepId) {
      case 'character':
        return `${script}#whos-who`;
      case 'script':
        return script;
      case 'run':
        // Script's run panel (run-links.ts runScriptHref builds the same).
        return `${script}#run`;
      case 'cut':
        return `/cut?${query({ from: 'scenes', script: film.scriptId })}`;
      default:
        break;
    }
  }
  if (stepId === 'script' || stepId === 'run') {
    return castId ? `/script?character=${encodeURIComponent(castId)}` : '/script';
  }
  return resolvePlayStepHref(stepId, castId || undefined, input.pack);
}

/**
 * Where a step of the film's row opens (Film item 3): the Short's row opens each step's page (Cut
 * opens Cut, not Short); the script's row opens that script — Cast on its Who's who, Script on
 * the script, Run on its run panel, Cut on its shots in Cut. Desk paths: the phone maps them
 * (mobile-studio.ts toMobileStudioHref: Script and Run land on /m/scene, Cut on /m/cut).
 */
export function filmStepHref(
  stepId: PlayJourneyStepId,
  input: { characterId?: string | null; pack?: LookPack | null; film?: PlayFilmScript | null }
): string {
  const castId = input.characterId?.trim() || input.film?.castId || '';
  const film = input.film;
  if (film) {
    const query = (extra: Record<string, string> = {}) =>
      new URLSearchParams({ ...(castId ? { character: castId } : {}), ...extra }).toString();
    const script = `/script?${query({ script: film.scriptId })}`;
    switch (stepId) {
      case 'character':
        return `${script}#whos-who`;
      case 'script':
        return script;
      case 'run':
        // Script's run panel (run-links.ts runScriptHref builds the same).
        return `${script}#run`;
      case 'cut':
        return `/cut?${query({ from: 'scenes', script: film.scriptId })}`;
      default:
        break;
    }
  }
  if (stepId === 'script' || stepId === 'run') {
    return castId ? `/script?character=${encodeURIComponent(castId)}` : '/script';
  }
  return resolvePlayStepHref(stepId, castId || undefined, input.pack);
}
