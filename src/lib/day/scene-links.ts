/**
 * Day ↔ Scene, through the saved settings: "Open as Scene" (a Day slot as a new scene, opened on
 * the Scene page) and "Send to Day slot" (a scene's shot and kept take onto a Day slot). The page
 * on the other side is not mounted, so these write its settings directly; it reads them when it
 * opens. The rules are day/scenes.ts.
 */
import { pushSystemTrayMessage } from '../app/system-tray-messages';
import { parseScript } from '../script/parse';
import { stableJson } from './shot-hash';
import { coverMomentShots, withLlmMomentPlan } from './short-scene-edit';
import { requestShotDraft, scriptMoodIsAdult } from './script-shots-llm';
import { shotIdsInUse } from './script-shots';
import { sharedLlmRequestBody } from '../llm/request-options';
import { loadSettingsCache } from '../settings/cache';
import { coveredMasterCuts } from './scene-master';
import { loadToolSettings, notifySettingsCacheUpdated, saveToolSettings } from '../settings/cache';
import { DEFAULT_SCENE_TOOL_CACHE, type DayToolCache } from '../play/settings';
import {
  addScenePatch,
  nextSceneName,
  savedShotsOf,
  normalizeSavedScenes,
  sceneFromDaySlot,
  sceneSlotOf,
  settleWorking,
  sceneWorkingBaseOf,
  sendSceneToDayPatch,
  upsertScene,
  type SavedScene,
} from './scenes';
import {
  dayAsShort,
  dayShortFingerprint,
  shortKeptTakeCachePatch,
  shortScenesUnedited,
  shortScriptWithCard,
} from './day-as-short';
import { shortShotScenes } from './short-render';
import { loadCharacters } from '../character/os';
import { loadLocations } from '../location/records';
import { loadDayBoard } from './day-board-client';
import { autopilotRun, type EpisodeAutopilot } from './episode-autopilot';
import { animateChosenRun, normalizeSceneRun, runFromScript } from './scene-run';
import {
  addScriptPatch,
  setScriptCastPatch,
  setScriptShotsPatch,
  type ScriptsCache,
  type SavedScript,
} from './scene-scripts';
import { scriptsCacheOf } from './scene-script-store';
import { moodToKeep } from './short-mood-keep';
import {
  applySceneScriptsPatch,
  bringSceneScript,
  loadSceneScriptStore,
} from './scene-script-store-client';
import { dayStillsCachePatch, type DaySlotId } from './planner';
import { shortCardsOfRemovedScenes } from './short-cards-removed';
import {
  shortFollowAskCount,
  shortFollowAskFields,
  shortFollowLine,
  shortFollowPlan,
  shortFollowScenes,
  type ShortFollowField,
  type ShortFollowPlan,
} from './short-mood-follow';
import type { SceneToolCache } from './scenes';

/** The Scene page's path beside this one (the phone app keeps to /m). */
export function scenePagePath(pathname?: string | null): '/scene' | '/m/scene' {
  const path = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/scene');
  return path === '/m' || path.startsWith('/m/') ? '/m/scene' : '/scene';
}

/** The Script page's path beside this one: the phone keeps scripts on its Scene (/m/scene). */
export function scriptPagePath(pathname?: string | null): '/script' | '/m/scene' {
  return scenePagePath(pathname) === '/m/scene' ? '/m/scene' : '/script';
}

/** Day's path beside this one. */
export function dayPagePath(pathname?: string | null): '/day' | '/m/day' {
  const path = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/day');
  return path === '/m' || path.startsWith('/m/') ? '/m/day' : '/day';
}

/**
 * A moment's own Scene (Scene brief item 3, 2026-12-03): the Scene its short keeps for the card —
 * one set of takes, one kept take, the same shot on Short and on Scene. Undefined for a board with
 * no short (or not this Cast's), or a moment its short has no Scene for yet.
 */
export function shortMomentSceneOf(
  day: Pick<DayToolCache, 'shortLink'>,
  slotId: DaySlotId,
  castId: string,
  scenes: readonly SavedScene[]
): SavedScene | undefined {
  const link = day.shortLink;
  if (!link?.scriptId || link.castId !== castId) return undefined;
  return scenes.find(
    scene =>
      scene.castId === castId &&
      scene.fromDaySlot === slotId &&
      scene.fromScript?.scriptId === link.scriptId
  );
}

