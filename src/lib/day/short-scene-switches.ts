/**
 * Short's quality switches live in Scene's settings (settings-parity audit B2; the reviewer's
 * decision 2026-12-16). Short wrote them to `tools.day` while every run — Make the short too —
 * reads `tools.scene`, so a switch set on Short did nothing to its run.
 *
 * Now Short reads and writes these switches in `tools.scene`. Only a change you make counts
 * (updateSwitchesByHand): what the page saves by itself stays in Short's own copy (`tools.day`),
 * whose switches a change or a pick never rewrites. Where both were set to different values, neither wins silently:
 * Short asks once per switch ("Keep Short's" / "Use Scene's"). Until you pick, Short's own takes
 * keep Short's value, runs keep Scene's, and a run started meanwhile says which switches it ran
 * with Scene's value. A pick writes `tools.scene` (the value, and that the switch was chosen).
 * A Shot's own setting still wins on its Shot (run-bundle.ts). Pure; client and server.
 *
 * Short's notes are also written by the app and by a Look. The app's own text (app-notes.ts) is
 * never asked about. A Look's notes that arrive once Short notes was chosen wait in `tools.day`
 * (`lookNotesWaiting`) and are asked about again.
 */

import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';
import { isAppTextNote } from './app-notes';

/** The switches (their menu labels: DayAdvancedDrawer, DayPlateSection). */
export const SHORT_SCENE_SWITCHES = {
  identityBoost: 'Face boost',
  faceFinish: 'Face finish',
  autoReviewStills: 'Auto-review stills',
  redoPoseMisses: 'Check poses',
  bestOfTwoHardPoses: 'Best of two for hard poses',
  bestEnginePerPose: 'Pick the best engine per pose',
  checkMarks: 'Check marks',
  twoTakesIntimate: 'Two takes, you pick',
  posePriority: 'Pose over plate',
  isolateSubject: 'Cut out background',
  notes: 'Short notes',
  wideStills: 'Frame',
} as const;

export type ShortSceneSwitch = keyof typeof SHORT_SCENE_SWITCHES;
export const SHORT_SCENE_SWITCH_KEYS = Object.keys(SHORT_SCENE_SWITCHES) as ShortSceneSwitch[];

type Switches = Partial<Record<ShortSceneSwitch, unknown>>;
/** Short's own copy as far as this needs it: the switches, and a Look's notes waiting for a pick. */
export type DaySwitches = Switches & { lookNotesWaiting?: unknown };
/** Scene's settings as far as this needs them: the switches, and which were chosen on Short. */
export type SceneSwitches = Switches & { shortSwitchesChosen?: unknown };

/**
 * A switch as the run reads it: its stored value, else Short's and Scene's default (the same object:
 * play/settings.ts DEFAULT_SCENE_TOOL_CACHE), else what unset means where it is read
 * (`checkMarks`, `posePriority`, `wideStills`: on; the other switches: off; notes: none).
 */
export function shortSwitchUsed(
  key: ShortSceneSwitch,
  settings: Switches | null | undefined
): unknown {
  const value = settings?.[key] ?? (DEFAULT_SCENE_TOOL_CACHE as Switches)[key];
  if (key === 'notes') return typeof value === 'string' ? value.trim() : '';
  if (UNSET_IS_ON.has(key)) return value !== false;
  return value === true;
}

const UNSET_IS_ON: ReadonlySet<ShortSceneSwitch> = new Set([
  'checkMarks',
  'posePriority',
  'wideStills',
]);

/** The switches already chosen on Short (stored on Scene's settings). */
export function shortSwitchesChosen(scene: SceneSwitches | null | undefined): ShortSceneSwitch[] {
  const raw = scene?.shortSwitchesChosen;
  if (!Array.isArray(raw)) return [];
  return SHORT_SCENE_SWITCH_KEYS.filter(key => raw.includes(key));
}

/**
 * The switches Short asks about: the value each side would use differs (whichever side set it),
 * and it wasn't chosen on Short yet. Notes: never the app's own text, and again after a pick when
 * a Look brought notes since. The one list for the ask and for a run's note.
 */
export function shortSwitchAsks(
  day: DaySwitches | null | undefined,
  scene: SceneSwitches | null | undefined
): ShortSceneSwitch[] {
  const chosen = new Set(shortSwitchesChosen(scene));
  if (day?.lookNotesWaiting === true) chosen.delete('notes');
  if (isAppTextNote(day?.notes)) chosen.add('notes');
  return SHORT_SCENE_SWITCH_KEYS.filter(
    key => !chosen.has(key) && shortSwitchUsed(key, day) !== shortSwitchUsed(key, scene)
  );
}

/**
 * The switches as Short shows and renders them: Scene's, except a switch still asked about,
 * which keeps Short's value on Short's own takes until you pick. The app's own note on Short is
 * used while there is no other: notes not chosen, and none on Scene.
 */
export function shortSwitchValues(
  day: DaySwitches | null | undefined,
  scene: SceneSwitches | null | undefined
): Switches {
  const fromShort = new Set(shortSwitchAsks(day, scene));
  if (
    isAppTextNote(day?.notes) &&
    !shortSwitchUsed('notes', scene) &&
    !shortSwitchesChosen(scene).includes('notes')
  ) {
    fromShort.add('notes');
  }
  return Object.fromEntries(
    SHORT_SCENE_SWITCH_KEYS.map(key => {
      const side = fromShort.has(key) ? day : scene;
      return [key, key === 'notes' ? notesAsTyped(side) : shortSwitchUsed(key, side)];
    })
  ) as Switches;
}

/** The notes as stored: the field shows them while you type, so a space at the end stays. */
function notesAsTyped(settings: Switches | null | undefined): string {
  const value = settings?.notes ?? (DEFAULT_SCENE_TOOL_CACHE as Switches).notes;
  return typeof value === 'string' ? value : '';
}

