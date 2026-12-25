/**
 * Play's tool settings: Story (roleplay), Outfit (fitting), Day and Look (moodboard) — their
 * shapes and defaults, added to the shared settings by declaration merging
 * (FeatureToolSettings in settings-cache.ts; docs/architecture-boundaries.md).
 */

import type { CutToolCache } from '../film/cut-room';
import type { FilmGuideToolCache } from './guide-me';
import { sceneToolWithTakeLists } from '../day/shot-takes-read';
import { registerToolStoreCodec } from '../settings/cache';
import { registerToolSchema, type StoredMigration } from '../settings/tool-schema';

export type RoleplayToolCache = {
  personaId?: string;
  customPersona?: string;
  characterName?: string;
  extraHints?: string;
  setting?: string;
  tone?: import('../story/roleplay').RoleplayTone;
  content?: import('../story/roleplay').RoleplayContentId;
  playAs?: import('../story/roleplay').RoleplayPlayAs;
  referenceImageUrl?: string;
  referenceImageFilename?: string;
  referenceOriginalUrl?: string;
  referenceOriginalFilename?: string;
  isolateSubject?: boolean;
  referenceIsolated?: boolean;
  /** The Cast this photo was set for: another Cast's photo is re-seeded, never queued. */
  referenceCharacterId?: string;
  bio?: import('../story/roleplay').RoleplayBio;
  story?: import('../story/roleplay').RoleplayStoryBeat[];
  /**
   * The story's facts section (Story item 5): who is whose, where things are, the open question.
   * Written when a scene is picked; used only while the story still ends at that scene.
   */
  storyFacts?: import('../story/roleplay').RoleplayStoryFacts;
  /** Unpicked beat cards remembered across rolls for continuity. */
  rejectedScenes?: import('../story/roleplay').RoleplayScene[];
  autoQueue?: boolean;
  /** Still frames only, or still-then-clip / clip-to-clip film loop. Default clip. */
  beatOutput?: 'still' | 'clip';
  allowGore?: boolean;
  activeSessionId?: string;
  /** Filter catalog kits on Story (same strip as Day/Outfit). */
  wardrobeCategoryFilter?: import('../wardrobe/catalog-ui').WardrobeCategoryFilter;
  /** Locked outfit kit for Story stills (Image 2 packshot when no BYO). */
  wardrobeId?: string;
  /** Bring-your-own clothing packshot (Image 2) — overrides kit packshot when set. */
  customGarmentImageUrl?: string;
  customGarmentImageFilename?: string;
  /** Vision scan of the BYO clothing photo — text cue for Story stills. */
  customGarmentDescription?: string;
  /** Footwear worn with the outfit, in words ('' / unset = auto). See footwear.ts. */
  footwear?: string;
  /** Footwear packshot (a kit's, or your own photo) — rides in Image 2 with the clothing. */
  footwearImageUrl?: string;
  footwearImageFilename?: string;
  /** Adult roll mix: solo / duo / mixed (same chips as Day Intimate). */
  intimateMix?: import('../day/planner').DayIntimateMix;
};

