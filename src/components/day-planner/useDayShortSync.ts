'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CharacterRecord } from '@/lib/character/os';
import type { DayToolCache } from '@/lib/play/settings';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import { loadToolSettings, saveToolSettings } from '@/lib/settings/cache';
import { normalizeSavedScenes, upsertScene } from '@/lib/day/scenes';
import { addScriptPatch } from '@/lib/day/scene-scripts';
import { scriptsCacheOf } from '@/lib/day/scene-script-store';
import { shortCardsForScriptScenes } from '@/lib/day/short-cards';
import { shortCardsOfRemovedScenes } from '@/lib/day/short-cards-removed';
import {
  DAY_LENGTH_MAX,
  dayStillsCachePatch,
  normalizeDaySlots,
  type DaySlot,
  type DaySlotStill,
} from '@/lib/day/planner';
import {
  dayMomentsFromShort,
  dayShortFingerprint,
  dayStillsFromShort,
  shortSceneCachePatch,
} from '@/lib/day/day-as-short';
import {
  applySceneScriptsPatch,
  bringSceneScript,
  loadSceneScriptStore,
} from '@/lib/day/scene-script-store-client';
import { shortMomentsOf, shortSlotOrder } from '@/lib/day/short-moments';
import { saveDayAsShort, type DayShortLink } from '@/lib/day/scene-links';
import { PARKED_FIELDS } from '@/lib/day/cast-park';
import { loadDayBoard } from '@/lib/day/day-board-client';
import { storedDayStills } from '@/lib/day/day-board-store';
import { momentsPutBack } from '@/lib/day/parked-moments';
import { shortPageSyncing } from '@/lib/day/short-page-syncing';
import { withMoodFlavor } from '@/lib/day/mood-flavor';
import { boardArrived } from '@/lib/day/short-start';
import { startsJoined } from '@/lib/storage/merge';
import { startPhase, subscribeSyncStatus } from '@/lib/storage/sync-status';

/** How long the board is left alone before its edits go into the short. */
const SYNC_AFTER_MS = 1500;
/** How long a first short waits for the server's answer. */
const START_WAIT_MS = 60_000;
/** A script that couldn't be asked for is asked for again this often. */
const ASK_AGAIN_MS = 30_000;
const NOT_LOADED =
  "This Short's script couldn't be loaded. What you change here stays on its cards for now. It will be tried again by itself.";
/** A card's edit into its Scene: soon, once typing pauses. */
const EDIT_INTO_SCENES_MS = 250;

/** The page's board is the one stored: its moments, and the Short's own mood, weather, people… */
function showsStoredBoard(page: DayToolCache): boolean {
  const stored = withMoodFlavor(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE));
  return PARKED_FIELDS.every(
    field => JSON.stringify(stored[field]) === JSON.stringify(page[field])
  );
}

/**
 * The app's own write of every Short that waits, a moment later: also when Short is left
 * meanwhile, and safe to repeat.
 */
function writeShortsSoon(): void {
  window.setTimeout(() => {
    void import('@/lib/day/short-asks-server')
      .then(({ writeShortsOnceAsked }) => writeShortsOnceAsked())
      .catch(() => {
        /* the next change tries again */
      });
  }, SYNC_AFTER_MS);
}

/**
 * The board on the script road (2026-11-06): a Day with a short and the short stay one.
 * - Short ← short: each moment's kept take on its Scene is the moment's still here (Make the
 *   short's renders on the board, its reel, Cut's Short source).
 * - Short → short: the board's edits (Suggest day, One event, a beat, a template) go into the
 *   short's Scenes a moment after the last one — the card's own fields (heading, beat, lead
 *   line) only, so the script's other edits on Script stay (2026-12-03: no longer held back).
 * - Every Short is a script (2026-11-08): a Day with no short for this Cast gets one at its
 *   first edit — what it held when the page opened is not an edit, so opening an old Day makes
 *   nothing; it links on its next change. Never drops another script to make room (said instead).
 */
