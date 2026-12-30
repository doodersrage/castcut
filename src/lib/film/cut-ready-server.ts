/**
 * Server: "then the cut", option B (stage 1, 2026-12-07). When a server run finishes with "cut the
 * film when it's done" (run-service-server.ts), this marks it ready to cut and reads ahead the
 * lines the cut will need (cut-ready.ts plans them with the page's own builder, cut-lines.ts):
 *
 * 1. planning — the run's shots from its own Scenes and script; each still line's speaker from the
 *    run's Cast as it was at Start (its bundle); each line's delivery as kept, else written now by
 *    the LLM (as the page asks it) and kept under the page's key, so the page uses the same one;
 * 2. reading — the lines not read yet, by the line-read job (quiet: this says the end);
 * 3. ready — the notice "Your episode is ready to cut" with what was read ahead, what is left to
 *    the page and why, and about how long the page's cut takes.
 *
 * Journaled (sqlite/server-jobs.ts, kind 'cut-ready', one per run): a restart carries on — the
 * line-read job resumes itself and this waits for it again; one stopped while planning plans
 * again. The mark stays until Cut keeps the film (clearCutReady) or its row is a week old.
 */
import { normalizeSavedScenes } from '../day/scenes';
import { normalizeSceneRun, type SceneRun } from '../day/scene-run';
import { runLlmOptions } from '../day/run-llm-options';
import { isNsfwGeneratorEnabledServer } from '../adult/nsfw-generator-env';
import { readServerRunBundle } from '../day/run-comfy-address-server';
import { readRunState } from '../sqlite/scene-run-patches';
import { readSceneScripts } from '../sqlite/scene-scripts';
import { keepServerLines, readServerLines } from '../sqlite/read-lines';
import {
  journalServerJob,
  listInterruptedServerJobs,
  listServerJobs,
  readJournaledServerJob,
} from '../sqlite/server-jobs';
import { addServerNotice } from '../sqlite/server-notices';
import { jobVisibleTo, type JobViewer } from '../auth/job-owner-server';
import { deliveryKeyOf, lineDeliveryAskOf, spokenLineNeeded, lineSecsKeyOf } from './cut-lines';
import {
  cutReadyCandidates,
  cutReadyHref,
  cutReadyNotice,
  cutReadyShots,
  cutReadySpeakers,
  estimateCutReady,
  normalizeCutReadyMark,
  planCutReadyLines,
  type CutReadyCandidate,
  type CutReadyMark,
  type CutReadySpeakers,
} from './cut-ready';
import { cutLineNotesFrom } from './line-delivery-notes';
import { DELIVERY_BATCH, normalizeDelivery } from './line-delivery';
import { writeLineDeliveries } from './line-delivery-server';
import { lineReadJobSettled, startLineReadJob } from './line-read-job-server';
import { narrationInputFrom } from './narration-input';

/** What the plan keeps for the end (a restart reads it back). */
type CutReadyPlan = {
  /** Each still line's key, for each line whose key was built (repeats kept: one a shot). */
  builtKeys: string[];
  total: number;
  left: { noVoice: number; unbuilt: number };
  shots: Array<{ kind?: string; holdSec?: number; sceneGroup?: string }>;
  lineWords: number[];
};

type StoredCutReady = CutReadyMark & {
  scope: string;
  owner: string | null;
  plan?: CutReadyPlan;
};

const working = ((
  globalThis as { __castcutCutReady?: Map<string, Promise<void>> }
).__castcutCutReady ??= new Map<string, Promise<void>>());

const ownerOfScope = (scope: string): string | null =>
  scope.startsWith('user:') ? scope.slice('user:'.length) || null : null;

function record(job: StoredCutReady): void {
  job.updatedAt = Date.now();
  journalServerJob('cut-ready', job);
}

/** Test hooks: the LLM's deliveries, and forgetting what this process holds. */
let writeDeliveries = writeLineDeliveries;
export function setCutReadyDeliveriesForTest(next: typeof writeLineDeliveries | null): void {
  writeDeliveries = next ?? writeLineDeliveries;
}
export function resetCutReadyForTest(): void {
  working.clear();
}

/**
 * Each line's delivery for the page's key (`delivery:<shot>:<words>`): as kept, else the script's
 * note and the LLM's, as Cut's page asks (line-delivery.ts requestLineDeliveries), kept for the
 * page. A line with none is left to the page: its key depends on what the page's LLM says.
 */
