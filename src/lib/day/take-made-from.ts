/**
 * Stale takes (3a, the user's rule 2026-12-07): "record what each new take was made from; mark
 * 'Made before the line changed' (or beat, place and so on); rank such a take below matching
 * ones; a line change marks the clip, not the still. Old takes stay 'unknown' and are never
 * marked."
 *
 * A take records short hashes of its shot as it was queued, one per group of fields
 * ({@link TakeMadeFrom}); its clip records a hash of the words it speaks ({@link clipLineHash}).
 * Compared with the shot now, a group that differs makes the still stale, a line that differs
 * makes the clip stale. A shot cut from a master also records the master take it came from
 * ({@link TakeCutFrom}): a changed master take marks it too ({@link masterTakeStale}). No record (a
 * take made before this release): unknown, never marked. Pure — the page, the server run and Film
 * read it.
 */
import { sceneKeptBy, type SavedScene, type SceneOutfit, type SceneTake } from './scenes';
import {
  inferDayLength,
  normalizeDayIntimateMix,
  normalizeDaySlots,
  type DaySlot,
} from './planner';
import { dayMoodFlavor } from './mood-flavor';
import { DAY_THEMES } from './themes';
import { normalizeDayWeather } from './weather';
import { normalizeSpokenLine } from '../video/ltx25-renderer';
import {
  CLIP_LINE_VERSION,
  STALE_PARTS,
  TAKE_GROUPS,
  TAKE_MADE_FROM_VERSION,
  clipLineHash,
  clipLineWordsHash,
  fieldsHash,
  masterTakePrint,
  normalizeClipLineHash,
  normalizeLineClearedByApp,
  normalizeTakeCutFrom,
  normalizeTakeMadeFrom,
  readClipLine,
  type ClipLineFields,
  type StalePart,
  type TakeCutFrom,
  type TakeGroup,
  type TakeMadeFrom,
} from './take-made-from-record';

export {
  CLIP_LINE_VERSION,
  STALE_PARTS,
  TAKE_GROUPS,
  TAKE_MADE_FROM_VERSION,
  clipLineHash,
  clipLineWordsHash,
  masterTakePrint,
  normalizeClipLineHash,
  normalizeTakeCutFrom,
  normalizeTakeMadeFrom,
  type StalePart,
  type TakeCutFrom,
  type TakeGroup,
  type TakeMadeFrom,
};

/** The shot a take is made from: its slot, the mood fields, and the page-wide outfit fields. */
export type TakeShotInput = {
  slot: DaySlot;
  /** The mood fields (dayMood, intimatePlayful, intimateMix, dayWeather, partner, companions). */
  mood?: Record<string, unknown> | null;
  /**
   * The page-wide outfit fields (SceneOutfit, or the working settings they are read from).
   * Undefined: not known (a Scene saved before it kept its outfit) — the clothes are not compared.
   */
  outfit?: Record<string, unknown> | SceneOutfit | null;
};

const CLOTHES_FIELDS = [
  'customGarmentImageUrl',
  'customGarmentImageFilename',
  'customGarmentDescription',
  'footwear',
  'footwearImageUrl',
  'footwearImageFilename',
] as const;

/** A clothes field as a Scene stores it (scenes.ts sceneOutfitOf), so both sides read alike. */
function clothesField(field: (typeof CLOTHES_FIELDS)[number], value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (field.endsWith('Url')) {
    const url = text.slice(0, 2048);
    return url && !url.startsWith('data:') && !url.startsWith('blob:') ? url : undefined;
  }
  return text.slice(0, field === 'customGarmentDescription' ? 2000 : 400) || undefined;
}

const hashOf = fieldsHash;

/** The slot as a Scene stores it (sceneSlotOf's normalising), so both sides read alike. */
function normalSlot(slot: DaySlot): DaySlot {
  const all = normalizeDaySlots([slot], inferDayLength([slot.id]));
  return all.find(entry => entry.id === slot.id) ?? slot;
}