/**
 * "Open as Scene": the Day slot's shot (and its finished still, as the first take) as a new scene
 * of the Cast, saved and made the open scene. Null when the slot or the Cast is missing. A board
 * with a short opens the moment's own Scene instead (useDayOpenAsScene): this copy is only for a
 * board with none. Throws when the saved Shots can't be read (savedShotsOf): none is made.
 */
export function openDaySlotAsScene(input: {
  day: DayToolCache;
  slotId: DaySlotId;
  castId: string;
}): SavedScene | null {
  const castId = input.castId.trim();
  if (!castId) return null;
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  savedShotsOf(cache.scenes);
  const scenes = normalizeSavedScenes(cache.scenes);
  const scene = sceneFromDaySlot({
    day: input.day,
    slotId: input.slotId,
    castId,
    name: nextSceneName(scenes, castId),
  });
  if (!scene) return null;
  saveToolSettings('scene', { ...cache, ...addScenePatch({ ...cache, scenes }, scene) });
  return scene;
}

/**
 * "Send to Day slot": the scene's shot on that Day slot, its kept take as the slot's still.
 * Returns an error to show, or null when the Day has it.
 */
export function sendSceneToDaySlot(input: {
  scene: SavedScene;
  slotId: DaySlotId;
  activeCastId: string;
}): string | null {
  // The Short as its short has it (step 4c): one moment changed, the rest as the Scenes hold them.
  const day = loadDayBoard();
  const result = sendSceneToDayPatch(day, input.scene, input.slotId, input.activeCastId);
  if ('error' in result) return result.error;
  saveToolSettings('day', { ...day, ...result.patch });
  return null;
}

/**
 * "Keep this page's" on a Short card's pending edit, kept as the Scene's shot: the card's heading,
 * beat and line into its short's script too (shortScriptWithCard), so the script, the Scene and
 * the card say one thing. Whether the script changed.
 */
export function writeCardEditIntoShort(scene: SavedScene): boolean {
  const scriptId = scene.fromScript?.scriptId;
  if (!scriptId) return false;
  const scripts = scriptsCacheOf(loadSceneScriptStore());
  const script = scripts.scripts?.find(entry => entry.id === scriptId);
  const next = script ? shortScriptWithCard(script, scene) : null;
  if (!next) return false;
  applySceneScriptsPatch(addScriptPatch(scripts, next));
  return true;
}

/** The Day the scene would be sent to, read fresh (its slots for the picker). */
export function loadDayForScenes(): DayToolCache {
  return loadDayBoard();
}

/** A Day's short (Short's "This Day as a script"): which script, and the Day it was made from. */
export type DayShortLink = {
  castId: string;
  scriptId: string;
  /** dayShortFingerprint of the Day when the short was last made from it. */
  fingerprint: string;
  /** The script's updatedAt then: later means it was changed on Scene since. */
  syncedAt: number;
};

export function normalizeDayShortLink(raw: unknown): DayShortLink | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const link = raw as Partial<DayShortLink>;
  const castId = typeof link.castId === 'string' ? link.castId.trim() : '';
  const scriptId = typeof link.scriptId === 'string' ? link.scriptId.trim() : '';
  if (!castId || !scriptId) return undefined;
  return {
    castId,
    scriptId,
    fingerprint: typeof link.fingerprint === 'string' ? link.fingerprint : '',
    syncedAt:
      typeof link.syncedAt === 'number' && Number.isFinite(link.syncedAt) ? link.syncedAt : 0,
  };
}

/** The take just chosen on a card, kept on its short's Scene too (shortKeptTakeCachePatch). */
export function keepCardTakeOnShort(input: {
  link: DayShortLink | undefined;
  castId: string | undefined;
  slotId: DaySlotId;
  takeId: string | undefined;
}): void {
  const { link, slotId, takeId } = input;
  if (!link || link.castId !== input.castId) return;
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const patch = shortKeptTakeCachePatch({ cache, slotId, takeId, link });
  if (patch) saveToolSettings('scene', { ...cache, ...patch });
}

/** What a Short's change did to its Shots (short-mood-follow.ts), for the Short page to say. */
export type ShortFollowResult = {
  plan: ShortFollowPlan;
  /** Shots with their own value and no record: the question to ask once (0: none). */
  askCount: number;
  /** The fields that question is about. */
  askFields: ShortFollowField[];
  /** The three-group line (null: no Shot of the Short was reached). */
  line: string | null;
};