async function settleDeliveries(input: {
  candidates: readonly CutReadyCandidate[];
  speakers: CutReadySpeakers;
  owner: string | null;
  scope: string;
  scenes: Parameters<typeof cutLineNotesFrom>[1];
  llm: ReturnType<typeof runLlmOptions>;
}): Promise<Record<string, string>> {
  const asked = input.candidates.filter(candidate => !candidate.left);
  if (!asked.length) return {};
  const keyOf = (candidate: CutReadyCandidate) =>
    deliveryKeyOf(candidate.shot.key, candidate.said.text);
  const kept = readServerLines(input.owner, asked.map(keyOf));
  const deliveries: Record<string, string> = {};
  const rest: CutReadyCandidate[] = [];
  for (const candidate of asked) {
    const known = kept[keyOf(candidate)];
    if (known) deliveries[candidate.shot.key] = known;
    else rest.push(candidate);
  }
  if (!rest.length) return deliveries;
  const { notes, adult } = cutLineNotesFrom(
    rest.map(({ shot, said }) => ({ key: shot.key, text: said.text })),
    input.scenes,
    readSceneScripts(input.scope).scripts as Array<{ id: string; source: string; mood?: string }>
  );
  const asks = rest.map(candidate =>
    lineDeliveryAskOf({
      shot: candidate.shot,
      said: candidate.said,
      who: candidate.who,
      castName: input.speakers.lead?.name,
      note: notes[candidate.shot.key],
    })
  );
  const got: Record<string, string> = {};
  for (const ask of asks) if (ask.note) got[ask.id] = ask.note;
  // An adult script's lines go to the LLM only where the server allows it (the route's rule).
  if (!adult || isNsfwGeneratorEnabledServer()) {
    for (let at = 0; at < asks.length; at += DELIVERY_BATCH) {
      const batch = asks.slice(at, at + DELIVERY_BATCH);
      const answered = await writeDeliveries(batch, input.llm, adult ? { adult } : {}).catch(
        () => ({}) as Record<string, string>
      );
      for (const [id, value] of Object.entries(answered)) {
        const delivery = normalizeDelivery(value);
        if (delivery) got[id] = delivery;
      }
    }
  }
  const keep: Record<string, string> = {};
  for (const candidate of rest) {
    const delivery = got[candidate.shot.key];
    if (!delivery) continue;
    deliveries[candidate.shot.key] = delivery;
    keep[keyOf(candidate)] = delivery;
  }
  keepServerLines(input.owner, keep);
  return deliveries;
}

/** Plan the lines and start reading them (or finish at once when every one is read). */
async function plan(job: StoredCutReady): Promise<void> {
  const bundle = readServerRunBundle(job.scope, job.id);
  const state = readRunState(job.scope, job.id) as {
    sceneTool?: { run?: unknown; scenes?: unknown };
  } | null;
  const run = normalizeSceneRun(state?.sceneTool?.run);
  if (!bundle || !run) throw new Error('The run’s record is gone.');
  const scenes = normalizeSavedScenes(state?.sceneTool?.scenes);
  const shots = cutReadyShots(run, scenes);
  const speakers = cutReadySpeakers({
    castId: bundle.castId,
    cast: bundle.cast,
    ...(bundle.lineCast ? { lineCast: bundle.lineCast } : {}),
  });
  const candidates = cutReadyCandidates(shots, speakers);
  const deliveries = await settleDeliveries({
    candidates,
    speakers,
    owner: job.owner,
    scope: job.scope,
    scenes,
    llm: runLlmOptions(bundle),
  });
  const planned = planCutReadyLines({ candidates, speakers, deliveries });
  job.plan = {
    builtKeys: planned.builtKeys,
    total: planned.total,
    left: planned.left,
    shots: shots.map(shot => ({
      ...(shot.kind ? { kind: shot.kind } : {}),
      ...(shot.holdSec ? { holdSec: shot.holdSec } : {}),
      ...(shot.sceneGroup ? { sceneGroup: shot.sceneGroup } : {}),
    })),
    lineWords: candidates.map(candidate => candidate.said.text.split(/\s+/).filter(Boolean).length),
  };
  const known = readServerLines(
    job.owner,
    planned.lines.flatMap(line => [line.key, line.secsKey ?? lineSecsKeyOf(line.key)])
  );
  const toRead = planned.lines.filter(line => spokenLineNeeded(line, known));
  job.step = 'reading';
  if (toRead.length) {
    const lines = startLineReadJob({
      lines: toRead.map(line => ({
        key: line.key,
        ...(line.secsKey ? { secsKey: line.secsKey } : {}),
        // As the route reads a page's request (the same fields, checked the same way).
        input: narrationInputFrom(line.input),
      })),
      label: job.label,
      owner: job.owner,
      quiet: true,
    });
    job.linesJobId = lines.id;
  }
  record(job);
}

/** The lines are read: what was read ahead, what is left and why, the estimate, the notice. */
function finish(
  job: StoredCutReady,
  refusal?: { refused: 'all' | 'partway'; error: string },
  technicalError?: string
): void {
  const planned = job.plan;
  if (!planned) throw new Error('The plan was lost.');
  const kept = readServerLines(job.owner, planned.builtKeys);
  const ahead = planned.builtKeys.filter(key => kept[key]).length;
  const failed = planned.builtKeys.length - ahead;
  const left = { ...planned.left, failed };
  job.coverage = { total: planned.total, ahead, left };
  job.estimate = estimateCutReady({
    shots: planned.shots,
    lineWords: planned.lineWords,
    pageLines: left.noVoice + left.unbuilt + left.failed,
  });
  if (refusal) {
    job.status = 'error';
    job.error = refusal.error;
    record(job);
    addServerNotice({
      key: `cut-ready:${job.id}`,
      // No one's: with sign-in on, administrators read it (server-notices.ts).
      owner: null,
      title:
        refusal.refused === 'partway'
          ? `The rest of the lines for ${job.label} were not read`
          : `Lines for ${job.label} were not read`,
      body: refusal.error,
      tone: 'danger',
      href: cutReadyHref(job),
    });
    return;
  }
  job.status = 'ready';
  job.readyAt = Date.now();
  record(job);
  const notice = cutReadyNotice(job);
  addServerNotice({
    key: `cut-ready:${job.id}`,
    owner: job.owner,
    title: notice.title,
    body: technicalError ? `${notice.body} (${technicalError})` : notice.body,
    tone: 'success',
    href: cutReadyHref(job),
  });
}