/**
 * A shot's groups, hashed. Which fields each group reads, and why some are left out:
 * - place: id, label, time of day, location words, location record.
 * - beat: the beat, and whether it is still the player's own words (the prompt reads that).
 *   Day's own earlier beat (`sceneHintsDay`, "Use Day's scene") is not rendered.
 * - pose: layout, photo pose, where she looks, Try another's count, camera.
 * - side: her side in a two-shot and the side she looks to alone. Recorded only when set, and a
 *   take is marked only when a side it was made with is now the other side: a run sets the
 *   scene's side as its own field (docs/scene-versions.md), and a side filled in where there was
 *   none ("as drawn") may well be what the take shows.
 * - kit: the look and the outfit kit picked by hand (a kit auto-picked at queue time is Day's
 *   choice, re-picked per take — not the shot).
 * - clothes: the clothing photo and words, the shoes (not the plate: its isolation keys and
 *   copies change without the shot changing).
 * - mood: the mood as played (Intimate · Playful as Raunchy), the intimate mix (missing = Mixed).
 * - weather; people: the partner, companions, the third and fourth Cast members; light.
 * - other: the story state (what she carries, how she feels) and an empty-place shot.
 * Not read: the engine (how it is rendered, not what), the line and everything the clip alone
 * says (narration, an event's move).
 *
 * An empty-place shot (`placeOnly`, take-helpers.ts placeShotJob) renders only its place and its
 * words: it records {@link PLACE_ONLY_GROUPS} — nobody's pose, people, kit, clothes or mood is in
 * it, and its light and weather are not read either. Only groups both sides know are compared
 * ({@link staleGroups}), so a shot turned to or from an empty place is marked by `other`.
 */
export function takeShotGroups(input: TakeShotInput): TakeMadeFrom {
  const slot = normalSlot(input.slot);
  const mood = input.mood ?? {};
  const typed = slot.sceneHintsTyped?.trim();
  const side = hashOf({ lead: slot.poseLead, look: slot.poseLookSide });
  const hasSide = Boolean(slot.poseLead || slot.poseLookSide);
  const out: TakeMadeFrom = {
    v: TAKE_MADE_FROM_VERSION,
    beat: hashOf({
      beat: slot.sceneHints,
      typed: Boolean(typed) && typed === slot.sceneHints?.trim(),
    }),
    place: hashOf({
      id: slot.id,
      label: slot.label,
      timeOfDay: slot.timeOfDay,
      location: slot.location,
      locationId: slot.locationId,
    }),
    pose: hashOf({
      layout: slot.poseLayout,
      photo: slot.posePhoto,
      look: slot.poseLook,
      variant: slot.poseVariant || undefined,
      camera: slot.poseCamera,
    }),
    people: hashOf({
      partner: mood.partnerCharacterId,
      companions: mood.allowCompanions === true,
      third: slot.thirdCastId,
      fourth: slot.fourthCastId,
    }),
    kit: hashOf({
      look: slot.lookId,
      kit: slot.wardrobeAuto === true ? undefined : slot.wardrobeId,
    }),
    mood: hashOf({
      mood:
        dayMoodFlavor({
          dayMood: typeof mood.dayMood === 'string' ? mood.dayMood : undefined,
          intimatePlayful: mood.intimatePlayful === true,
        })
          ?.trim()
          .toLowerCase() || 'everyday',
      mix: normalizeDayIntimateMix(mood.intimateMix),
    }),
    weather: hashOf({ weather: normalizeDayWeather(mood.dayWeather) ?? undefined }),
    light: hashOf({ light: slot.lighting }),
    other: hashOf({ state: slot.state, placeOnly: slot.placeOnly === true }),
    ...(hasSide ? { side } : {}),
  };
  if (slot.placeOnly === true) {
    return Object.fromEntries(
      Object.entries(out).filter(
        ([key]) => key === 'v' || (PLACE_ONLY_GROUPS as readonly string[]).includes(key)
      )
    ) as TakeMadeFrom;
  }
  if (input.outfit) {
    const outfit = input.outfit as Record<string, unknown>;
    out.clothes = hashOf(
      Object.fromEntries(CLOTHES_FIELDS.map(field => [field, clothesField(field, outfit[field])]))
    );
  }
  return out;
}

