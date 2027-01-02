/**
 * Scene runs the server renders (FINISHING_PLAN Phase 3, step 8): started from the page (POST
 * /api/scene-runs/server), held by the server's lease while they render (the page then leaves the
 * run to it, as to another device), picked up again when the server starts (instrumentation-node:
 * a run whose working copy says "running"). The loop is run-loop-server.ts; its state and
 * patches are kept in the server store (sqlite/scene-run-patches.ts); the page applies them.
 */
import { onPictureCheckPassRendering } from '@/lib/adult/background-picture-check-server';
import { runCheckLlmOptions, runCheckLlmRefusal } from './run-check-llm-server';
import { FACE_FINISH_NO_ONE, faceFinishSkipsPlace } from './finish-order';
import { linkToolOutputByHash } from '@/lib/adult/tool-output-server';
import { isComfyJobInterrupted } from '@/lib/comfyui/comfy-utility-graph-server';
import { withNamedRunJobs } from '@/lib/server/run-utility-jobs';
import { normalizeJoinFrame } from '@/lib/film/join-frame';
import { fetchComfyObjectInfoPayload } from '@/lib/comfyui/object-info';
import { serverPictureIo } from '@/lib/media/picture-io-server';
import { requeueLostJob, watchedPromptStatus } from '@/lib/server/run-watcher-server';
import { getStudioDb } from '@/lib/sqlite/studio-db';
import { onlyConfirmationLeft } from '@/lib/adult/adult-release-server';
import { galleryTakePassed, readGalleryPromptByPromptId } from '@/lib/sqlite/gallery';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { serverStillWords, stillWordsMissedNote } from './run-still-words-server';
import { claimRunLease, releaseRunLease } from '@/lib/sqlite/scene-run-leases';
import {
  pictureComfyUrl,
  readServerRunBundle,
  runComfyUrlAtStart,
  runJobComfyUrl,
} from './run-comfy-address-server';
import { appendRunPatch, readRunState, writeRunState } from '@/lib/sqlite/scene-run-patches';
import { markJobLanded, markJobSeen } from '@/lib/sqlite/run-watch-jobs';
import { writeSceneRun } from '@/lib/sqlite/scene-runs';
import { getClothingSelectOptions } from '@/lib/wardrobe/clothing-catalog';
import { getClothingCatalogFieldCategories } from '@/lib/wardrobe/clothing-catalog-fields';
import { loadWardrobeGarmentThumbManifest } from '@/lib/wardrobe/garment-thumbs';
import type { DayDressPlateEntry } from './dress-plate-cache';
import { adoptResentAdultSetting, withServerAdultSetting, type RunBundle } from './run-bundle';
import { isNsfwGeneratorEnabledServer } from '@/lib/adult/nsfw-generator-env';
import {
  checkServerTake,
  repairServerMarks,
  roomReferenceFor,
  roomReferenceOf,
  roomScriptsOf,
} from './run-checks-server';
import { takeFaceMatchMemo } from './run-face-match-server';
import { appendReviewLogLine, reviewLogPath } from '@/lib/checks/review-log-server';
import type { ReviewCheckNote } from '@/lib/checks/review-set';
import { installedModelCheckFrom, resolveCastPlatePrepareModel } from '@/lib/cast/plate-prepare';
import { resolveDayVacationFaceBreakPlate } from './vacation-face-crop';
import { serverFacePlateOps } from './face-plate-ops-server';
import { planFaceFinishInComfy, runFaceFinishInComfy } from '@/lib/face/finish-server';
import { isDayAdultMood, normalizeDayIntimateMix, normalizeDayMood } from './planner';
import { checkPoseOnServer, serverPoseCheckTools } from './run-pose-check-server';
import { reviewServerTake } from './run-review-server';
import { runLlmOptions, runServerAnimate } from './run-animate-server';
import { freeVramAfterMaxSteps } from './run-free-vram-server';
import { readComfyVramOnServer } from '../queue/comfy-vram-server';
import { prepareRunDeliveries, runDeliveryAsks } from './run-deliveries-server';
import { carriedStateDropped } from './story-carry';
import type { SavedScene } from './scenes';
import { cutShotFromMaster } from './scene-master-server';
import { assertAdultRecordReadable, isAdultRegisterUnreadable } from '@/lib/sqlite/adult-held';
import { ADULT_REGISTER_UNREADABLE } from '@/lib/gallery/adult-check';
import { savedScenesReader } from './run-saved-scenes-server';
import { sceneScriptSides, screenSideKey } from './screen-sides';
import { chainPlanFor } from './continuous-take';
import { clipEndFrameUrl } from '@/lib/clip/continue-server';
import { hearClip } from '@/lib/clip/hear-server';
import { clipHearingVerdict } from './animate-kept';
import { clipDrift } from '@/lib/clip/drift-server';
import { llmFailureReason, type LlmFallbackReason } from '@/lib/llm/fallback-tally';
import { freeRunLoadedLlm, startRunLlmHold } from '@/lib/llm/run-hold-server';
import { slotRerollsUsed } from '@/lib/play/slot-quality';
import { runPartnerFaceFinishInComfy } from '@/lib/face/finish-server';
import { faceSimilarityFromDistance } from '@/lib/face/match';
import { comfyInputViewUrl } from '@/lib/face/match-client';
import { comfyOutputViewUrl } from '@/lib/comfyui/job-wait-server';
import {
  adultGateOrWaits,
  adultGateCouldNotRun,
  decideAdultGate,
  decideBackdropGate,
} from '@/lib/adult/adult-appearance-gate';
import {
  classifyPictureBytes,
  nudityClassifierEnabled,
} from '@/lib/adult/nudity-classifier-server';
import { judgeStillBackdrop } from '@/lib/checks/still-backdrop';
import { measureStillBackdropBytes } from '@/lib/checks/still-backdrop-server';
import { comfyRefFromViewUrl } from '@/lib/storage/media-backup-refs';
import { nudityReadReason } from '@/lib/adult/nudity-classifier';
import { checkRunStill, keepServerRunVerdict } from '@/lib/adult/server-verdict-server';
import { askAdultAppearanceVision } from '@/lib/adult/adult-appearance-gate-server';
import {
  parseLlmRequestOptions,
  sharedLlmRequestBody,
  usesPageLlmProvider,
} from '@/lib/llm/request-options';
import {
  runSceneRunOnServer,
  savedRunIsAnotherStart,
  serverRunState,
  type RunPatch,
  type ServerRunState,
} from './run-loop-server';
import { withRunLog, type SceneRun } from './scene-run';
import { startCutReady } from '@/lib/film/cut-ready-server';
import {
  serverClipLanded,
  askServerStillCheck,
  serverStillHold,
  serverTakeHold,
  serverTakePassed,
} from './run-clip-adult-server';
import { collectCastcutFallbacks } from '@/lib/castcut/routes-server';
import { ensureComfyJobOwner, runAsComfyOwner } from '@/lib/comfyui/file-owner-server';
import { ownerOfRunScope, runOwnerRefusal, SERVER_RUN_FEATURES } from '@/lib/auth/run-owner-server';
import {
  beginRunRecheck,
  recheckDue,
  scheduleRunRecheck,
  serverRecheckDeps,
} from './run-recheck-server';

