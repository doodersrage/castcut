'use client';

import {
  describePageRunFallbacks,
  readCastcutFallbackSnapshot,
  withinFallbackTimeout,
} from '@/lib/castcut/page-run-fallbacks';
import { isOversizedRunBundleMessage } from '@/lib/day/run-bundle-size';
import {
  claimRunLock,
  releaseRunLock,
  runIsHeldElsewhere,
  RUN_LOCK_RENEW_MS,
} from '@/lib/day/run-lock';
import {
  applyServerRunTakes,
  askServerRun,
  pullServerRunPatches,
  sendRunBundleWithReason,
} from '@/lib/day/run-patches-client';
import {
  claimServerRunLease,
  releaseServerRunLease,
  serverRunHeldElsewhere,
} from '@/lib/day/run-lease-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { pushSystemTrayMessage } from '@/lib/app/system-tray-messages';
import { holdPage } from '@/lib/app/page-hold';
import { chainStartFor } from '@/lib/day/continuous-take-client';
import { keptClipNeeded } from '@/lib/day/continuous-take';
import { clipLineStale, keptAsYours, keptStaleStays } from '@/lib/day/take-made-from';
import { announceRunEnd } from '@/lib/day/run-notice-client';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import type { useScenePage } from '@/hooks/day-planner/useScenePage';
import { useNsfwGeneratorEnabled } from '@/hooks/useNsfwGeneratorEnabled';
import { waitForGalleryPromptIds } from '@/lib/best-of-n/vision-queue';
import {
  COMFYUI_GALLERY_UPDATED_EVENT,
  loadComfyGallery,
  recordGalleryPlayChecks,
} from '@/lib/gallery/comfyui-gallery';
import { scheduleComfyGalleryPoll } from '@/lib/gallery/comfyui-gallery-poller';
import { CANCEL_LEFT_RUNNING_TEXT, cancelComfyGalleryJob } from '@/lib/comfyui/queue-cancel';
import { typicalRenderMs } from '@/lib/queue/eta';
import {
  notStartedTrayText,
  PLATE_CUTOUT_DIDNT_FINISH,
  PLATE_CUTOUT_NOT_READY,
  plateCutoutGate,
  waitForPlateCutout,
  type PlateCutoutState,
} from '@/lib/day/run-start-cutout';
import { captureRunBundleWhenAdultKnown } from '@/lib/day/run-start-adult';
import { runBundleIsAdult } from '@/lib/day/run-bundle';
import {
  nextRunStep,
  pausedAfterReload,
  runQueue,
  runTakesPerShot,
  runTakeSettled,
  runTakesHanded,
  runTakesTaken,
  settleHandedRun,
  withRunClipFailed,
  withRunLog,
  pausedNotQueued,
  withRunOutcome,
  withRunStaleKept,
  pausedAfterError,
  withRunRedo,
  type SceneRun,
  runEndNotice,
  serverRunNeedsPolling,
} from '@/lib/day/scene-run';
import {
  bestSceneTake,
  countKeptTake,
  episodeAnimates,
  episodeKeptNote,
  episodeRedoWhy,
  keptTakeToCheck,
  takeUncheckedReasons,
} from '@/lib/day/episode-run';
import { withRunHeldTakes, type TakesHeld } from '@/lib/day/keep-held';
import { checkNotRun, type CheckNotRun } from '@/lib/gallery/play-checks';
import type { LlmFallbackReason } from '@/lib/llm/fallback-tally';
import { SAVED_SHOTS_UNREADABLE, SCENE_TAKE_NOTE_MAX, takeClipRejected } from '@/lib/day/scenes';
import { normalizeSpokenLine } from '@/lib/video/ltx25-renderer';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';
import {
  animateKeptWithChecks,
  CLIP_TALKED_FLAG,
  clipFailedReason,
  clipFailedText,
  clipHearingVerdict,
  type ClipFailure,
  type ClipHearingAnswer,
  type ClipHearingVerdict,
  type ClipLanded,
  withVoiceNote,
} from '@/lib/day/animate-kept';
import { loadSettingsCache, loadToolSettings } from '@/lib/settings/cache';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } from '@/lib/play/settings';
import {
  SHORT_SWITCH_RUN_NOTE_PREFIX,
  shortSwitchAsks,
  shortSwitchRunNote,
} from '@/lib/day/short-scene-switches';

/**
 * Whether the kept take's clip held its shot (/api/clip/drift); `{ unchecked: why }` when it
 * couldn't be looked at; null when there is no clip.
 */
async function driftOfKeptClip(
  kept: { clipUrl?: string; clipPromptId?: string } | null | undefined
): Promise<{ drifted: boolean; reasons: string[] } | CheckNotRun | null> {
  const clipUrl = kept?.clipUrl?.trim();
  if (!clipUrl) return null;
  const entry = kept?.clipPromptId
    ? loadComfyGallery().find(item => item.promptId === kept.clipPromptId)
    : undefined;
  const response = await fetch('/api/clip/drift', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({
      clipUrl,
      ...(entry ? { entryId: entry.id } : {}),
      ...sharedLlmRequestBody(loadSettingsCache().shared),
    }),
  }).catch(() => null);
  if (!response?.ok) return { unchecked: 'unreachable' };
  const json = (await response.json().catch(() => null)) as {
    checked?: boolean;
    drifted?: boolean;
    reasons?: string[];
    unchecked?: unknown;
    detail?: unknown;
  } | null;
  if (json?.checked) {
    return {
      drifted: Boolean(json.drifted),
      reasons: Array.isArray(json.reasons) ? json.reasons : [],
    };
  }
  const why = {
    unchecked: json?.unchecked,
    ...(typeof json?.detail === 'string' ? { detail: json.detail } : {}),
  };
  return checkNotRun(why) ? why : { unchecked: 'other' };
}

/**
 * What the kept take's clip says against its line (/api/clip/hear), read as the server's run reads
 * hearClip (clipHearingVerdict): a clip that couldn't be heard is "not heard — why", never passed.
 */
