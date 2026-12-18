/**
 * A Short's Shots follow its mood (mood plan step 3b, reviewer decisions 2026-12-14): when you
 * change the Short's Mood, Mix, Weather or Partner on the Short page, its Shots take the change for
 * their future takes. The rules:
 *
 * - Only the Short page's own setters call this, never a sync (dayAsShort and
 *   shortScenesWithBoard don't push mood), so a pose or beat edit on the Short moves no Shot's mood.
 * - A field set by hand on a Shot (SavedScene.moodByHand, step 3a) stays: that Shot keeps its own.
 * - A Shot that still had the Short's old value is a copy of it, and follows.
 * - A Shot with another value and no record is asked about once (Q1 C): keep its own (recorded as
 *   set by hand, so it isn't asked again) or follow the Short.
 * - The script's people win (Q3 B): a Shot whose written scene names a partner Cast keeps the
 *   script's partner. Companions always come from the written scene (dayAsShort), so they don't
 *   follow at all.
 * - Takes are never unkept here. A take made under the old mood gets the mark it already gets
 *   (take-made-from.ts staleParts, computed from its record), and the next run adds a take beside
 *   the kept one (keptStaleStays).
 *
 * Pure.
 */
import { parseScript } from '../script/parse';
import { migrateDayMoodFields } from '../settings/day-mood-migration';
import { normalizeDayIntimateMix } from './planner';
import { sceneRevised, type SavedScene, type SceneMoodField } from './scenes';
import type { SavedScript } from './scene-scripts';
import { speakerKey } from './script-cast';
import { normalizeDayWeather } from './weather';

/** The Short fields its Shots follow. Mood carries Playful with it (they are one choice). */
export const SHORT_FOLLOW_FIELDS = [
  'dayMood',
  'intimateMix',
  'dayWeather',
  'partnerCharacterId',
] as const;
export type ShortFollowField = (typeof SHORT_FOLLOW_FIELDS)[number];

type MoodInput = Partial<Record<SceneMoodField, unknown>>;

/** A field as the page shows it: Mood missing is Everyday, Mix missing is Mixed, and so on. */
function shown(input: MoodInput, field: ShortFollowField): string {
  if (field === 'dayMood') {
    const migrated = migrateDayMoodFields({
      dayMood: typeof input.dayMood === 'string' ? input.dayMood : undefined,
      intimatePlayful: input.intimatePlayful === true ? true : undefined,
    });
    return `${migrated.dayMood || 'everyday'}${migrated.intimatePlayful === true ? '+playful' : ''}`;
  }
  if (field === 'intimateMix') return normalizeDayIntimateMix(input.intimateMix);
  if (field === 'dayWeather') return normalizeDayWeather(input.dayWeather) ?? '';
  return typeof input.partnerCharacterId === 'string' ? input.partnerCharacterId.trim() : '';
}

/** The follow fields a Short change moved (`before` the Short's fields, `after` with the change). */
export function shortFollowChangedFields(before: MoodInput, after: MoodInput): ShortFollowField[] {
  return SHORT_FOLLOW_FIELDS.filter(field => shown(before, field) !== shown(after, field));
}

/** Whether the Shot's written scene names a partner Cast (the script's people win, Q3 B). */
export function scriptNamesPartner(
  script: Pick<SavedScript, 'source' | 'castMap'> | undefined,
  scene: Pick<SavedScene, 'castId' | 'fromScript'>,
  parsed?: ReturnType<typeof parseScript>
): boolean {
  const sceneId = scene.fromScript?.sceneId;
  if (!script || !sceneId) return false;
  const written = (parsed ?? parseScript(script.source)).scenes.find(entry => entry.id === sceneId);
  if (!written) return false;
  return written.speakers.some(speaker => {
    const castId = script.castMap?.[speakerKey(speaker)];
    return typeof castId === 'string' && castId !== '' && castId !== scene.castId;
  });
}