/** Fitting Room — outfit try-on from a Cast plate + locked wardrobe kit. */
export type FittingToolCache = {
  /**
   * The try-ons in Compare (finished ones) and the one still rendering. Kept so a reload, or
   * opening Outfit on another device, still has the try-ons to choose between.
   */
  compareTryOns?: import('../fitting/room').FittingCompareTryOn[];
  pendingTryOn?: import('../fitting/room').FittingPendingTryOn;
  isolateSubject?: boolean;
  referenceIsolated?: boolean;
  /** The Cast the plate was applied for: a plate of another Cast is re-seeded, not tried on. */
  referenceCharacterId?: string;
  /**
   * The default engine Outfit last switched to (fittingDefaultEngineSwitch): it switches once per
   * best-installed engine, so the player's own pick stays until that changes.
   */
  defaultEngineApplied?: string;
  referenceImageUrl?: string;
  referenceImageFilename?: string;
  referenceOriginalUrl?: string;
  referenceOriginalFilename?: string;
  /** Optional freeform notes layered onto the outfit edit instruction. */
  notes?: string;
  /** Cast character that owns {@link notes}; reset when Cast changes (incl. remount). */
  notesCharacterId?: string;
  /** Filter full-catalog wardrobe kits by clothing type. */
  wardrobeCategoryFilter?: import('../wardrobe/catalog-ui').WardrobeCategoryFilter;
  /** Lazy draft try-on thumbs keyed by wardrobeId::lookId. */
  kitPreviews?: Record<string, import('../fitting/kit-previews').FittingKitPreview>;
  /** Auto-queue draft previews for the swipe deck when a plate is ready. */
  autoKitPreviews?: boolean;
  /** Kits starred in Outfit (★), shown first above the picker. */
  favoriteKitIds?: string[];
  /** Kits last tried on, newest first (at most 8). */
  recentKitIds?: string[];
  /** White cut-out plate used only for draft kit previews (sidecar; main ref unchanged). */
  previewPlateFilename?: string;
  previewPlateUrl?: string;
  previewPlateSourceKey?: string;
  /** Look→Outfit: await this Comfy still, then stamp it as the try-on plate. */
  pendingOutfitPlatePromptId?: string;
  /** Cast that queued {@link pendingOutfitPlatePromptId}. Completion must not stamp whoever is active. */
  pendingOutfitPlateCharacterId?: string;
  /** The look it was queued for (Cast home's Generate plate); unset = whichever look is active. */
  pendingOutfitPlateLookId?: string;
  /**
   * User cleared the Outfit plate — do not auto-reseed from Cast, and let Look
   * Extract queue a fresh plate instead of reusing the old Cast look reference.
   */
  suppressAutoPlateSeed?: boolean;
  /** Bring-your-own clothing photo (Image 2) — overrides kit packshot when set. */
  customGarmentImageUrl?: string;
  customGarmentImageFilename?: string;
  /** Vision scan of the BYO clothing photo — text cue for try-on. */
  customGarmentDescription?: string;
  /** Footwear worn with the outfit, in words ('' / unset = auto). See footwear.ts. */
  footwear?: string;
  /** Footwear packshot (a kit's, or your own photo) — rides in Image 2 with the clothing. */
  footwearImageUrl?: string;
  footwearImageFilename?: string;
  /** Opt-in: score each landed try-on (face match vs plate + vision outfit read). */
  autoReviewTryOns?: boolean;
  /** Front and back: each try-on is followed by a back view of it (unset = on). */
  tryOnFrontBack?: boolean;
  /** Outfit → Pose → Custom: the joint editor's skeleton, sent as Image 3 (unset = as the plate). */
  tryOnPose?: import('../day/pose-guide').PhotoPose;
};

/** Day Planner — time-of-day slots with wardrobe + scene beats for one character. */
/**
 * Whether stills are shot 16:9 (wideStills). Unset is 16:9 (2026-11-08): the film is wide, and
 * a portrait still was widened after anyway. Portrait only when chosen — a choice made either way
 * is kept as it was.
 */
export function stillsAreWide(settings: { wideStills?: boolean } | null | undefined): boolean {
  return settings?.wideStills !== false;
}