/**
 * The groups an empty-place shot is made from (the user's answer 2026-12-08: place-only shots
 * record too): its place, its words (the beat — the place picture's look) and `other` (that it is
 * an empty place). Not pose, people, kit, clothes, mood, side, light or weather: the place
 * picture reads none of them (location/picture.ts).
 */
export const PLACE_ONLY_GROUPS = ['beat', 'place', 'other'] as const satisfies readonly TakeGroup[];

/** A Scene's shot, as {@link takeShotGroups} reads it (its outfit only when it kept one). */
export function sceneShotGroups(
  scene: Pick<
    SavedScene,
    | 'slot'
    | 'outfit'
    | 'dayMood'
    | 'intimatePlayful'
    | 'intimateMix'
    | 'dayWeather'
    | 'partnerCharacterId'
    | 'allowCompanions'
  >
): TakeMadeFrom {
  return takeShotGroups({
    slot: scene.slot,
    mood: scene as Record<string, unknown>,
    outfit: scene.outfit ?? null,
  });
}

type StaleScene = Parameters<typeof sceneShotGroups>[0];

/**
 * The groups of the shot that changed since the take was made: [] when it matches, null when it is
 * unknown (no record). Only groups both sides know are compared; the side only when both set it.
 */
export function staleGroups(
  take: Pick<SceneTake, 'madeFrom'> | null | undefined,
  scene: StaleScene,
  /** The scene's groups when already worked out (a list of takes reads them once). */
  now: TakeMadeFrom = sceneShotGroups(scene)
): TakeGroup[] | null {
  const made = normalizeTakeMadeFrom(take?.madeFrom);
  if (!made) return null;
  return TAKE_GROUPS.filter(group => {
    const was = made[group];
    const is = now[group];
    return Boolean(was && is && was !== is);
  });
}

/** What {@link masterTakeStale} reads of the Cast's Scenes: each one's id, takes and kept take. */
export type MasterLookupScene = Pick<SavedScene, 'id' | 'takes' | 'keptTakeId'>;

/** The master's kept take, as a cut is taken from it (scene-master.ts, run-loop-server.ts). */
function masterKeptTake(master: MasterLookupScene | undefined) {
  return master?.keptTakeId ? master.takes.find(take => take.id === master.keptTakeId) : undefined;
}

/**
 * What a shot cut from its master is made from, recorded on the cut's take when it is kept: the
 * shot as it was ({@link sceneShotGroups}, the same groups as a rendered take) and the master take
 * it was cut from ({@link TakeCutFrom}). `master` is the master Scene as it was when the cut was
 * asked for; its kept take is the one cut from. No cut-from part when it has no kept take.
 */
export function masterCutMadeFrom(
  scene: StaleScene,
  master: MasterLookupScene,
  /** The master take the cut was made from, when known (else the master's kept take). */
  masterTake: { id: string; imageUrl: string } | undefined = masterKeptTake(master)
): Pick<SceneTake, 'madeFrom' | 'cutFrom'> {
  return {
    madeFrom: sceneShotGroups(scene),
    ...(masterTake
      ? { cutFrom: { scene: master.id, take: masterTake.id, print: masterTakePrint(masterTake) } }
      : {}),
  };
}

/**
 * A shot cut from a master whose master take has changed since (the user's rule 2026-12-07):
 * true when the master Scene is gone, has no kept take, keeps another take, or its kept take's
 * picture was replaced ({@link masterTakePrint}); false when it is the same; null when unknown — no
 * cut-from record (not a cut, or one cut before this was recorded), or no Scenes to look in.
 * `scenes` must be the Cast's Scenes (or at least the cut's script scene): a master not among them
 * reads as gone.
 */
export function masterTakeStale(
  take: Pick<SceneTake, 'cutFrom'> | null | undefined,
  scenes: readonly MasterLookupScene[] | undefined
): boolean | null {
  const from = normalizeTakeCutFrom(take?.cutFrom);
  if (!from || !scenes) return null;
  const kept = masterKeptTake(scenes.find(scene => scene.id === from.scene));
  return !kept || masterTakePrint(kept) !== from.print;
}