/** The notes in use on Short, trimmed: to compare, not to show. */
export function shortNotesInUse(
  day: DaySwitches | null | undefined,
  scene: SceneSwitches | null | undefined
): string {
  return String(shortSwitchValues(day, scene).notes ?? '').trim();
}

/** What a save of notes brought by a Look writes to `tools.day` (never Scene's settings). */
type LookNotesPatch = { notes?: string; lookNotesWaiting?: true | undefined };

/**
 * A Look's notes, saved on Short. Once Short notes was chosen, Short would no longer read them
 * there, so they are marked to be asked about — unless they are the app's own text, the notes in
 * use, or the notes already stored (the same link opened again after a pick). Nothing to save when
 * the Look has no notes.
 */
export function lookNotesPatch(
  notes: string,
  day: DaySwitches | null | undefined,
  scene: SceneSwitches | null | undefined,
  options?: { fromStarter?: boolean }
): LookNotesPatch {
  if (options?.fromStarter) return {};
  const text = notes.trim();
  if (!text) return {};
  if (isAppTextNote(text)) return { notes, lookNotesWaiting: undefined };
  const waits =
    shortSwitchesChosen(scene).includes('notes') &&
    text !== shortNotesInUse(day, scene) &&
    text !== shortSwitchUsed('notes', day);
  return { notes, ...(waits ? { lookNotesWaiting: true as const } : {}) };
}

/**
 * Outfit's Keep fills Short's notes when there are none in use: `offers` in order, Outfit's notes,
 * then the Look's. Not when `tools.day` has none: a note typed on Short is in Scene's settings, and
 * filling over it would store the Look's notes unasked, so that Keep's own link to Short would find
 * nothing new to ask about.
 */
export function keptOutfitNotesPatch(
  offers: readonly (string | undefined)[],
  day: DaySwitches | null | undefined,
  scene: SceneSwitches | null | undefined
): LookNotesPatch {
  const fill = offers.map(offer => offer?.trim()).find(Boolean);
  return shortNotesInUse(day, scene) || !fill ? {} : lookNotesPatch(fill, day, scene);
}

/**
 * A change you make on Short, split: the switches go to Scene's settings (and count as chosen), the
 * rest stays Short's. `scene` is null when no switch changed.
 */
export function splitShortSwitchPatch<T extends Record<string, unknown>>(
  partial: T,
  scene: SceneSwitches | null | undefined
): { scene: (Switches & { shortSwitchesChosen: ShortSceneSwitch[] }) | null; day: Partial<T> } {
  const switches: Switches = {};
  const day: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(partial)) {
    if (key in SHORT_SCENE_SWITCHES) switches[key as ShortSceneSwitch] = value;
    else day[key] = value;
  }
  const keys = Object.keys(switches) as ShortSceneSwitch[];
  if (!keys.length) return { scene: null, day: partial };
  return {
    scene: { ...switches, shortSwitchesChosen: withChosen(scene, keys) },
    day: day as Partial<T>,
  };
}

function withChosen(
  scene: SceneSwitches | null | undefined,
  keys: readonly ShortSceneSwitch[]
): ShortSceneSwitch[] {
  const chosen = new Set([...shortSwitchesChosen(scene), ...keys]);
  return SHORT_SCENE_SWITCH_KEYS.filter(key => chosen.has(key));
}

/** A pick on Short's ask: the Scene settings patch ("Keep Short's" copies Short's value). */
export function shortSwitchPick(
  keys: readonly ShortSceneSwitch[],
  keep: 'short' | 'scene',
  day: Switches | null | undefined,
  scene: SceneSwitches | null | undefined
): Switches & { shortSwitchesChosen: ShortSceneSwitch[] } {
  const values: Switches = {};
  if (keep === 'short') for (const key of keys) values[key] = shortSwitchUsed(key, day);
  return { ...values, shortSwitchesChosen: withChosen(scene, keys) };
}

/** A switch's value in words: on / off, 16:9 / Portrait, or the notes in full. */
export function shortSwitchValueText(key: ShortSceneSwitch, value: unknown): string {
  if (key === 'wideStills') return value === false ? 'Portrait' : '16:9';
  if (key === 'notes') {
    // In full, as written (the ask shows each side's on its own wrapping line).
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) return 'empty';
    return `“${text}”`;
  }
  return value === true ? 'on' : 'off';
}

/** One ask's line: "Auto-review stills: Short off, Scene on" (the values each side uses). */
export function shortSwitchAskLine(
  key: ShortSceneSwitch,
  day: Switches | null | undefined,
  scene: SceneSwitches | null | undefined
): string {
  return `${SHORT_SCENE_SWITCHES[key]}: Short ${shortSwitchValueText(key, shortSwitchUsed(key, day))}, Scene ${shortSwitchValueText(key, shortSwitchUsed(key, scene))}`;
}

/** How a run's note on the switches begins (found again by it, to be replaced at the next Start). */
export const SHORT_SWITCH_RUN_NOTE_PREFIX = "Used Scene's setting for ";

/**
 * Said in What it did for a run started on the page while Short still asks: what it ran with.
 * (Computed at Start on the page: a run the server starts itself, an autopilot's, has none.)
 */
export function shortSwitchRunNote(asks: readonly ShortSceneSwitch[]): string {
  if (!asks.length) return '';
  const names = asks.map(key => SHORT_SCENE_SWITCHES[key]).join(', ');
  return `${SHORT_SWITCH_RUN_NOTE_PREFIX}${names}. Short has ${asks.length === 1 ? 'a different value' : 'different values'} and asks which to keep.`;
}