const MOOD_WORKING_FIELDS = [
  'dayMood',
  'intimatePlayful',
  'intimateMix',
  'allowCompanions',
  'dayWeather',
  'partnerCharacterId',
  'moodByHand',
] as const;

/**
 * The Short page's change of its Mood, Mix, Weather or Partner (`before` → `after`, its own
 * fields), followed by its Shots (mood plan step 3b): written into Scene's settings, the open
 * Shot's working copy with it. `answer` is the answer to the once-only question about Shots with
 * their own value and no record (none: they stay as they are, and the result asks). Only the
 * Short page's setters call it; never a sync. Null for a board with no short of this Cast.
 */
export function followShortMood(input: {
  link: DayShortLink | undefined;
  castId: string | undefined;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  answer?: 'follow' | 'keep';
  /** With `answer`: the plan the question came from (its Shots counted as they were then). */
  plan?: ShortFollowPlan;
  now?: number;
}): ShortFollowResult | null {
  const { link } = input;
  if (!link?.scriptId || !link.castId || link.castId !== input.castId) return null;
  const now = input.now ?? Date.now();
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const settled = settleWorking(cache, now);
  const scenes = normalizeSavedScenes(settled.scenes ?? cache.scenes ?? [], now);
  const script = scriptsCacheOf(loadSceneScriptStore()).scripts?.find(
    entry => entry.id === link.scriptId
  );
  const plan =
    input.plan ??
    shortFollowPlan({
      scenes,
      link: { castId: link.castId, scriptId: link.scriptId },
      before: input.before,
      after: input.after,
      ...(script ? { script } : {}),
    });
  if (!plan.fields.length) return null;
  const changed = shortFollowScenes({
    scenes,
    plan,
    after: input.after,
    ...(input.answer ? { answer: input.answer } : {}),
    now,
  });
  const askCount = input.answer ? 0 : shortFollowAskCount(plan);
  const followed = new Set([
    ...Object.keys(plan.follow),
    ...(input.answer === 'follow' ? Object.keys(plan.ask) : []),
  ]);
  const handSet = new Set([
    ...plan.handSet,
    ...(input.answer === 'keep' ? Object.keys(plan.ask) : []),
  ]);
  const noRecord = input.answer ? 0 : Object.keys(plan.ask).filter(id => !followed.has(id)).length;
  const result: ShortFollowResult = {
    plan,
    askCount,
    askFields: askCount ? shortFollowAskFields(plan) : [],
    line: shortFollowLine({
      followed: followed.size,
      handSet: [...handSet].filter(id => !followed.has(id)).length,
      noRecord,
      scriptPeople: plan.scriptPeople.length,
    }),
  };
  if (!changed.length) return result;
  const saved = changed.reduce((all, scene) => upsertScene(all, scene), scenes);
  // The open Shot shows the mood it now has: its page's working copy too, or it would write the
  // old mood back.
  const open = changed.find(scene => scene.id === cache.activeSceneId);
  const working: Partial<SceneToolCache> = open
    ? {
        ...Object.fromEntries(MOOD_WORKING_FIELDS.map(field => [field, open[field]])),
        workingBase: sceneWorkingBaseOf(open),
      }
    : {};
  saveToolSettings('scene', { ...cache, scenes: saved, ...(settled.working ?? {}), ...working });
  return result;
}

/**
 * The link to save a Short with once the server was asked for its script: the stored one, if that
 * names another script by now. Its page makes a new one while a button asks about the old (#1161).
 */
export function linkAfterAsking(
  link: DayShortLink | undefined,
  checked: { linkGone: boolean; asked: boolean },
  stored: DayShortLink | undefined,
  castId: string
): { link?: DayShortLink; linkGone?: true } {
  if (checked.asked && stored?.castId === castId && stored.scriptId !== link?.scriptId)
    return { link: stored };
  return { ...(link ? { link } : {}), ...(checked.linkGone ? { linkGone: true } : {}) };
}

const sameScriptIgnoringTime = (a: SavedScript, b: SavedScript): boolean =>
  stableJson({ ...a, updatedAt: 0 }) === stableJson({ ...b, updatedAt: 0 });

