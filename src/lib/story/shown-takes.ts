import {
  ADULT_GATE_WAITING_MESSAGE,
  adultCheckWaits,
  adultHoldMessage,
} from '../adult/adult-appearance-gate';
import {
  adultParentLookup,
  effectiveAdultCheck,
  isGalleryEntryHiddenIn,
  type GalleryAdultCheck,
} from '../gallery/adult-check';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import type { GalleryReadState } from '../gallery/db-store';
import {
  roleplayClipTakeIndex,
  roleplayClipTakes,
  roleplayStillTakeIndex,
  roleplayStillTakes,
} from './roleplay-gallery-takes';
import type { RoleplayStoryBeat } from './roleplay';

/** Waiting for a check that is still to come or under way. */
export const TAKE_CHECK_NOT_DONE_MESSAGE = 'Not shown yet: its adult check is not finished.';
/** Its Gallery row isn't in yet, so its mark isn't known. */
export const TAKE_NOT_READ_MESSAGE = 'Not shown yet: the Gallery is still loading.';

/** Nor will it be: reading the Gallery failed, and failed again. */
export const GALLERY_NOT_READ_MESSAGE = "Not shown: the Gallery couldn't be read. Reload the page.";

export type TakeHold = { withheld: boolean; why: string };
export type TakeHolds = {
  still: (promptId: string | undefined) => TakeHold | null;
  clip: (promptId: string | undefined, url: string | undefined) => TakeHold | null;
};

function holdOf(check: GalleryAdultCheck | undefined): TakeHold {
  if (check?.state === 'withheld') return { withheld: true, why: adultHoldMessage(check) };
  const notRun = check?.state === 'unchecked' || adultCheckWaits(check);
  return {
    withheld: false,
    why: notRun ? ADULT_GATE_WAITING_MESSAGE : TAKE_CHECK_NOT_DONE_MESSAGE,
  };
}

/**
 * Which takes the Gallery holds, by their own mark or that of a picture they were made from.
 * `read`: is every Gallery row in? Until then a clip whose row or source is missing is not
 * shown. (A held still has no address in the saved story, so a missing row says nothing there.)
 */
export function takeHolds(
  gallery: readonly ComfyGalleryEntry[],
  read: GalleryReadState
): TakeHolds {
  const parentOf = adultParentLookup(gallery);
  const byPrompt = new Map(gallery.map(entry => [entry.promptId?.trim(), entry] as const));
  const byId = new Map(gallery.map(entry => [entry.id, entry] as const));
  const held = (entry: ComfyGalleryEntry | undefined) =>
    entry && isGalleryEntryHiddenIn(entry, parentOf)
      ? holdOf(effectiveAdultCheck(entry, parentOf))
      : null;
  const complete = (entry: ComfyGalleryEntry | undefined) => {
    const seen = new Set<string>();
    let at = entry;
    while (at) {
      const parent = at.parentGalleryEntryId?.trim();
      if (!parent || seen.has(parent)) return true;
      seen.add(parent);
      at = byId.get(parent);
    }
    return false;
  };
  return {
    still: promptId => (promptId?.trim() ? held(byPrompt.get(promptId.trim())) : null),
    clip: (promptId, url) => {
      const id = /\/api\/gallery\/media\/([^/?#]+)/.exec(url ?? '')?.[1];
      const rows = [
        ...(promptId?.trim() ? [byPrompt.get(promptId.trim())] : []),
        ...(id ? [byId.get(id)] : []),
      ];
      const hold = rows.map(held).find(Boolean);
      if (hold) return hold;
      return read !== 'all' && rows.length > 0 && !rows.some(complete)
        ? {
            withheld: false,
            why: read === 'failed' ? GALLERY_NOT_READ_MESSAGE : TAKE_NOT_READ_MESSAGE,
          }
        : null;
    },
  };
}

export type ShownBeat = {
  /** What to draw. Never saved: the story keeps its addresses, so a take comes back by itself. */
  beat: RoleplayStoryBeat;
  /** Why the chosen still, or the chosen clip, isn't drawn. */
  still: TakeHold | null;
  clip: TakeHold | null;
};

/** A scene without the pictures and clips that are held, for drawing it. */
export function shownBeat(beat: RoleplayStoryBeat, holds: TakeHolds): ShownBeat {
  const stills = roleplayStillTakes(beat);
  const stillHolds = stills.map(take =>
    take.stillStatus === 'completed' && take.imageUrl?.trim() ? holds.still(take.promptId) : null
  );
  const clips = roleplayClipTakes(beat);
  const clipHolds = clips.map(take =>
    take.clipStatus === 'completed' && take.clipUrl?.trim()
      ? holds.clip(take.clipPromptId, take.clipUrl)
      : null
  );
  const still = stillHolds[roleplayStillTakeIndex(beat)] ?? null;
  const clip = clipHolds[roleplayClipTakeIndex(beat)] ?? null;
  if (![...stillHolds, ...clipHolds].some(Boolean)) return { beat, still, clip };
  const noStill = (hold: TakeHold) => ({
    imageUrl: undefined,
    stillStatus: hold.withheld ? ('error' as const) : ('running' as const),
  });
  const noClip = { clipUrl: undefined, clipStatus: undefined };
  return {
    beat: {
      ...beat,
      stillTakes: stills.map((take, i) => {
        const hold = stillHolds[i];
        return hold
          ? { ...take, ...noStill(hold), adultHold: hold.withheld ? 'withheld' : 'checking' }
          : take;
      }),
      clipTakes: clips.map((take, i) => (clipHolds[i] ? { ...take, ...noClip } : take)),
      ...(still ? noStill(still) : {}),
      ...(clip ? noClip : {}),
    },
    still,
    clip,
  };
}
