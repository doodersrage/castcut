/**
 * One-tap starter film: create (or reuse) a Cast lead, stage a minimal look,
 * seed Day slots, skip Look/Outfit by default, and land on Day ready to auto-queue.
 */

import {
  applyCharacterRecordFresh,
  createBlankCharacter,
  getCharacter,
  upsertCharacter,
  uniqueCastName,
} from '../character/os';
import { pickCharacterSubject } from '../variation/seed';
import {
  DEFAULT_DAY_SLOTS,
  diversifyDaySlotScenes,
  normalizeDaySlots,
  type DaySlot,
} from '../day/planner';
import { pushSystemTrayMessage } from '../app/system-tray-messages';
import { hasOwnPlan } from '../day/cast-park';
import { loadDayBoard } from '../day/day-board-client';
import { madeIn } from '../day/made-in';
import {
  isAppWrittenDayNote,
  NEW_DAY_NOTE,
  NEW_OUTFIT_DAY_NOTE,
  STARTER_DAY_NOTE,
  themeDayNote,
} from '../day/app-notes';
import { shortSwitchUsed, shortNotesInUse, type SceneSwitches } from '../day/short-scene-switches';
import { clearLookPack, saveLookPack, type LookPack } from '../look/pack';
import { bumpPlayCampaignStep, savePlayCampaignState } from './campaign';
import {
  applyDayTheme,
  clearDaySlotOutfits,
  dayThemeById,
  normalizeDayRemixKind,
  type DayRemixKind,
} from './remix';
import { resolvePlayStepHref } from './step-machine';
import { markOnboardingFirstPlayCampaign } from './onboarding';
import { noteStarterFilmMetric } from '../server/local-observability';
import {
  loadSettingsCache,
  loadToolSettings,
  saveSharedSettings,
  saveToolSettings,
} from '../settings/cache';
import {
  DEFAULT_DAY_TOOL_CACHE,
  DEFAULT_MOODBOARD_TOOL_CACHE,
  DEFAULT_SCENE_TOOL_CACHE,
  type DayToolCache,
  type MoodboardToolCache,
} from './settings';
import { loadSceneScriptStore } from '../day/scene-script-store-client';
import { scriptsCacheOf } from '../day/scene-script-store';

const STARTER_LOOK_BASE: Omit<LookPack, 'characterId' | 'savedAt'> = {
  version: 1,
  source: 'moodboard',
  moodNotes: 'warm natural light, soft everyday documentary feel',
  lightingNotes: 'soft morning window light · golden-hour rim at dusk',
  locationNotes: 'lived-in city day — café, commute, home, night street',
  styleNotes: 'candid stills, shallow depth, filmic color',
  paletteNotes: 'warm neutrals, denim, soft contrast',
  vibePrompt: 'a quiet day-in-the-life film for one Cast lead',
  instruction: 'natural candid framing, subject clear, environment readable',
};

/**
 * What a starter film would replace (the owner's choice A, 2026-12-11): the Short board's work —
 * its stills, the player's notes, its link to a short — and a mood board with something on it.
 * Null when there is nothing to lose (a first run, an empty board, the starter's own fresh board):
 * the starter then starts without asking. Whether it asks comes from this, never from which
 * button was pressed.
 */
export type StarterReplaceList = {
  /** The board's moments (said with the board, when the board has work on it). */
  moments: number;
  /** Stills on the board: made, or rendering. */
  stills: number;
  /** Notes the player wrote (not one the app wrote) that the starter's own note would replace. */
  notes: boolean;
  /**
   * Moments that differ from a blank board's, on a board the app didn't write (a starter's or a
   * remix's fresh moments are the app's: their notes say so, and they don't count).
   */
  momentsEdited: boolean;
  /** The board is a short's: its name, or null when the script isn't here to name. */
  short: { name: string | null } | null;
  moodPictures: number;
  moodInstruction: boolean;
};