async function hearKeptClip(
  kept: { clipUrl?: string; clipPromptId?: string } | null | undefined,
  line: string,
  partner: boolean
): Promise<ClipHearingVerdict> {
  const clipUrl = kept?.clipUrl?.trim();
  if (!clipUrl) return null;
  const entry = kept?.clipPromptId
    ? loadComfyGallery().find(item => item.promptId === kept.clipPromptId)
    : undefined;
  const response = await fetch('/api/clip/hear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({
      clipUrl,
      line,
      ...(partner ? { partner: true } : {}),
      ...(entry ? { entryId: entry.id, comfyUrl: entry.comfyUrl } : {}),
    }),
  }).catch(() => null);
  // The route failed: as the server's run reads hearClip throwing (no answer).
  if (!response?.ok) return clipHearingVerdict(null);
  return clipHearingVerdict((await response.json().catch(() => null)) as ClipHearingAnswer);
}

type DayEngineView = ReturnType<typeof useDayPlannerToolOrchestration>;

/** The page's plate cut-out, as Start waits on it (named, so a renamed field fails to build). */
const cutoutOf = (view: DayEngineView): PlateCutoutState => ({
  isolateSubject: view.isolateSubject,
  isolatePending: view.isolatePending,
  isolateBusy: view.isolateBusy,
});
type ScenePage = ReturnType<typeof useScenePage>;

/** How long a take may take to render, and its checks after it. */
const RENDER_TIMEOUT_MS = 30 * 60_000;
const CHECKS_TIMEOUT_MS = 5 * 60_000;
/** How long a Scene may take to open: a take still landing on the card holds it that long. */
const OPEN_TIMEOUT_MS = 120_000;
const OPEN_RETRY_MS = 3_000;
/**
 * How long a take may take to be queued. The first take in an outfit dresses the plate first (an
 * Edit pass or two): on a fresh install that took about 3 minutes (M7 T5, D25), and a 60 s wait
 * paused every run on its first Scene while the take was still on its way.
 */
const QUEUE_TIMEOUT_MS = 5 * 60_000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Wait until `ready()` (checked every 250 ms), or the time runs out: false. */
async function until(ready: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) return false;
    await sleep(250);
  }
  return true;
}

/**
 * Runs a prepared run on the Scene page (M5 W4, scene-run.ts): one Scene at a time — open it,
 * queue its take with the page's own Render (`queueSlot`), wait for it to land and its checks to
 * finish — then the next; a failure stops it. Pause stops after the take in flight, Cancel too
 * (nothing else is queued). The run record keeps the take in flight, so after a reload it is
 * waited for, not queued again. It never keeps a take — unless it is an episode run you switched
 * on (Part 19 G1): see afterEpisodeTake.
 *
 * Queue all (M5 hand-off, IMPLEMENTATION_PLAN Part 14 A) puts together each Scene's take the same
 * way but hands it to ComfyUI and opens the next at once: once every take is queued the page can
 * close. Each lands on its own Scene (SavedScene.renderingTakeIds) and the run settles from the
 * Gallery; Cancel then takes the jobs not started yet out of ComfyUI's queue.
 */
/**
 * What the adult check's list says of a take here: not asked, so none is kept. Since 2026-12-03
 * every run is rendered on the server, which asks right before keeping one (keep-held.ts); a page's
 * run only hands takes over (Queue all) and never gets as far as keeping.
 */
const NOT_ASKED: TakesHeld = () => 'unread';

/** A run set to resume by itself goes on this long after the reload (the page's queue is up). */
const RESUME_AFTER_RELOAD_MS = 4000;

