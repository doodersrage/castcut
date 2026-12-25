/**
 * Gallery take management for roleplay story beats: still/clip take
 * arrays, retry/patch helpers, and queue-result merging, extracted from
 * roleplay.ts to keep that file from growing without bound.
 */
import {
  type RoleplayStoryBeat,
  type RoleplayStillTake,
  type RoleplayClipTake,
  type RoleplayStillStatus,
  MAX_ROLEPLAY_STILL_TAKES,
  MAX_ROLEPLAY_CLIP_TAKES,
} from './roleplay';
import { POSE_MISS_MAY_ACT } from '../pose/score';
import { betterTakeIndex, type TakeThresholds } from '../queue/take-scoring';
import { REALISM_COMPUTER_MADE_AT_OR_BELOW } from '../still/realism';

export type RoleplayGalleryStill = {
  promptId: string;
  status: 'pending' | 'running' | 'completed' | 'error';
  imageUrl?: string | null;
  /** The adult-appearance gate's mark (gallery-adult-check.ts). */
  adultCheck?: 'pending' | 'passed' | 'unchecked' | 'withheld';
};

function stillStatusFromGallery(
  status: RoleplayGalleryStill['status']
): Exclude<RoleplayStillStatus, 'writing'> {
  if (status === 'pending') {
    return 'queued';
  }
  return status;
}

function takeHasStill(take: RoleplayStillTake): boolean {
  return Boolean(take.promptId?.trim() || take.imageUrl?.trim() || take.stillStatus);
}

function activeFieldsFromTake(
  take: RoleplayStillTake | undefined
): Pick<RoleplayStoryBeat, 'promptId' | 'imageUrl' | 'stillStatus'> &
  Partial<Pick<RoleplayStoryBeat, 'poseMatch' | 'faceMatch' | 'realism'>> {
  return {
    promptId: take?.promptId,
    imageUrl: take?.imageUrl,
    stillStatus: take?.stillStatus,
    // The take's own checks (labels match on imageUrl, so an older score never shows wrongly).
    ...(take?.poseMatch ? { poseMatch: take.poseMatch } : {}),
    ...(take?.faceMatch ? { faceMatch: take.faceMatch } : {}),
    ...(take?.realism ? { realism: take.realism } : {}),
  };
}

export function roleplayStillTakes(beat: RoleplayStoryBeat): RoleplayStillTake[] {
  const stored = Array.isArray(beat.stillTakes) ? beat.stillTakes.filter(takeHasStill) : [];
  const current: RoleplayStillTake = {
    promptId: beat.promptId,
    imageUrl: beat.imageUrl,
    stillStatus: beat.stillStatus,
  };
  if (stored.length === 0) {
    return takeHasStill(current) ? [current] : [];
  }
  if (!takeHasStill(current)) {
    return stored.slice(-MAX_ROLEPLAY_STILL_TAKES);
  }
  const index =
    typeof beat.stillTakeIndex === 'number' &&
    Number.isInteger(beat.stillTakeIndex) &&
    beat.stillTakeIndex >= 0 &&
    beat.stillTakeIndex < stored.length
      ? beat.stillTakeIndex
      : stored.length - 1;
  const overlay = (take: RoleplayStillTake): RoleplayStillTake => ({
    ...take,
    promptId: current.promptId ?? take.promptId,
    imageUrl: current.imageUrl ?? take.imageUrl,
    stillStatus: current.stillStatus ?? take.stillStatus,
  });
  const currentId = current.promptId?.trim();
  if (currentId) {
    const found = stored.findIndex(take => take.promptId?.trim() === currentId);
    if (found >= 0) {
      return stored.map((take, takeIndex) => (takeIndex === found ? overlay(take) : take));
    }
    return [...stored, current].slice(-MAX_ROLEPLAY_STILL_TAKES);
  }
  return stored.map((take, takeIndex) => (takeIndex === index ? overlay(take) : take));
}