export function starterWouldReplace(input: {
  day: Partial<DayToolCache> | null | undefined;
  moodboard: Partial<MoodboardToolCache> | null | undefined;
  /** The linked short's name, when it is here. */
  shortName?: string | null;
  /** Scene's settings: the notes you type on Short are there (day/short-scene-switches.ts). */
  scene?: SceneSwitches | null;
}): StarterReplaceList | null {
  const day = input.day ?? {};
  const stills = (Array.isArray(day.stills) ? day.stills : []).filter(
    still =>
      Boolean(still?.imageUrl?.trim()) || still?.status === 'queued' || still?.status === 'running'
  ).length;
  const boardNote = typeof day.notes === 'string' ? day.notes.trim() : '';
  // The note in use: a note you typed is Scene's, while the board may still have the app's.
  const noteInUse = input.scene ? shortNotesInUse(day, input.scene) : boardNote;
  const appBoard = typeof noteInUse === 'string' && isAppWrittenDayNote(noteInUse);
  // The starter writes the board's note only: one in use from Scene's settings stays.
  const notes =
    Boolean(boardNote) &&
    !isAppWrittenDayNote(boardNote) &&
    boardNote === noteInUse &&
    !(input.scene && shortSwitchUsed('notes', input.scene) === boardNote);
  const link = day.shortLink;
  const short = link?.scriptId?.trim()
    ? { name: input.shortName?.trim() ? input.shortName.trim() : null }
    : null;
  const moments = Array.isArray(day.slots) ? normalizeDaySlots(day.slots, day.dayLength).length : 0;
  const momentsEdited =
    !appBoard &&
    Array.isArray(day.slots) &&
    JSON.stringify(normalizeDaySlots(day.slots, day.dayLength)) !==
      JSON.stringify(normalizeDaySlots(DEFAULT_DAY_SLOTS, day.dayLength));
  const mood = input.moodboard ?? {};
  const moodPictures = Array.isArray(mood.tiles) ? mood.tiles.length : 0;
  const moodInstruction = Boolean(typeof mood.instruction === 'string' && mood.instruction.trim());
  const board = stills > 0 || notes || momentsEdited || short !== null;
  if (!board && !moodPictures && !moodInstruction) return null;
  return {
    moments: board ? moments : 0,
    stills,
    notes,
    momentsEdited,
    short,
    moodPictures,
    moodInstruction,
  };
}

/** {@link starterWouldReplace} on this install's board and mood board, now. */
export function starterWouldReplaceNow(): StarterReplaceList | null {
  const day = loadDayBoard();
  const link = day.shortLink;
  let shortName: string | null = null;
  if (link?.scriptId) {
    try {
      shortName =
        scriptsCacheOf(loadSceneScriptStore()).scripts.find(
          script => script.id === link.scriptId && script.castId === link.castId
        )?.name ?? null;
    } catch {
      shortName = null;
    }
  }
  return starterWouldReplace({
    day,
    moodboard: loadToolSettings('moodboard', DEFAULT_MOODBOARD_TOOL_CACHE),
    shortName,
    scene: loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE),
  });
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** The question a starter asks before it replaces {@link StarterReplaceList}'s work. */
export function starterReplaceQuestion(list: StarterReplaceList): {
  title: string;
  body: string;
  confirmLabel: string;
} {
  const board = list.stills > 0 || list.notes || list.momentsEdited || list.short !== null;
  const mood = list.moodPictures > 0 || list.moodInstruction;
  const counts = [
    list.moments > 0 ? plural(list.moments, 'moment') : '',
    list.stills > 0 ? plural(list.stills, 'still') : '',
    list.notes ? 'your notes' : '',
  ].filter(Boolean);
  const short = board ? `Replace your Short${counts.length ? ` (${counts.join(', ')})` : ''}` : '';
  const title = board
    ? `${short}${mood ? ' and clear the mood board' : ''}?`
    : 'Clear the mood board?';
  const lines: string[] = [];
  if (board) lines.push('A starter film puts four new moments on the Short board.');
  if (list.short) {
    lines.push(
      list.short.name
        ? `The board stops being the short “${list.short.name}”. That short keeps its script, Shots and takes.`
        : 'The board is no longer linked to its short. That short keeps its script, Shots and takes.'
    );
  }
  if (mood) {
    const pictures = list.moodPictures > 0 ? plural(list.moodPictures, 'picture') : '';
    const what = list.moodInstruction
      ? pictures
        ? `${pictures} and its instruction are`
        : 'instruction is'
      : `${pictures} ${list.moodPictures === 1 ? 'is' : 'are'}`;
    lines.push(`The mood board’s ${what} cleared.`);
  }
  lines.push('This can’t be undone. Pictures in the Gallery stay.');
  return { title, body: lines.join('\n'), confirmLabel: 'Replace and start' };
}

export type PlayStarterResult = {
  characterId: string;
  characterName: string;
  href: string;
};

/**
 * The board's switches the starter keeps (report 2026-12-10 §7: "Keep them, or the check lists
 * them"): engine and quality choices, the sticky-coach hint, companions and the intimate mix.
 * Everything else in {@link DEFAULT_DAY_TOOL_CACHE} is the board itself (moments, notes), which it
 * replaces.
 */
const STARTER_KEPT_SWITCHES = [
  'faceFinish',
  'redoPoseMisses',
  'bestEnginePerPose',
  'isolateSubject',
  'hideStickyCutCoach',
  'allowCompanions',
  // Not dayMood: it resets to Everyday, as the starter's moments are Everyday (owner decision 5B).
  'intimateMix',
] as const satisfies readonly (keyof DayToolCache)[];