/** What one Short change does to its Shots. */
export type ShortFollowPlan = {
  fields: ShortFollowField[];
  /** Per Shot: the fields it takes from the Short without asking (they had the Short's old value). */
  follow: Record<string, ShortFollowField[]>;
  /** Per Shot: the fields it has another value for and no record of: asked about once. */
  ask: Record<string, ShortFollowField[]>;
  /** Shots that keep their own for every changed field because it was set by hand there. */
  handSet: string[];
  /** Shots whose written scene names their partner: the script's people stay. */
  scriptPeople: string[];
};

/**
 * Which of the Short's Shots follow a change of its fields from `before` to `after`. Its Shots are
 * the Cast's Shots made from the Short's script (`link`). Empty when nothing a Shot follows moved.
 */
export function shortFollowPlan(input: {
  scenes: readonly SavedScene[];
  link: { castId: string; scriptId: string };
  before: MoodInput;
  after: MoodInput;
  script?: Pick<SavedScript, 'source' | 'castMap'>;
}): ShortFollowPlan {
  const fields = shortFollowChangedFields(input.before, input.after);
  const plan: ShortFollowPlan = { fields, follow: {}, ask: {}, handSet: [], scriptPeople: [] };
  if (!fields.length) return plan;
  const parsed =
    input.script && fields.includes('partnerCharacterId')
      ? parseScript(input.script.source)
      : undefined;
  for (const scene of input.scenes) {
    if (scene.castId !== input.link.castId) continue;
    if (scene.fromScript?.scriptId !== input.link.scriptId) continue;
    const follow: ShortFollowField[] = [];
    const ask: ShortFollowField[] = [];
    let hand = false;
    let script = false;
    for (const field of fields) {
      if (scene.moodByHand?.includes(field)) {
        hand = true;
      } else if (
        field === 'partnerCharacterId' &&
        scriptNamesPartner(input.script, scene, parsed)
      ) {
        script = true;
      } else if (shown(scene, field) === shown(input.after, field)) {
        // Already the Short's new value: nothing to do.
      } else if (shown(scene, field) === shown(input.before, field)) {
        follow.push(field);
      } else {
        ask.push(field);
      }
    }
    if (follow.length) plan.follow[scene.id] = follow;
    if (ask.length) plan.ask[scene.id] = ask;
    if (!follow.length && !ask.length) {
      if (hand) plan.handSet.push(scene.id);
      else if (script) plan.scriptPeople.push(scene.id);
    }
  }
  return plan;
}

/** How many Shots the question is about (Shots with another value and no record). */
export function shortFollowAskCount(plan: ShortFollowPlan): number {
  return Object.keys(plan.ask).length;
}

/** The fields the question is about, in menu order. */
export function shortFollowAskFields(plan: ShortFollowPlan): ShortFollowField[] {
  const asked = new Set(Object.values(plan.ask).flat());
  return SHORT_FOLLOW_FIELDS.filter(field => asked.has(field));
}

/** Each field as its menu names it, lower case (the question names the field it asks about). */
const FIELD_LABEL: Record<ShortFollowField, string> = {
  dayMood: 'mood',
  intimateMix: 'mix',
  dayWeather: 'weather',
  partnerCharacterId: 'partner',
};

/** The question's keep button: "Keep its own" for one Shot, "Keep theirs" for more. */
export function shortFollowKeepLabel(count: number): string {
  return count === 1 ? 'Keep its own' : 'Keep theirs';
}

/** The question's other button. */
export const SHORT_FOLLOW_USE_LABEL = 'Use the Short’s';

/**
 * The once-only question (reviewer wording 2026-12-16): "3 Shots have their own mood. Keep
 * theirs, or change them to the Short's?" — the field named as its menu names it.
 */
export function shortFollowQuestion(count: number, fields: readonly ShortFollowField[]): string {
  const labels = (fields.length ? fields : (['dayMood'] as const)).map(field => FIELD_LABEL[field]);
  const what =
    labels.length === 1
      ? labels[0]
      : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
  return count === 1
    ? `1 Shot has its own ${what}. Keep its own, or change it to the Short’s?`
    : `${count} Shots have their own ${what}. Keep theirs, or change them to the Short’s?`;
}