/**
 * What is stale about a take's still: its shot's changed groups ({@link staleGroups}) and, on a
 * shot cut from a master, `master` when its master take changed ({@link masterTakeStale}) — the one
 * rule for a still's mark, a run's ranking and its kept-take decisions. [] when nothing is known
 * to have changed (unknown parts are not marked). Without `scenes`, the master is not compared.
 */
export function staleParts(
  take: Pick<SceneTake, 'madeFrom' | 'cutFrom'> | null | undefined,
  scene: StaleScene,
  now?: TakeMadeFrom,
  scenes?: readonly MasterLookupScene[]
): StalePart[] {
  const groups: StalePart[] = (staleGroups(take, scene, now) ?? []).flatMap(group =>
    group === 'mood'
      ? moodPartsChanged(take, scene)
      : group === 'people'
        ? peoplePartChanged(take, scene, scenes)
        : [group]
  );
  return masterTakeStale(take, scenes) ? [...groups, 'master'] : groups;
}

const MOOD_FLAVORS = [
  'everyday',
  'suggestive',
  'sport',
  'vacation',
  'intimate',
  'raunchy',
  ...Object.keys(DAY_THEMES),
];
const MIXES = ['solo', 'mixed', 'duo'] as const;

const moodHash = (mood: string, mix: string) => hashOf({ mood, mix });

/**
 * Which part of a stale `mood` group changed (mood plan step 3b wording): `mood` when the take's
 * record matches the shot with only its Mood (and Playful) changed, `mix` when only its Mix did,
 * both when neither alone explains it. Never "the mood" for a change of the mix alone.
 */
function moodPartsChanged(
  take: Pick<SceneTake, 'madeFrom'> | null | undefined,
  scene: StaleScene
): StalePart[] {
  const was = normalizeTakeMadeFrom(take?.madeFrom)?.mood;
  const flavor =
    dayMoodFlavor({
      dayMood: typeof scene.dayMood === 'string' ? scene.dayMood : undefined,
      intimatePlayful: scene.intimatePlayful === true,
    })
      ?.trim()
      .toLowerCase() || 'everyday';
  const mix = normalizeDayIntimateMix(scene.intimateMix);
  if (MIXES.some(other => other !== mix && moodHash(flavor, other) === was)) return ['mix'];
  if (MOOD_FLAVORS.some(other => other !== flavor && moodHash(other, mix) === was)) return ['mood'];
  return ['mood', 'mix'];
}

/**
 * Which part of a stale `people` group changed: `partner` when the take's record matches the shot
 * with only another partner (none, or one of the Cast's Scenes' partners), else `people` ("who is
 * in it": the companions or a third or fourth Cast).
 */
function peoplePartChanged(
  take: Pick<SceneTake, 'madeFrom'> | null | undefined,
  scene: StaleScene,
  scenes?: readonly MasterLookupScene[]
): StalePart[] {
  const was = normalizeTakeMadeFrom(take?.madeFrom)?.people;
  const slot = normalSlot(scene.slot);
  const people = (partner: string | undefined) =>
    hashOf({
      partner,
      companions: scene.allowCompanions === true,
      third: slot.thirdCastId,
      fourth: slot.fourthCastId,
    });
  const candidates = new Set<string | undefined>([undefined, '']);
  for (const other of scenes ?? []) {
    const id = (other as Partial<Pick<SavedScene, 'partnerCharacterId'>>).partnerCharacterId;
    if (id) candidates.add(id);
  }
  candidates.delete(scene.partnerCharacterId);
  return [...candidates].some(partner => people(partner) === was) ? ['partner'] : ['people'];
}

/** The fields of a shot {@link clipLineStale} reads: the words, and who cleared them. */
export type ClipLineShot = ClipLineFields & { lineClearedByApp?: string };

/** No line and no reply (what the app's clear leaves, or yours). */
function lineEmpty(slot: ClipLineShot): boolean {
  return !normalizeSpokenLine(slot.line) && !normalizeSpokenLine(slot.replyLine);
}