export function roleplayStillTakeIndex(beat: RoleplayStoryBeat): number {
  const takes = roleplayStillTakes(beat);
  if (takes.length === 0) {
    return 0;
  }
  if (
    typeof beat.stillTakeIndex === 'number' &&
    Number.isInteger(beat.stillTakeIndex) &&
    beat.stillTakeIndex >= 0 &&
    beat.stillTakeIndex < takes.length
  ) {
    return beat.stillTakeIndex;
  }
  const currentId = beat.promptId?.trim();
  if (currentId) {
    const found = takes.findIndex(take => take.promptId?.trim() === currentId);
    if (found >= 0) {
      return found;
    }
  }
  return takes.length - 1;
}

export function shownRoleplayStillTake(beat: RoleplayStoryBeat): RoleplayStillTake | undefined {
  const takes = roleplayStillTakes(beat);
  return takes[roleplayStillTakeIndex(beat)];
}

export function lastCompletedRoleplayStillUrl(beat: RoleplayStoryBeat): string | null {
  const takes = roleplayStillTakes(beat);
  for (let index = takes.length - 1; index >= 0; index -= 1) {
    const url = takes[index]?.stillStatus === 'completed' ? takes[index]?.imageUrl?.trim() : '';
    if (url) {
      return url;
    }
  }
  return beat.stillStatus === 'completed' ? beat.imageUrl?.trim() || null : null;
}

