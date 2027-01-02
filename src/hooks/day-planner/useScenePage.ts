'use client';

import { normalizeJoinFrame } from '@/lib/film/join-frame';
import { sceneScriptSides } from '@/lib/day/screen-sides';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { keepShortCardOf } from '@/lib/day/day-board-client';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import type { DayToolCache } from '@/lib/play/settings';
import { pushAppToast } from '@/lib/app/toast';
import { dayPartOf, type DayPart } from '@/lib/day/parts';
import { daySlotDefaultLabel, type DaySlotId } from '@/lib/day/planner';
import {
  addScenePatch,
  continuedSceneName,
  createScene,
  deleteScenePatch,
  keepSceneTake,
  type SceneKeeper,
  withKeptNewTake,
  keptTakeOf,
  nextSceneName,
  normalizeSavedScenes,
  openScenePatch,
  chooseSceneVersion,
  hasWorkingSlot,
  recordSceneJobs,
  removeSceneTake,
  resolveSceneChecks,
  sceneCheckGallery,
  sceneContinuing,
  restoreSceneTake,
  checkingTakeIdsOf,
  sceneCardBusy,
  withWaitingTakes,
  sceneCutNote,
  sceneCutUse,
  sceneKeptBy,
  sceneSlotAt,
  SAVED_SHOTS_UNREADABLE,
  savedShotsOf,
  scenesForCast,
  setSceneTakeReview,
  setSceneTakeNotes,
  withRejectedClipDropped,
  withRejectedClipUsed,
  withTakeClipFailed,
  withTakeClipRejected,
  serverScenePatch,
  settleWorking,
  workingWriteBack,
  sceneWorkingBaseOf,
  swapSceneForCast,
  takeAsStill,
  upsertScene,
  type SavedScene,
  type ScenePendingFrom,
  type SceneVersionChoice,
  type SceneTake,
  type SceneTakeReview,
  type SceneToolCache,
} from '@/lib/day/scenes';
import {
  dayPagePath,
  loadDayForScenes,
  sendSceneToDaySlot,
  writeCardEditIntoShort,
} from '@/lib/day/scene-links';
import {
  normalizeSceneRun,
  runFromScript,
  withRunKeptByHand,
  type SceneRun,
} from '@/lib/day/scene-run';
import { scriptChangedAt, type SavedScript } from '@/lib/day/scene-scripts';
import { applySceneScriptsPatch, loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { newShotMood, shortMoodOfScript } from '@/lib/day/new-shot-mood';
import { type PlannedShot, type ShotSceneDraft } from '@/lib/day/script-shots';
import { keptCopyRenderJob } from '@/lib/clip/render-job';
import { adultWaitingIds } from '@/lib/adult/adult-appearance-gate';
import { galleryEntryPrimaryViewUrl, loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { galleryReadState } from '@/lib/gallery/db-store';
import { COMFYUI_GALLERY_UPDATED_EVENT } from '@/lib/gallery/comfyui-gallery-storage-meta';
import { daySlotsForScene } from '@/lib/day/scenes';
import { confirmAction } from '@/components/ui/ConfirmDialog';
import { loseWithUndo } from '@/components/ui/confirm-loss';
import { unkeptTakeRemoveLoss } from '@/lib/day/shot-loss';
import { withGalleryTrashCapNote } from '@/lib/gallery/gallery-loss';
import { addToTrash, loadTrash, sceneTakeTrashItem, takeFromTrash } from '@/lib/gallery/trash';
import { loadSettingsCache } from '@/lib/settings/cache';

type DayEngineView = ReturnType<typeof useDayPlannerToolOrchestration>;

/**
 * The Scene page's own state on top of Day's engine (run with the `scene` settings): the Cast's
 * saved scenes, the open one kept in step with what the engine holds (its shot as edited, the
 * takes that land), and the page's actions — new / open / rename / delete a scene, keep a take,
 * put the kept take on the card for Make it move, send the scene to a Day slot.
 */
export function useScenePage(
  vm: DayEngineView,
  /** Which page this is: a shot edit that clashes is kept as made here (Scene revisions). */
  options: { from?: Exclude<ScenePendingFrom, 'short'> } = {}
) {
  const pageFrom: ScenePendingFrom = options.from ?? 'shot';
  const { mounted, toolSettings, updateToolSettings, stillsRef, character, stills, slots } = vm;
  const cache = toolSettings as SceneToolCache;
  const castId = character?.id ?? '';
  const scenes = useMemo(() => normalizeSavedScenes(cache.scenes), [cache.scenes]);
  const castScenes = useMemo(() => scenesForCast(scenes, castId), [castId, scenes]);
  const active =
    scenes.find(scene => scene.id === cache.activeSceneId && scene.castId === castId) ?? null;
  const slot = slots[0]!;
  const still = stills.find(entry => entry.slotId === slot.id);
  // A take rendering keeps this scene open (its job lands on the card); one only at the adult
  // check does not — it goes with its scene and its verdict follows it (resolveSceneChecks).
  const { rendering, checking } = sceneCardBusy(still);
  const inFlight = rendering || checking;
  const stillPromptId = still?.promptId;
  const [note, setNote] = useState<string | null>(null);
  /**
   * Whether Shots can be saved: both this page's copy and the stored one are lists (#782). A
   * damaged one of the page's reads as no Shots, and would be saved over a good store.
   */
  const canWriteSavedShots = useCallback((pageShots: unknown): boolean => {
    try {
      savedShotsOf(pageShots);
      savedShotsOf(loadSettingsCache().tools.scene?.scenes);
      return true;
    } catch {
      scheduleAfterCommit(() => setNote(SAVED_SHOTS_UNREADABLE));
      return false;
    }
  }, []);

  // Saves on the stored Scenes (writeStored), counted, so an effect left over from a render before
  // one doesn't put its older list back: it runs again with the render that has the save.
  const [storedWrites, setStoredWrites] = useState(0);
  const storedWritesRef = useRef(0);

  // The Scenes as last written, for server patches applied one after another (applyServerPatch).
  const serverScenesRef = useRef(scenes);
  useEffect(() => {
    if (storedWrites === storedWritesRef.current) serverScenesRef.current = scenes;
  }, [scenes, storedWrites]);
  // The run's record as last written, the same way (its keptByHand carried patch to patch).
  const serverRunRef = useRef(cache.run);
  useEffect(() => {
    serverRunRef.current = cache.run;
  }, [cache.run]);

  const unsavedScenesRef = useRef<SavedScene[] | null>(null);
  /** Saves `patch`; false (and the page says why) when its Shots can't be saved: none of it is. */
  const write = useCallback(
    (patch: Partial<SceneToolCache>): boolean => {
      if (patch.scenes !== undefined && !canWriteSavedShots(cache.scenes)) return false;
      if (patch.stills) stillsRef.current = patch.stills;
      updateToolSettings(patch as Partial<DayToolCache>);
      const { scenes: unsaved } = patch;
      if (!unsaved) return true;
      // Stored a microtask from now (useCachedSettings, queued just before this one).
      unsavedScenesRef.current = unsaved;
      scheduleAfterCommit(() => {
        if (unsavedScenesRef.current === unsaved) unsavedScenesRef.current = null;
      });
      return true;
    },
    [cache.scenes, canWriteSavedShots, stillsRef, updateToolSettings]
  );

  /**
   * The Scenes as they are now, for work that waited (a cut, a question): this page's last save
   * when it isn't stored yet, else the store. Change them by id, and save with writeStored. Null
   * when the store has no list to read (settings not loaded): that says nothing of any Shot.
   */
  const storedScenes = useCallback((): SavedScene[] | null => {
    if (unsavedScenesRef.current) return unsavedScenesRef.current;
    const list = loadSettingsCache().tools.scene?.scenes;
    return Array.isArray(list) ? normalizeSavedScenes(list) : null;
  }, []);
  const writeStored = useCallback(
    (next: SavedScene[], also?: Partial<SceneToolCache>): boolean => {
      if (!write({ ...also, scenes: next })) return false;
      storedWritesRef.current += 1;
      setStoredWrites(storedWritesRef.current);
      serverScenesRef.current = next;
      return true;
    },
    [write]
  );

  // The open scene belongs to the active Cast: another Cast's scene (the Cast changed on another
  // page) is saved and this Cast's newest opens; none → the page offers New scene.
  useEffect(() => {
    if (!mounted || !castId || storedWrites !== storedWritesRef.current) return;
    const open = scenes.find(scene => scene.id === cache.activeSceneId);
    const mismatch = cache.activeSceneId ? !open || open.castId !== castId : castScenes.length > 0;
    // Shots that can't be read: the open card stays (this patch may hold no Shots to stop it).
    if (mismatch && canWriteSavedShots(cache.scenes))
      write(
        swapSceneForCast(
          { ...cache, scenes },
          castId,
          Date.now(),
          adultWaitingIds(loadComfyGallery())
        )
      );
  }, [cache, canWriteSavedShots, castId, castScenes.length, mounted, scenes, storedWrites, write]);

  // Keep the open scene in step with the engine: the shot as edited, the mood, takes that land —
  // by the revision rule (Scene revision design, step 2; scenes.ts reconcileWorking): a copy
  // ahead of the saved shot is recorded; one behind it (the scene was changed elsewhere since —
  // a line written on Short) takes the scene's shot back; when both changed, nothing is written
  // over the scene — the copy waits on it as its pending edit, for the chooser. With no base
  // record (settings saved before it was kept) it goes as PR #107 did: the first time a scene is
  // seen open, a copy that differs is stale (recorded from it, loading the page took the line
  // away, 2026-12-07), and with no working copy at all the scene's shot goes on the card.
  const checkedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!mounted || !active || storedWrites !== storedWritesRef.current) return;
    const firstSeen = checkedRef.current !== active.id;
    checkedRef.current = active.id;
    if (firstSeen && !hasWorkingSlot(cache.slots)) {
      write({ slots: [active.slot], workingBase: sceneWorkingBaseOf(active) });
      return;
    }
    const back = workingWriteBack(active, cache, Date.now(), { firstSeen, from: pageFrom });
    // The jobs it queues, by id: the Queue page labels them "Scene" (their prompt says Day).
    const jobLog = recordSceneJobs(cache.jobLog, still, active.name, active.id);
    const patch: Partial<SceneToolCache> = { ...(back.working ?? {}) };
    if (back.scene !== active || back.extra) {
      const saved = upsertScene(scenes, back.scene);
      if (back.extra) saved.push(back.extra);
      patch.scenes = saved;
    }
    if (jobLog !== cache.jobLog) patch.jobLog = jobLog;
    if (Object.keys(patch).length) write(patch);
  }, [active, cache, mounted, pageFrom, scenes, still, storedWrites, write]);

  // Shots with two versions waiting (a clashing edit, SavedScene.pendingEdit): this Cast's.
  const twoVersions = useMemo(() => castScenes.filter(scene => scene.pendingEdit), [castScenes]);
  /**
   * The chooser (Scene revision design, step 3): keep this page's version, the saved one, or both
   * (the page's as a new shot beside it). A Short card's version kept goes into its script too.
   */
  const chooseVersion = useCallback(
    (sceneId: string, choice: SceneVersionChoice) => {
      const result = chooseSceneVersion({ ...cache, scenes }, sceneId, choice);
      if (!result) return;
      const fromShort = scenes.find(scene => scene.id === sceneId)?.pendingEdit?.from === 'short';
      if (!write(result.patch)) return;
      if (choice === 'page' && fromShort) writeCardEditIntoShort(result.chosen);
    },
    [cache, scenes, write]
  );

  // Takes left at the adult check, or still rendering (Queue all), on other scenes — and, on the
  // open one, those whose check gave no answer: settled from
  // the gallery as they land.
  const settleChecks = useCallback(
    (list: SavedScene[]): SavedScene[] => {
      const entries = loadComfyGallery();
      const waiting = adultWaitingIds(entries);
      if (
        !waiting.size &&
        !list.some(scene => scene.checkingTakeIds?.length || scene.renderingTakeIds?.length)
      )
        return list;
      const gallery = sceneCheckGallery(entries, galleryEntryPrimaryViewUrl);
      const openIds = [
        ...checkingTakeIdsOf(still),
        ...(cache.jobLog ?? []).flatMap(job =>
          job.kind === 'still' && job.sceneId === cache.activeSceneId ? [job.promptId] : []
        ),
      ].filter(id => waiting.has(id));
      let changed = false;
      const inGallery = new Set(entries.map(entry => entry.promptId));
      const allRead = galleryReadState() === 'all';
      const next = list.map(scene => {
        // Its row may be in the part of the Gallery not read yet: not gone.
        if (!allRead && scene.checkingTakeIds?.some(id => !inGallery.has(id))) return scene;
        const settled =
          scene.id === cache.activeSceneId
            ? withWaitingTakes(scene, openIds, gallery)
            : resolveSceneChecks(scene, gallery);
        if (settled !== scene) changed = true;
        return settled;
      });
      return changed ? next : list;
    },
    [cache.activeSceneId, cache.jobLog, still]
  );
  useEffect(() => {
    if (!mounted) return;
    const settle = () => {
      if (storedWrites !== storedWritesRef.current) return;
      if (!canWriteSavedShots(cache.scenes)) return;
      const next = settleChecks(scenes);
      if (next !== scenes) write({ scenes: next });
    };
    settle();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, settle);
    return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, settle);
  }, [cache.scenes, canWriteSavedShots, mounted, scenes, settleChecks, storedWrites, write]);

  const newScene = useCallback(() => {
    if (!castId) return;
    if (rendering) {
      setNote('A take is rendering — start a new shot when it lands.');
      return;
    }
    // A new shot starts at the default mood (audit A5: never the open Shot's — its Mix, Playful,
    // Weather and Companions went into unrelated Shots), dressed as the page is (the shot empty).
    const scene = createScene({
      castId,
      name: nextSceneName(scenes, castId),
      mood: newShotMood(),
      // Dressed as the page is now, on the same plate.
      outfit: cache as Record<string, unknown>,
    });
    if (!canWriteSavedShots(cache.scenes)) return;
    write(addScenePatch({ ...cache, scenes }, scene));
    setNote(checking ? 'The last take is still being checked — it lands in its own shot.' : null);
  }, [cache, canWriteSavedShots, castId, checking, rendering, scenes, write]);

  // The page as it is now, for work that finishes after an await (Continue scene's frame grab).
  const latest = useRef({ cache, scenes });
  useEffect(() => {
    latest.current = { cache, scenes };
  }, [cache, scenes]);
  const [continuing, setContinuing] = useState(false);

  /**
   * "Continue scene": a new scene from where the kept take's clip ends — its last frame (read on
   * the server, /api/clip/frame) as the new scene's kept take, opened, so Animate carries on from
   * that pose. Null when it started; else what to say.
   */
  const continueScene = useCallback(async (): Promise<string | null> => {
    const from = active;
    const take = keptTakeOf(from);
    if (!castId || !from || !take?.clipUrl) return 'Keep a take with a clip first.';
    if (rendering) return 'A take is rendering — continue when it lands.';
    setContinuing(true);
    try {
      const response = await fetch('/api/clip/frame', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        // The sharpest of its last frames, with its index: the film ends the clip on it.
        body: JSON.stringify({ clipUrl: take.clipUrl, sharpest: true }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        url?: string;
        frame?: number;
        fps?: number;
        error?: string;
      };
      if (!response.ok || !data.url) return data.error || 'Could not read the clip’s last frame.';
      const now = latest.current;
      const scene = sceneContinuing({
        scene: now.scenes.find(entry => entry.id === from.id) ?? from,
        take,
        frameUrl: data.url,
        join: normalizeJoinFrame(data.frame, data.fps),
        name: continuedSceneName(now.scenes, castId, from.name),
      });
      if (!canWriteSavedShots(now.cache.scenes)) return null;
      write(addScenePatch({ ...now.cache, scenes: now.scenes }, scene));
      setNote(`${scene.name}: starts where ${from.name}’s clip ends — write what happens next.`);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Could not read the clip’s last frame.';
    } finally {
      setContinuing(false);
    }
  }, [active, canWriteSavedShots, castId, rendering, write]);

  /**
   * A new scene from a planned script shot (M3 S4 "Make it a Scene"): the shot filled in from the
   * script, its script's mood (newShotMood) and the page's outfit, opened. `also` adds to the same
   * write (the script's shot linked to the scene). Null when a take is rendering.
   */
  const makeSceneFrom = useCallback(
    (
      input: Pick<Parameters<typeof createScene>[0], 'name' | 'slot' | 'fromScript'> & {
        partnerCharacterId?: string;
        partnerInFrame?: boolean;
        othersInFrame?: boolean;
        /** The script's mood (a short's), over the page's. */
        mood?: string;
      },
      also?: (sceneId: string) => Partial<SceneToolCache> | null
    ): string | null => {
      if (!castId) return null;
      if (rendering) {
        setNote('A take is rendering — make the shot when it lands.');
        return null;
      }
      const { partnerCharacterId, partnerInFrame, othersInFrame, mood, ...shot } = input;
      // Its script's mood (its Short's, when it is one), never the open Shot's (audit A5).
      const scene = createScene({
        castId,
        ...shot,
        mood: newShotMood({
          scriptMood: mood,
          short: shortMoodOfScript(loadDayForScenes(), castId, shot.fromScript?.scriptId),
          people: { partnerCharacterId, partnerInFrame, othersInFrame },
        }),
        outfit: cache as Record<string, unknown>,
      });
      // The script's part (its shot made) goes to the script store; the rest with the scene.
      const { scripts: madeScripts, removedScriptAt, ...rest } = also?.(scene.id) ?? {};
      if (!canWriteSavedShots(cache.scenes)) return null;
      write({ ...addScenePatch({ ...cache, scenes }, scene), ...rest });
      if (madeScripts || removedScriptAt) {
        applySceneScriptsPatch({ scripts: madeScripts, removedScriptAt });
      }
      setNote(null);
      return scene.id;
    },
    [cache, canWriteSavedShots, castId, rendering, scenes, write]
  );

  /**
   * Prepare a run (M5 W3): a script's planned shots made into Scenes — not opened, nothing
   * rendered — linked both ways, and the run over the script's Scenes saved, in one write. Null
   * when the saved Shots can't be read: nothing is saved, the script's shots stay as they were.
   */
  const prepareRun = useCallback(
    (
      script: SavedScript,
      made: ReadonlyArray<{ shot: PlannedShot; draft: ShotSceneDraft }>,
      /** A run over one script scene only. */
      onlySceneId?: string
    ): { created: number; run: SceneRun } | null => {
      if (!castId || script.castId !== castId) return null;
      if (!canWriteSavedShots(cache.scenes)) return null;
      const now = Date.now();
      const settled = settleWorking(cache, now, { from: pageFrom });
      const saved = settled.scenes ?? cache.scenes ?? [];
      // The script's mood (its Short's, when it is one), never the open Shot's (audit A5).
      const short = shortMoodOfScript(loadDayForScenes(), castId, script.id);
      const created = made.map(({ shot, draft }, index) =>
        createScene({
          castId,
          name: draft.name,
          slot: draft.slot,
          fromScript: { scriptId: script.id, sceneId: shot.sceneId, shotId: shot.id },
          mood: newShotMood({
            scriptMood: script.mood,
            short,
            people: {
              partnerCharacterId: draft.partnerCharacterId,
              partnerInFrame: draft.partnerInFrame,
              othersInFrame: draft.othersInFrame,
            },
          }),
          outfit: cache as Record<string, unknown>,
          // Distinct times keep their order (and ids) apart.
          now: now + index,
        })
      );
      const allScenes = normalizeSavedScenes([...saved, ...created], now);
      const madeBy = new Map(created.map((scene, index) => [made[index]!.shot.id, scene.id]));
      const nextScript: SavedScript = {
        ...script,
        ...(script.shots
          ? {
              shots: script.shots.map(shot =>
                madeBy.has(shot.id) ? { ...shot, madeSceneId: madeBy.get(shot.id)! } : shot
              ),
            }
          : {}),
        updatedAt: scriptChangedAt(script, now),
      };
      const run = runFromScript({
        script: nextScript,
        scenes: allScenes,
        now,
        ...(onlySceneId ? { onlySceneId } : {}),
      });
      if (!write({ ...(settled.working ?? {}), scenes: allScenes, run })) return null;
      // Its shots now name their Scenes (scripts keep their own store: scene-script-store.ts).
      applySceneScriptsPatch({
        scripts: loadSceneScriptStore().scripts.map(entry =>
          entry.id === script.id ? nextScript : entry
        ),
      });
      setNote(null);
      return { created: created.length, run };
    },
    [cache, canWriteSavedShots, castId, pageFrom, write]
  );
  /**
   * What the server did on a run it renders (FINISHING_PLAN Phase 3; day/run-loop-server.ts): its
   * Scene as the server has it (on the card too when it is the open one), the run's record, the
   * stand-ins and rooms a take made. Applied in order, each once. The Scene by the revision rule
   * (Scene revision design, step 4; scenes.ts serverScenePatch): its takes, jobs and checks always
   * land; a shot you changed since the run last sent it stays yours — when the run changed it
   * too, both are kept for the chooser — and a card being edited keeps its shot. Your name, kept
   * take and take notes since then stay yours too; a take the run kept over yours is recorded on
   * the run (keptByHand) for its What it did. Throws when its Shot can't be saved, before any of
   * it is: the step stays unapplied and the run's controls say so (pullServerRunPatches).
   */
  const applyServerPatch = useCallback(
    (patch: {
      run?: SceneRun;
      scene?: SavedScene;
      sceneBase?: unknown;
      scriptPartners?: unknown;
      scriptRooms?: unknown;
      scriptSides?: unknown;
    }) => {
      const next: Partial<SceneToolCache> = {};
      let kept: Parameters<typeof withRunKeptByHand>[2];
      if (patch.scene && patch.scene.castId === castId) {
        if (!canWriteSavedShots(cache.scenes)) throw new Error(SAVED_SHOTS_UNREADABLE);
        // On the Scenes as the patch before left them: several applied in one go (the page
        // catching up on a run it was closed for) each started from the render's copy, and the
        // last one wrote over the others' — a clip filed on a kept take was lost (live, 2026-12-03).
        const applied = serverScenePatch(
          cache,
          serverScenesRef.current,
          patch.scene,
          patch.sceneBase,
          { from: pageFrom }
        );
        next.scenes = applied.scenes;
        serverScenesRef.current = next.scenes;
        if (applied.working) Object.assign(next, applied.working);
        kept = {
          sceneId: patch.scene.id,
          ...(applied.runKept ? { runKept: applied.runKept } : {}),
          kept: applied.scenes.find(scene => scene.id === patch.scene!.id)?.keptTakeId,
          sent: patch.scene.keptTakeId,
        };
      }
      const before = serverRunRef.current;
      const run = withRunKeptByHand(patch.run, before, kept);
      if (run && (patch.run || run !== before)) {
        next.run = run;
        serverRunRef.current = run;
      }
      if (patch.scriptPartners && typeof patch.scriptPartners === 'object') {
        next.scriptPartners = patch.scriptPartners as SceneToolCache['scriptPartners'];
      }
      if (patch.scriptRooms && typeof patch.scriptRooms === 'object') {
        next.scriptRooms = patch.scriptRooms as SceneToolCache['scriptRooms'];
      }
      if (patch.scriptSides && typeof patch.scriptSides === 'object') {
        // A side you swapped here while the run went on stays yours (its copy didn't have it).
        const mine = Object.fromEntries(
          Object.entries(sceneScriptSides(cache.scriptSides)).filter(([, side]) => side.set)
        );
        next.scriptSides = { ...sceneScriptSides(patch.scriptSides), ...mine };
      }
      if (Object.keys(next).length) write(next);
    },
    [cache, canWriteSavedShots, castId, pageFrom, write]
  );
  /** Change the prepared run (its list, limits), or drop it (null). */
  const updateRun = useCallback(
    (next: SceneRun | null) => {
      write({ run: next ?? undefined });
    },
    [write]
  );

  const openScene = useCallback(
    /**
     * `carryOn` (a Queue all run): a take still rendering goes with its scene and lands there
     * (SavedScene.renderingTakeIds) instead of keeping this one open.
     */
    (sceneId: string, options?: { carryOn?: boolean }) => {
      if (rendering && !options?.carryOn) {
        setNote('A take is rendering — open another shot when it lands.');
        return;
      }
      // Verdicts that landed are settled first: a take still waiting goes back on the card.
      const patch = openScenePatch(
        { ...cache, scenes: settleChecks(scenes) },
        sceneId,
        Date.now(),
        adultWaitingIds(loadComfyGallery())
      );
      if (patch) write(patch);
      setNote(checking ? 'The last take is still being checked — it lands in its own shot.' : null);
    },
    [cache, checking, rendering, scenes, settleChecks, write]
  );

  // A link straight to one Scene (Film Director's next actions, M5 W2): /scene?scene=<id> opens
  // it once the page is ready — if it is this Cast's and nothing is rendering on the card.
  const linkedSceneRef = useRef(false);
  useEffect(() => {
    if (!mounted || !castId || linkedSceneRef.current) return;
    const id = new URLSearchParams(window.location.search).get('scene')?.trim();
    if (!id) {
      linkedSceneRef.current = true;
      return;
    }
    // The stored Scenes may still be loading: wait until it is there.
    if (!castScenes.some(scene => scene.id === id)) return;
    linkedSceneRef.current = true;
    if (id !== active?.id) scheduleAfterCommit(() => openScene(id));
  }, [active?.id, castId, castScenes, mounted, openScene]);

  const renameScene = useCallback(
    (sceneId: string, name: string) => {
      const scene = scenes.find(entry => entry.id === sceneId);
      const clean = name.trim().slice(0, 60);
      if (!scene || !clean || clean === scene.name) return;
      write({ scenes: upsertScene(scenes, { ...scene, name: clean, updatedAt: Date.now() }) });
    },
    [scenes, write]
  );

  /** A continuous take or not (continuous-take.ts): its clip starts on the shot before's. */
  const setContinuousTake = useCallback(
    (sceneId: string, on: boolean) => {
      const scene = scenes.find(entry => entry.id === sceneId);
      if (!scene || (scene.continuousTake === true) === on) return;
      const { continuousTake: _was, ...rest } = scene;
      write({
        scenes: upsertScene(scenes, {
          ...rest,
          ...(on ? { continuousTake: true } : {}),
          updatedAt: Date.now(),
        }),
      });
    },
    [scenes, write]
  );

  const deleteScene = useCallback(
    (sceneId: string) => {
      // A moment of the open Short it holds stays on the board (stored slim, it is this Scene's).
      const target = scenes.find(entry => entry.id === sceneId);
      const keepCard = target ? keepShortCardOf(target) : null;
      if (!write(deleteScenePatch({ ...cache, scenes }, sceneId))) return;
      // After the Scene's own save (queued first, after this commit).
      if (keepCard) scheduleAfterCommit(keepCard);
      setNote(null);
    },
    [cache, scenes, write]
  );

  /** Its time of day (the slot id): the still goes with the slot. */
  const setTimeOfDay = useCallback(
    (part: DayPart) => {
      if (dayPartOf(slot.id) === part && !slot.id.includes('-') && !slot.timeOfDay) return;
      // Scene keeps a shot's time in its slot id; a time chosen on Short goes with the change.
      const { timeOfDay: chosen, ...rest } = sceneSlotAt(slot, part as DaySlotId);
      // Its label said the chosen time: it says the new one (a label of its own stays).
      const nextSlot = chosen ? { ...rest, label: daySlotDefaultLabel(part) } : rest;
      const moved = still ? [{ ...still, slotId: nextSlot.id }] : [];
      write({ slots: [nextSlot], stills: moved });
    },
    [slot, still, write]
  );

  /** A take on the card (what Make it move and the ⋯ tools work on). */
  const showTake = useCallback(
    (take: SceneTake): boolean => {
      if (stillPromptId && stillPromptId === take.promptId) return true;
      if (inFlight) {
        setNote(
          rendering
            ? 'A take is rendering — wait for it to land first.'
            : 'Checking the take — wait for its check to finish first.'
        );
        return false;
      }
      write({ stills: [takeAsStill(slot.id, take)] });
      return true;
    },
    [inFlight, rendering, slot.id, stillPromptId, write]
  );

  /**
   * Keep a take: by your hand unless a run on the page keeps it (`run`, useSceneRun). Whether it
   * was saved.
   */
  const keepTake = useCallback(
    (takeId: string, by: SceneKeeper = 'hand'): boolean => {
      if (!active) return false;
      const next = keepSceneTake(active, takeId, Date.now(), by);
      const kept = keptTakeOf(next);
      // The kept take goes on the card (unless one is rendering: then it waits).
      const onCard = kept && !inFlight && stillPromptId !== kept.promptId;
      return write({
        scenes: upsertScene(scenes, next),
        ...(onCard ? { stills: [takeAsStill(slot.id, kept)] } : {}),
      });
    },
    [active, inFlight, scenes, slot.id, stillPromptId, write]
  );

  /**
   * Takes made outside a render (cut from their scene's master), each added and kept — by `by`:
   * Shoot from the masters keeps its cuts as the run's (`run`, the user's answer 2026-12-08), so a
   * run may cut them again when the master changes; you keep by hand. Added to the Shots as they
   * are now: a Shot deleted meanwhile stays deleted (`gone`), and a take you kept by hand since
   * `from` stays kept, the new one beside it (`beside`). `unread`: the Shots couldn't be read, and
   * nothing was added.
   */
  const keepNewTakes = useCallback(
    (
      made: ReadonlyArray<{
        sceneId: string;
        /** With what a cut was made from (take-made-from.ts masterCutMadeFrom), when known. */
        take: Parameters<typeof withKeptNewTake>[1];
        /** The Shot as it was when the work started. */
        from: Pick<SavedScene, 'keptTakeId' | 'keptBy'>;
      }>,
      by: SceneKeeper = 'hand'
    ): { gone: string[]; beside: string[]; unread?: true } => {
      const stored = storedScenes();
      if (!stored) return { gone: [], beside: [], unread: true };
      let next = stored;
      const gone: string[] = [];
      const beside: string[] = [];
      for (const { sceneId, take, from } of made) {
        const scene = next.find(entry => entry.id === sceneId);
        if (!scene) {
          gone.push(sceneId);
          continue;
        }
        const { keptTakeId, keptBy } = scene;
        const chosenSince =
          by === 'run' &&
          sceneKeptBy(scene) === 'hand' &&
          (keptTakeId !== from.keptTakeId || sceneKeptBy(from) !== 'hand');
        if (chosenSince) beside.push(sceneId);
        const added = withKeptNewTake(scene, take, Date.now(), by);
        next = upsertScene(next, chosenSince ? { ...added, keptTakeId, keptBy } : added);
      }
      if (next !== stored && !writeStored(next)) return { gone: [], beside: [], unread: true };
      return { gone, beside };
    },
    [storedScenes, writeStored]
  );

  /** Approve or reject a take, or make it a candidate again (M7 T3). Cut is untouched. */
  const reviewTake = useCallback(
    (takeId: string, review: SceneTakeReview | null) => {
      if (!active) return;
      const next = setSceneTakeReview(active, takeId, review);
      if (next !== active) write({ scenes: upsertScene(scenes, next) });
    },
    [active, scenes, write]
  );

  /** Rate a take or note it ("hands wrong", "best face"). */
  const noteTake = useCallback(
    (takeId: string, patch: { stars?: number | null; note?: string }) => {
      if (!active) return;
      const next = setSceneTakeNotes(active, takeId, patch);
      if (next !== active) write({ scenes: upsertScene(scenes, next) });
    },
    [active, scenes, write]
  );

  /**
   * A page run's clip that failed (useSceneRun): its take marked "Clip failed, showing the still"
   * with why, or the mark cleared (`reason` undefined). Any Scene of the Cast, not only the open one.
   */
  const markTakeClipFailed = useCallback(
    (
      sceneId: string,
      takeId: string | undefined,
      reason?: string,
      /** Its clip set aside (talked on every try, animate-kept.ts): off the take, the still shown. */
      rejected?: Parameters<typeof withTakeClipRejected>[2]
    ) => {
      const scene = scenes.find(entry => entry.id === sceneId);
      if (!scene) return;
      const marked = withTakeClipFailed(scene, takeId, reason);
      const next = rejected ? withTakeClipRejected(marked, takeId, rejected) : marked;
      if (next !== scene) write({ scenes: upsertScene(scenes, next) });
    },
    [scenes, write]
  );

  /**
   * To check's "Use the clip anyway": the kept take's clip that talked on every try put back as
   * its clip, marked as talking (Cut ends it before it talks, or plays it quiet). False when the
   * Scene's kept take has no clip set aside.
   */
  const keepClipAnyway = useCallback(
    (sceneId: string): boolean => {
      const scene = scenes.find(entry => entry.id === sceneId);
      if (!scene) return false;
      const next = withRejectedClipUsed(scene, scene.keptTakeId, id =>
        keptCopyRenderJob(id, loadComfyGallery())
      );
      if (next === scene) return false;
      return write({ scenes: upsertScene(scenes, next) });
    },
    [scenes, write]
  );

  /**
   * To check's "Make another": the kept take's clip set aside let go, so the run made for it
   * animates the shot again. False when there is none.
   */
  const dropRejectedClip = useCallback(
    (sceneId: string): boolean => {
      const scene = scenes.find(entry => entry.id === sceneId);
      if (!scene) return false;
      const next = withRejectedClipDropped(scene, scene.keptTakeId);
      if (next === scene) return false;
      return write({ scenes: upsertScene(scenes, next) });
    },
    [scenes, write]
  );

  /** What deleting this scene, or letting its kept take go, does to Cut (R7). */
  const cutNoteFor = useCallback(
    (scene: Pick<SavedScene, 'id' | 'keptTakeId'> | null | undefined) =>
      scene ? sceneCutNote(sceneCutUse(loadSettingsCache().tools.cut, scene)) : '',
    []
  );

  const restoreTakeRef = useRef<(trashId: string) => string | null>(() => null);
  const removeTake = useCallback(
    async (takeId: string) => {
      if (!active || !canWriteSavedShots(cache.scenes)) return;
      const index = active.takes.findIndex(take => take.id === takeId);
      const take = active.takes[index];
      if (!take) return;
      const sceneId = active.id;
      let removeId = takeId;
      let trashId = '';
      // From the Shot as it is when it goes: after the question, edits and takes may have come in.
      const act = () => {
        const stored = storedScenes() ?? [];
        const scene = stored.find(entry => entry.id === sceneId);
        const at = scene ? scene.takes.findIndex(entry => entry.id === removeId) : -1;
        if (!scene || at < 0) return;
        const trashItem = sceneTakeTrashItem({
          take: scene.takes[at]!,
          sceneId,
          sceneName: scene.name,
          index: at,
          wasKept: removeId === scene.keptTakeId,
          castId: scene.castId,
        });
        trashId = trashItem.id;
        addToTrash([trashItem]);
        writeStored(upsertScene(stored, removeSceneTake(scene, removeId)));
      };
      const trashCount = loadTrash().length;
      // The kept take is what Cut and Make it move use: ask first (R7). Others act with Undo.
      if (take.id === active.keptTakeId) {
        const ok = await confirmAction({
          title: `Remove the kept take (take ${index + 1})?`,
          body: withGalleryTrashCapNote(
            [
              'It stays in Recently deleted; ordinary takes stay in the Gallery and cuts from a scene’s master stay in ComfyUI’s output folder, but this shot has no kept take until you keep another.',
              cutNoteFor(active),
            ]
              .filter(Boolean)
              .join(' '),
            trashCount,
            1
          ),
          confirmLabel: 'Remove take',
          tone: 'danger',
          testId: 'scene-remove-kept-confirm',
        });
        if (ok) act();
        return;
      }
      const loss = unkeptTakeRemoveLoss(index + 1);
      void loseWithUndo({
        act,
        undo: () => {
          // Back under a new id: the one to remove when it asks after all.
          if (trashId) removeId = restoreTakeRef.current(trashId) ?? removeId;
        },
        text: loss.text,
        ask: { ...loss.ask, kept: withGalleryTrashCapNote(loss.ask.kept ?? '', trashCount, 1) },
      });
    },
    [active, cache.scenes, canWriteSavedShots, cutNoteFor, storedScenes, writeStored]
  );

  /** Put a removed take back from the trash, where it stood (kept again if it was): its new id. */
  const restoreTake = useCallback(
    (trashId: string): string | null => {
      // Before it leaves the trash: one that can't be saved back stays there.
      if (!canWriteSavedShots(cache.scenes)) return null;
      const item = takeFromTrash(trashId);
      const stored = storedScenes() ?? [];
      const scene = item?.sceneId ? stored.find(entry => entry.id === item.sceneId) : undefined;
      const restored =
        item && scene
          ? restoreSceneTake(scene, item.take, { index: item.index, keep: item.wasKept })
          : null;
      if (!item || !restored) {
        if (item) addToTrash([item]);
        setNote('That take could not be put back — its shot is gone.');
        return null;
      }
      writeStored(upsertScene(stored, restored.scene));
      return restored.takeId;
    },
    [cache.scenes, canWriteSavedShots, storedScenes, writeStored]
  );
  useEffect(() => {
    restoreTakeRef.current = restoreTake;
  }, [restoreTake]);

  /** Make it move starts from the kept take: put it on the card first. */
  const keptOnCard = useCallback((): boolean => {
    const kept = keptTakeOf(active);
    if (!kept) {
      setNote('Keep a take first (★) — Make it move starts from the kept take.');
      return false;
    }
    return showTake(kept);
  }, [active, showTake]);

  // Send to Day slot: the Cast's Day (live or parked) and its slots, read when asked.
  const [daySlots, setDaySlots] = useState<ReturnType<typeof daySlotsForScene>>([]);
  const refreshDaySlots = useCallback(() => {
    setDaySlots(
      castId ? daySlotsForScene(loadDayForScenes(), castId, vm.shared.activeCharacterId ?? '') : []
    );
  }, [castId, vm.shared.activeCharacterId]);
  const sendToDay = useCallback(
    (slotId: DaySlotId) => {
      if (!active) return;
      const error = sendSceneToDaySlot({
        scene: active,
        slotId,
        activeCastId: vm.shared.activeCharacterId ?? '',
      });
      if (error) {
        setNote(error);
        return;
      }
      const label = daySlots.find(entry => entry.id === slotId)?.label ?? slotId;
      setNote(null);
      pushAppToast({
        text: `${active.name} is on the Short's ${label}${keptTakeOf(active) ? ' with its kept take' : ''}.`,
        tone: 'success',
        href: dayPagePath(),
      });
    },
    [active, daySlots, vm.shared.activeCharacterId]
  );

  return {
    scenes,
    castScenes,
    active,
    slot,
    still,
    inFlight,
    rendering,
    checking,
    kept: keptTakeOf(active),
    note,
    setNote,
    newScene,
    continueScene,
    continuing,
    makeSceneFrom,
    writeStored,
    prepareRun,
    updateRun,
    applyServerPatch,
    run: cache.run && cache.run.castId === castId ? normalizeSceneRun(cache.run) : undefined,
    openScene,
    renameScene,
    setContinuousTake,
    deleteScene,
    setTimeOfDay,
    showTake,
    keepTake,
    keepNewTakes,
    reviewTake,
    noteTake,
    markTakeClipFailed,
    keepClipAnyway,
    dropRejectedClip,
    removeTake,
    restoreTake,
    cutNoteFor,
    keptOnCard,
    daySlots,
    refreshDaySlots,
    sendToDay,
    twoVersions,
    chooseVersion,
  };
}

export type ScenePageState = ReturnType<typeof useScenePage>;
export type { SavedScene };