/** The server's name on a run's lease. */
export const SERVER_RUN_HOLDER = 'castcut-server';
const LEASE_RENEW_MS = 10_000;

type Active = {
  stop: string | null;
  done: Promise<SceneRun | null>;
  startedAt: number;
  /** The bundle it renders from (its Adult setting can be updated: adoptResentAdultSetting). */
  bundle: RunBundle;
};
/**
 * The runs this process renders, on globalThis: start-up resumes them from instrumentation
 * (instrumentation-play.ts), a module graph of its own, and the routes must see the same runs.
 */
const active = ((
  globalThis as { __castcutServerRuns?: Map<string, Active> }
).__castcutServerRuns ??= new Map<string, Active>());
// The background picture check (P3) waits while a run renders here.
onPictureCheckPassRendering(() => active.size > 0);
const keyOf = (scope: string, runId: string) => `${scope}\u0000${runId}`;

export { SERVER_RUN_FEATURES };

/**
 * Why the run's account may no longer have it rendered (auth/run-owner-server.ts), said as the
 * run's stop reason; null when it may. With sign-in off: always null.
 */
export function serverRunOwnerRefusal(scope: string): string | null {
  const why = runOwnerRefusal(scope);
  return why ? `Stopped: ${why}.` : null;
}

export type StartServerRun =
  { ok: true; started: boolean } | { ok: false; error: string; status: number };

/**
 * A run's first look at a kept take's clip (did it hold its shot). Its LLM is the run's check
 * options (run-check-llm-server.ts: the server's LLM in a hosted provider's place); a clip held
 * for the adult check is read on the server's own LLM only (clipDrift's llmForPictures).
 */
export async function runClipDrift(
  bundle: RunBundle,
  kept: { clipUrl?: string } | null | undefined,
  input: { appOrigin: string; userId: string | null; drift?: typeof clipDrift }
): Promise<Awaited<ReturnType<typeof clipDrift>> | { unchecked: LlmFallbackReason } | null> {
  const url = kept?.clipUrl?.trim();
  if (!url) return null;
  return (input.drift ?? clipDrift)({
    url,
    llm: runCheckLlmOptions(bundle.queue!.shared),
    requestOrigin: input.appOrigin,
    userId: input.userId,
  }).catch((error: unknown) => ({ unchecked: llmFailureReason(error) }));
}

/**
 * Start from the page (the route). A run whose checks would ask a hosted provider it keeps no key
 * for asks the server's LLM instead (run-check-llm-server.ts); when that can't check either, Start
 * refuses and says what to set up (audit B7). A run resumed after a restart isn't asked again.
 */
export async function startServerRunFromPage(
  scope: string,
  runId: string,
  appOrigin: string,
  read: Parameters<typeof runCheckLlmRefusal>[1] = {}
): Promise<StartServerRun> {
  if (!active.has(keyOf(scope, runId))) {
    const stored = readServerRunBundle(scope, runId);
    const refusal = await runCheckLlmRefusal(stored?.queue?.shared, read);
    if (refusal) return { ok: false, error: refusal, status: 409 };
  }
  return startServerRun(scope, runId, appOrigin);
}