/** The kept switches as the board has them now (its defaults where a switch was never set). */
function keptDaySwitches(): Pick<DayToolCache, (typeof STARTER_KEPT_SWITCHES)[number]> {
  const current = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE);
  const kept: Pick<DayToolCache, (typeof STARTER_KEPT_SWITCHES)[number]> = {};
  for (const key of STARTER_KEPT_SWITCHES) {
    (kept as Record<string, unknown>)[key] = current[key] ?? DEFAULT_DAY_TOOL_CACHE[key];
  }
  return kept;
}

/** Fresh distinct Setting + Beat per daypart from the Day preset pools. */
function starterSlots(): DaySlot[] {
  return diversifyDaySlotScenes(DEFAULT_DAY_SLOTS, {
    forceLocations: true,
    forceBeats: true,
    fillBeats: true,
  }).slots;
}

/** A Cast you have already, not the open one, whose own Short is put away: opening them opens it. */
export function starterOpensTheirShort(existingCharacterId?: string): boolean {
  const id = existingCharacterId?.trim();
  if (!id || !getCharacter(id)) return false;
  if (id === loadSettingsCache().shared.activeCharacterId?.trim()) return false;
  return Boolean(loadDayBoard().parkedDays?.[id]);
}

/**
 * The question before their put-away Short is opened: only for something made with no Cast open.
 * A Cast's own board is put away when another opens (cast-park.ts); nobody's is replaced.
 */
export function openTheirShortQuestion(existingCharacterId?: string) {
  const day = loadDayBoard();
  if (loadSettingsCache().shared.activeCharacterId?.trim() || day.stillsCharacterId?.trim())
    return null;
  const { stills, shortLink, parkedDays = {} } = day;
  if (!madeIn({ stills, shortLink }).length && !hasOwnPlan(day, parkedDays)) return null;
  const open = `Open ${getCharacter(existingCharacterId?.trim())?.name}’s Short`;
  return {
    title: `${open}?`,
    body: 'What you made with no Cast open will be replaced. This can’t be undone. Pictures in the Gallery stay.',
    confirmLabel: open,
  };
}

/** Seed a starter film campaign and return the Day deep link (auto-queue). */
export function startStarterPlayFilm(input?: {
  name?: string;
  existingCharacterId?: string;
  /** When false, skip autoqueue query (default true). */
  autoQueue?: boolean;
}): PlayStarterResult {
  const existingId = input?.existingCharacterId?.trim();
  let record = existingId ? getCharacter(existingId) : undefined;
  const newLead = !record;
  if (record && starterOpensTheirShort(record.id)) {
    // Opened as any Cast is, and nothing else: the starter's Look alone (from=look) would write
    // over their moments, and its address would ask for stills and a film (#777).
    saveSharedSettings({
      ...loadSettingsCache().shared,
      ...applyCharacterRecordFresh(record),
    });
    pushSystemTrayMessage({
      text: `${record.name} already had a Short, so it was opened instead. The starter film was not made. To make one anyway, press Starter short on Film again. It asks before it replaces anything.`,
      ttlMs: 12_000,
      always: true,
    });
    const href = `/day?${new URLSearchParams({ character: record.id })}`;
    return { characterId: record.id, characterName: record.name, href };
  }
  if (!record) {
    const name = uniqueCastName(input?.name?.trim() || 'Nova');
    const blank = createBlankCharacter(name);
    upsertCharacter(blank);
    record = getCharacter(blank.id) ?? blank;
  } else if (!record.descriptor?.trim()) {
    // Older Cast leads created before identity seeding still need a face.
    const withLook = {
      ...record,
      descriptor: pickCharacterSubject('any'),
      updatedAt: Date.now(),
    };
    upsertCharacter(withLook);
    record = getCharacter(withLook.id) ?? withLook;
  }

  clearLookPack();
  saveToolSettings('moodboard', { ...DEFAULT_MOODBOARD_TOOL_CACHE });

  const pack: LookPack = {
    ...STARTER_LOOK_BASE,
    characterId: record.id,
    savedAt: Date.now(),
  };
  saveLookPack(pack);

  const dayCache: DayToolCache = {
    ...DEFAULT_DAY_TOOL_CACHE,
    // The player's switches stay; only the board is replaced.
    ...keptDaySwitches(),
    slots: starterSlots(),
    // Clear prior Day stills/clips so auto-cut cannot reuse the last run's film.
    stills: [],
    // The lead's: opened after this, it isn't put away as the last Cast's.
    stillsCharacterId: record.id,
    // A starter board is no short's: left on it, the old short's link had the board's write-
    // through put the starter's moments into that short's script (report 2026-12-10).
    shortLink: undefined,
    notes: STARTER_DAY_NOTE,
    lookNotesWaiting: undefined,
  };
  const leadPatch = applyCharacterRecordFresh(record);
  const openLead = () =>
    saveSharedSettings({
      ...loadSettingsCache().shared,
      ...leadPatch,
    });
  // Opening a Cast puts the board away as the last Cast's Short. A new lead is opened first, so
  // that is their own one, not the starter's moments (#690). A lead you already have has no Short
  // put away here (above) and is opened after: the board the question named is the one replaced.
  if (newLead) openLead();
  saveToolSettings('day', dayCache);
  if (!newLead) openLead();

  // Jump straight to Day — Look/Outfit are optional polish after the first film.
  savePlayCampaignState({
    version: 1,
    characterId: record.id,
    stepIndex: 3,
    updatedAt: Date.now(),
  });
  bumpPlayCampaignStep({
    characterId: record.id,
    stepId: 'day',
    absolute: true,
  });
  markOnboardingFirstPlayCampaign();
  noteStarterFilmMetric();

  const autoQueue = input?.autoQueue !== false;
  const params = new URLSearchParams();
  params.set('character', record.id);
  params.set('from', 'look');
  params.set('starter', '1');
  if (autoQueue) {
    params.set('autoqueue', '1');
  }

  return {
    characterId: record.id,
    characterName: record.name,
    href: `/day?${params.toString()}`,
  };
}