export type DayToolCache = {
  /** Other Casts' Days, parked when the Cast changed (day-cast-park). */
  parkedDays?: Record<string, import('../day/cast-park').ParkedDay>;
  /** The Day an "Open this Day again" replaced, so it can come back (day-episode-snapshot). */
  setAsideDay?: import('../day/episode-snapshot').SetAsideDay;
  slots?: import('../day/planner').DaySlot[];
  /** This Cast's run of Days: its idea and the last Day's beats, for Tomorrow (day-thread.ts). */
  dayThread?: import('../day/thread').DayThread;
  /** One event (day-event.ts): every slot a moment of it; unset = an ordinary Day. */
  dayEvent?: import('../day/event').DayEvent;
  /** This Day's short (Short's "This Day as a script", scene-links.ts): made once, kept up to date. */
  shortLink?: import('../day/scene-links').DayShortLink;
  /**
   * The Cast whose Short was linked by the one-time pass (step 4c, 2026-11-08): a Short with
   * moments but no short got one when it was opened — once per Cast, never again (a short
   * deleted on Script isn't made back by opening Short; an edit makes one, as any).
   */
  shortLinkedFor?: string[];
  /** Slots that kept their own (hand-picked) outfit through Outfit's last hand-off. */
  outfitHandoffKept?: import('../day/outfit-scope').DayOutfitHandoffNotice;
  /** Moments on the board (2–12; 2, 3, 4, 6 and 8 one tap); default four dayparts. */
  dayLength?: import('../day/planner').DayLength;
  /**
   * The board's moments in the order they are shown and cut (Step 5f, 2026-11-09): a linked
   * Short's is its script's scene order; a moment's id is only its key. Unset, or a moment it
   * doesn't name: id order, as before (and as an older release shows them).
   */
  slotOrder?: import('../day/planner').DaySlotId[];
  /**
   * Animate all's size: true = Draft (MiniMax-H3 clips at 768, about half the time); unset or
   * false = Full (1024). Other engines ignore it.
   */
  animateAllDraft?: boolean;
  /** Completed / in-flight stills for the day reel and Cut film. */
  stills?: import('../day/planner').DaySlotStill[];
  /** Cast character that owns {@link stills}; cleared when Cast changes. */
  stillsCharacterId?: string;
  notes?: string;
  /**
   * {@link notes} came from a Look after Short notes was chosen (day/short-scene-switches.ts):
   * Short asks about them again. Cleared by a pick, by typing in Short notes, and by a note the app
   * writes. Absent before 2026-12-22.
   */
  lookNotesWaiting?: boolean;
  /** Filter slot wardrobe kits by clothing type. */
  wardrobeCategoryFilter?: import('../wardrobe/catalog-ui').WardrobeCategoryFilter;
  /** Default on — isolate the Day plate on white before queueing stills. */
  isolateSubject?: boolean;
  /**
   * When true, Day may invent a second adult (friend / selfie companion) —
   * skips the hard solo lock and can diversify into duo beats.
   */
  allowCompanions?: boolean;
  /**
   * Opt-in: vision-review each landed Day still and requeue slots with broken faces, hands,
   * or outfit (bounded rerolls per slot). Needs a vision LLM; off by default.
   */
  autoReviewStills?: boolean;
  /**
   * Opt-in: when a still's pose check (DWPose vs its guide) says it missed, queue that slot once
   * more with the pose spelled out. Idle while Auto-review is on (it rerolls pose misses itself).
   */
  redoPoseMisses?: boolean;
  /**
   * Opt-in, off by default: a pose miss (the pose check above, or Auto-review's) is redone once.
   * Without it the miss is advisory — recorded on the take, shown in Needs a look, never redone:
   * on the reviewed T5 set the pose check was right on 18 of 40 findings (44%), under
   * FINISHING_PLAN Phase 4's 70% bar for a check that rerolls (2026-11-14). Kept as saved but not
   * acted on while POSE_MISS_MAY_ACT (pose/score.ts) is off.
   */
  poseMissRedo?: boolean;
  /**
   * Opt-in: a still whose pose guide draws a hard pose (lying, kneeling, floor, climbing,
   * bending) gets a second take with a new seed; the one whose pose reads closer is kept and the
   * other shown beside it (day-best-of-two.ts). Idle while Auto-review is on.
   */
  bestOfTwoHardPoses?: boolean;
  /**
   * Opt-in, off by default (not part of the Quality preset): each Intimate / Raunchy still is
   * queued twice back to back (same prompt, two seeds) and the player picks one; the other stays
   * as the alternate take (day-two-takes.ts). Such stills are never paired by pose score.
   */
  twoTakesIntimate?: boolean;
  /**
   * Opt-in: a one-person clothed still whose pose is clearly weak on the picked engine (pose
   * report card, src/lib/data/pose-engine-report.json) and solid on another installed engine
   * renders on that engine, this still only; the card says so (pose-engine-report.ts).
   */
  bestEnginePerPose?: boolean;
  /**
   * Default on. Loosens the identity lock and raises denoise when a beat needs a body the
   * standing plate cannot give, so Edit-2511 stops copying Image 1's stance. Turn off if faces
   * drift more than the posing is worth.
   */
  posePriority?: boolean;
  /**
   * Off by default. Face-break stills (upright Vacation / Suggestive beats) also get the full
   * plate as a mid-size ReferenceLatent: live the face got closer (0.56 → 0.46 distance) but
   * about 1 in 16 stills painted a second woman and 3 in 16 borrowed the plate's outfit cut —
   * pair with auto-review so those reroll.
   */
  identityBoost?: boolean;
  /**
   * Off by default. After each still lands (one or two people), re-render the lead's face against the Cast face
   * crop (face-finish.ts) with the best installed finisher: live, Qwen Edit 2511 + Lightning moved
   * 8/8 Rapid stills closer to the Cast (0.659 → 0.492).
   */
  faceFinish?: boolean;
  /**
   * Check each solo still for the Cast's glasses / tattoos and repair a miss (useDayStillAfterChecks).
   * Unset = on; only runs when the Cast has marks that should show.
   */
  checkMarks?: boolean;
  /** Widescreen film: each still is widened to 16:9 (Edit 2511) before it is animated or cut. */
  widescreenFilm?: boolean;
  /**
   * Stills rendered 16:9 to begin with (the pose map drawn wide too), so nothing is widened after.
   * Episode stills re-rendered wide (2026-11-07) framed both people across the picture where a
   * portrait still widened sat them in its middle third.
   */
  wideStills?: boolean;
  /** Animate sheet Length: seconds added to a clip's default length (0, 2, 4 or 6). */
  dayClipExtraSeconds?: number;
  /** Animate sheet Length for one-person talking clips on LTX-2.5: total seconds (5–30). */
  dayTalkTotalSeconds?: number;
  /** Everyday / suggestive / intimate heat for Day stills (intimate is NSFW-gated). */
  dayMood?: import('../day/planner').DayMoodSetting;
  /** Cast member who plays the second person on duo stills (unset: an invented stranger). */
  partnerCharacterId?: string;
  /** "Same stranger all day": the invented partner's rendered face (see day-partner-stand-in). */
  partnerStandIn?: import('../day/partner-stand-in').DayPartnerStandIn;
  /**
   * The face picture actually sent as the Cast partner on the last two-person still (the
   * uploaded crop), so the partner tile shows what the engine saw.
   */
  partnerSentFace?: { partnerId: string; filename: string; url: string };
  /** Weather / season on every setting (unset: whatever the setting says). */
  dayWeather?: import('../day/weather').DayWeather;
  /** Solo / duo / mixed beat filter when dayMood is intimate. */
  intimateMix?: import('../day/planner').DayIntimateMix;
  /**
   * Intimate's Playful toggle: crude sexual comedy (wardrobe fails, slapstick) — what the old
   * Raunchy mood was. Read the mood through dayMoodFlavor (planner.ts).
   */
  intimatePlayful?: boolean;
  /** True when {@link plateImageUrl} is the isolated cutout for {@link plateIsolateSourceKey}. */
  referenceIsolated?: boolean;
  /** Fingerprint of the source plate the isolate override was built from. */
  plateIsolateSourceKey?: string;
  /**
   * The source plate whose cut-out failed (no matte to be had: ComfyUI without a background-
   * removal model, and no local model on this server). Takes then use that photo as it is — never
   * left waiting for a cut-out that won't come. A new plate is tried again.
   */
  plateIsolateFailedKey?: string;
  /**
   * The Cast the isolated plate was built for. Without it a plate isolated before any still
   * existed had no owner, was dropped as stale on every Day load, and was isolated again.
   */
  plateCharacterId?: string;
  plateImageUrl?: string;
  plateImageFilename?: string;
  plateOriginalUrl?: string;
  plateOriginalFilename?: string;
  /** Bring-your-own clothing packshot (Image 2) — overrides catalog kit packshot when set. */
  customGarmentImageUrl?: string;
  customGarmentImageFilename?: string;
  /** Vision scan of the BYO clothing photo — text cue for Day stills. */
  customGarmentDescription?: string;
  /** Footwear worn with the outfit, in words ('' / unset = auto). See footwear.ts. */
  footwear?: string;
  /** Footwear packshot (a kit's, or your own photo) — rides in Image 2 with the clothing. */
  footwearImageUrl?: string;
  footwearImageFilename?: string;
  /**
   * When true, hide the sticky “Ready to cut” coach so it doesn’t cover the
   * board on scroll. Cut film stays available on the Day reel section.
   */
  hideStickyCutCoach?: boolean;
};