export function useDayShortSync(input: {
  character: CharacterRecord | null | undefined;
  toolSettings: DayToolCache;
  slots: DaySlot[];
  stills: DaySlotStill[];
  link: DayShortLink | undefined;
  updateDay: (patch: Partial<DayToolCache>) => void;
}): {
  scriptName: string | null;
  autoError: string | null;
  /** Scenes of the short with no card: the board is full (40 moments). */
  cardless: number;
} {
  const { character, toolSettings, slots, stills, link, updateDay } = input;
  const castId = character?.id ?? '';
  const scriptId = castId && link?.castId === castId ? link.scriptId : '';
  const [autoError, setAutoError] = useState<string | null>(null);
  const script = scriptId
    ? loadSceneScriptStore().scripts.find(entry => entry.id === scriptId)
    : undefined;
  const day: DayToolCache = { ...toolSettings, slots, stills };
  // The starts that had answered when the page last showed the stored board: it draws what one
  // brought up to half a second later, and its Shots before that.
  const [drawnAt, setDrawnAt] = useState(startsJoined);
  if (drawnAt !== startsJoined() && showsStoredBoard(toolSettings)) setDrawnAt(startsJoined());
  // The latest of everything, for the timer (the page re-renders all the time while it renders;
  // the sync is started by what the short reads, not by every render).
  const latest = useRef({ day, link, updateDay, leadName: character?.name ?? '' });
  useEffect(() => {
    latest.current = { day, link, updateDay, leadName: character?.name ?? '' };
  });

  // Start ShortScriptWatcher's parked-board write once after a Cast change on Short so the
  // previous Cast's last words reach their script without waiting for another save (#1031).
  const prevCastIdRef = useRef(castId);
  useEffect(() => {
    const was = prevCastIdRef.current;
    prevCastIdRef.current = castId;
    if (!was || !castId || was === castId) return;
    writeShortsSoon();
  }, [castId]);

  // Short ← short: the short's kept takes as the Day's stills.
  const stillsKey = JSON.stringify(
    stills.map(still => [still.slotId, still.promptId, still.status])
  );
  useEffect(() => {
    if (!script) return;
    const scenes = normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes);
    const { day: now, updateDay: update } = latest.current;
    // The stored stills too (Step 5f part 3b): the board reads its short's takes as it loads, so
    // the page may have them already while the stored copy doesn't — what reads stills alone
    // (counts, gallery references) goes by the stored copy.
    // The page's own stills are written then (never the stored ones: the page may be ahead).
    const link = { castId, scriptId: script.id };
    const next = dayStillsFromShort(now, scenes, link);
    if (next) {
      update(dayStillsCachePatch(next, castId));
      return;
    }
    // As stored (a still stored as its take read as that take), not filled from the short.
    const stored = storedDayStills();
    if (dayStillsFromShort({ ...now, stills: stored }, scenes, link))
      update(dayStillsCachePatch(now.stills ?? [], castId));
  }, [castId, script, stillsKey]);

  // Short ← short, the moments too (step 4b, 2026-11-08): the short is the record. When its
  // Scenes changed (a beat, a line, a time edited on Script or Scene) and the board has no edit
  // of its own waiting to go in, the board takes them. Its link's fingerprint moves with it, so
  // the board doesn't write them straight back. The script's own text changed on Script is left
  // as before (the board stops writing; asked when both changed) — its words aren't the Scenes'.
  const scenesStamp = script
    ? normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes)
        .filter(scene => scene.fromScript?.scriptId === script.id && scene.castId === castId)
        .map(scene => `${scene.id}:${scene.updatedAt}`)
        .join(',')
    : '';
  // The board this last wrote, until the page has it: saving the Scenes runs this again, maybe
  // before that write is rendered — read from the old board, a card just emptied came back.
  const pulledRef = useRef<{ from: string; day: DayToolCache; link: DayShortLink } | null>(null);
  useEffect(() => {
    // No Scenes read (none yet, or not loaded): nothing to go by — every scene would look new.
    if (!script || !scenesStamp) return;
    const { updateDay: update } = latest.current;
    let { day: now, link: current } = latest.current;
    const pending = pulledRef.current;
    // What the page shows now (a write still on its way chains from it).
    const shown = current?.fingerprint ?? '';
    if (pending && shown === pending.from) {
      now = pending.day;
      current = pending.link;
    } else pulledRef.current = null;
    if (!current || dayShortFingerprint(now) !== current.fingerprint) return;
    // What a start brought isn't drawn yet: this board, and its link, are older than the stored
    // ones. The page takes the stored board whole: with the cards' words alone, the old mood,
    // weather and people were saved over the newer ones (#1157).
    if (drawnAt !== startsJoined()) {
      const board = loadDayBoard();
      if (board.shortLink?.scriptId === current.scriptId)
        update(Object.fromEntries(PARKED_FIELDS.map(field => [field, board[field]])));
      return;
    }
    // The script's text changed on Script since doesn't stop it (part 2b, 2026-11-09): the
    // Scenes still hold the moments — and a slim copy (slimDayBoard) holds nothing else.
    const sceneCache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
    const stored = normalizeSavedScenes(sceneCache.scenes);
    // A scene removed on Script (2026-11-10): its card is emptied and its Scene untied from it,
    // or the board's next edit wrote the scene back. The Scene stays, with its takes.
    const cleared = shortCardsOfRemovedScenes({ day: now, script, scenes: stored, castId });
    const scenes = cleared
      ? cleared.scenes.reduce((all, scene) => upsertScene(all, scene), stored)
      : stored;
    const base = cleared ? { ...now, slots: cleared.slots, stills: cleared.stills } : now;
    const moments = dayMomentsFromShort(base, scenes, { castId, scriptId: script.id });
    const pulled = moments ? { ...base, slots: moments } : base;
    // A scene added on Script gets its card (Step 5f part 2): an empty one, else one more. Its
    // Scene is tied to it (made when it has none) — the board then shows what that Scene holds.
    const added = shortCardsForScriptScenes({
      day: pulled,
      script,
      scenes,
      castId,
      leadName: latest.current.leadName,
    });
    if (added && added.script !== script)
      applySceneScriptsPatch(addScriptPatch(scriptsCacheOf(loadSceneScriptStore()), added.script));
    if (cleared || added)
      saveToolSettings('scene', {
        ...sceneCache,
        scenes: (added?.scenes ?? []).reduce((all, scene) => upsertScene(all, scene), scenes),
      });
    if (!cleared && !moments && !added) return;
    const next = added
      ? { ...pulled, slots: added.slots, dayLength: added.dayLength, slotOrder: added.slotOrder }
      : pulled;
    const shortLink = { ...current, fingerprint: dayShortFingerprint(next) };
    if (shortLink.fingerprint !== current.fingerprint)
      pulledRef.current = { from: shown, day: next, link: shortLink };
    update({
      slots: next.slots,
      ...(cleared ? dayStillsCachePatch(next.stills ?? [], castId) : {}),
      ...(added ? { dayLength: added.dayLength, slotOrder: added.slotOrder } : {}),
      shortLink,
    });
  }, [castId, drawnAt, scenesStamp, script]);

  // Past the board's 40 moments a scene written on Script gets no card (2026-11-10): said, not
  // left silent. Below 40 the pull above gives it one.
  const full = normalizeDaySlots(slots, toolSettings.dayLength).length >= DAY_LENGTH_MAX;
  const cardless = useMemo(() => {
    if (!script || !full || !scenesStamp) return 0;
    const scenes = normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes);
    return shortMomentsOf(script, scenes).filter(moment => !moment.daySlot).length;
  }, [full, scenesStamp, script]);

  // The board in its short's order (Step 5f, 2026-11-09): its cards as the script orders its
  // scenes — moved on Script, moved here. A card with no scene stays after the one it followed.
  const orderKey = slots.map(slot => slot.id).join(',');
  useEffect(() => {
    if (!script) return;
    const scenes = normalizeSavedScenes(loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes);
    const ids = orderKey ? (orderKey.split(',') as DaySlot['id'][]) : [];
    const next = shortSlotOrder(ids, shortMomentsOf(script, scenes));
    if (next.join(',') !== orderKey) latest.current.updateDay({ slotOrder: next });
  }, [orderKey, scenesStamp, script]);

  // Short → short: the board's edits, a moment after the last one.
  const fingerprint = script ? dayShortFingerprint(day) : '';
  const linkedFingerprint = link?.fingerprint ?? '';
  // …and into the short's Scenes at once (Step 5f part 3c, 2026-11-10): Scene, Cut and every
  // reader of the board have a card's edit now; the script's text and shots follow below. Not
  // while the script was changed since (on Script or Scene): the edit waits for what's chosen.
  const editedSince = script ? script.updatedAt > (link?.syncedAt ?? 0) : false;
  // The board as it last matched its short on this page: a Scene still holding that is the
  // board's to write; one that doesn't was changed elsewhere since (shortScenesWithBoard).
  const inStepRef = useRef<{ scriptId: string; day: DayToolCache } | null>(null);
  // Short writes its board into its script itself while open: the app-wide writer waits. A new
  // short that takes the board has what is waiting written first (keepShortInItsScript).
  const save = useCallback((day: DayToolCache, link: DayShortLink) => {
    // The board as it last matched the short: a card's base (a Scene changed since, elsewhere,
    // while the card changed too is two versions to choose from — Scene revision design).
    const inStep = inStepRef.current?.scriptId === link.scriptId ? inStepRef.current.day : null;
    const { leadName } = latest.current;
    return saveDayAsShort({ day, castId: link.castId, leadName, link, inStep });
  }, []);
  // A card's edit still waiting for its Scene, Short left before then (#907): what is back as the
  // short has it goes back in its Shot at once. The rest is the app's to write, as before.
  const putBackRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const left = shortPageSyncing(day =>
      day.shortLink ? save(day, day.shortLink) : { error: 'This Short has no script yet.' }
    );
    return () => {
      try {
        putBackRef.current?.();
      } catch (error) {
        // Still on its card: the app's own write, below, says so when it can't be saved.
        console.error('Short: what was put back could not be saved into its Shot', error);
      }
      left();
      // What still waited for the server here is the app's to write now.
      writeShortsSoon();
    };
  }, [save]);
  useEffect(() => {
    if (script && fingerprint && fingerprint === linkedFingerprint)
      inStepRef.current = { scriptId: script.id, day: latest.current.day };
  });
  useEffect(() => {
    if (!script || !fingerprint || fingerprint === linkedFingerprint || editedSince) return;
    putBackRef.current = () => {
      const { day: now, link: current } = latest.current;
      const inStep = inStepRef.current?.scriptId === script.id ? inStepRef.current.day : null;
      if (!current || !inStep) return;
      const cache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const slots = momentsPutBack(now, inStep, normalizeSavedScenes(cache.scenes), current);
      if (!slots.length) return;
      const link = { castId, scriptId: script.id };
      const patch = shortSceneCachePatch({ cache, day: { ...now, slots }, inStep, link });
      if (patch) saveToolSettings('scene', { ...cache, ...patch });
    };
    const timer = window.setTimeout(() => {
      putBackRef.current = null;
      const { day: now, link: current } = latest.current;
      if (!current) return;
      const sceneCache = loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE);
      const inStep = inStepRef.current?.scriptId === script.id ? inStepRef.current.day : null;
      const patch = shortSceneCachePatch({
        cache: sceneCache,
        day: now,
        inStep,
        link: { castId, scriptId: script.id },
      });
      if (!patch) return;
      saveToolSettings('scene', { ...sceneCache, ...patch });
      // Stored again now its Scenes hold the cards: slim, the edit still waiting (day-board-store).
      saveToolSettings('day', { slots: now.slots });
    }, EDIT_INTO_SCENES_MS);
    return () => {
      putBackRef.current = null;
      window.clearTimeout(timer);
    };
  }, [castId, editedSince, fingerprint, linkedFingerprint, script]);
  useEffect(() => {
    if (!script || !fingerprint || fingerprint === linkedFingerprint) return;
    let over = false;
    let asking = false;
    let waits = false;
    let timer = 0;
    // The server's copy of the script is asked for first (#729): without an answer the edit stays
    // on its card, and it is asked again.
    const write = async () => {
      if (asking) return;
      asking = true;
      window.clearTimeout(timer);
      try {
        const [{ askThenWrite }, { forgetShort, shortTryFailed }] = await Promise.all([
          import('@/lib/day/short-asks-server'),
          import('@/lib/day/short-write-through'),
        ]);
        const asked = await askThenWrite({ castId, scriptId: script.id }, () => {
          const { day: now, link: current, updateDay: update } = latest.current;
          // Changed again meanwhile: that has its own turn.
          if (over || !current) return false;
          // It couldn't be saved: said here, as the app's own write leaves an open Short alone.
          try {
            const result = save(now, current);
            if ('error' in result) {
              shortTryFailed(castId, result.error, true);
              return false;
            }
            // Changed on Script too: the card's own fields go in, the script's other edits stay.
            update({ ...result.stills, shortLink: result.link });
            forgetShort(castId);
            return true;
          } catch (error) {
            console.error('Short: could not be saved into its script', error);
            shortTryFailed(castId, error, true);
            return false;
          }
        });
        waits = !asked;
      } catch (error) {
        console.error('Short: could not be written into its script', error);
        waits = true;
      }
      asking = false;
      if (waits && !over) timer = window.setTimeout(write, ASK_AGAIN_MS);
    };
    const back = () => {
      if (waits) void write();
    };
    timer = window.setTimeout(write, SYNC_AFTER_MS);
    window.addEventListener('focus', back);
    window.addEventListener('online', back);
    return () => {
      over = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', back);
      window.removeEventListener('online', back);
    };
  }, [castId, fingerprint, linkedFingerprint, save, script]);

  // No short for this Cast yet: the board's first edit makes it (the Day as it was when the page
  // opened, or the Cast was picked, is the baseline — not an edit).
  const dayPrint = castId ? dayShortFingerprint(day) : '';
  // print null: this Cast had a short on this page that is gone now (Next short drops it as it
  // writes the next day) — whatever the board holds is new, and gets a short of its own.
  // What a start brings isn't an edit either: then the day as stored counts (the page may draw it
  // a moment later). What was typed here before that stays one.
  const start = useSyncExternalStore(subscribeSyncStatus, startPhase, () => 'waiting' as const);
  const [baseline, setBaseline] = useState<{
    castId: string;
    start: typeof start;
    print: string | null;
  } | null>(null);
  const known = baseline?.castId === castId ? baseline : null;
  if (script && castId && (known?.start !== start || known.print !== null)) {
    setBaseline({ castId, start, print: null });
  } else if (!script && castId && known?.start !== start) {
    const stored = () =>
      dayShortFingerprint(withMoodFlavor(loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE)));
    const print = !known ? dayPrint : boardArrived() ? stored() : known.print;
    setBaseline({ castId, start, print });
  }
  // A request that never answers, or a start that never came: not waited for longer than this.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setWaited(true), START_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  // Step 4c (2026-11-08): every Short with moments has its short — one opened without one gets
  // it once (its Cast noted, so a short deleted on Script isn't made back by opening Short).
  // Only a Short that never had a short for this Cast: one linked to a short since deleted (or
  // whose script isn't here) is left as it is — an edit makes a new one.
  const linkedBefore =
    (toolSettings.shortLinkedFor ?? []).includes(castId) || link?.castId === castId;
  const firstOpen = !script && Boolean(castId && dayPrint) && !linkedBefore;
  const edited =
    firstOpen ||
    (!script &&
      Boolean(castId && dayPrint) &&
      baseline?.castId === castId &&
      baseline.print !== dayPrint);
  // Not before the start is over: the server may have this Cast's Short, and its script.
  const started = start !== 'waiting' || waited;
  // Linked to a script that isn't in this browser: a new one only once the server says it is gone.
  // Otherwise it is brought here, and takes the edit (one made on an earlier visit too).
  const [answer, setAnswer] = useState<{ id: string; found: boolean | null } | null>(null);
  const answered = answer?.id === scriptId ? answer.found : undefined;
  const waits = edited || Boolean(dayPrint && link?.fingerprint !== dayPrint);
  const ask = started && !script && waits && answered !== false ? scriptId : '';
  useEffect(() => {
    if (!ask) return;
    let asking = false;
    const run = async () => {
      if (asking) return;
      asking = true;
      setAnswer({ id: ask, found: await bringSceneScript(ask) });
      asking = false;
    };
    const first = window.setTimeout(run, SYNC_AFTER_MS);
    const again = window.setInterval(run, ASK_AGAIN_MS);
    window.addEventListener('online', run);
    window.addEventListener('focus', run);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(again);
      window.removeEventListener('online', run);
      window.removeEventListener('focus', run);
    };
  }, [ask]);
  const make = started && edited && !ask;
  useEffect(() => {
    if (!make) return;
    const timer = window.setTimeout(() => {
      // Its script was made a moment ago (Write it's dialogue) and isn't drawn here yet: a second
      // one, from the cards as they were, would take its place.
      const stored = loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE).shortLink;
      const made = stored?.castId === castId ? stored.scriptId : '';
      if (made && loadSceneScriptStore().scripts.some(entry => entry.id === made)) return;
      const { day: now, updateDay: update, leadName } = latest.current;
      const result = saveDayAsShort({ day: now, castId, leadName });
      const noted = [...new Set([...(now.shortLinkedFor ?? []), castId])];
      if ('link' in result) {
        setAutoError(null);
        update({ shortLink: result.link, shortLinkedFor: noted });
      } else if ('error' in result && !/^Nothing to make/.test(result.error)) {
        setAutoError(result.error);
      } else {
        update({ shortLinkedFor: noted });
      }
    }, SYNC_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [castId, dayPrint, make]);

  return {
    scriptName: script?.name ?? null,
    autoError: script ? null : ask && answered === null ? NOT_LOADED : autoError,
    cardless,
  };
}