export function useSceneRun(vm: DayEngineView, page: ScenePage) {
  // This tab's name for the run lock (lib/day/run-lock.ts): one renderer per run.
  const [me] = useState(() => `tab-${Math.random().toString(36).slice(2, 10)}`);
  const runRef = useRef<SceneRun | undefined>(page.run);
  const pageRef = useRef(page);
  const vmRef = useRef(vm);
  const intimateEnabled = useNsfwGeneratorEnabled();
  const intimateRef = useRef(intimateEnabled);
  useEffect(() => {
    runRef.current = page.run;
    pageRef.current = page;
    vmRef.current = vm;
    intimateRef.current = intimateEnabled;
  });
  const loopingRef = useRef(false);
  const stopRef = useRef<'pause' | 'cancel' | null>(null);
  const [looping, setLooping] = useState(false);
  // A run rendering in this tab: leaving the page would stop it, so a note's link to another
  // page opens in a new tab meanwhile (NoteText, page-hold.ts).
  useEffect(() => (looping ? holdPage() : undefined), [looping]);
  /** Pause or Cancel asked for, waiting for the take in flight. */
  const [stopping, setStopping] = useState<'pause' | 'cancel' | null>(null);

  const save = useCallback((next: SceneRun) => {
    runRef.current = next;
    pageRef.current.updateRun(next);
  }, []);

  // A run left "running" when the page closed has nothing running it now: it shows as paused —
  // and one set to resume by itself (resumeOnReload) goes on a moment later, once the page is up.
  const checkedReloadRef = useRef(false);
  const [resumeAfterReload, setResumeAfterReload] = useState(false);
  useEffect(() => {
    if (checkedReloadRef.current || !page.run || loopingRef.current) return;
    checkedReloadRef.current = true;
    if (page.run.state !== 'running') return;
    // Rendering in another tab (Scene beside Short): it is running — not this page's to pause.
    if (runIsHeldElsewhere(page.run.id, me)) return;
    const run = page.run;
    // Or on another device (its lease on the server, fresh): left to it, not paused here.
    void serverRunHeldElsewhere(run.id, me).then(elsewhere => {
      if (elsewhere || loopingRef.current || runRef.current?.id !== run.id) return;
      if (runRef.current.state !== 'running') return;
      save(pausedAfterReload(runRef.current));
      // Not cleared with the effect: it runs once (Strict Mode's second pass returns above).
      if (run.resumeOnReload) {
        window.setTimeout(() => setResumeAfterReload(true), RESUME_AFTER_RELOAD_MS);
      }
    });
  }, [me, page.run, save]);

  // Takes handed to ComfyUI: their polls (re)started once, then settled as the Gallery hears.
  const polledRef = useRef(new Set<string>());
  const handedKey = page.run
    ? runTakesHanded(page.run)
        .map(([, id]) => id)
        .join(',')
    : '';
  useEffect(() => {
    if (!handedKey) return;
    const gallery = loadComfyGallery();
    for (const promptId of handedKey.split(',')) {
      if (polledRef.current.has(promptId)) continue;
      polledRef.current.add(promptId);
      const known = gallery.find(item => item.promptId === promptId);
      if (known?.status === 'pending' || known?.status === 'running' || !known) {
        void scheduleComfyGalleryPoll(promptId, { comfyUrl: known?.comfyUrl });
      }
    }
    const settle = () => {
      const run = runRef.current;
      if (!run) return;
      const nameOf = (id: string) =>
        pageRef.current.castScenes.find(scene => scene.id === id)?.name ?? 'A shot';
      const next = settleHandedRun(run, loadComfyGallery(), nameOf);
      if (next !== run) save(next);
    };
    settle();
    window.addEventListener(COMFYUI_GALLERY_UPDATED_EVENT, settle);
    return () => window.removeEventListener(COMFYUI_GALLERY_UPDATED_EVENT, settle);
  }, [handedKey, save]);

  /**
   * The kept take animated (the page's own Animate) and its clip waited for: after a take the run
   * keeps, and for a Scene kept already (a Final rendered on the server, animated here after).
   * A clip that fails is flagged, with why — on its take ("Clip failed, showing the still") and in
   * What it did (never silent, 2026-12-08); the still is used.
   */
  const animateKept = useCallback(
    async (
      sceneId: string,
      name: string,
      keptPromptId: string | undefined,
      /** What the keep counted the take unchecked for (the run's checkTally), when it just did. */
      counted: readonly LlmFallbackReason[] = []
    ) => {
      // The kept take is on the card once nothing renders there; then the page's Animate.
      await until(
        () => !pageRef.current.inFlight && pageRef.current.still?.promptId === keptPromptId,
        CHECKS_TIMEOUT_MS
      );
      const animateOnce = async (
        direction?: string,
        holdShot?: boolean
      ): Promise<true | ClipFailure | ClipLanded> => {
        const clipBefore = pageRef.current.still?.clipPromptId;
        // A continuous take starts on the shot before's last frame (continuous-take.ts); the run
        // animates in script order, so that shot's clip is there first.
        const scenes = pageRef.current.castScenes;
        const chain = await chainStartFor(
          scenes.find(scene => scene.id === sceneId),
          scenes,
          note => pushSystemTrayMessage({ text: note, tone: 'info' })
        );
        // Its line not read in the kept voice: What it did says so, as a server run's does (#281).
        const said = await vmRef.current.animateSlot(pageRef.current.slot, {
          manageBusy: false,
          ...(direction ? { direction } : {}),
          ...(chain ? { chain } : {}),
          ...(holdShot && !chain ? { holdShot: true } : {}),
        });
        // The page has the queued clip after its next render (pageRef follows in an effect):
        // read at once, it was always the still before — every clip of a real run was called
        // "didn't render" while ComfyUI rendered all 16 (2026-11-09), and none joined its take.
        await until(() => {
          const still = pageRef.current.still;
          return (
            still?.clipStatus === 'error' ||
            Boolean(still?.clipPromptId && still.clipPromptId !== clipBefore && still.clipStatus)
          );
        }, OPEN_TIMEOUT_MS);
        const queued = pageRef.current.still?.clipStatus;
        const landed =
          queued === 'queued' || queued === 'running' || queued === 'completed'
            ? await until(() => {
                const status = pageRef.current.still?.clipStatus;
                return status === 'completed' || status === 'error';
              }, RENDER_TIMEOUT_MS)
            : false;
        const ok = landed && pageRef.current.still?.clipStatus === 'completed';
        // Its clip joins the kept take (the page merges it), which Cut then plays.
        if (ok) {
          await until(
            () =>
              Boolean(pageRef.current.kept?.clipUrl) &&
              pageRef.current.kept?.clipPromptId === pageRef.current.still?.clipPromptId,
            OPEN_TIMEOUT_MS
          );
          return withVoiceNote(true, said?.voiceReadNote, said?.stillCheckNote);
        }
        const cause =
          queued !== 'queued' && queued !== 'running' && queued !== 'completed'
            ? 'not-queued'
            : landed
              ? 'comfy-error'
              : 'timed-out';
        return withVoiceNote(
          { ok: false, reason: clipFailedReason(cause) },
          said?.voiceReadNote,
          said?.stillCheckNote
        );
      };
      const ownLine = normalizeSpokenLine(pageRef.current.slot.line);
      const line = ownLine || normalizeSpokenLine(pageRef.current.slot.partnerLine);
      const outcome = await animateKeptWithChecks({
        name,
        line,
        partner: !ownLine && Boolean(line),
        steps: {
          animateOnce,
          kept: () => pageRef.current.kept,
          hear: hearKeptClip,
          drift: driftOfKeptClip,
          recordChecks: recordGalleryPlayChecks,
          log: (event, detail) => {
            const current = runRef.current;
            if (current) save(withRunLog(current, { at: Date.now(), sceneId, event, detail }));
          },
        },
      });
      // Its clip failed: marked on the kept take, kept for What it did; landed: both cleared.
      // Talked on every try with no line: set aside on the take, the still shown (2026-12-08).
      pageRef.current.markTakeClipFailed(
        sceneId,
        keptPromptId,
        outcome.ok ? undefined : outcome.clipFailed,
        outcome.rejected
      );
      const before = runRef.current;
      if (!before) return;
      const latest = withRunClipFailed(
        before,
        sceneId,
        outcome.ok || !outcome.clipFailed
          ? null
          : {
              ...(keptPromptId ? { takeId: keptPromptId } : {}),
              reason: outcome.clipFailed,
              at: Date.now(),
            }
      );
      // Its clip's drift couldn't be checked: the take counts as kept unchecked (What it did).
      const tallied = outcome.unchecked
        ? {
            ...latest,
            ...countKeptTake(latest, [outcome.unchecked.unchecked], counted),
          }
        : latest;
      save(
        withRunLog(
          outcome.flag
            ? {
                ...tallied,
                flagged: {
                  ...(latest.flagged ?? {}),
                  [sceneId]: [latest.flagged?.[sceneId], outcome.flag].filter(Boolean).join('; '),
                },
              }
            : tallied,
          { at: Date.now(), sceneId, event: outcome.event, detail: outcome.detail }
        )
      );
    },
    [save]
  );

  /**
   * Animate the previews (scene-run.ts): the Scene's preview put on the card and animated with the
   * page's own Animate at the Draft size (MiniMax-H3: 768; other engines as they are). The clip
   * joins the preview take, which the Cut room's animatic then plays. True when it landed.
   */
  const animatePreview = useCallback(async (takeId: string): Promise<boolean> => {
    const take = () => pageRef.current.active?.takes.find(entry => entry.id === takeId);
    const promptId = take()?.promptId;
    if (!promptId) return false;
    // On the card once nothing renders there (showTake waits for nothing: asked again).
    let asked = 0;
    const onCard = await until(() => {
      if (!pageRef.current.inFlight && pageRef.current.still?.promptId === promptId) return true;
      if (Date.now() - asked >= OPEN_RETRY_MS) {
        asked = Date.now();
        const current = take();
        if (current) pageRef.current.showTake(current);
      }
      return false;
    }, OPEN_TIMEOUT_MS);
    if (!onCard) return false;
    const clipBefore = pageRef.current.still?.clipPromptId;
    await vmRef.current.animateSlot(pageRef.current.slot, { manageBusy: false, draft: true });
    // Queued once the page has the clip's job (pageRef follows in an effect: see animateKept).
    await until(() => {
      const still = pageRef.current.still;
      return (
        still?.clipStatus === 'error' ||
        Boolean(still?.clipPromptId && still.clipPromptId !== clipBefore && still.clipStatus)
      );
    }, OPEN_TIMEOUT_MS);
    const queued = pageRef.current.still?.clipStatus;
    const landed =
      queued === 'queued' || queued === 'running' || queued === 'completed'
        ? await until(() => {
            const status = pageRef.current.still?.clipStatus;
            return status === 'completed' || status === 'error';
          }, RENDER_TIMEOUT_MS)
        : false;
    if (!landed || pageRef.current.still?.clipStatus !== 'completed') return false;
    // The page merges the clip into the take on the card (recordSceneFromWorking).
    return until(() => Boolean(take()?.clipUrl), OPEN_TIMEOUT_MS);
  }, []);

  /**
   * An episode run's take, landed and checked (Part 19 G1, episode-run.ts): the best of the
   * Scene's takes by their checks is kept — or, when even that one fails them and redos are
   * left, the Scene is rendered again. Out of redos, the least-bad is kept, noted and flagged
   * for review. Then, when asked, the kept take is animated (the page's own Animate) and the run
   * waits for its clip. False: the run stopped (paused by you, or the take didn't come back).
   */
  const afterEpisodeTake = useCallback(
    async (sceneId: string, name: string, promptId: string): Promise<boolean> => {
      // The page files the take on its Scene once its checks are done.
      await until(
        () =>
          pageRef.current.active?.id === sceneId &&
          pageRef.current.active.takes.some(take => (take.promptId ?? take.id) === promptId),
        OPEN_TIMEOUT_MS
      );
      const active = pageRef.current.active;
      const gallery = loadComfyGallery();
      const checks = new Map(gallery.map(entry => [entry.promptId, entry.playChecks]));
      // The Cast's Scenes: a shot cut from a master is read against its master take too.
      const castScenes = pageRef.current.castScenes;
      const pick =
        active?.id === sceneId
          ? bestSceneTake(
              active,
              id => checks.get(id) ?? undefined,
              NOT_ASKED,
              undefined,
              castScenes
            )
          : null;
      // The run can be missing for a moment — the page's settings reloaded under it (a sync, a
      // remount): wait for it to come back. (Reading it at once threw, which ended the loop and
      // left the 2026-11-06 episode "running" with nothing running it; a loop error now pauses.)
      await until(() => Boolean(runRef.current?.auto), OPEN_TIMEOUT_MS);
      if (!runRef.current?.auto) throw new Error('the run was not there to record the take');
      const heldSaid =
        active?.id === sceneId
          ? withRunHeldTakes(runRef.current, active, NOT_ASKED, pick, Date.now())
          : { run: runRef.current, noRedo: false };
      let run = heldSaid.run;
      const auto = run.auto!;
      const tries = (run.attempts?.[sceneId] ?? 0) + 1;
      // A miss, or only takes made before the shot changed: rendered again within the take limit.
      const why = heldSaid.noRedo ? null : episodeRedoWhy(pick, auto.redo, tries);
      if (why !== null && runTakesTaken(run) + 1 < run.maxTakes) {
        save(withRunRedo(run, sceneId, `${name}: ${why} — rendering it again`));
        return true;
      }
      if (!pick) {
        save(withRunOutcome(run, sceneId, 'failed', `${name}: no take to keep`));
        return true;
      }
      // Your kept take, stale (the user's rule 2026-12-07): it stays kept — the run's best take
      // is beside it, not kept, not animated; What it did says so.
      if (active && keptStaleStays(active, castScenes)) {
        const said = withRunStaleKept(
          { ...run, attempts: { ...(run.attempts ?? {}), [sceneId]: tries } },
          active,
          pick.take.id,
          castScenes
        );
        save(
          withRunOutcome(
            withRunLog(said, {
              at: Date.now(),
              sceneId,
              event: 'kept',
              detail: `${name}: ${keptAsYours(active) ? 'your' : 'its'} kept take stays kept`,
            }),
            sceneId,
            'landed',
            `${name}: done`
          )
        );
        return true;
      }
      // Not saved: not said to be kept — the loop pauses the run with why.
      if (!pageRef.current.keepTake(pick.take.id, 'run')) {
        throw new Error(
          pageRef.current.active ? SAVED_SHOTS_UNREADABLE : 'the shot was not open to keep its take'
        );
      }
      await until(() => pageRef.current.active?.keptTakeId === pick.take.id, OPEN_TIMEOUT_MS);
      run = { ...(runRef.current ?? run), attempts: { ...(run.attempts ?? {}), [sceneId]: tries } };
      // No check recorded on the kept take: said, not counted as passed. A 2026-11-11 run kept
      // six shots "not checked" and called the run clean — Auto-review was off and the pose step
      // skipped them; any take with nothing on it is flagged now, with why when the checks paused.
      // A check that couldn't run on it (the LLM busy, off, no vision model) is said too.
      const keptChecks = checks.get(pick.take.promptId ?? pick.take.id) ?? undefined;
      // The empty place (placeOnly) has nobody to check.
      const placeOnly = pageRef.current.active?.slot.placeOnly === true;
      const unchecked = keptTakeToCheck(pick, keptChecks, {
        placeOnly,
        checksPaused: vmRef.current.checksPaused,
      });
      const uncheckedFor = placeOnly ? [] : takeUncheckedReasons(keptChecks);
      if (!placeOnly) {
        // The LLM off by choice: counted for one "Checks are off" line, not listed to check.
        run = { ...run, ...countKeptTake(run, uncheckedFor) };
      }
      const keptNote = episodeKeptNote(pick, unchecked);
      if (keptNote) {
        const { why } = keptNote;
        pageRef.current.noteTake(pick.take.id, {
          note: keptNote.note.slice(0, SCENE_TAKE_NOTE_MAX),
        });
        run = withRunLog(
          { ...run, flagged: { ...(run.flagged ?? {}), [sceneId]: why } },
          { at: Date.now(), sceneId, event: 'flagged', detail: `${name}: ${why}` }
        );
      } else {
        run = withRunLog(run, {
          at: Date.now(),
          sceneId,
          event: 'kept',
          detail: `${name}: passed its checks`,
        });
      }
      save(run);

      // No clip yet, or a clip that says words the shot no longer has (stale takes).
      const activeNow = pageRef.current.active;
      const clipNeeded =
        !pick.take.clipUrl || (activeNow ? clipLineStale(pick.take, activeNow) === true : false);
      if (episodeAnimates(auto, activeNow?.slot ?? {}) && clipNeeded) {
        await animateKept(sceneId, name, pick.take.promptId, uncheckedFor);
      }
      save(withRunOutcome(runRef.current ?? run, sceneId, 'landed', `${name}: done`));
      return true;
    },
    [animateKept, save]
  );

  const loop = useCallback(async () => {
    if (loopingRef.current) return;
    const lockedRun = runRef.current?.id ?? '';
    if (lockedRun && !claimRunLock(lockedRun, me)) return;
    loopingRef.current = true;
    // The server's lease too (Phase 3): another device rendering it keeps it.
    if (lockedRun && (await claimServerRunLease(lockedRun, me)) === 'elsewhere') {
      releaseRunLock(lockedRun, me);
      loopingRef.current = false;
      pushSystemTrayMessage({
        text: `“${runRef.current?.label ?? 'This run'}” is rendering on another device — it goes on there.`,
        tone: 'warning',
      });
      return;
    }
    setLooping(true);
    // Start reading fallback counts without holding up the run (#606).
    const fallbacksBeforePromise = readCastcutFallbackSnapshot();
    // Renewed while it renders; a tab that dies lets it go stale (RUN_LOCK_FRESH_MS, and the
    // server's lease RUN_LEASE_FRESH_MS). A lease taken over meanwhile (this one stalled past it)
    // stops this loop: the other renderer has the run.
    let leaseLost = false;
    const renew = lockedRun
      ? window.setInterval(() => {
          claimRunLock(lockedRun, me);
          void claimServerRunLease(lockedRun, me).then(lease => {
            if (lease === 'elsewhere') leaseLost = true;
          });
        }, RUN_LOCK_RENEW_MS)
      : 0;
    try {
      for (;;) {
        const run = runRef.current;
        if (!run || run.state !== 'running') return;
        if (leaseLost) {
          pushSystemTrayMessage({
            text: `“${run.label}” went on on another device — this page stopped rendering it.`,
            tone: 'warning',
          });
          return;
        }
        if (stopRef.current) {
          const cancel = stopRef.current === 'cancel';
          stopRef.current = null;
          save(
            withRunLog(
              { ...run, state: cancel ? 'cancelled' : 'paused' },
              { at: Date.now(), event: cancel ? 'cancelled' : 'paused', detail: 'by you' }
            )
          );
          return;
        }
        const step = nextRunStep(
          run,
          pageRef.current.castScenes,
          Date.now(),
          run.auto?.keep && run.auto.animate
            ? scene => episodeAnimates(run.auto!, scene.slot)
            : undefined
        );
        if (step.kind === 'done' && run.handOff) {
          const handed = runTakesHanded(run).length;
          save(
            handed
              ? withRunLog(
                  { ...run, state: 'handed' },
                  {
                    at: Date.now(),
                    event: 'handed',
                    detail: `${handed} take${handed === 1 ? ' is' : 's are'} in ComfyUI’s queue — the page can close`,
                  }
                )
              : settleHandedRun({ ...run, state: 'handed' }, loadComfyGallery(), id => id)
          );
          return;
        }
        if (step.kind === 'done') {
          const detail =
            step.reason === 'take-limit'
              ? 'the take limit was reached'
              : step.reason === 'time-limit'
                ? 'the time limit was reached'
                : run.animatePreviews
                  ? 'every preview in it has been animated'
                  : 'every shot in it has had its take';
          const [fallbacksBefore, fallbacksAfter] = await Promise.all([
            withinFallbackTimeout(fallbacksBeforePromise),
            readCastcutFallbackSnapshot(),
          ]);
          const latest = runRef.current;
          if (!latest || latest.id !== run.id || latest.state !== 'running') {
            return;
          }
          const fallbackLine = describePageRunFallbacks(fallbacksBefore, fallbacksAfter);
          save(
            withRunLog(
              { ...latest, state: 'done' },
              {
                at: Date.now(),
                event: 'done',
                detail: fallbackLine ? `${detail} — ${fallbackLine}` : detail,
              }
            )
          );
          return;
        }
        const sceneId = step.sceneId;
        const scene = pageRef.current.castScenes.find(entry => entry.id === sceneId);
        if (!scene) {
          save(withRunOutcome(run, sceneId, 'skipped', 'the shot is gone'));
          continue;
        }

        // Open it (the page's own Open), unless it is open. The page won't while a take still
        // renders on the card (the last Scene's, landing): asked again while it waits — asked
        // once, a refusal stood and the run paused (s15, 2026-11-13).
        if (pageRef.current.active?.id !== sceneId) {
          let asked = 0;
          const opened = await until(() => {
            if (pageRef.current.active?.id === sceneId) return true;
            if (Date.now() - asked >= OPEN_RETRY_MS) {
              asked = Date.now();
              pageRef.current.openScene(sceneId, { carryOn: Boolean(run.handOff) });
            }
            return false;
          }, OPEN_TIMEOUT_MS);
          if (!opened) {
            save(
              withRunLog(
                {
                  ...withRunOutcome(run, sceneId, 'skipped', 'it could not be opened'),
                  state: 'paused',
                  stopReason: `Couldn’t open ${scene.name} — a take may be rendering on the card.`,
                },
                { at: Date.now(), sceneId, event: 'paused', detail: 'could not open the shot' }
              )
            );
            return;
          }
        }

        // Animate the previews: its preview animated at the Draft size, no new take.
        if (step.kind === 'animate-preview') {
          const ok = await animatePreview(step.takeId);
          save(
            withRunOutcome(
              runRef.current ?? run,
              sceneId,
              ok ? 'landed' : 'failed',
              ok
                ? `${scene.name}: preview animated (Draft)`
                : `${scene.name}: its preview’s ${clipFailedText(clipFailedReason('unknown'))}`
            )
          );
          continue;
        }

        // Your kept take, its clip made before you changed the line: left as you chose it.
        if (step.kind === 'kept-stale') {
          save(
            withRunOutcome(
              withRunStaleKept(runRef.current ?? run, scene),
              sceneId,
              'skipped',
              `${scene.name}: your kept take’s clip was made before the line changed — not animated over your choice`
            )
          );
          continue;
        }

        // Kept already, no clip yet (a Final rendered on the server): animated, no new take.
        if (step.kind === 'animate') {
          const kept = scene.takes.find(take => take.id === scene.keptTakeId);
          await animateKept(sceneId, scene.name, kept?.promptId ?? kept?.id);
          // Landed only when its kept take has the clip it needs now: a clip ComfyUI lost in a
          // restart was called landed with none, and the film used the still (the flagship's
          // 4D after a power cut, 2026-11-18). Not landed, Animate the kept takes offers it again.
          const after = pageRef.current.castScenes;
          const now = after.find(entry => entry.id === sceneId);
          const needs = now ? keptClipNeeded(now, after) : true;
          // Its clip set aside (talked on every try): landed, the still shown, on To check.
          const setAside = takeClipRejected(now?.takes.find(take => take.id === now.keptTakeId));
          save(
            withRunOutcome(
              runRef.current ?? run,
              sceneId,
              needs ? 'failed' : 'landed',
              needs
                ? `${scene.name}: ${clipFailedText(
                    runRef.current?.clipFailed?.[sceneId]?.reason ?? clipFailedReason('unknown')
                  )} — Animate the kept takes tries it again`
                : setAside
                  ? `${scene.name}: ${CLIP_TALKED_FLAG} — showing the still`
                  : `${scene.name}: kept take animated`
            )
          );
          continue;
        }

        // Its take: the one in flight (a restart, or one already on the card) — never a second.
        let promptId = run.current?.sceneId === sceneId ? run.current.promptId : undefined;
        if (!promptId && pageRef.current.inFlight && pageRef.current.still?.promptId) {
          promptId = pageRef.current.still.promptId;
          save(
            withRunLog(
              { ...run, current: { sceneId, promptId, at: Date.now() } },
              {
                at: Date.now(),
                sceneId,
                event: 'skipped',
                detail: 'a take was already rendering — waiting for it instead',
              }
            )
          );
        }
        if (!promptId) {
          const before = pageRef.current.still?.promptId;
          save({ ...run, current: { sceneId, at: Date.now() } });
          await vmRef.current.queueSlot(pageRef.current.slot, { byPlayer: true });
          // Queued (a new take on the card), or refused: the card's take is an error and the
          // page says why — no need to wait out the timeout for that. (A second's grace, so an
          // error left from before this take isn't read as this one's.)
          const askedAt = Date.now();
          const queued = await until(() => {
            const id = pageRef.current.still?.promptId;
            if (id && id !== before) return true;
            return (
              Date.now() - askedAt > 1000 &&
              pageRef.current.still?.status === 'error' &&
              Boolean(vmRef.current.error)
            );
          }, QUEUE_TIMEOUT_MS);
          const newId = pageRef.current.still?.promptId;
          promptId = queued && newId && newId !== before ? newId : undefined;
          const latest = runRef.current ?? run;
          if (!promptId) {
            // Why, from the page now — kept in the run, since the page forgets it on a reload.
            const why = vmRef.current.error || (queued ? pageRef.current.note : null);
            save(pausedNotQueued(latest, sceneId, scene.name, why));
            return;
          }
          save(
            withRunLog(
              { ...latest, current: { sceneId, promptId, at: Date.now() } },
              { at: Date.now(), sceneId, event: 'queued', detail: promptId }
            )
          );
        }

        // Queue all: handed to ComfyUI — it lands on its Scene; the next is put together now.
        if (run.handOff) {
          const latest = runRef.current ?? run;
          const { current: _current, ...rest } = latest;
          save(
            withRunLog(
              {
                ...rest,
                handOff: {
                  ...run.handOff,
                  handed: { ...(latest.handOff?.handed ?? {}), [sceneId]: promptId },
                },
              },
              { at: Date.now(), sceneId, event: 'handed', detail: promptId }
            )
          );
          continue;
        }

        // Wait for it to land, then for its checks (the card is free again). Its poll is
        // (re)started first: after a reload nothing else may be asking about it (as R8 does).
        const known = loadComfyGallery().find(item => item.promptId === promptId);
        void scheduleComfyGalleryPoll(promptId, { comfyUrl: known?.comfyUrl });
        const [entry] = await waitForGalleryPromptIds([promptId], {
          timeoutMs: RENDER_TIMEOUT_MS,
          pollMs: 3_000,
        });
        if (entry?.status === 'completed') {
          await until(
            () =>
              runTakeSettled({
                still: pageRef.current.still,
                promptId,
                inFlight: pageRef.current.inFlight,
                checksPending: vmRef.current.afterChecksPending,
                reviewPending: vmRef.current.autoReviewPending,
                isRedo: still => {
                  const redo = vmRef.current.poseRedoOf(pageRef.current.slot.id);
                  return Boolean(
                    redo &&
                    redo.missedTake === promptId &&
                    (!redo.redoTake || redo.redoTake === still.promptId)
                  );
                },
              }),
            CHECKS_TIMEOUT_MS
          );
        } else {
          await until(() => !pageRef.current.inFlight, CHECKS_TIMEOUT_MS);
        }
        const latest = runRef.current ?? run;
        if (entry?.status === 'completed' && latest.auto?.keep) {
          // An episode run: keep the best take, or try again; animate it; then the next Scene.
          if (!(await afterEpisodeTake(sceneId, scene.name, promptId))) return;
        } else if (entry?.status === 'completed') {
          // Your kept take, stale: it stays kept; the new take is beside it (What it did).
          const landedOn = pageRef.current.castScenes.find(other => other.id === sceneId);
          const said = landedOn
            ? withRunStaleKept(latest, landedOn, promptId, pageRef.current.castScenes)
            : latest;
          save(withRunOutcome(said, sceneId, 'landed', `${scene.name}: a take landed`));
        } else {
          const why = entry?.statusMessage?.trim() || (entry ? entry.status : 'it timed out');
          save({
            ...withRunOutcome(latest, sceneId, 'failed', `${scene.name}: ${why}`),
            state: 'paused',
            stopReason: `${scene.name}’s take failed (${why}) — the run stopped there.`,
          });
          return;
        }
      }
    } catch (error) {
      // Whatever went wrong, the run says so and waits to be resumed.
      console.error('Scene run stopped:', error);
      const run = runRef.current;
      if (run) save(pausedAfterError(run, error instanceof Error ? error.message : String(error)));
    } finally {
      if (renew) window.clearInterval(renew);
      if (lockedRun) {
        releaseRunLock(lockedRun, me);
        if (!leaseLost) releaseServerRunLease(lockedRun, me);
      }
      loopingRef.current = false;
      setLooping(false);
      setStopping(null);
    }
  }, [afterEpisodeTake, animateKept, animatePreview, me, save]);

  // A run the server renders: what it did, applied here in order (each patch once), while the
  // page is open — and when it opens again, everything since. Stops asking once it has ended and
  // its missed checks have run again (their results reach the Gallery this way).
  const [serverTick, setServerTick] = useState(0);
  const serverRunId = page.run?.onServer ? page.run.id : '';
  const serverRunLive = Boolean(serverRunId) && serverRunNeedsPolling(page.run);
  // The run whose last step couldn't be applied here (pullServerRunPatches): said on its controls.
  const [notShownRun, setNotShownRun] = useState('');
  const serverRunNotShown = serverRunLive && notShownRun === serverRunId;
  useEffect(() => {
    if (!serverRunId || !serverRunLive) return;
    let stopped = false;
    let busy = false;
    const pull = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        await pullServerRunPatches(serverRunId, {
          file: patch =>
            applyServerRunTakes(patch.takes, patch.dressPlates, {
              characterId: patch.run?.castId,
            }),
          page: patch => {
            pageRef.current.applyServerPatch(patch);
            if (patch.run) runRef.current = patch.run;
            if (patch.run?.state !== 'running') setStopping(null);
          },
          stopped: () => stopped,
          failed: failed => setNotShownRun(failed ? serverRunId : ''),
        });
      } finally {
        busy = false;
      }
    };
    void pull();
    const timer = window.setInterval(() => void pull(), 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [serverRunId, serverRunLive, serverTick]);

  // A Start whose bundle and start request are still on their way: a second click is ignored.
  // Otherwise its own save(running), built from the run before the first start, could land after
  // the server's patches (a run already done) and leave the page saying "running" for good.
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  // Start waiting for the plate's cut-out (run-start-cutout.ts): said on the controls. A page
  // left while it waits sends nothing.
  const [waitingForCutout, setWaitingForCutout] = useState(false);
  // Start waiting for this page's Adult status (run-start-adult.ts): said on the controls.
  const [waitingForAdult, setWaitingForAdult] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const start = useCallback(() => {
    if (startingRef.current) return;
    const run = runRef.current;
    if (!run || run.state === 'running' || run.state === 'done' || run.state === 'cancelled')
      return;
    if (runIsHeldElsewhere(run.id, me)) {
      pushSystemTrayMessage({
        text: `“${run.label}” is rendering in another tab or window — it goes on there.`,
        tone: 'warning',
      });
      return;
    }
    stopRef.current = null;
    startingRef.current = true;
    setStarting(true);
    void (async () => {
      // Rendered by the server (Phase 3): its inputs frozen and sent, the server asked to start;
      // the page then applies what it does (the effect below). Refused: it stays as it was and
      // says why — never rendered in this tab (2026-12-03: every run on the server).
      // A run from before every run went to the server (prepared or paused): started or resumed
      // on the server too — no run starts in a page any more.
      {
        // Isolate on white with the plate's cut-out still being made: wait for it, else every
        // take of the run fails on the server for want of it.
        let notReady: string | null = null;
        if (plateCutoutGate(cutoutOf(vmRef.current)) !== 'ready') {
          setWaitingForCutout(true);
          const waited = await waitForPlateCutout({
            read: () => cutoutOf(vmRef.current),
            left: () => !mountedRef.current,
          }).finally(() => setWaitingForCutout(false));
          if (waited === 'left') return;
          if (waited === 'failed') notReady = PLATE_CUTOUT_DIDNT_FINISH;
          else if (waited !== 'ready') notReady = PLATE_CUTOUT_NOT_READY;
          // The run may have changed while it waited (up to 2 minutes): cancelled, paused,
          // replaced. Then this Start is dropped — a cancelled run never starts.
          const latestRun = runRef.current;
          if (!latestRun || latestRun.id !== run.id || latestRun.state !== run.state) return;
        }
        const now = Date.now();
        const { stopReason: _reason, ...rest } = runRef.current ?? run;
        // Short still asks which value to keep for a switch (B2): the run uses Scene's — said.
        const switchNote = shortSwitchRunNote(
          shortSwitchAsks(
            loadToolSettings('day', DEFAULT_DAY_TOOL_CACHE),
            loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE)
          )
        );
        const planNotes = (rest.planNotes ?? []).filter(
          note => !note.startsWith(SHORT_SWITCH_RUN_NOTE_PREFIX)
        );
        const running = withRunLog(
          {
            ...rest,
            onServer: true,
            state: 'running',
            startedAt: run.startedAt ?? now,
            ...(switchNote || planNotes.length !== (rest.planNotes ?? []).length
              ? { planNotes: switchNote ? [...planNotes, switchNote] : planNotes }
              : {}),
          },
          { at: now, event: 'resumed', detail: 'on the server' }
        );
        let refused: string | null = notReady;
        if (!refused) {
          try {
            // An adult run waits for this page's Adult status (run-start-adult.ts): a runner
            // just mounted (ShortRun on Render the short) has not read it yet.
            const bundle = await captureRunBundleWhenAdultKnown({
              capture: () => vmRef.current.captureRunBundle(running),
              isAdult: runBundleIsAdult,
              ready: () => vmRef.current.adultReady,
              left: () => !mountedRef.current,
              onWaiting: waiting => {
                if (mountedRef.current) setWaitingForAdult(waiting);
              },
            });
            if (!bundle) return;
            // Changed while it waited (cancelled, paused, replaced): this Start is dropped.
            const latestRun = runRef.current;
            if (!latestRun || latestRun.id !== run.id || latestRun.state !== run.state) return;
            const sendError = await sendRunBundleWithReason(bundle);
            refused = sendError ?? (await askServerRun(run.id, 'start'));
          } catch (error) {
            refused = error instanceof Error ? error.message : 'its inputs could not be captured';
          }
        }
        if (!refused) {
          save(running);
          setServerTick(tick => tick + 1);
          return;
        }
        const latest = runRef.current ?? run;
        save(
          withRunLog(
            {
              ...latest,
              stopReason: notReady
                ? `not started — ${refused}`
                : `the server didn't start it — ${refused}`,
            },
            { at: Date.now(), event: 'paused', detail: `not started: ${refused}` }
          )
        );
        pushSystemTrayMessage({
          text: notStartedTrayText(run.label, refused, {
            startRetries:
              refused !== PLATE_CUTOUT_DIDNT_FINISH && !isOversizedRunBundleMessage(refused),
          }),
          tone: 'warning',
        });
        return;
      }
    })().finally(() => {
      startingRef.current = false;
      setStarting(false);
    });
  }, [me, save]);

  // Said when it ends or stops by itself (not a pause you clicked): a note in Castcut, and a
  // desktop notification when Settings → ComfyUI's "Notify when jobs complete" is on — an
  // overnight run says it's done, or why it stopped.
  const lastStateRef = useRef<SceneRun['state'] | null>(null);
  const runState = page.run?.state ?? null;
  useEffect(() => {
    const before = lastStateRef.current;
    lastStateRef.current = runState;
    const notice = runEndNotice(before, runRef.current);
    if (!notice) return;
    // Once (here, the app's watcher, another tab), with a link to the run on Script.
    if (runRef.current) announceRunEnd(runRef.current, notice, runRef.current.castId);
  }, [runState]);

  // The resume a reload asked for (resumeOnReload): once, if the run is still paused by it.
  const resumedRef = useRef(false);
  useEffect(() => {
    if (!resumeAfterReload || resumedRef.current) return;
    resumedRef.current = true;
    if (runRef.current?.state === 'paused') start();
  }, [resumeAfterReload, start]);

  /** Start a prepared run as Queue all: the Scenes the limits allow now, each handed once. */
  const queueAll = useCallback(() => {
    const run = runRef.current;
    if (!run || run.state !== 'prepared') return;
    const typicalSec = typicalRenderMs(loadComfyGallery()) / 1000;
    // Two takes of an intimate still count twice (the owner's rule, 2026-12-14).
    const takesOf = runTakesPerShot({
      twoTakesIntimate: vmRef.current.toolSettings.twoTakesIntimate,
      intimateEnabled: intimateRef.current,
    });
    const sceneIds = runQueue(run, pageRef.current.castScenes, typicalSec, takesOf).queued.map(
      entry => entry.sceneId
    );
    if (!sceneIds.length) return;
    stopRef.current = null;
    const now = Date.now();
    save(
      withRunLog(
        { ...run, state: 'running', startedAt: now, handOff: { sceneIds, handed: {} } },
        { at: now, event: 'resumed', detail: `queue all: ${sceneIds.length} takes` }
      )
    );
    void loop();
  }, [loop, save]);

  /**
   * Stop after the take in flight (Pause), or stop for good after it (Cancel). Cancel also takes
   * the handed takes ComfyUI hasn't started out of its queue (one rendering finishes).
   */
  const stop = useCallback(
    (how: 'pause' | 'cancel') => {
      const run = runRef.current;
      if (!run) return;
      if (how === 'cancel') {
        // A take ComfyUI couldn't stop safely (an older ComfyUI): What it did says so.
        void cancelHanded(run).then(left => {
          const latest = runRef.current;
          if (!left.length || !latest || latest.id !== run.id) return;
          let next = latest;
          for (const sceneId of left) {
            next = withRunLog(next, {
              at: Date.now(),
              sceneId,
              event: 'cancelled',
              detail: `its take was already rendering. ${CANCEL_LEFT_RUNNING_TEXT}`,
            });
          }
          save(next);
        });
      }
      // Rendered by the server: it stops after the step it is on, and says so in its patches.
      if (run.onServer && run.state === 'running' && !loopingRef.current) {
        setStopping(how);
        void askServerRun(run.id, how === 'cancel' ? 'cancel' : 'pause').then(refused => {
          if (refused) {
            setStopping(null);
            pushSystemTrayMessage({ text: `Couldn’t stop it: ${refused}`, tone: 'warning' });
          }
        });
        return;
      }
      if (loopingRef.current) {
        stopRef.current = how;
        setStopping(how);
        return;
      }
      if (
        run.state === 'running' ||
        run.state === 'paused' ||
        run.state === 'prepared' ||
        (run.state === 'handed' && how === 'cancel')
      ) {
        save(
          withRunLog(
            { ...run, state: how === 'cancel' ? 'cancelled' : 'paused' },
            { at: Date.now(), event: how === 'cancel' ? 'cancelled' : 'paused', detail: 'by you' }
          )
        );
      }
    },
    [save]
  );

  return {
    looping,
    start,
    starting,
    waitingForCutout,
    waitingForAdult,
    serverRunNotShown,
    queueAll,
    stop,
    stopping,
  };
}

/**
 * The run's handed takes still waiting in ComfyUI's queue, cancelled (Gallery entries too).
 * Returns the Scenes whose take was left running (a ComfyUI that can't stop one prompt by id).
 */
async function cancelHanded(run: SceneRun): Promise<string[]> {
  const handed = runTakesHanded(run);
  const sceneOf = new Map(handed.map(([sceneId, promptId]) => [promptId, sceneId]));
  if (!sceneOf.size) return [];
  const waiting = loadComfyGallery().filter(
    entry => sceneOf.has(entry.promptId?.trim() ?? '') && entry.status === 'pending'
  );
  const left: string[] = [];
  for (const entry of waiting) {
    const result = await cancelComfyGalleryJob(entry).catch(() => null);
    const sceneId = sceneOf.get(entry.promptId?.trim() ?? '');
    if (result?.ok && result.leftRunning && sceneId) left.push(sceneId);
  }
  return left;
}