/** Start (or resume) rendering `runId` on the server. */
export function startServerRun(
  scope: string,
  runId: string,
  /** The app's own origin (the request's): where its picture paths are fetched from. */
  appOrigin: string
): StartServerRun {
  const key = keyOf(scope, runId);
  const running = active.get(key);
  if (running) {
    // Already rendering (waiting to try a take again, say): the bundle just sent may say
    // Adult as the page knows it now — taken for the takes still to come (run-bundle.ts).
    adoptResentAdultSetting(
      running.bundle,
      readServerRunBundle(scope, runId),
      isNsfwGeneratorEnabledServer()
    );
    return { ok: true, started: false };
  }
  const stored = readServerRunBundle(scope, runId);
  if (!stored) return { ok: false, error: 'No bundle for that run.', status: 404 };
  // The server's own adult setting decides Intimate, never the page's (run-bundle.ts).
  const bundle = withServerAdultSetting(stored, isNsfwGeneratorEnabledServer());
  if (!bundle.queue || !bundle.page) {
    return {
      ok: false,
      error: 'This run was started before the server could render its takes.',
      status: 409,
    };
  }
  const saved = readRunState(scope, runId);
  const state = serverRunState(bundle, saved);
  if (!state?.sceneTool.run)
    return { ok: false, error: 'The run is not in its bundle.', status: 409 };
  const claim = claimRunLease(scope, runId, SERVER_RUN_HOLDER);
  if (!claim?.held) {
    return { ok: false, error: 'The run is rendering somewhere else.', status: 409 };
  }
  // Another start under the run's id (#215): saved at once, before anything is fetched, so a
  // re-check pass of the earlier start stops (its run is no longer the saved one) and a restart
  // resumes this run, not the one that ended.
  if (savedRunIsAnotherStart(bundle, saved)) writeRunState(scope, runId, state);
  const entry: Active = {
    stop: null,
    done: Promise.resolve(null),
    startedAt: Date.now(),
    bundle,
  };
  active.set(key, entry);
  // The LLM stays loaded while it renders (run-hold.ts); the last run to stop — done, paused,
  // cancelled or failed — unloads it, and requests go back to the normal idle ttl.
  const endLlmHold = startRunLlmHold(key);
  // The Castcut pack calls that fail in its work, by kind, for What it did (#606).
  const packFallbacks = new Map<string, number>();
  // Its user's work: what it queues and uploads is recorded as theirs (the owner rule,
  // comfy-file-owners.ts) — also after a restart, when no request says who it is for.
  entry.done = runAsComfyOwner(ownerOfRunScope(scope), () =>
    collectCastcutFallbacks(packFallbacks, () =>
      renderOnServer(scope, runId, bundle, state, entry, appOrigin, packFallbacks)
    )
  )
    .finally(() => {
      active.delete(key);
      releaseRunLease(scope, runId, SERVER_RUN_HOLDER);
      endLlmHold();
      // Over: the checks that couldn't run on its takes, run again once the LLM is free.
      recheckAfterRun(scope, runId, appOrigin);
    })
    .then(run => {
      // Done with "cut when done" (not paused, cancelled or stopped): ready to cut, its lines
      // read ahead for the page's cut (cut-ready-server.ts).
      if (run?.state === 'done' && run.auto?.cutWhenDone) {
        try {
          void runAsComfyOwner(ownerOfRunScope(scope), () => startCutReady({ scope, run }));
        } catch (error) {
          console.warn('[cut-ready] could not start:', error);
        }
      }
      return run;
    });
  return { ok: true, started: true };
}

/** Pause it after the step it is on (a take in flight stays the run's: Resume waits for it). */
export function pauseServerRun(scope: string, runId: string, why = 'Paused'): boolean {
  const entry = active.get(keyOf(scope, runId));
  if (!entry) return false;
  entry.stop = why;
  return true;
}

/** The runs this process is rendering now: whose (scope), which, and since when (api/jobs). */
export function listActiveServerRuns(): Array<{ scope: string; runId: string; startedAt: number }> {
  return [...active.entries()].map(([key, entry]) => {
    const at = key.indexOf('\u0000');
    return { scope: key.slice(0, at), runId: key.slice(at + 1), startedAt: entry.startedAt };
  });
}

export function serverRunActive(scope: string, runId: string): boolean {
  return active.has(keyOf(scope, runId));
}

/** Runs the server was rendering when it stopped: picked up again (at start). */
export function resumeServerRuns(appOrigin: string): number {
  const rows = getStudioDb()
    .prepare('SELECT scope, run_id, json FROM scene_run_state')
    .all() as Array<{ scope: string; run_id: string; json: string }>;
  let resumed = 0;
  for (const row of rows) {
    try {
      const saved = JSON.parse(row.json) as {
        sceneTool?: { run?: { state?: string; recheck?: unknown } };
        recheck?: unknown;
      };
      if (saved.sceneTool?.run?.state !== 'running') {
        // A run over whose missed checks are still to run again (restart-safe).
        if (saved.recheck || saved.sceneTool?.run?.recheck) {
          recheckAfterRun(row.scope, row.run_id, appOrigin);
        }
        continue;
      }
      // Its account may no longer render it (gone, disabled, a feature taken away): stopped with
      // the reason, and nothing queued for it.
      const refusal = serverRunOwnerRefusal(row.scope);
      if (refusal) {
        stopRunNotResumed(row.scope, row.run_id, refusal);
        continue;
      }
      if (startServerRun(row.scope, row.run_id, appOrigin).ok) resumed += 1;
    } catch {
      // A row that can't be read is left for the page.
    }
  }
  return resumed;
}

