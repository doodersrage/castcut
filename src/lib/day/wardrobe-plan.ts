/**
 * A script's wardrobe plan, worked out (Outfit brief item 2, slice 1 — design note
 * design-outfit-2-wardrobe-plan-2026-12-15 §2.4): which story day each scene falls on, read from
 * the headings, and what the lead wears in each scene as today's rule gives it — the kit a Shot of
 * the same scene wears, else the oldest Shot of the same block anywhere in the script, else the
 * pick (auto-kit.ts scriptSceneOutfitKit / pickDayAutoKit, called here, not copied). Nothing is
 * stored and nothing a take wears changes: the Wardrobe panel on Script shows it, and prints it.
 * Pure.
 */
import {
  dayOutfitBlock,
  pickDayAutoKit,
  scriptSceneOutfitKit,
  takeOutfitFollowsArc,
  dayMoodWantsAutoKit,
  type DayAutoKitOption,
} from './auto-kit';
import { daySlotSetByHand } from './outfit-scope';
import { STORY_DAY_MAX } from './story-state';
import type { DaySlot } from './planner';
import type { ScriptDayPart, ScriptScene } from '../script/parse';

/** Where a cell's outfit comes from, as the panel tags it. */
export type WardrobePlanTag =
  /** A Shot of the script already wears it. */
  | 'shots'
  /** Nothing wears one yet: the first take picks it (the kit shown is that pick). */
  | 'first-take'
  /** The Cast's own outfit: a locked kit, a Keep, a clothing photo, or a partner's kept outfit. */
  | 'cast'
  /** The mood keeps its own clothes (Sport, heat, adult moods). */
  | 'mood';

export const WARDROBE_PLAN_TAG_LABELS: Record<WardrobePlanTag, string> = {
  shots: 'worn by the Shots',
  'first-take': 'picked at the first take',
  cast: 'the Cast’s outfit',
  mood: 'the mood’s own clothes',
};

/** A Shot as the plan reads it. */
export type WardrobePlanShot = {
  id: string;
  name?: string;
  createdAt: number;
  fromScript?: { scriptId: string; sceneId?: string };
  slot: Pick<DaySlot, 'wardrobeId' | 'wardrobeAuto' | 'outfitByHand' | 'lookId'> & {
    id: string;
    state?: { storyDay?: number };
  };
};

/** The lead's own outfit, as a take reads it (take-plan.ts planTakeOutfit's inputs). */
export type WardrobePlanLead = {
  castId: string;
  lockedWardrobeId?: string;
  /** Where the look's plate came from ('keeper': a Keep, dressed already). */
  plateSource?: string;
  /** A clothing photo of her own is picked. */
  customGarment?: boolean;
};

export type WardrobePlanBlock = 'day' | 'evening' | null;

export type WardrobePlanScene = {
  sceneId: string;
  /** 0-based, in script order. */
  index: number;
  /** The scene's number as the script has it, else its place in it. */
  label: string;
  heading: string;
  day: number;
  /** Null: no blocks (Vacation dresses each scene on its own). */
  block: WardrobePlanBlock;
  /**
   * What the lead wears in it: what its Shots' next takes wear (one entry per distinct kit), or
   * with no Shot yet, what a new Shot's first take wears.
   */
  lead: Array<{ kitId?: string; tag: WardrobePlanTag }>;
};

export type WardrobePlanRow = {
  block: WardrobePlanBlock;
  /** The scenes in it, in script order (indexes into `scenes`). */
  scenes: number[];
  /** What the lead wears in it: one entry per distinct outfit, with the scenes that wear it. */
  lead: Array<{ kitId?: string; tag: WardrobePlanTag; scenes: number[] }>;
};

export type WardrobePlanView = {
  scenes: WardrobePlanScene[];
  days: Array<{ day: number; rows: WardrobePlanRow[] }>;
  /** Shots of the script dressed by hand (their own kit or look): they keep it. */
  ownOutfit: Array<{ shotId: string; name: string; sceneIndex?: number }>;
  /** Shots whose typed story day is not their scene's worked-out day. */
  dayDisagrees: Array<{ shotId: string; name: string; typed: number; planned: number }>;
};

const PART_RANK: Record<ScriptDayPart, number> = { morning: 0, afternoon: 1, evening: 2, night: 3 };

/** "NEXT DAY", "THE NEXT MORNING", "THE FOLLOWING DAY", "DAYS LATER", "A WEEK LATER", "TOMORROW". */
const NEW_DAY_WORDS =
  '(?:the\\s+)?next\\s+(?:day|morning|afternoon|evening|night)|the\\s+following\\s+(?:day|morning|afternoon|evening|night)|(?:(?:a|one|two|three|four|five|six|several|a\\s+few|\\d+)\\s+)?(?:days?|weeks?|months?|years?)\\s+later';