/**
 * The take's clip says words the shot no longer has, because you changed them: true; false when
 * they match; null when unknown or not yours to mark — the one rule for the clip's mark, the
 * page's and the server run's alike.
 * - No clip, or a clip made before its line was recorded: unknown.
 * - The app cleared the line itself (a new take on a Scene not from a script, clearDaySlotLine)
 *   and nothing was typed since (`lineClearedByApp` still matches the words): not marked (the
 *   user's rule 2026-12-07: "mark only when I changed the line"). A line you type after that —
 *   or one you clear again — is yours: clips made before it are marked.
 * - The line empty with no record of who cleared it, on a clip recorded before the app's clears
 *   were ({@link CLIP_LINE_VERSION} 1): the app may have cleared it then — unknown, never marked.
 *   On a clip recorded since, an empty line with no record is a clear of yours: marked.
 */
export function clipLineStale(
  take: Pick<SceneTake, 'clipUrl' | 'clipLine'> | null | undefined,
  scene: { slot: ClipLineShot }
): boolean | null {
  if (!take?.clipUrl) return null;
  const was = readClipLine(take.clipLine);
  if (!was) return null;
  const now = clipLineWordsHash(scene.slot);
  if (was.hash === now) return false;
  if (normalizeLineClearedByApp(scene.slot.lineClearedByApp, scene.slot)) return null;
  if (was.v < CLIP_LINE_VERSION && lineEmpty(scene.slot)) return null;
  return true;
}

const GROUP_NAME: Record<StalePart, string> = {
  beat: 'the beat',
  place: 'the place',
  pose: 'the pose',
  people: 'who is in it',
  kit: 'the outfit',
  clothes: 'the outfit',
  mood: 'the mood',
  mix: 'the mix',
  partner: 'the partner',
  weather: 'the weather',
  light: 'the light',
  side: 'the screen side',
  other: 'the shot',
  master: 'the master take',
};

/**
 * "made before the beat changed" — the changed groups named (lower case, to go in a sentence):
 * one, or two joined with "and"; three or more read "the shot". A cut's master take is named
 * like a group: "made before the master take changed", "…the beat and the master take changed".
 * Empty when none changed.
 */
export function madeBeforeText(groups: readonly StalePart[] | null | undefined): string {
  const names = [...new Set((groups ?? []).map(group => GROUP_NAME[group]))];
  if (!names.length) return '';
  const what =
    names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : 'the shot';
  return `made before ${what} changed`;
}