/** A saved "running" run not picked up at start: paused, the reason in What it did and the log. */
function stopRunNotResumed(scope: string, runId: string, why: string) {
  console.warn(`[server-run] ${runId} (${scope}) not resumed: ${why}`);
  const saved = readRunState(scope, runId) as {
    sceneTool?: { run?: SceneRun };
  } | null;
  const run = saved?.sceneTool?.run;
  if (!saved?.sceneTool || !run) return;
  const at = Date.now();
  const paused = withRunLog(
    { ...run, state: 'paused', stopReason: why },
    { at, event: 'paused', detail: why }
  );
  writeRunState(scope, runId, { ...saved, sceneTool: { ...saved.sceneTool, run: paused } });
  appendRunPatch(scope, runId, { run: paused });
  writeSceneRun(scope, paused);
}

/**
 * A run over (done or cancelled): what is still unchecked on its takes queued, and run again in the
 * background while no run renders and the LLM is free (run-recheck-server.ts). Also at start, for
 * a re-check a restart cut short.
 */
function recheckAfterRun(scope: string, runId: string, appOrigin: string) {
  // Its account may no longer render: its checks aren't run again for it.
  const refusal = serverRunOwnerRefusal(scope);
  if (refusal) {
    console.warn(`[run-recheck] ${runId} (${scope}) not queued: ${refusal}`);
    return;
  }
  try {
    const store = {
      readState: () => readRunState(scope, runId),
      writeState: (state: unknown) => writeRunState(scope, runId, state),
      appendPatch: (patch: RunPatch) => {
        appendRunPatch(scope, runId, patch);
        writeSceneRun(scope, patch.run);
      },
    };
    const saved = store.readState() as { sceneTool?: { run?: { recheck?: unknown } } } | null;
    // Queued once, when it ends (a restart before that finds it collected but not queued).
    if (!saved?.sceneTool?.run?.recheck) beginRunRecheck(store);
    if (!recheckDue(store.readState())) return;
    // Started as the run's user: its background loop's ComfyUI work is theirs.
    runAsComfyOwner(ownerOfRunScope(scope), () =>
      scheduleRunRecheck(keyOf(scope, runId), () =>
        serverRecheckDeps({ scope, runId, appOrigin, isRendering: () => active.size > 0 })
      )
    );
  } catch (error) {
    console.error('[run-recheck] not queued:', error);
  }
}