/** Moodboard → Scene — reference tiles merged into one scene prompt. */
export type MoodboardToolCache = {
  tiles?: import('../scene/moodboard-scene').MoodboardTile[];
  templateId?: import('../scene/moodboard-scene').MoodboardTemplateId;
  instruction?: string;
};

export const DEFAULT_ROLEPLAY_TOOL_CACHE: RoleplayToolCache = {
  // No default Part — a Cast lead without one is written from its own look, not an archetype.
  personaId: undefined,
  customPersona: '',
  characterName: '',
  extraHints: '',
  setting: '',
  tone: 'silly',
  content: 'pg13',
  playAs: 'text',
  isolateSubject: true,
  autoQueue: false,
  beatOutput: 'clip',
  intimateMix: 'mixed',
};

export const DEFAULT_FITTING_TOOL_CACHE: FittingToolCache = {
  isolateSubject: true,
  notes: '',
  notesCharacterId: undefined,
  autoKitPreviews: false,
  kitPreviews: {},
};

export const DEFAULT_DAY_TOOL_CACHE: DayToolCache = {
  slots: undefined,
  notes: '',
  isolateSubject: true,
  allowCompanions: false,
  dayMood: 'everyday',
  intimateMix: 'mixed',
  hideStickyCutCoach: false,
  // Quality preset "Balanced" (day-quality-preset.ts): with Day's Best queue profile
  // (SUGGESTED_TOOL_QUEUE_QUALITY_PROFILES). A switch the player set keeps its value.
  faceFinish: true,
  redoPoseMisses: true,
  bestEnginePerPose: true,
};