/**
 * Clear Day stills and prepare the next Day while keeping Cast + wardrobe.
 * - `new-day` (default): reseed Setting + Beat per slot.
 * - `theme`: swap in a themed Setting + Beat set (everyday mood).
 * - `new-outfit`: keep every Setting + Beat, drop per-slot kits so a fresh Outfit Keep seeds new ones.
 * Call before navigating to {@link remixDayFilmHref}, or from Day when `?remix=1`.
 */
export function applyRemixDayFilmState(options?: {
  kind?: DayRemixKind;
  themeId?: string | null;
}): void {
  // The Short as its short has it (step 4c): "keep every Setting + Beat" keeps the Scenes' ones.
  const existing = loadDayBoard();
  const previousSlots = Array.isArray(existing.slots) ? existing.slots : DEFAULT_DAY_SLOTS;
  const theme = dayThemeById(options?.themeId);
  const kind = normalizeDayRemixKind(options?.kind ?? (theme ? 'theme' : 'new-day'));
  const base = {
    ...existing,
    stills: [],
    stillsCharacterId: undefined,
    // The note below replaces a Look's notes still waiting for a pick (short-scene-switches.ts).
    lookNotesWaiting: undefined,
    // Another short than the one whose script this is, which keeps its words, shots and stills.
    // (The same short in a new outfit stays its script's.)
    ...(kind === 'new-outfit' ? {} : { shortLink: undefined }),
  };

  if (kind === 'new-outfit') {
    saveToolSettings('day', {
      ...base,
      slots: clearDaySlotOutfits(normalizeDaySlots(previousSlots)),
      customGarmentImageUrl: undefined,
      customGarmentImageFilename: undefined,
      customGarmentDescription: undefined,
      notes: NEW_OUTFIT_DAY_NOTE,
    });
    // The shared kit lock would otherwise put the old outfit back on every slot.
    saveSharedSettings({ ...loadSettingsCache().shared, lockedWardrobeId: undefined });
    return;
  }

  if (kind === 'theme' && theme) {
    saveToolSettings('day', {
      ...base,
      slots: applyDayTheme(normalizeDaySlots(previousSlots), theme.id),
      dayMood: 'everyday',
      notes: themeDayNote(theme.label),
    });
    return;
  }

  const reseeds = starterSlots().map(slot => {
    const prior = previousSlots.find(entry => entry.id === slot.id);
    return {
      ...slot,
      wardrobeId: prior?.wardrobeId?.trim() || slot.wardrobeId,
    };
  });
  saveToolSettings('day', {
    ...base,
    slots: reseeds,
    notes: NEW_DAY_NOTE,
  });
}

/** Where "Same Day, new Outfit" sends the user: the Outfit step, keeping this Day's beats. */
export function remixNewOutfitHref(characterId: string, pack?: LookPack | null): string {
  return resolvePlayStepHref('fitting', characterId, pack);
}

export { remixDayFilmHref } from './step-machine';
export { countCachedCompletedDayClips, countCachedCompletedDayStills } from './day-cache';

/** Build a portable starter look without persisting (for previews / tests). */
export function buildStarterLookPack(characterId: string): LookPack {
  return {
    ...STARTER_LOOK_BASE,
    characterId: characterId.trim(),
    savedAt: Date.now(),
  };
}