/** A still's mark: "Made before the beat changed" (empty when it matches or is unknown). */
export function staleMarkText(groups: readonly StalePart[] | null | undefined): string {
  const text = madeBeforeText(groups);
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

/** A clip's mark: the words it says changed since. */
export const CLIP_LINE_STALE_TEXT = 'Made before the line changed';

/**
 * What is stale about a take, for its marks (the take strip, the kept take, a Short card, Film's
 * What next): its still's changed groups and its clip's line. Unknown parts are not marked.
 */
export type TakeStaleness = {
  /** The still's changed groups, and `master` for a cut whose master take changed ([] none, or unknown). */
  still: StalePart[];
  /** Its clip says words the shot no longer has. */
  clip: boolean;
};

export function takeStaleness(
  take: Pick<SceneTake, 'madeFrom' | 'cutFrom' | 'clipUrl' | 'clipLine'> | null | undefined,
  scene: StaleScene,
  now?: TakeMadeFrom,
  /** The Cast's Scenes: a cut's master take is compared ({@link masterTakeStale}); unset: not. */
  scenes?: readonly MasterLookupScene[]
): TakeStaleness {
  return {
    still: staleParts(take, scene, now, scenes),
    clip: clipLineStale(take, scene) === true,
  };
}

/**
 * One short line for a stale kept take (a Short card, Film's What next): "Kept take made before
 * the beat changed", or for its clip "Kept take's clip made before the line changed"; empty when
 * neither is stale.
 */
export function keptStaleLine(staleness: TakeStaleness): string {
  if (staleness.still.length) return `Kept take ${madeBeforeText(staleness.still)}`;
  return staleness.clip ? 'Kept take’s clip made before the line changed' : '';
}

/** The kept take's staleness ({@link takeStaleness}); none when nothing is kept. */
export function keptTakeStaleness(
  scene: StaleScene & Pick<SavedScene, 'takes' | 'keptTakeId'>,
  /** The Cast's Scenes: a kept cut's master take is compared; unset: not. */
  scenes?: readonly MasterLookupScene[]
): TakeStaleness {
  const kept = scene.keptTakeId ? scene.takes.find(take => take.id === scene.keptTakeId) : null;
  return kept ? takeStaleness(kept, scene, undefined, scenes) : { still: [], clip: false };
}

/**
 * The Scene's kept take was made before its shot changed, or (a cut, `scenes` given) before its
 * master take changed — the still; its clip is apart.
 */
export function keptStillStale(
  scene: StaleScene & Pick<SavedScene, 'takes' | 'keptTakeId'>,
  scenes?: readonly MasterLookupScene[]
): boolean {
  return keptTakeStaleness(scene, scenes).still.length > 0;
}

/**
 * A take cut from a master (scene-master.ts): its id says so (`master-<who>-<shot>-…`, the server
 * run's cut step and Shoot from the masters) or it recorded its master take ({@link TakeCutFrom}).
 */
export function takeIsMasterCut(
  take: Pick<SceneTake, 'id'> & Partial<Pick<SceneTake, 'cutFrom'>>
): boolean {
  return take.id.startsWith('master-') || Boolean(normalizeTakeCutFrom(take.cutFrom));
}

/**
 * The Scene's kept take stands as yours: kept by your hand, or by a keeper not recorded (a take kept
 * before 2026-12-07) — read as yours, so a run never overrides a choice it can't tell was its own.
 * False when nothing is kept, or a run kept it.
 *
 * A cut from a master with no keeper recorded is the run's (the user's answer 2026-12-08: "Cuts
 * from 'Shoot from the masters' and from Short runs count as the run's keeps … I'd treat [existing
 * cuts] as the run's unless I've changed their kept take since"): only a cut you kept by hand
 * (`keptBy` hand) is yours. A kept take that isn't a cut, keeper unknown, stays yours. Without
 * `takes`, a cut is told by its id alone.
 */
export function keptAsYours(
  scene: Pick<SavedScene, 'keptTakeId' | 'keptBy'> & Partial<Pick<SavedScene, 'takes'>>
): boolean {
  if (!scene.keptTakeId) return false;
  const by = sceneKeptBy(scene);
  if (by) return by === 'hand';
  const kept = scene.takes?.find(take => take.id === scene.keptTakeId) ?? { id: scene.keptTakeId };
  return !takeIsMasterCut(kept);
}

/**
 * The shot a kept cut was made from has changed in what decides its crop of the master (#112,
 * the owner's answer 2026-12-10: "only new cuts" — a shot already cut keeps its cut until its wide
 * or the shot itself changes): its `pose` group (framing, layout, where she looks, a photo pose)
 * or its `people` group (who is in frame). The beat's words, the place, the clothes, the light and
 * the line don't move the crop — a cut is the master's picture — and are not counted. Unknown (a
 * cut from before shots were recorded): not changed, so it isn't redone on a guess.
 */
export const MASTER_CUT_SHOT_GROUPS = ['pose', 'people'] as const satisfies readonly TakeGroup[];

export function masterCutShotChanged(
  kept: Pick<SceneTake, 'madeFrom'>,
  scene: StaleScene
): boolean {
  const changed = staleGroups(kept, scene) ?? [];
  return changed.some(group => (MASTER_CUT_SHOT_GROUPS as readonly TakeGroup[]).includes(group));
}

/** The kept take is a cut whose master take is the one it was cut from (or newer, unrecorded). */
function keptCutOfThisMaster(
  kept: SceneTake,
  masterTake: Pick<SceneTake, 'at'>,
  scenes: readonly MasterLookupScene[]
): boolean {
  const masterChanged = masterTakeStale(kept, scenes);
  return masterChanged === false || (masterChanged === null && kept.at >= masterTake.at);
}

/**
 * The shot's kept cut holds whatever cut the plan would pick now: you kept it by hand (the user's
 * answer 2026-12-08), or the run's, from this master take, its shot unchanged
 * ({@link masterCutShotChanged}). Shoot from the masters plans the shots around it from it, so a
 * new cut beside it is never the same cut (masterCutsInOrder's `held`).
 */
export function keptMasterCutHolds(
  scene: StaleScene & Pick<SavedScene, 'takes' | 'keptTakeId' | 'keptBy'>,
  masterTake: Pick<SceneTake, 'at'>,
  scenes: readonly MasterLookupScene[]
): boolean {
  const kept = scene.keptTakeId
    ? scene.takes.find(take => take.id === scene.keptTakeId)
    : undefined;
  if (!kept || !takeIsMasterCut(kept)) return false;
  if (keptAsYours(scene)) return true;
  return keptCutOfThisMaster(kept, masterTake, scenes) && !masterCutShotChanged(kept, scene);
}

/**
 * Shoot from the masters leaves a shot's kept take as it is (SceneShootFromMasters.tsx) when it
 * holds ({@link keptMasterCutHolds}: kept by hand, or from this master take with its shot
 * unchanged), or it is this shot's planned cut (`cutPrefix`, `master-<who>-<shot>-`) from this
 * master take. Any other kept take, or none, is cut again.
 */
export function masterCutStands(
  scene: StaleScene & Pick<SavedScene, 'takes' | 'keptTakeId' | 'keptBy'>,
  cutPrefix: string,
  masterTake: Pick<SceneTake, 'at'>,
  /** The Cast's Scenes (the master among them). */
  scenes: readonly MasterLookupScene[]
): boolean {
  if (keptMasterCutHolds(scene, masterTake, scenes)) return true;
  const kept = scene.keptTakeId
    ? scene.takes.find(take => take.id === scene.keptTakeId)
    : undefined;
  return Boolean(kept?.id.startsWith(cutPrefix) && keptCutOfThisMaster(kept, masterTake, scenes));
}

/**
 * Your kept take made before its shot changed (its still), or with a clip made before you changed
 * the line: what is stale about it — else null. The user's rule, 2026-12-07: "a take I kept by
 * hand stays kept even when it's stale. The run adds its new take beside it, says so in 'What it
 * did', and doesn't animate over my choice." A run renders such a Scene again when its still is
 * stale (sceneKeptForRun), but never keeps the new take over yours or animates for it; a stale
 * clip on it is not made again (continuous-take.ts keptClipNeeded). A take a run kept goes as
 * before (3a): the run's new take may replace it, and its clip is made again.
 */
export function keptStaleOfYours(
  scene: StaleScene & Pick<SavedScene, 'takes' | 'keptTakeId' | 'keptBy'>,
  /** The Cast's Scenes: a kept cut whose master take changed is stale too; unset: not compared. */
  scenes?: readonly MasterLookupScene[]
): TakeStaleness | null {
  if (!keptAsYours(scene)) return null;
  const staleness = keptTakeStaleness(scene, scenes);
  return staleness.still.length || staleness.clip ? staleness : null;
}

/**
 * The groups a Short's change moves on its Shots (mood plan step 3b): its Mood, Mix, Weather and
 * Partner are recorded as `mood`, `people` and `weather`.
 */
const MOOD_FOLLOW_GROUPS: readonly StalePart[] = ['mood', 'mix', 'people', 'partner', 'weather'];

/**
 * A kept take that stays kept though it is stale: yours ({@link keptStaleOfYours}), or one a run
 * kept whose still was made before only its mood, people or weather changed (mood plan step 3b,
 * reviewer decision 2026-12-14: "kept takes stay kept, run-kept ones included; the next run adds a
 * take beside the kept one and says so"). A run-kept take stale in anything else goes as before
 * (the run's new take may replace it). Else null.
 */
export function keptStaleStays(
  scene: StaleScene & Pick<SavedScene, 'takes' | 'keptTakeId' | 'keptBy'>,
  scenes?: readonly MasterLookupScene[]
): TakeStaleness | null {
  const yours = keptStaleOfYours(scene, scenes);
  if (yours) return yours;
  if (!scene.keptTakeId) return null;
  const staleness = keptTakeStaleness(scene, scenes);
  if (staleness.clip || !staleness.still.length) return null;
  return staleness.still.every(part => MOOD_FOLLOW_GROUPS.includes(part)) ? staleness : null;
}