function withFields(scene: SavedScene, fields: readonly ShortFollowField[], after: MoodInput) {
  const next: SavedScene = { ...scene };
  for (const field of fields) {
    if (field === 'dayMood') {
      const migrated = migrateDayMoodFields({
        dayMood: typeof after.dayMood === 'string' ? after.dayMood : undefined,
        intimatePlayful: after.intimatePlayful === true ? true : undefined,
      });
      if (migrated.dayMood) next.dayMood = migrated.dayMood as SavedScene['dayMood'];
      else delete next.dayMood;
      if (migrated.intimatePlayful === true) next.intimatePlayful = true;
      else delete next.intimatePlayful;
    } else if (field === 'intimateMix') {
      next.intimateMix = normalizeDayIntimateMix(after.intimateMix);
    } else if (field === 'dayWeather') {
      const weather = normalizeDayWeather(after.dayWeather);
      if (weather) next.dayWeather = weather;
      else delete next.dayWeather;
    } else {
      const partner = shown(after, 'partnerCharacterId');
      if (partner) next.partnerCharacterId = partner;
      else delete next.partnerCharacterId;
    }
  }
  return next;
}

/** A follow field as the hand-set record names it (Mood goes with Playful, as on the Shot page). */
function recordNames(fields: readonly ShortFollowField[]): SceneMoodField[] {
  return fields.flatMap(field =>
    field === 'dayMood' ? (['dayMood', 'intimatePlayful'] as const) : [field]
  );
}

/**
 * The Shots after a follow: the plan's `follow` fields always; the asked ones as answered —
 * `follow` takes the Short's value, `keep` records them as set by hand (never asked again), none
 * (not answered yet) leaves them as they are. Only changed Shots are returned. Kept takes stay
 * kept: nothing here touches takes.
 */
export function shortFollowScenes(input: {
  scenes: readonly SavedScene[];
  plan: ShortFollowPlan;
  after: MoodInput;
  answer?: 'follow' | 'keep';
  now?: number;
}): SavedScene[] {
  const now = input.now ?? Date.now();
  const changed: SavedScene[] = [];
  for (const scene of input.scenes) {
    const follow = [...(input.plan.follow[scene.id] ?? [])];
    const ask = input.plan.ask[scene.id] ?? [];
    if (input.answer === 'follow') follow.push(...ask);
    let next = withFields(scene, follow, input.after);
    if (input.answer === 'keep' && ask.length) {
      const record = new Set([...(scene.moodByHand ?? []), ...recordNames(ask)]);
      next = { ...next, moodByHand: [...record] as SceneMoodField[] };
    }
    if (JSON.stringify(next) === JSON.stringify(scene)) continue;
    changed.push(sceneRevised(scene, { ...next, updatedAt: Math.max(now, scene.updatedAt + 1) }));
  }
  return changed;
}

const shots = (n: number) => `${n} Shot${n === 1 ? '' : 's'}`;

/**
 * The line saying what a follow did, in three groups (reviewer decision): Shots that followed,
 * Shots that kept their own because it was set by hand, and Shots with no record (asked about, or
 * kept as they are: "not known who set it"). Null when the Short has no Shots the change reached.
 */
export function shortFollowLine(counts: {
  followed: number;
  handSet: number;
  noRecord: number;
  scriptPeople?: number;
}): string | null {
  const one = (n: number, single: string, plural: string) =>
    n ? `${shots(n)} ${n === 1 ? single : plural}` : '';
  const parts = [
    one(counts.followed, 'follows it', 'follow it'),
    one(counts.handSet, 'keeps its own (set by hand)', 'keep their own (set by hand)'),
    one(
      counts.noRecord,
      'keeps its own (not known who set it)',
      'keep their own (not known who set it)'
    ),
    one(counts.scriptPeople ?? 0, 'keeps the script’s partner', 'keep the script’s partner'),
  ].filter(Boolean);
  return parts.length ? `The Short’s change: ${parts.join(', ')}.` : null;
}