/**
 * Scene (/scene): one shot at a time, on Day's engine — Day's working fields for the open scene
 * plus every Cast's saved scenes (day/scenes.ts). Day's quality defaults, its own plan.
 */
export type SceneToolCache = import('../day/scenes').SceneToolCache;

export const DEFAULT_SCENE_TOOL_CACHE: SceneToolCache = {
  ...DEFAULT_DAY_TOOL_CACHE,
  scenes: [],
};

export const DEFAULT_MOODBOARD_TOOL_CACHE: MoodboardToolCache = {
  tiles: [],
  templateId: 'scene-blend',
  instruction: '',
};

/**
 * Play's stored tool shapes, versioned (tool-schema.ts, 2026-11-13). Version 1 is the shape as
 * 3.17 stores it: a copy without a stamp is read as it always was (the normalisers) and stamped.
 * A change to a stored shape adds a migration here, with a test loading the old shape.
 */
const AS_STORED_IN_3_17: StoredMigration = tool => tool;
for (const tool of ['roleplay', 'day', 'scene', 'cut'] as const)
  registerToolSchema(tool, { migrations: [AS_STORED_IN_3_17] });

// Every loadToolSettings('scene') reads a Shot saved without its list of takes as one with none
// (#752), however it got here: at startup, from a restored backup or from the server's copy.
registerToolStoreCodec('scene', {
  fromStore: sceneToolWithTakeLists,
  toStore: settings => settings,
});

declare module '../settings/cache' {
  interface FeatureToolSettings {
    roleplay?: RoleplayToolCache;
    fitting?: FittingToolCache;
    day?: DayToolCache;
    scene?: SceneToolCache;
    moodboard?: MoodboardToolCache;
    cut?: CutToolCache;
    /** "Guide me through the steps" (guide-me.ts). */
    filmGuide?: FilmGuideToolCache;
  }
}