const NEW_DAY_IN_HEADING = new RegExp(`\\b(?:${NEW_DAY_WORDS}|tomorrow)\\b`, 'i');
/** An action line only counts when it opens with it ("The next morning, …"). */
const NEW_DAY_OPENING_ACTION = new RegExp(`^\\s*(?:${NEW_DAY_WORDS})\\b`, 'i');
/** "DAY 2" in a heading. */
const DAY_NUMBER = /\bday\s+(\d{1,3})\b/i;

/**
 * Each scene's story day (1 …), worked out from the headings: Day 1 starts at the first scene; a
 * new day starts when a heading's part of day goes backwards (night → morning, evening →
 * afternoon), or when the heading — or the scene's first action line, opening with it — says
 * "NEXT DAY", "THE NEXT MORNING", "DAYS LATER", "A WEEK LATER"…; "DAY 3" in a heading moves to
 * that day. A heading with no part of day ("CONTINUOUS", "LATER") stays on the day before it. An
 * outline (no headings), or a Short's script (`oneDay`), is one day.
 */
export function scriptStoryDays(
  scenes: readonly Pick<ScriptScene, 'heading' | 'time' | 'dayPart' | 'elements'>[],
  options: { outline?: boolean; oneDay?: boolean } = {}
): number[] {
  if (options.outline || options.oneDay) return scenes.map(() => 1);
  let day = 1;
  let part: ScriptDayPart | undefined;
  return scenes.map((scene, index) => {
    if (index > 0) {
      const heading = `${scene.heading} ${scene.time ?? ''}`;
      const action = scene.elements.find(element => element.kind === 'action')?.text ?? '';
      const firstLine = action.split('\n')[0] ?? '';
      const numbered = Number(heading.match(DAY_NUMBER)?.[1]);
      if (Number.isFinite(numbered) && numbered > day) {
        day = numbered;
      } else if (
        NEW_DAY_IN_HEADING.test(heading) ||
        NEW_DAY_OPENING_ACTION.test(firstLine) ||
        (scene.dayPart && part && PART_RANK[scene.dayPart] < PART_RANK[part])
      ) {
        day += 1;
      }
    }
    if (scene.dayPart) part = scene.dayPart;
    day = Math.min(day, STORY_DAY_MAX);
    return day;
  });
}

/** The slot id a new Shot of this scene gets (script-shots.ts: its part of day, else afternoon). */
function sceneSlotId(scene: Pick<ScriptScene, 'dayPart'>): string {
  return scene.dayPart ?? 'afternoon';
}

/**
 * The plan as today's rules give it (nothing stored is read; nothing is written). The lead's
 * outfit per scene is what the next new Shot of that scene would wear at its first take:
 * - the arc doesn't apply (a locked kit, a Keep, a clothing photo, a mood that keeps its own
 *   clothes — takeOutfitFollowsArc): the Cast's outfit, or the mood's own clothes;
 * - else scriptSceneOutfitKit over the script's Shots (a Shot of the same scene first, then the
 *   oldest of the same block), with the lead-fit filter — tagged "worn by the Shots";
 * - else, the scenes taken in script order, the kit an earlier scene's first take would pick
 *   (scriptSceneOutfitKit again, over those picks), else the pick itself (pickDayAutoKit, as the
 *   take makes it) — tagged "picked at the first take".
 */