/**
 * Ensure a Short's linked script is present locally before saving (#962).
 * Calls `bringSceneScript(link.scriptId)` when the script is missing locally and not marked removed:
 * - `true`  -> `{ ok: true, linkGone: false, asked: true }`
 * - `false` -> `{ ok: true, linkGone: true, asked: true }` (server confirmed gone / archived)
 * - `null`  -> `{ ok: false, error: "This Short's script couldn't be loaded, try again." }`
 */
export async function ensureLinkedShortScript(
  link: DayShortLink | undefined,
  castId: string
): Promise<{ ok: true; linkGone: boolean; asked: boolean } | { ok: false; error: string }> {
  if (!link || link.castId !== castId || !link.scriptId) {
    return { ok: true, linkGone: false, asked: false };
  }
  const store = loadSceneScriptStore();
  const here = scriptsCacheOf(store).scripts?.some(
    entry => entry.id === link.scriptId && entry.castId === castId
  );
  if (here || store.removedAt?.[link.scriptId]) {
    return { ok: true, linkGone: false, asked: false };
  }
  const brought = await bringSceneScript(link.scriptId);
  if (brought === true) return { ok: true, linkGone: false, asked: true };
  if (brought === false) return { ok: true, linkGone: true, asked: true };
  return {
    ok: false,
    error: "This Short's script couldn't be loaded, try again.",
  };
}

/**
 * A short's two stores: its Shots, then its script, told of only when both are in. The script goes
 * last because it is sent at once, with a new time: written with its Shots not saved, it went over
 * other browsers' copies and read as edited on Script. The script can't be saved: the Shots go
 * back, or they would say the script has words it hasn't. An error to say, or null.
 */
function saveShortStores(
  before: SceneToolCache,
  after: SceneToolCache,
  scripts: ScriptsCache | null
): string | null {
  try {
    saveToolSettings('scene', after, { notify: false });
    try {
      if (scripts) applySceneScriptsPatch(scripts);
    } catch (error) {
      // A save adds to what is stored: what wasn't there before (a run) has to be taken out.
      const added = Object.keys(after).filter(key => !(key in before));
      const none = Object.fromEntries(added.map(key => [key, undefined]));
      saveToolSettings('scene', { ...none, ...before }, { notify: false });
      throw error;
    }
  } catch (error) {
    console.error('Short: could not be saved into its script', error);
    return error instanceof Error ? error.message : String(error);
  }
  notifySettingsCacheUpdated();
  return null;
}

type SavedDayShort = {
  scriptId: string;
  runId?: string;
  link: DayShortLink;
  /** For the board, if this save took a moment out of the script: its pictures without that one's. */
  stills?: ReturnType<typeof dayStillsCachePatch>;
};

/**
 * "This Day as a script" / "Make the short" (day-as-short.ts): the Day's one short, written to
 * the Scene page's stores — the script (and its shots, the lead in Who's who) in the scripts'
 * own store, its Scenes beside the Cast's others (the open one stays open). The Day is not
 * changed. Made once, then kept up to date: a Day changed since is synced into the same script
 * (each moment's Scene keeps its takes). Each moment's card owns its heading, beat and lead line:
 * only what the card changed since its Scene last took it is written, the rest of the script
 * kept as written on Script. When both changed the same one, neither wins silently (Scene
 * revision design, step 2, 2026-12-07): that field stays as the Scene had it and the card's
 * version waits on the Scene as its pending edit, chosen on Shot (2026-12-03 to 12-07 the card's
 * went in; before that, nothing was written until "Use it as it is" or "Copy again"). `fresh`: a new copy whatever the link says. A short's script never counts in the 12
 * a Cast keeps, and this never replaces a run on Scene.
 */
