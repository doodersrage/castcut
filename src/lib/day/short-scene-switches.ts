/**
 * Short's quality switches live in Scene's settings (settings-parity audit B2; the reviewer's
 * decision 2026-12-16). Short wrote them to `tools.day` while every run — Make the short too —
 * reads `tools.scene`, so a switch set on Short did nothing to its run.
 *
 * Now Short reads and writes these switches in `tools.scene`. Short's own copy (`tools.day`) is
 * never rewritten or deleted. Where both were set to different values, neither wins silently:
 * Short asks once per switch ("Keep Short's" / "Use Scene's"). Until you pick, Short's own takes
 * keep Short's value, runs keep Scene's, and a run started meanwhile says which switches it ran
 * with Scene's value. A pick writes `tools.scene` (the value, and that the switch was chosen).
 * A Shot's own setting still wins on its Shot (run-bundle.ts). Pure; client and server.
 */

import { DEFAULT_SCENE_TOOL_CACHE } from '../play/settings';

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
 * and it wasn't chosen on Short yet. The one list for the ask and for a run's note.
 */
export function shortSwitchAsks(
  day: Switches | null | undefined,
  scene: SceneSwitches | null | undefined
): ShortSceneSwitch[] {
  const chosen = new Set(shortSwitchesChosen(scene));
  return SHORT_SCENE_SWITCH_KEYS.filter(
    key => !chosen.has(key) && shortSwitchUsed(key, day) !== shortSwitchUsed(key, scene)
  );
}

/**
 * The switches as Short shows and renders them: Scene's, except a switch still asked about,
 * which keeps Short's value on Short's own takes until you pick.
 */
export function shortSwitchValues(
  day: Switches | null | undefined,
  scene: SceneSwitches | null | undefined
): Switches {
  const asked = new Set(shortSwitchAsks(day, scene));
  return Object.fromEntries(
    SHORT_SCENE_SWITCH_KEYS.map(key => [
      key,
      asked.has(key) ? shortSwitchUsed(key, day) : shortSwitchUsed(key, scene),
    ])
  ) as Switches;
}

/**
 * A change Short makes, split: the switches go to Scene's settings (and count as chosen), the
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

const NOTE_MAX = 40;

/** A switch's value in words: on / off, 16:9 / Portrait, or the notes (cut short). */
export function shortSwitchValueText(key: ShortSceneSwitch, value: unknown): string {
  if (key === 'wideStills') return value === false ? 'Portrait' : '16:9';
  if (key === 'notes') {
    const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (!text) return 'empty';
    return `“${text.length > NOTE_MAX ? `${text.slice(0, NOTE_MAX - 1)}…` : text}”`;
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