export function roleplayBeatPromptIds(beat: RoleplayStoryBeat): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const take of roleplayStillTakes(beat)) {
    const id = take.promptId?.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  const current = beat.promptId?.trim();
  if (current && !seen.has(current)) {
    ids.push(current);
  }
  for (const take of roleplayClipTakes(beat)) {
    const id = take.clipPromptId?.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  const clipId = beat.clipPromptId?.trim();
  if (clipId && !seen.has(clipId)) {
    ids.push(clipId);
  }
  return ids;
}

export function roleplayStoryPromptIds(story: RoleplayStoryBeat[] | undefined): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const beat of story ?? []) {
    for (const id of roleplayBeatPromptIds(beat)) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

/** The empty place of a still whose words are being written: no job and no picture yet. */
function isStillBeingWritten(take: RoleplayStillTake): boolean {
  return take.stillStatus === 'writing' && !take.promptId?.trim() && !take.imageUrl?.trim();
}

/** Which of a scene's stills is still being written, whether it's the one shown or not; -1: none. */
export function writingRoleplayStillIndex(beat: RoleplayStoryBeat): number {
  return roleplayStillTakes(beat).findLastIndex(isStillBeingWritten);
}

export function roleplayStillHasInFlightTake(beat: RoleplayStoryBeat): boolean {
  return roleplayStillTakes(beat).some(
    take =>
      take.stillStatus === 'writing' ||
      take.stillStatus === 'queued' ||
      take.stillStatus === 'running'
  );
}

export function canRetryRoleplayStill(beat: RoleplayStoryBeat): boolean {
  if (!beat.prompt?.trim() || roleplayStillHasInFlightTake(beat)) {
    return false;
  }
  return roleplayStillTakes(beat).some(
    take =>
      take.stillStatus === 'completed' ||
      take.stillStatus === 'error' ||
      Boolean(take.promptId?.trim()) ||
      Boolean(take.imageUrl?.trim())
  );
}

export function selectRoleplayStillTakePatch(
  beat: RoleplayStoryBeat,
  index: number
): Partial<RoleplayStoryBeat> {
  const takes = roleplayStillTakes(beat);
  if (takes.length === 0) {
    return {};
  }
  const nextIndex = Math.max(0, Math.min(takes.length - 1, Math.trunc(index)));
  return {
    stillTakes: takes,
    stillTakeIndex: nextIndex,
    ...activeFieldsFromTake(takes[nextIndex]),
  };
}

/** A still made again wasn't sent: its empty take goes, and the one before it shows. */
export function withoutUnsentStillTake(beat: RoleplayStoryBeat): Partial<RoleplayStoryBeat> {
  const takes = roleplayStillTakes(beat);
  const made = takes.filter(take => Boolean(take.promptId?.trim() || take.imageUrl?.trim()));
  if (made.length === 0) return { stillStatus: undefined };
  const shown = made.indexOf(takes[roleplayStillTakeIndex(beat)]!);
  return selectRoleplayStillTakePatch(
    {
      ...beat,
      ...activeFieldsFromTake(made[shown < 0 ? made.length - 1 : shown]!),
      stillTakes: made,
    },
    shown < 0 ? made.length - 1 : shown
  );
}

/** Nothing on a full scene: none of its stills goes for a new one (scene-takes.ts says so). */
export function beginRoleplayStillRetryPatch(beat: RoleplayStoryBeat): Partial<RoleplayStoryBeat> {
  const previous = roleplayStillTakes(beat).filter(take =>
    Boolean(take.promptId?.trim() || take.imageUrl?.trim())
  );
  if (previous.length >= MAX_ROLEPLAY_STILL_TAKES) return {};
  const nextTakes: RoleplayStillTake[] = [...previous, { stillStatus: 'writing' }];
  return {
    stillTakes: nextTakes,
    stillTakeIndex: nextTakes.length - 1,
    promptId: undefined,
    imageUrl: undefined,
    stillStatus: 'writing',
    // A new take is the player's latest ask — auto-pick may compare again once it's checked.
    stillTakePinned: false,
    stillTakeAutoPicked: false,
  };
}

/**
 * "Fix an area" used on a beat (fix-area.ts): the fixed picture joins the beat's takes and is
 * shown, pinned; the picture it was made from stays a take, so the take picker undoes it.
 * `beat` is the scene as it is now: a still written meanwhile keeps its place. Nothing on a full
 * scene.
 */
export function addRoleplayFixedTakePatch(
  beat: RoleplayStoryBeat,
  fixed: { promptId: string; imageUrl: string }
): Partial<RoleplayStoryBeat> {
  const previous = roleplayStillTakes(beat).filter(
    take => Boolean(take.promptId?.trim() || take.imageUrl?.trim()) || isStillBeingWritten(take)
  );
  if (previous.length >= MAX_ROLEPLAY_STILL_TAKES) return {};
  const take: RoleplayStillTake = {
    promptId: fixed.promptId,
    imageUrl: fixed.imageUrl,
    stillStatus: 'completed',
  };
  const nextTakes = [...previous, take];
  return {
    stillTakes: nextTakes,
    stillTakeIndex: nextTakes.length - 1,
    ...activeFieldsFromTake(take),
    // Its checks were of the old picture.
    poseMatch: undefined,
    faceMatch: undefined,
    realism: undefined,
    stillTakePinned: true,
    stillTakeAutoPicked: false,
  };
}

/** The player tapped a take: show it and never switch away from it automatically. */
export function pinRoleplayStillTakePatch(
  beat: RoleplayStoryBeat,
  index: number
): Partial<RoleplayStoryBeat> {
  return {
    ...selectRoleplayStillTakePatch(beat, index),
    stillTakePinned: true,
    stillTakeAutoPicked: false,
  };
}

/**
 * After a take's checks land: switch to a clearly better earlier take (fewer misses — see
 * take-scoring.ts for what counts), unless the player picked the shown take. Null = keep.
 */
export function autoPickRoleplayStillTakePatch(
  beat: RoleplayStoryBeat,
  thresholds: TakeThresholds,
  missesMayAct = POSE_MISS_MAY_ACT
): Partial<RoleplayStoryBeat> | null {
  if (beat.stillTakePinned) {
    return null;
  }
  const takes = roleplayStillTakes(beat);
  if (takes.length < 2 || takes.some(take => take.stillStatus !== 'completed')) {
    return null;
  }
  const best = betterTakeIndex(
    takes.map(take => ({
      pose: take.poseMatch?.score,
      // An extra person (a clone of the lead, a stranger) or a computer-made look is a miss
      // whatever the angles scored.
      wrong:
        (take.poseMatch?.extraPeople ?? 0) > 0 ||
        (take.realism && take.realism.rating <= REALISM_COMPUTER_MADE_AT_OR_BELOW)
          ? true
          : take.poseMatch
            ? false
            : undefined,
      face: take.faceMatch?.similarity,
    })),
    roleplayStillTakeIndex(beat),
    thresholds,
    missesMayAct
  );
  if (best === null) {
    return null;
  }
  return { ...selectRoleplayStillTakePatch(beat, best), stillTakeAutoPicked: true };
}

/** Record a take's pose / face check on the take itself (matched by image URL). */
export function withRoleplayTakeChecks(
  beat: RoleplayStoryBeat,
  imageUrl: string,
  checks: Pick<RoleplayStillTake, 'poseMatch' | 'faceMatch' | 'realism'>
): RoleplayStillTake[] {
  return roleplayStillTakes(beat).map(take =>
    take.imageUrl?.trim() === imageUrl ? { ...take, ...checks } : take
  );
}

function takeHasClip(take: RoleplayClipTake): boolean {
  return Boolean(take.clipPromptId?.trim() || take.clipUrl?.trim() || take.clipStatus);
}

function activeClipFieldsFromTake(
  take: RoleplayClipTake | undefined
): Pick<RoleplayStoryBeat, 'clipPromptId' | 'clipUrl' | 'clipStatus'> {
  return {
    clipPromptId: take?.clipPromptId,
    clipUrl: take?.clipUrl,
    clipStatus: take?.clipStatus,
  };
}

export function roleplayClipTakes(beat: RoleplayStoryBeat): RoleplayClipTake[] {
  const stored = Array.isArray(beat.clipTakes) ? beat.clipTakes.filter(takeHasClip) : [];
  const current: RoleplayClipTake = {
    clipPromptId: beat.clipPromptId,
    clipUrl: beat.clipUrl,
    clipStatus: beat.clipStatus,
  };
  if (stored.length === 0) {
    return takeHasClip(current) ? [current] : [];
  }
  if (!takeHasClip(current)) {
    return stored.slice(-MAX_ROLEPLAY_CLIP_TAKES);
  }
  const index =
    typeof beat.clipTakeIndex === 'number' &&
    Number.isInteger(beat.clipTakeIndex) &&
    beat.clipTakeIndex >= 0 &&
    beat.clipTakeIndex < stored.length
      ? beat.clipTakeIndex
      : stored.length - 1;
  const overlay = (take: RoleplayClipTake): RoleplayClipTake => ({
    clipPromptId: current.clipPromptId ?? take.clipPromptId,
    clipUrl: current.clipUrl ?? take.clipUrl,
    clipStatus: current.clipStatus ?? take.clipStatus,
  });
  const currentId = current.clipPromptId?.trim();
  if (currentId) {
    const found = stored.findIndex(take => take.clipPromptId?.trim() === currentId);
    if (found >= 0) {
      return stored.map((take, takeIndex) => (takeIndex === found ? overlay(take) : take));
    }
    return [...stored, current].slice(-MAX_ROLEPLAY_CLIP_TAKES);
  }
  return stored.map((take, takeIndex) => (takeIndex === index ? overlay(take) : take));
}

export function roleplayClipTakeIndex(beat: RoleplayStoryBeat): number {
  const takes = roleplayClipTakes(beat);
  if (takes.length === 0) {
    return 0;
  }
  if (
    typeof beat.clipTakeIndex === 'number' &&
    Number.isInteger(beat.clipTakeIndex) &&
    beat.clipTakeIndex >= 0 &&
    beat.clipTakeIndex < takes.length
  ) {
    return beat.clipTakeIndex;
  }
  const currentId = beat.clipPromptId?.trim();
  if (currentId) {
    const found = takes.findIndex(take => take.clipPromptId?.trim() === currentId);
    if (found >= 0) {
      return found;
    }
  }
  return takes.length - 1;
}

export function roleplayClipHasInFlightTake(beat: RoleplayStoryBeat): boolean {
  return roleplayClipTakes(beat).some(
    take =>
      take.clipStatus === 'writing' || take.clipStatus === 'queued' || take.clipStatus === 'running'
  );
}

export function canRetryRoleplayClip(beat: RoleplayStoryBeat): boolean {
  if (roleplayClipHasInFlightTake(beat)) {
    return false;
  }
  const hasPrompt = Boolean(beat.prompt?.trim() || beat.blurb?.trim());
  const hasStill = Boolean(lastCompletedRoleplayStillUrl(beat));
  if (!hasPrompt && !hasStill) {
    return false;
  }
  return roleplayClipTakes(beat).some(
    take =>
      take.clipStatus === 'completed' ||
      take.clipStatus === 'error' ||
      Boolean(take.clipPromptId?.trim()) ||
      Boolean(take.clipUrl?.trim())
  );
}

export function selectRoleplayClipTakePatch(
  beat: RoleplayStoryBeat,
  index: number
): Partial<RoleplayStoryBeat> {
  const takes = roleplayClipTakes(beat);
  if (takes.length === 0) {
    return {};
  }
  const nextIndex = Math.max(0, Math.min(takes.length - 1, Math.trunc(index)));
  return {
    clipTakes: takes,
    clipTakeIndex: nextIndex,
    ...activeClipFieldsFromTake(takes[nextIndex]),
  };
}

/** Nothing on a full scene, as with a still. */
export function beginRoleplayClipRetryPatch(beat: RoleplayStoryBeat): Partial<RoleplayStoryBeat> {
  const previous = roleplayClipTakes(beat).filter(take =>
    Boolean(take.clipPromptId?.trim() || take.clipUrl?.trim())
  );
  if (previous.length >= MAX_ROLEPLAY_CLIP_TAKES) return {};
  const nextTakes: RoleplayClipTake[] = [...previous, { clipStatus: 'writing' }];
  return {
    clipTakes: nextTakes,
    clipTakeIndex: nextTakes.length - 1,
    clipPromptId: undefined,
    // A new clip is its own render: the last one's (Make longer / Add voice) no longer names it.
    clipRenderPromptId: undefined,
    clipUrl: undefined,
    clipStatus: 'writing',
  };
}

/** One with a picture, or with a job of its own: nothing else may take its place. */
const isInUse = (status: RoleplayStillStatus | undefined, url: string | undefined) =>
  status === 'queued' || status === 'running' || (status !== 'writing' && Boolean(url?.trim()));

/**
 * A sent clip on the scene as it is now: in the place that was made for it. If that is gone
 * (another tab saved the scene meanwhile) it joins the others and the shown one stays, or, on a
 * full scene, nothing changes ({}). `continues`: the clip it goes on from, whose place it takes.
 */
export function roleplayClipQueueResultPatch(
  beat: RoleplayStoryBeat,
  promptId: string | undefined,
  continues?: string
): Partial<RoleplayStoryBeat> {
  const status: RoleplayStillStatus = promptId ? 'queued' : 'error';
  const takes = roleplayClipTakes(beat);
  const nextTake: RoleplayClipTake = { clipPromptId: promptId, clipStatus: status };
  if (takes.length === 0) {
    return {
      clipTakes: [nextTake],
      clipTakeIndex: 0,
      clipPromptId: promptId,
      clipRenderPromptId: undefined,
      clipUrl: undefined,
      clipStatus: status,
    };
  }
  const index = roleplayClipTakeIndex(beat);
  const shown = takes[index]!;
  const writing = takes.findLastIndex(take => take.clipStatus === 'writing');
  const keepsPlace =
    isInUse(shown.clipStatus, shown.clipUrl) && !(promptId && shown.clipPromptId === promptId);
  if (!promptId && writing < 0 && keepsPlace) return {};
  const place =
    writing >= 0 || !continues
      ? writing
      : takes.findIndex(take => take.clipPromptId?.trim() === continues);
  if (place !== index && (place >= 0 || keepsPlace)) {
    const placed = takes[place];
    const others = takes.filter(
      take =>
        take === shown || (take !== placed && (take.clipPromptId?.trim() || take.clipUrl?.trim()))
    );
    if (!placed && others.length >= MAX_ROLEPLAY_CLIP_TAKES) return {};
    // One that wasn't sent leaves its empty place.
    const joins = placed ? { ...placed, ...nextTake } : nextTake;
    const at = placed ? others.filter(take => takes.indexOf(take) < place).length : others.length;
    if (promptId || placed?.clipUrl) others.splice(at, 0, joins);
    return {
      clipTakes: others,
      clipTakeIndex: others.indexOf(shown),
      ...activeClipFieldsFromTake(shown),
    };
  }
  const nextTakes = takes.map((take, takeIndex) =>
    takeIndex === index ? { ...take, clipPromptId: promptId, clipStatus: status } : take
  );
  return {
    clipTakes: nextTakes,
    clipTakeIndex: index,
    clipPromptId: promptId,
    clipRenderPromptId: undefined,
    clipUrl: nextTakes[index]?.clipUrl,
    clipStatus: status,
  };
}

/** A sent still on the scene as it is now, by the same rule as a clip. */
export function roleplayStillQueueResultPatch(
  beat: RoleplayStoryBeat,
  promptId: string | undefined
): Partial<RoleplayStoryBeat> {
  const status: RoleplayStillStatus = promptId ? 'queued' : 'error';
  const takes = roleplayStillTakes(beat);
  const nextTake: RoleplayStillTake = { promptId, stillStatus: status };
  if (takes.length === 0) {
    return {
      stillTakes: [nextTake],
      stillTakeIndex: 0,
      promptId,
      imageUrl: undefined,
      stillStatus: status,
    };
  }
  const index = roleplayStillTakeIndex(beat);
  const writing = writingRoleplayStillIndex(beat);
  const shown = takes[index]!;
  const keepsPlace =
    isInUse(shown.stillStatus, shown.imageUrl) && !(promptId && shown.promptId === promptId);
  if (writing !== index && (writing >= 0 || keepsPlace)) {
    if (writing < 0) {
      const others = takes.filter(take => take.promptId?.trim() || take.imageUrl?.trim());
      if (!promptId || others.length >= MAX_ROLEPLAY_STILL_TAKES) return {};
      return {
        stillTakes: [...others, nextTake],
        stillTakeIndex: others.indexOf(shown),
        ...activeFieldsFromTake(shown),
      };
    }
    // Another still was picked, or made from an earlier one, while this one was written: that one
    // stays shown, and this one joins it. If it wasn't sent, its empty place goes.
    const stillTakes = takes.filter((_, takeIndex) => takeIndex !== writing);
    if (promptId) stillTakes.splice(writing, 0, nextTake);
    return {
      stillTakes,
      stillTakeIndex: stillTakes.indexOf(shown),
      ...activeFieldsFromTake(shown),
    };
  }
  const nextTakes = takes.map((take, takeIndex) =>
    takeIndex === index ? { ...take, promptId, stillStatus: status } : take
  );
  return {
    stillTakes: nextTakes,
    stillTakeIndex: index,
    promptId,
    imageUrl: nextTakes[index]?.imageUrl,
    stillStatus: status,
  };
}

export function mergeRoleplayStoryStills(
  story: RoleplayStoryBeat[] | undefined,
  stills: RoleplayGalleryStill[]
): { story: RoleplayStoryBeat[]; changed: boolean } {
  const byPromptId = new Map(
    stills.map(entry => [entry.promptId.trim(), entry] as const).filter(([id]) => Boolean(id))
  );
  let changed = false;
  const next = (story ?? []).map(beat => {
    const takes = roleplayStillTakes(beat);
    let takeChanged = false;
    const updatedTakes = takes.map(take => {
      const id = take.promptId?.trim();
      if (!id) {
        return take;
      }
      const match = byPromptId.get(id);
      if (!match) {
        return take;
      }
      // Held by the adult-appearance gate: never an image on the card. A finished render being
      // checked reads as in flight; a withheld one as failed.
      // A legacy 'unchecked' mark is held like a pending one until it is re-checked (2026-12-06).
      if (
        match.adultCheck === 'pending' ||
        match.adultCheck === 'unchecked' ||
        match.adultCheck === 'withheld'
      ) {
        const galleryStatus = stillStatusFromGallery(match.status);
        const adultHold: RoleplayStillTake['adultHold'] =
          match.adultCheck === 'withheld'
            ? 'withheld'
            : galleryStatus === 'completed'
              ? 'checking'
              : undefined;
        const heldStatus: RoleplayStillStatus =
          adultHold === 'withheld' || galleryStatus === 'error'
            ? 'error'
            : galleryStatus === 'completed'
              ? 'running'
              : galleryStatus;
        if (!take.imageUrl && take.stillStatus === heldStatus && take.adultHold === adultHold) {
          return take;
        }
        takeChanged = true;
        const { imageUrl: _hidden, adultHold: _was, ...rest } = take;
        return { ...rest, stillStatus: heldStatus, ...(adultHold ? { adultHold } : {}) };
      }
      // A shot cut from the take (useStoryShotReframe) stays shown over the rendered still.
      const imageUrl = take.framedUrl?.trim() || match.imageUrl?.trim() || take.imageUrl;
      const stillStatus = stillStatusFromGallery(match.status);
      if (take.imageUrl === imageUrl && take.stillStatus === stillStatus && !take.adultHold) {
        return take;
      }
      takeChanged = true;
      const { adultHold: _released, ...released } = take;
      return { ...released, imageUrl, stillStatus };
    });
    const clipTakes = roleplayClipTakes(beat);
    let clipTakeChanged = false;
    const updatedClipTakes = clipTakes.map(take => {
      const id = take.clipPromptId?.trim();
      if (!id) {
        return take;
      }
      const match = byPromptId.get(id);
      if (!match) {
        return take;
      }
      const clipUrl = match.imageUrl?.trim() || take.clipUrl;
      const clipStatus = stillStatusFromGallery(match.status);
      if (take.clipUrl === clipUrl && take.clipStatus === clipStatus) {
        return take;
      }
      clipTakeChanged = true;
      return { ...take, clipUrl, clipStatus };
    });

    if (!takeChanged && !clipTakeChanged) {
      return beat;
    }
    changed = true;
    const indexedBeat = { ...beat, stillTakes: updatedTakes };
    const index = roleplayStillTakeIndex(indexedBeat);
    const shown = updatedTakes[index];
    const indexedClipBeat = { ...beat, clipTakes: updatedClipTakes };
    const clipIndex = roleplayClipTakeIndex(indexedClipBeat);
    const shownClip = updatedClipTakes[clipIndex];
    return {
      ...beat,
      ...(updatedTakes.length > 0
        ? {
            stillTakes: updatedTakes,
            stillTakeIndex: index,
            ...activeFieldsFromTake(shown),
          }
        : {}),
      ...(updatedClipTakes.length > 0
        ? {
            clipTakes: updatedClipTakes,
            clipTakeIndex: clipIndex,
            ...activeClipFieldsFromTake(shownClip),
          }
        : {}),
    };
  });
  return { story: next, changed };
}