export function saveDayAsShort(input: {
  day: DayToolCache;
  castId: string;
  leadName: string;
  /** Make the short: a run over its moments saved too, as an episode run with these settings. */
  render?: EpisodeAutopilot;
  /** The Day's short so far (Short's settings). */
  link?: DayShortLink;
  fresh?: boolean;
  /**
   * The board as it last matched its short (the Short page's): a card whose Scene changed
   * since, elsewhere, while the card changed too is a clash (dayAsShort `cardBase`).
   */
  inStep?: DayToolCache | null;
  /** Moments that keep their Shots' kept takes, written anew or not (dayAsShort). */
  keepTakes?: readonly DaySlotId[];
  /** True once the server confirmed the linked script is gone or archived (#962). */
  linkGone?: boolean;
  /** Moments with an edit that is still to wait on their Shot: it keeps its card until then. */
  waiting?: readonly string[];
}): SavedDayShort | { error: string } {
  const castId = input.castId.trim();
  // One run at a time on Scene: one going (or paused, or listed) is never replaced.
  const before = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const current = before.run ? normalizeSceneRun(before.run) : null;
  if (
    input.render &&
    current &&
    ['prepared', 'running', 'paused', 'handed'].includes(current.state)
  ) {
    return {
      error: `A run is ${current.state === 'prepared' ? 'listed' : current.state === 'paused' ? 'paused' : 'going'} on Shot (“${current.label}”) — finish or cancel it there first.`,
    };
  }
  const rawStore = loadSceneScriptStore();
  let scripts: ScriptsCache = scriptsCacheOf(rawStore);
  const linked =
    !input.fresh && input.link?.castId === castId
      ? scripts.scripts?.find(entry => entry.id === input.link!.scriptId && entry.castId === castId)
      : undefined;
  if (
    !input.fresh &&
    !input.linkGone &&
    input.link?.castId === castId &&
    input.link.scriptId &&
    !linked &&
    !rawStore.removedAt?.[input.link.scriptId]
  ) {
    return {
      error: "This Short's script couldn't be loaded, try again. No new script was made.",
    };
  }
  const fingerprint = dayShortFingerprint(input.day);
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  // The open Scene's working copy written back by the revision rule (scenes.ts reconcileWorking):
  // a stale copy goes back to the Scene's shot, a clashing one waits on it as its pending edit.
  const settled = settleWorking(cache);
  const saved = settled.scenes ?? cache.scenes ?? [];
  let scenes = normalizeSavedScenes(saved);
  let scriptId: string;
  // The scripts to write, once everything is worked out: after the Shots (saveShortStores).
  let write: ScriptsCache | null = null;
  const boardChanged = fingerprint !== input.link?.fingerprint;
  const mood = linked && input.link ? moodToKeep(input.day, input.link, linked) : null;
  if (linked && !boardChanged) {
    // As it is: nothing new on the board.
    scriptId = linked.id;
    // The board's edits its Scenes took at once (Step 5f part 3c) go too: they say what the
    // script says again.
    const back = shortScenesUnedited(scenes, linked.id);
    if (back) scenes = back.reduce<SavedScene[]>((all, scene) => upsertScene(all, scene), scenes);
  } else {
    // A short's script is used by its Scenes: it never counts in the 12 a Cast keeps (nor goes).
    const { inStep, ...rest } = input;
    const short = dayAsShort({
      ...rest,
      ...(linked
        ? {
            existing: {
              script: linked,
              scenes: scenes.filter(scene => scene.fromScript?.scriptId === linked.id),
            },
            cardBase: inStep ?? null,
            // Changed on Script since the board last went in (Short's "edited since").
            scriptEditedSince: linked.updatedAt > (input.link?.syncedAt ?? 0),
            keepScriptMood: Boolean(mood),
          }
        : {}),
    });
    if (!short)
      return { error: 'Nothing to make a short of yet — give a moment a place or a beat.' };
    scripts = { ...scripts, ...addScriptPatch(scripts, short.script) };
    scripts = {
      ...scripts,
      ...(setScriptShotsPatch(scripts, short.script.id, short.shots) ?? {}),
    };
    scripts = {
      ...scripts,
      ...(setScriptCastPatch(scripts, short.script.id, short.leadSpeaker, castId) ?? {}),
    };
    // The script written again as it was stays the one it was, with its time: not a newer copy
    // that would replace another browser's (#716).
    const written = scripts.scripts?.find(entry => entry.id === short.script.id);
    if (linked && written && sameScriptIgnoringTime(linked, written)) {
      scripts = { ...scripts, scripts: scripts.scripts!.map(e => (e === written ? linked : e)) };
    }
    write = { scripts: scripts.scripts };
    scenes = normalizeSavedScenes(
      short.scenes.reduce<SavedScene[]>((all, scene) => upsertScene(all, scene), [...scenes])
    );
    scriptId = short.script.id;
  }
  let script = scripts.scripts?.find(entry => entry.id === scriptId);
  if (!script) return { error: 'The script could not be kept — try again.' };
  // A moment taken off the board is out of the script now: its Shot is let go in this same save,
  // with its takes. In a save of its own, another tab did it too, over what was saved meanwhile.
  const tied = scenes.filter(scene => !input.waiting?.includes(scene.fromDaySlot ?? ''));
  const removed =
    write && shortCardsOfRemovedScenes({ day: input.day, script, scenes: tied, castId });
  if (removed)
    scenes = removed.scenes.reduce<SavedScene[]>((all, scene) => upsertScene(all, scene), scenes);
  if (input.render) {
    // Every shot of every moment (Step 5d): a moment written as a scene has shots with no Scene
    // yet — made now, dressed as the board is, so the run renders them all.
    const made = shortShotScenes({
      script,
      scenes,
      day: input.day,
      castId,
      cast: loadCharacters().map(member => ({
        id: member.id,
        name: member.name,
        ...(member.traits?.sex ? { sex: member.traits.sex } : {}),
      })),
      locations: loadLocations(),
    });
    // A card's Scene that stood in for a shot is let go of it (cards don't render, 2026-11-13).
    if (made.created.length || made.untied.length) {
      script = made.script;
      const untied = new Map(made.untied.map(scene => [scene.id, scene]));
      scenes = normalizeSavedScenes([
        ...scenes.map(scene => untied.get(scene.id) ?? scene),
        ...made.created,
      ]);
      write = addScriptPatch(scripts, script);
    }
  }
  // The moments with no kept take are the run (a kept one is left out, as Prepare a run does).
  const planned = input.render
    ? autopilotRun(runFromScript({ script, scenes }), input.render)
    : undefined;
  // A covered moment's other shots are cut from its wide (Cover this moment, 2026-12-03): not on
  // a Preview, which renders every shot quickly as before.
  const masterCuts =
    planned && planned.tier !== 'preview' && !planned.animatePreviews
      ? coveredMasterCuts(script, scenes, input.leadName)
      : {};
  const run = planned && Object.keys(masterCuts).length ? { ...planned, masterCuts } : planned;
  // The Scene open on Scene shows its moment as written now: its page's working copy too, or it
  // would write the old one back (Step 5f).
  const open = scenes.find(
    scene => scene.id === cache.activeSceneId && scene.fromScript?.scriptId === scriptId
  );
  const working =
    open && JSON.stringify(sceneSlotOf(cache.slots)) !== JSON.stringify(open.slot)
      ? { slots: [open.slot], workingBase: sceneWorkingBaseOf(open) }
      : {};
  const failed = saveShortStores(
    cache,
    { ...cache, scenes, ...(settled.working ?? {}), ...working, ...(run ? { run } : {}) },
    write
  );
  if (failed) return { error: failed };
  if (boardChanged && mood?.clash) {
    const name = input.leadName.trim();
    pushSystemTrayMessage({
      text: `${name ? `${name}'s` : 'A'} Short: the mood was changed in two places. ${mood.clash}`,
      tone: 'warning',
      ttlMs: 0,
      always: true,
    });
  }
  return {
    scriptId,
    ...(run ? { runId: run.id } : {}),
    link: {
      castId,
      scriptId,
      fingerprint,
      syncedAt: script.updatedAt,
    },
    ...(removed ? { stills: dayStillsCachePatch(removed.stills ?? [], castId) } : {}),
  };
}