export function wardrobePlanOf(input: {
  scriptId: string;
  scenes: readonly ScriptScene[];
  outline?: boolean;
  /** A Short's script: one story day. */
  oneDay?: boolean;
  /** The Cast's Shots (only this script's are read). */
  shots: readonly WardrobePlanShot[];
  mood: string | null | undefined;
  lead: WardrobePlanLead;
  /** The lead's catalog (empty before it loads: then nothing is judged not the lead's). */
  catalog: readonly DayAutoKitOption[];
  hasPackshot: (wardrobeId: string) => boolean;
}): WardrobePlanView {
  const days = scriptStoryDays(input.scenes, { outline: input.outline, oneDay: input.oneDay });
  const mine = input.shots.filter(shot => shot.fromScript?.scriptId === input.scriptId);
  const catalogLoaded = input.catalog.some(option => option.value);
  const fits = (id: string) => !catalogLoaded || input.catalog.some(option => option.value === id);
  const locked = input.lead.lockedWardrobeId?.trim() || undefined;
  const arc = takeOutfitFollowsArc({
    autoKit: true,
    locked,
    lookHasPlate: true,
    plateSource: input.lead.plateSource,
    customGarment: Boolean(input.lead.customGarment),
    dayMood: input.mood,
  });
  const ownTag: WardrobePlanTag = locked || dayMoodWantsAutoKit(input.mood) ? 'cast' : 'mood';
  // A new Shot of each scene, made after every Shot there is, in script order.
  const after = mine.reduce((latest, shot) => Math.max(latest, shot.createdAt), 0) + 1;
  const firstTakes: WardrobePlanShot[] = [];
  const scenes: WardrobePlanScene[] = input.scenes.map((scene, index) => {
    const slotId = sceneSlotId(scene);
    const base = {
      sceneId: scene.id,
      index,
      label: scene.number ?? String(index + 1),
      heading: scene.heading || scene.place,
      day: days[index] ?? 1,
      block: dayOutfitBlock(slotId, input.mood),
    };
    if (!arc) return { ...base, lead: [{ ...(locked ? { kitId: locked } : {}), tag: ownTag }] };
    const pick = () =>
      pickDayAutoKit({
        options: [...input.catalog],
        dayMood: input.mood,
        slotId,
        salt: input.lead.castId,
        hasPackshot: input.hasPackshot,
        exclude: [],
      });
    // Its Shots already made (not dressed by hand): what each one's next take wears — the kit
    // the script's other Shots give it, else its own auto kit, else the pick.
    const made = mine.filter(
      shot =>
        shot.fromScript?.sceneId === scene.id && !daySlotSetByHand(shot.slot) && autoOrNone(shot)
    );
    if (made.length) {
      const lead: WardrobePlanScene['lead'] = [];
      for (const shot of made) {
        const own = shot.slot.wardrobeId?.trim();
        const kitId =
          scriptSceneOutfitKit(mine, shot.id, input.mood, fits) ??
          (own && fits(own) ? own : undefined) ??
          pick();
        if (!lead.some(entry => entry.kitId === kitId)) {
          lead.push({ ...(kitId ? { kitId } : {}), tag: 'shots' });
        }
      }
      firstTakes.push({
        id: `~plan:${scene.id}`,
        createdAt: after + index,
        fromScript: { scriptId: input.scriptId, sceneId: scene.id },
        slot: { id: slotId, ...(lead[0]?.kitId ? { wardrobeId: lead[0].kitId } : {}) },
      });
      return { ...base, lead };
    }
    // None yet: a new Shot of it, made after every Shot there is (scenes taken in script order).
    const fresh: WardrobePlanShot = {
      id: `~plan:${scene.id}`,
      createdAt: after + index,
      fromScript: { scriptId: input.scriptId, sceneId: scene.id },
      slot: { id: slotId },
    };
    const worn = scriptSceneOutfitKit([...mine, fresh], fresh.id, input.mood, fits);
    const kitId =
      worn ??
      scriptSceneOutfitKit([...mine, ...firstTakes, fresh], fresh.id, input.mood, fits) ??
      pick();
    firstTakes.push({ ...fresh, slot: { ...fresh.slot, ...(kitId ? { wardrobeId: kitId } : {}) } });
    return {
      ...base,
      lead: [{ ...(kitId ? { kitId } : {}), tag: worn ? 'shots' : 'first-take' }],
    };
  });
  const dayList = [...new Set(scenes.map(scene => scene.day))].sort((a, b) => a - b);
  const view: WardrobePlanView['days'] = dayList.map(day => {
    const rows: WardrobePlanRow[] = [];
    for (const scene of scenes.filter(entry => entry.day === day)) {
      // Vacation (no blocks): a row per scene.
      const row =
        scene.block === null ? undefined : rows.find(entry => entry.block === scene.block);
      const target = row ?? { block: scene.block, scenes: [], lead: [] };
      if (!row) rows.push(target);
      target.scenes.push(scene.index);
      for (const outfit of scene.lead) {
        const same = target.lead.find(
          entry => entry.kitId === outfit.kitId && entry.tag === outfit.tag
        );
        if (same) same.scenes.push(scene.index);
        else target.lead.push({ ...outfit, scenes: [scene.index] });
      }
    }
    rows.sort((a, b) => blockRank(a.block) - blockRank(b.block) || a.scenes[0]! - b.scenes[0]!);
    return { day, rows };
  });
  const indexOf = new Map(scenes.map(scene => [scene.sceneId, scene.index]));
  const ownOutfit = mine
    .filter(shot => daySlotSetByHand(shot.slot))
    .map(shot => {
      const sceneIndex = indexOf.get(shot.fromScript?.sceneId ?? '');
      return {
        shotId: shot.id,
        name: shot.name?.trim() || 'Shot',
        ...(sceneIndex !== undefined ? { sceneIndex } : {}),
      };
    });
  const dayDisagrees = mine.flatMap(shot => {
    const typed = shot.slot.state?.storyDay;
    const sceneIndex = indexOf.get(shot.fromScript?.sceneId ?? '');
    const planned = sceneIndex !== undefined ? scenes[sceneIndex]?.day : undefined;
    return typeof typed === 'number' && planned !== undefined && typed !== planned
      ? [{ shotId: shot.id, name: shot.name?.trim() || 'Shot', typed, planned }]
      : [];
  });
  return { scenes, days: view, ownOutfit, dayDisagrees };
}

/** A Shot whose kit is unset or auto-picked: the arc may choose it again (take-plan.ts). */
function autoOrNone(shot: WardrobePlanShot): boolean {
  return !shot.slot.wardrobeId?.trim() || shot.slot.wardrobeAuto === true;
}

function blockRank(block: WardrobePlanBlock): number {
  return block === 'day' ? 0 : block === 'evening' ? 1 : 2;
}