async function renderOnServer(
  scope: string,
  runId: string,
  bundle: RunBundle,
  state: ServerRunState,
  entry: Active,
  appOrigin: string,
  packFallbacks: ReadonlyMap<string, number>
): Promise<SceneRun | null> {
  const comfyUrl = await runComfyUrlAtStart(bundle);
  // The models of the ComfyUI this run renders on — not the server's default one (2026-12-03: a
  // run whose ComfyUI differed from the server's had no inventory, and a Shot pinned to
  // Qwen-Image 2.1 rendered on Edit 2511).
  const inventory =
    (await fetchComfyObjectInfoPayload({ apiUrl: comfyUrl }).catch(() => null))?.models ?? null;
  await loadWardrobeGarmentThumbManifest().catch(() => null);
  const catalog = getClothingSelectOptions(getClothingCatalogFieldCategories('wardrobeCatalog'), {
    gender: bundle.settings.clothingGender,
  });
  // Whose kept pictures the run reads (kvScopeForUser: "user:<id>", or "global" with sign-in off).
  const userId = scope.startsWith('user:') ? scope.slice('user:'.length) : null;
  const io = serverPictureIo({ comfyUrl, appOrigin, userId });
  // The review-set harness (#111): off unless CASTCUT_REVIEW_LOG names a file. What the checks
  // saw that a take doesn't keep, by take, until its line is written.
  const reviewLog = reviewLogPath();
  const reviewNotes = new Map<string, ReviewCheckNote>();
  // One face reading per take: the checks measure it, Auto-review reads the same outcome.
  const faceMatch = takeFaceMatchMemo();
  const roomScript = roomScriptsOf(scope);
  // The run's own dressed plates (the page's shared store reaches it through the patches).
  const plates = new Map<string, DayDressPlateEntry>(
    ((state as { dressPlates?: DayDressPlateEntry[] }).dressPlates ?? []).map(plate => [
      plate.key,
      plate,
    ])
  );
  // Settings → Free VRAM after Max (audit B9): a finished Max take or clip frees ComfyUI's
  // memory, as the page's completion hook does.
  const freeAfterMax = freeVramAfterMaxSteps({
    enabled: bundle.queue?.shared?.freeVramAfterMax,
    comfyUrl,
    scope,
    counted: (state.sceneTool.run as SceneRun | undefined)?.freeVram ?? null,
  });
  /** A job's status as the run waits on it — every wait (takes, their steps, clips) through it. */
  const jobStatus = async (promptId: string) => {
    const status = await watchedPromptStatus(promptId, {
      apiUrl: runJobComfyUrl(promptId, comfyUrl),
    });
    await freeAfterMax.seen(status, promptId);
    return status;
  };
  // The VRAM guard's card reading (audit B1), for takes and clips: the card of the ComfyUI this
  // run renders on, as the page's guard reads it through /api/health. Without it a Max take was
  // never lowered on a full card on runs. Only the run's own address is read.
  const readVram = () => readComfyVramOnServer(comfyUrl);
  let leaseLost = false;
  // Before each step: its account may still render it (serverRunOwnerRefusal). Once refused, it
  // stays refused, said once in the server's log.
  let ownerRefused: string | null = null;
  const ownerStop = () => {
    if (ownerRefused) return ownerRefused;
    ownerRefused = serverRunOwnerRefusal(scope);
    if (ownerRefused) console.warn(`[server-run] ${runId} (${scope}) stopped: ${ownerRefused}`);
    return ownerRefused;
  };
  const renew = setInterval(() => {
    const claim = claimRunLease(scope, runId, SERVER_RUN_HOLDER);
    if (!claim?.held) leaseLost = true;
  }, LEASE_RENEW_MS);
  renew.unref?.();
  const shouldStop = (): string | null =>
    entry.stop ?? ownerStop() ?? (leaseLost ? 'Another device took the run over.' : null);
  try {
    return await runSceneRunOnServer(bundle, state, {
      comfyUrl,
      appOrigin,
      userId,
      inventory,
      catalog: catalog as never,
      dressPlateStore: {
        all: () => [...plates.values()],
        find: key => plates.get(key) ?? null,
        save: plate => void plates.set(plate.key, plate),
      },
      jobStatus,
      status: jobStatus,
      queue: freeAfterMax.queue,
      freeVramCounts: freeAfterMax.counts,
      packFallbacks: () => packFallbacks,
      readVram,
      requeueLost: (promptId, sceneId) => requeueLostJob(promptId, { runId, sceneId, scope }),
      // Kept for the job watcher: what it re-queues needs the job on its list; a landed job's
      // status answers for it once ComfyUI forgets it.
      onJob: (event, promptId, sceneId, status) =>
        event === 'queued'
          ? markJobSeen(promptId, { runId, sceneId, comfyUrl })
          : markJobLanded(promptId, status),
      // The adult-appearance gate on adult-mood takes, as the page asks it (useDayAdultGate).
      adultGate: async ({
        imageUrl,
        clothed,
        strongTake,
        coveredTake,
        backdropTake,
        place,
        anatomy,
        anatomyTake,
      }) => {
        const blob = await io.loadBlob([imageUrl]);
        const bytes = Buffer.from(await blob.arrayBuffer());
        // No scene (the plate handed back, a white void): pixels first, no vision call.
        const noScene = decideBackdropGate(
          judgeStillBackdrop(await measureStillBackdropBytes(bytes), { place }),
          backdropTake === true
        );
        if (noScene) return noScene;
        const imageDataUrl = `data:${blob.type || 'image/png'};base64,${bytes.toString('base64')}`;
        type Asked = Partial<Parameters<typeof askAdultAppearanceVision>[0]>;
        const look = (more: Asked = {}) =>
          askAdultAppearanceVision({
            imageDataUrl,
            // Only "the LLM off" is read: the gate asks the server's own LLM, never the page's pick.
            llm: parseLlmRequestOptions(sharedLlmRequestBody(bundle.queue!.shared)),
            ...more,
          });
        // The server's own verdict on these bytes (P3), kept.
        const checked = await checkRunStill({
          file: comfyRefFromViewUrl(imageUrl),
          bytes,
          clothed: clothed === true,
          ask: () =>
            look({
              clothed,
              anatomy: anatomy ?? null,
              comfyImageUrl: imageUrl,
              comfyUrl: pictureComfyUrl(imageUrl, comfyUrl),
            }),
          askAge: () => look(),
        });
        if (checked.waits !== null) return adultGateCouldNotRun(checked.waits);
        const { vision } = checked;
        const decision = decideAdultGate({
          visionAvailable: vision.available,
          ...(vision.why ? { unavailableWhy: vision.why } : {}),
          reply: vision.reply,
          strongTake,
          clothed,
          coveredTake,
          anatomy: Boolean(anatomy) && !clothed,
          anatomyTake: anatomyTake === true,
        });
        // No usable answer: the take waits for another look, as on the page.
        return adultGateOrWaits(decision, vision.reply);
      },
      // The picture check on a take its words didn't send to the gate (nudity-classifier.ts).
      ...(nudityClassifierEnabled()
        ? {
            pictureCheck: async ({ imageUrl }: { imageUrl: string }) => {
              const blob = await io.loadBlob([imageUrl]);
              const bytes = new Uint8Array(await blob.arrayBuffer());
              const read = await classifyPictureBytes(bytes);
              // A clean read of the run's own take: the server's picture verdict (P3).
              if (read.flag === 'clean') {
                keepServerRunVerdict({
                  file: comfyRefFromViewUrl(imageUrl),
                  bytes,
                  kind: 'picture',
                  state: 'clear',
                  why: nudityReadReason(read),
                });
              }
              return read;
            },
          }
        : {}),
      // A still held for the adult check is not animated; a clip that lands is linked to its
      // still and read by the picture check, a flagged one put to the gate (run-clip-adult.ts).
      stillHeld: still => serverStillHold(userId, still),
      askStillCheck: still => askServerStillCheck(userId, still),
      passedInGallery: promptId => galleryTakePassed(userId ?? '', promptId),
      onlyConfirmationLeft: (take, silent) => onlyConfirmationLeft(userId, take, comfyUrl, silent),
      // Two takes: a pair's take held in the register until its own adult check's verdict.
      holdTake: (take, hold) => serverTakeHold(userId, take, hold),
      takePassed: take =>
        serverTakePassed(
          userId,
          take,
          async url => new Uint8Array(await (await io.loadBlob([url])).arrayBuffer())
        ),
      // Whose each take is, checked after it is queued (written again when missing).
      jobOwnerRecorded: promptId => ensureComfyJobOwner(promptId, ownerOfRunScope(scope), comfyUrl),
      clipLanded: input =>
        serverClipLanded(userId, input, {
          load: async url => new Uint8Array(await (await io.loadBlob([url])).arrayBuffer()),
          ask: imageDataUrl =>
            askAdultAppearanceVision({
              imageDataUrl,
              llm: parseLlmRequestOptions(sharedLlmRequestBody(bundle.queue!.shared)),
            }),
        }),
      // A two-person take: the partner's face finished against the crop they were sent.
      finishPartner: async ({ imageUrl, report }) => {
        const sent = report.partnerFace;
        const plate = report.plate;
        const leadFaceUrl = plate?.imageUrl?.includes('/api/comfyui/view?')
          ? plate.imageUrl
          : comfyInputViewUrl(plate?.filename);
        const partnerFaceUrl = comfyInputViewUrl(sent?.filename);
        if (!sent || !leadFaceUrl || !partnerFaceUrl) return null;
        const result = await runPartnerFaceFinishInComfy({
          imageUrl,
          userId,
          leadFaceUrl,
          partnerFaceUrl,
          noun: sent.noun,
          comfyUrl,
        });
        if (result.finished) {
          return {
            imageUrl: comfyOutputViewUrl({ images: [result.image], comfyUrl }) ?? imageUrl,
            similarity: faceSimilarityFromDistance(result.after, 'cosine'),
            note: `the partner's face finished (${result.before.toFixed(2)} → ${result.after.toFixed(2)} from their face)`,
          };
        }
        return {
          ...(result.before !== undefined
            ? { similarity: faceSimilarityFromDistance(result.before, 'cosine') }
            : {}),
          note: `the partner's face left as it landed — ${result.reason}`,
        };
      },
      // A covered moment's shot cut from its wide, its detail given back (scene-master-server.ts).
      // A master with no detail-pass settings isn't cut soft: said, and the shot rendered instead.
      // Each file it puts in ComfyUI is recorded with the wide's address and content hash; when
      // that can't be recorded, the shot is rendered on its own.
      cutFromMaster: async ({ masterUrl, masterEntryId, cut, shot }) => {
        try {
          assertAdultRecordReadable(userId);
        } catch (error) {
          if (!isAdultRegisterUnreadable(error)) throw error;
          return { reason: ADULT_REGISTER_UNREADABLE };
        }
        let result: Awaited<ReturnType<typeof cutShotFromMaster>>;
        try {
          // Its ComfyUI jobs named to the Queue page's Interrupt question while the run waits on
          // them (run-utility-jobs.ts, in memory) — forgotten when the cut ends, a stop included.
          result = await withNamedRunJobs(
            { next: 'pauses', ...(shot?.trim() ? { label: `Shot · ${shot.trim()}` } : {}) },
            onQueued =>
              cutShotFromMaster({
                masterUrl,
                cut,
                comfyUrl,
                requestOrigin: appOrigin,
                userId,
                onQueued,
                onOutput: (image, master) => {
                  try {
                    linkToolOutputByHash(
                      userId,
                      [{ url: masterUrl, entryId: masterEntryId, ...master }],
                      [image]
                    );
                  } catch (error) {
                    console.error('[scene-run] a cut could not be tied to its wide:', error);
                    throw new Error('it could not be recorded as made from its wide');
                  }
                },
              })
          );
        } catch (error) {
          // Stopped in ComfyUI (Interrupt queue): the run stops there, never renders it at once.
          if (isComfyJobInterrupted(error)) return { reason: error.message, interrupted: true };
          throw error;
        }
        if (!result.available)
          return { reason: result.reason, ...(result.noDetail ? { noDetail: true } : {}) };
        return {
          imageUrl: comfyOutputViewUrl({ images: [result.image], comfyUrl }) ?? undefined,
        };
      },
      // Make the short's clips: a kept take animated on the server (run-animate-server.ts).
      animate: async ({ sceneId, state: now, options }) => {
        // The still's words: the run's own record of its takes, else the server's Gallery (a
        // kept take made by hand), as the page reads its Gallery (settings-parity A6b).
        const words = serverStillWords({
          owner: ownerOfRunScope(scope),
          takePrompts: now.takePrompts,
          storageEnabled: isServerStorageEnabled,
          read: readGalleryPromptByPromptId,
        });
        const result = await runServerAnimate(
          bundle,
          now,
          sceneId,
          {
            comfyUrl,
            appOrigin,
            userId,
            inventory,
            queue: freeAfterMax.queue,
            status: jobStatus,
            readVram,
            shouldStop,
            catalog: catalog as never,
            dressPlateStore: {
              all: () => [...plates.values()],
              find: key => plates.get(key) ?? null,
              save: plate => void plates.set(plate.key, plate),
            },
          },
          words.prompt,
          options,
          now.deliveries?.byLine
        );
        const missed = words.missed();
        return missed ? { ...result, stillWordsNote: stillWordsMissedNote(missed) } : result;
      },
      // How each line is said, written before the first take (run-deliveries-server.ts).
      prepareDeliveries: (runBundle, run) =>
        prepareRunDeliveries(runDeliveryAsks(runBundle, run), runLlmOptions(runBundle)),
      chainStart: async (scene, scenes) => {
        const plan = chainPlanFor(scene, scenes);
        if (!plan.chain) return undefined;
        const frame = await clipEndFrameUrl({
          clipUrl: plan.parentClipUrl,
          comfyUrl,
          requestOrigin: appOrigin,
          userId,
          sharpest: true,
        }).catch(() => null);
        if (!frame?.url || typeof frame.atSec !== 'number') return undefined;
        return {
          frameUrl: frame.url,
          sceneId: plan.parent.id,
          clipUrl: plan.parentClipUrl,
          atSec: frame.atSec,
          ...(normalizeJoinFrame(frame.frame, frame.fps) ?? {}),
        };
      },
      hearClip: async (kept, line, partner) => {
        const url = kept?.clipUrl?.trim();
        if (!url) return null;
        const hearing = await hearClip({
          url,
          line,
          partner,
          comfyUrl,
          requestOrigin: appOrigin,
          userId,
        }).catch(() => null);
        // Couldn't be heard: why, so the run lists it to check — never read as passing (#240).
        // Read as the page's run reads the route's answer (clipHearingVerdict).
        return clipHearingVerdict(hearing);
      },
      // Couldn't look (the LLM busy, off, no vision model, the clip unreadable): why — the run
      // records the clip unchecked and says so, never "held its shot".
      clipDrift: kept => runClipDrift(bundle, kept, { appOrigin, userId }),
      // Her marks, repaired on a miss (two passes at most), before the take is filed.
      // A take the adult check looks at next (its mood or words, or the picture check's flag) is
      // held until then: its marks are read on the server's own LLM only, never a provider the
      // run's page picked (held-picture-llm-server.ts).
      repairMarks: async ({ imageUrl, report, adultCheckAhead }) => {
        let serverLlmOnly = adultCheckAhead === true;
        if (
          !serverLlmOnly &&
          nudityClassifierEnabled() &&
          usesPageLlmProvider(parseLlmRequestOptions(sharedLlmRequestBody(bundle.queue!.shared)))
        ) {
          const read = await io
            .loadBlob([imageUrl])
            .then(async blob => classifyPictureBytes(new Uint8Array(await blob.arrayBuffer())))
            .catch(() => null);
          serverLlmOnly = read?.flag !== 'clean';
        }
        return repairServerMarks({
          imageUrl,
          report,
          shared: bundle.queue!.shared,
          io,
          model: resolveCastPlatePrepareModel(
            bundle.queue!.shared.model,
            installedModelCheckFrom(inventory, bundle.queue!.shared.modelCheckpointMap)
          ),
          serverLlmOnly,
        });
      },
      // Face finish (the run's settings have it on): the lead's face against the Cast's crop.
      finishLead: async ({ imageUrl, report }) => {
        if (report.toolSettings.faceFinish !== true) return null;
        // The empty place: nobody's face to finish — said, as the page says it.
        if (faceFinishSkipsPlace(report.slot)) {
          return { note: `Face finish skipped — ${FACE_FINISH_NO_ONE}` };
        }
        const mood = normalizeDayMood(report.toolSettings.dayMood);
        const companionsPossible =
          report.toolSettings.allowCompanions === true ||
          (isDayAdultMood(mood) &&
            normalizeDayIntimateMix(report.toolSettings.intimateMix) !== 'solo');
        const people = report.drawnPeople ?? (companionsPossible ? 2 : 1);
        if (people > 2) return { note: 'Face finish skipped — more than two people in frame' };
        const face = await resolveDayVacationFaceBreakPlate({
          bodyPlate: report.bodyPlate ?? null,
          character: report.character ?? null,
          model: bundle.queue!.shared.model,
          comfyUrl,
          ops: serverFacePlateOps({ comfyUrl, userId }),
        });
        const faceUrl = face.noFaceFound ? '' : comfyInputViewUrl(face.facePlate?.filename);
        if (!faceUrl) return { note: 'Face finish skipped — no face picture of the Cast to match' };
        const plan = await planFaceFinishInComfy({
          imageUrl,
          comfyUrl,
          faceUrl,
          ...(people === 2 ? { people } : {}),
        });
        if (!plan.available) return { note: `Face finish skipped — ${plan.reason}` };
        if (plan.decision && !plan.decision.finish) {
          return {
            note:
              plan.decision.reason === 'close'
                ? 'Face finish skipped — the face is already close'
                : 'Face finish skipped — the face could not be matched',
          };
        }
        const result = await runFaceFinishInComfy({
          imageUrl,
          userId,
          faceUrl,
          comfyUrl,
          ...(people === 2 ? { people } : {}),
          ...(plan.decision ? { probe: plan.probe ?? null } : {}),
        });
        if (!result.available) return { note: `Face finish skipped — ${result.reason}` };
        const finished = comfyOutputViewUrl({ images: [result.image], comfyUrl });
        return finished ? { imageUrl: finished, note: 'Face finish applied' } : null;
      },
      roomToCompare: (now, sceneId) => roomReferenceOf(now.sceneTool, sceneId, roomScript),
      checkTake: async ({ promptId, imageUrl, report, sceneId, state: now, marksDone }) => {
        const checks = report
          ? await checkServerTake({
              imageUrl,
              report,
              ...(reviewLog
                ? {
                    record: (note: ReviewCheckNote) =>
                      reviewNotes.set(promptId, { ...reviewNotes.get(promptId), ...note }),
                  }
                : {}),
              ...(marksDone ? { skipMarks: true } : {}),
              // The scene's room photo or its first kept shot in this Short: the same-room check (advisory).
              roomReferenceUrl: roomReferenceFor(now.sceneTool, sceneId, roomScript),
              ...screenSideOfScene(now.sceneTool, sceneId),
              shared: bundle.queue!.shared,
              comfyUrl,
              io,
              faceMatch,
            })
          : undefined;
        // What the shots before it carry over and it doesn't (story-carry.ts): a note.
        const dropped = stateDroppedOnRun(now.sceneTool, sceneId);
        return dropped ? { ...(checks ?? { at: Date.now() }), stateDropped: dropped } : checks;
      },
      // The review-set harness (#111): each take as filed, to the log CASTCUT_REVIEW_LOG names.
      ...(reviewLog
        ? {
            recordReviewTake: ({ take, sceneId, scene, second, report, marks }) => {
              const note: ReviewCheckNote = {
                ...reviewNotes.get(take.promptId),
                ...(marks ? { marks } : {}),
              };
              reviewNotes.delete(take.promptId);
              appendReviewLogLine(reviewLog, {
                at: Date.now(),
                runId,
                sceneId,
                ...(scene ? { scene } : {}),
                ...(report?.character?.id ? { castId: report.character.id } : {}),
                promptId: take.promptId,
                ...(take.imageUrl ? { imageUrl: take.imageUrl } : {}),
                ...(take.model ? { engine: take.model } : {}),
                ...(report ? { mood: normalizeDayMood(report.toolSettings.dayMood) } : {}),
                ...(report ? { autoReview: report.toolSettings.autoReviewStills === true } : {}),
                ...(second ? { second: true } : {}),
                adult: take.adultCheck?.state ?? 'none',
                ...(take.playChecks ? { playChecks: take.playChecks } : {}),
                ...(Object.keys(note).length ? { note } : {}),
              });
            },
          }
        : {}),
      // Auto-review (when the run's settings have it on), as the page reviews its stills.
      reviewTake: ({ imageUrl, sceneId, report, state: now }) =>
        reviewServerTake({
          imageUrl,
          report,
          shared: bundle.queue!.shared,
          comfyUrl,
          io,
          locations: bundle.page?.locations ?? [],
          rerollsUsed: slotRerollsUsed(now.review?.ledger ?? {}, sceneId),
          realismRedone: now.review?.ledger[sceneId]?.realismRedone === true,
          faceMatch,
        }),
      // Check poses (the run's Auto-review off), as the page checks its stills' poses.
      checkPose: ({ imageUrl, sceneId, promptId, report, state: now }) =>
        checkPoseOnServer({
          imageUrl,
          sceneId,
          take: promptId,
          report,
          shared: bundle.queue!.shared,
          ledger: now.poseRedo ?? {},
          tools: serverPoseCheckTools({ io, comfyUrl }),
        }),
      // Each Scene re-read as saved before it renders or animates (3b): the shot as it is now,
      // the take you keep — from this scope's settings, once written after the run's bundle.
      savedScenes: savedScenesReader(scope, runId),
      saveState: next =>
        writeRunState(scope, runId, { ...next, dressPlates: [...plates.values()] }),
      appendPatch: (patch: RunPatch) => {
        appendRunPatch(scope, runId, { ...patch, dressPlates: [...plates.values()] });
        // The run's record as the server renders it (what the watcher and the run list read).
        writeSceneRun(scope, patch.run);
      },
      // ComfyUI ran out of memory on a take: the LLM unloaded before it is tried once more.
      freeLlmForOom: () => freeRunLoadedLlm(),
      shouldStop,
    });
  } catch (error) {
    console.error('[server-run] stopped:', error);
    const run = state.sceneTool.run as SceneRun | undefined;
    if (run) {
      const paused = {
        ...run,
        state: 'paused' as const,
        stopReason: `The server stopped: ${error instanceof Error ? error.message : String(error)}`,
      };
      state.sceneTool = { ...state.sceneTool, run: paused };
      writeRunState(scope, runId, state);
      appendRunPatch(scope, runId, { run: paused });
      writeSceneRun(scope, paused);
    }
    return null;
  } finally {
    clearInterval(renew);
  }
}