/** The Shots as saved now. */
const savedShots = () => loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? [];

/**
 * "Cover this moment" on a Short card (item 5 of the Short brief, 2026-12-03): the moment's
 * scene planned as two or three shots (coverMomentShots) in its script. Its Scenes are made when
 * the short is rendered (shortShotScenes), as any whole scene's. An error to say, or null.
 */
export function coverShortMoment(input: {
  scriptId: string;
  sceneId: string;
  leadSpeakers: readonly string[];
}): string | null {
  const store = loadSceneScriptStore();
  const script = store.scripts.find(entry => entry.id === input.scriptId);
  if (!script) return 'Its script is gone.';
  const scene = parseScript(script.source).scenes.find(entry => entry.id === input.sceneId);
  if (!scene) return 'Its scene is gone from the script.';
  const covered = coverMomentShots(
    scene,
    script.shots ?? [],
    input.leadSpeakers,
    shotIdsInUse(script, savedShots(), scene.id)
  );
  if (!covered) return 'This moment has its shots already.';
  const shots = [...(script.shots ?? []).filter(shot => shot.sceneId !== scene.id), ...covered];
  // In the script's order: this scene's shots where its first one was.
  const at = (script.shots ?? []).findIndex(shot => shot.sceneId === scene.id);
  const ordered =
    at < 0
      ? shots
      : [
          ...(script.shots ?? []).slice(0, at).filter(shot => shot.sceneId !== scene.id),
          ...covered,
          ...(script.shots ?? []).slice(at).filter(shot => shot.sceneId !== scene.id),
        ];
  const patch = setScriptShotsPatch(scriptsCacheOf(store), script.id, ordered);
  if (patch) applySceneScriptsPatch(patch);
  return null;
}