async function work(job: StoredCutReady): Promise<void> {
  try {
    if (job.step !== 'reading') await plan(job);
    const settled = job.linesJobId ? await lineReadJobSettled(job.linesJobId) : undefined;
    const refusal = settled?.refused
      ? {
          refused: settled.refused,
          error: settled.error ?? 'The account may not have its lines read.',
        }
      : undefined;
    const technicalError =
      !settled?.refused && settled?.status === 'error' ? settled.error : undefined;
    finish(job, refusal, technicalError);
  } catch (error) {
    job.status = 'error';
    job.error = error instanceof Error ? error.message : 'The lines could not be read ahead.';
    record(job);
  }
}

function carryOn(job: StoredCutReady): Promise<void> {
  const held = working.get(job.id);
  if (held) return held;
  const done = work(job).finally(() => working.delete(job.id));
  working.set(job.id, done);
  return done;
}

/**
 * A run done with "cut when done": mark it and read its lines ahead. Once a run (a run already
 * marked, or cut, isn't marked again). Returns the work, for tests; callers needn't wait.
 */
export function startCutReady(input: {
  scope: string;
  run: Pick<SceneRun, 'id' | 'castId' | 'scriptId' | 'label' | 'state' | 'auto'>;
}): Promise<void> | null {
  const { scope, run } = input;
  if (run.state !== 'done' || run.auto?.cutWhenDone !== true) return null;
  if (working.has(run.id) || readJournaledServerJob('cut-ready', run.id)) return null;
  const now = Date.now();
  const script = run.scriptId
    ? readSceneScripts(scope).scripts.find(entry => entry.id === run.scriptId)
    : undefined;
  const job: StoredCutReady = {
    id: run.id,
    status: 'running',
    castId: run.castId,
    ...(run.scriptId ? { scriptId: run.scriptId } : {}),
    label: (script?.name?.trim() || run.label?.trim() || 'your episode').slice(0, 120),
    step: 'planning',
    startedAt: now,
    updatedAt: now,
    scope,
    owner: ownerOfScope(scope),
  };
  record(job);
  return carryOn(job);
}

/** After a restart: each run being read ahead carries on (planning again, or waiting its reads). */
export function resumeCutReadyJobs(): number {
  let resumed = 0;
  for (const stored of listInterruptedServerJobs<StoredCutReady>('cut-ready')) {
    if (!stored?.id || !stored.scope || working.has(stored.id)) continue;
    void carryOn({ ...stored, status: 'running' });
    resumed += 1;
  }
  return resumed;
}

/**
 * The asker's marks, newest first, as stored: their own; a mark with no owner (made with sign-in
 * off) is an admin's (with sign-in off: the one user's). Another user's marks are never listed,
 * not even to an admin (the app frame offers each to cut).
 */
function ownJobs(viewer: JobViewer): StoredCutReady[] {
  return listServerJobs<StoredCutReady>('cut-ready').filter(job =>
    job.owner ? job.owner === viewer.userId : viewer.all
  );
}

/** The episodes ready to cut for this viewer (the app frame's "Cut it now"). */
export function listCutReadyMarks(viewer: JobViewer): CutReadyMark[] {
  return ownJobs(viewer)
    .map(normalizeCutReadyMark)
    .filter((mark): mark is CutReadyMark => mark?.status === 'ready');
}

/** One run's mark (its What it did), or null: the owner's, an admin's (any), else null. */
export function getCutReadyMark(viewer: JobViewer, runId: string): CutReadyMark | null {
  const stored = readJournaledServerJob<StoredCutReady>('cut-ready', runId);
  if (!stored || !jobVisibleTo(stored.owner, viewer)) return null;
  return normalizeCutReadyMark(stored);
}

/** Cut kept the film: its marks (this Cast's, this script's) are cleared. How many. */
export function clearCutReady(
  viewer: JobViewer,
  which: { castId: string; scriptId?: string }
): number {
  let cleared = 0;
  for (const job of ownJobs(viewer)) {
    if (job.status !== 'ready' || job.castId !== which.castId) continue;
    if ((job.scriptId ?? '') !== (which.scriptId ?? '')) continue;
    job.status = 'cut';
    job.cutAt = Date.now();
    record(job);
    cleared += 1;
  }
  return cleared;
}