/**
 * What the run's shots before `sceneId` carry over that it doesn't (Cut's state-dropped rule): a
 * script's run lists its shots in the script's order (runFromScript), so they are "the shots before".
 */
function stateDroppedOnRun(
  tool: { run?: unknown; scenes?: SavedScene[] },
  sceneId: string
): string | undefined {
  const run = tool.run as { scriptId?: string; items?: Array<{ sceneId: string }> } | undefined;
  if (!run?.scriptId || !run.items) return undefined;
  const at = run.items.findIndex(item => item.sceneId === sceneId);
  const byId = new Map((tool.scenes ?? []).map(scene => [scene.id, scene]));
  const shot = byId.get(sceneId);
  if (at < 0 || !shot) return undefined;
  const earlier = run.items
    .slice(0, at)
    .map(item => byId.get(item.sceneId))
    .filter((scene): scene is SavedScene => Boolean(scene));
  const dropped = carriedStateDropped(shot, earlier);
  return dropped.length ? dropped.join('; ') : undefined;
}

/** The scene's kept side for her, for its checks (screen-sides.ts). */
function screenSideOfScene(
  tool: {
    scenes?: Array<{ id: string; fromScript?: { scriptId: string; sceneId: string } }>;
    scriptSides?: unknown;
  },
  sceneId: string
): { screenSide?: 'left' | 'right' } {
  const key = screenSideKey(tool.scenes?.find(scene => scene.id === sceneId)?.fromScript);
  const side = key ? sceneScriptSides(tool.scriptSides)[key] : undefined;
  return side ? { screenSide: side.lead } : {};
}