/**
 * Plan with the LLM (Short, 2026-12-06): a moment whose shots the rules planned again after an
 * edit (`byRules`) asks the LLM for the scene's plan; the shots it kept stay (withLlmMomentPlan).
 * The error to show, or null when done.
 */
export async function planShortMomentWithLlm(input: {
  scriptId: string;
  sceneId: string;
  /** Adult writing is allowed on this server (its adult content setting). */
  adultAllowed: boolean;
}): Promise<string | null> {
  const script = loadSceneScriptStore().scripts.find(entry => entry.id === input.scriptId);
  if (!script) return 'Its script is gone.';
  const scene = parseScript(script.source).scenes.find(entry => entry.id === input.sceneId);
  if (!scene) return 'Its scene is gone from the script.';
  const llm = await requestShotDraft(scene, sharedLlmRequestBody(loadSettingsCache().shared), {
    adult: input.adultAllowed && scriptMoodIsAdult(script.mood),
  }).catch((error: unknown) => (error instanceof Error ? error.message : 'The LLM draft failed.'));
  if (typeof llm === 'string') return `The LLM didn't plan it: ${llm}`;
  if (!llm.length) return 'The LLM gave no shots — the rules’ plan stays.';
  // Read again: the script may have changed while the LLM planned.
  const store = loadSceneScriptStore();
  const now = store.scripts.find(entry => entry.id === input.scriptId);
  if (!now) return 'Its script is gone.';
  const all = now.shots ?? [];
  const own = all.filter(shot => shot.sceneId === scene.id);
  const at = all.findIndex(shot => shot.sceneId === scene.id);
  const planned = withLlmMomentPlan(own, llm, scene.id, shotIdsInUse(now, savedShots(), scene.id));
  const others = all.filter(shot => shot.sceneId !== scene.id);
  const ordered =
    at < 0
      ? [...others, ...planned]
      : [
          ...all.slice(0, at).filter(shot => shot.sceneId !== scene.id),
          ...planned,
          ...all.slice(at).filter(shot => shot.sceneId !== scene.id),
        ];
  const patch = setScriptShotsPatch(scriptsCacheOf(store), now.id, ordered);
  if (patch) applySceneScriptsPatch(patch);
  return null;
}

/**
 * Animate the short's chosen kept takes (Short's review before animating, after its animatic):
 * a run over just those Scenes, on the server, that makes their clips and cuts the short again.
 * One run at a time on Scene, as Make the short: one listed, going or paused is never replaced.
 */
export function startShortAnimate(input: {
  scriptId: string;
  sceneIds: readonly string[];
}): { runId: string } | { error: string } {
  if (!input.sceneIds.length) return { error: 'Tick a moment to animate first.' };
  const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
  const current = cache.run ? normalizeSceneRun(cache.run) : null;
  if (current && ['prepared', 'running', 'paused', 'handed'].includes(current.state)) {
    return {
      error: `A run is ${current.state === 'prepared' ? 'listed' : current.state === 'paused' ? 'paused' : 'going'} on Shot (“${current.label}”) — finish or cancel it there first.`,
    };
  }
  const script = loadSceneScriptStore().scripts.find(entry => entry.id === input.scriptId);
  if (!script) return { error: 'Its script is gone.' };
  const scenes = normalizeSavedScenes(cache.scenes);
  const run = animateChosenRun(runFromScript({ script, scenes, skipKept: true }), input.sceneIds);
  saveToolSettings('scene', { ...cache, run });
  return { runId: run.id };
}
