/**
 * The server's watch over handed-off runs, run once a minute (instrumentation-node.ts) when the
 * server keeps storage (FINISHING_PLAN Phase 3, step 3). The decision is run-watcher.ts; this
 * asks ComfyUI, records what it saw, lands finished jobs and queues lost ones again.
 *
 * The browser needs nothing new: it asks /api/comfyui/status about its take's prompt id, and that
 * answer follows the watch (watchedPromptStatus) — the new job's status for one queued again, the
 * kept result for one ComfyUI has forgotten.
 */
import { randomUUID } from 'node:crypto';
import { buildComfyPromptPostBody, getComfyUiBaseUrl } from '@/lib/comfyui/client';
import {
  COMFY_PROMPT_LOST_MESSAGE,
  getComfyUiPromptStatus,
  type ComfyPromptStatus,
} from '@/lib/comfyui/status';
import type { ComfyUiRuntimeConfig } from '@/lib/comfyui/config';
import {
  claimJobRequeue,
  landedJobStatus,
  markJobLanded,
  markJobRequeuedAs,
  releaseJobRequeue,
  markJobSeen,
  readRunWatchState,
  requeuedJobOf,
} from '@/lib/sqlite/run-watch-jobs';
import {
  isConfiguredComfyUiAddress,
  savedEngineAddressesReadable,
} from '@/lib/server/engine-addresses';
import { readSceneRun, readSceneRuns, writeSceneRun } from '@/lib/sqlite/scene-runs';
import { addServerNotice } from '@/lib/sqlite/server-notices';
import { ownerOfRunScope, runOwnerRefusal } from '@/lib/auth/run-owner-server';
import { getStudioDb } from '@/lib/sqlite/studio-db';
import { comfyJobOwners } from '@/lib/sqlite/comfy-file-owners';
import { noteQueuedComfyJob } from '@/lib/comfyui/file-owner-server';
import { comfyReaderForOwner } from '@/lib/comfyui/file-access-server';
import { readSubmittedGraph, recordSubmittedGraph } from '@/lib/sqlite/submitted-graphs';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';
import { runTakesOut, watchRunTakes, type WatchedJob } from './run-watcher';

/** Runs older than this aren't watched (a handed run left for days is the page's to settle). */
const WATCH_RUNS_UPDATED_WITHIN_MS = 3 * 24 * 60 * 60_000;

export type RunWatchDeps = {
  status?: (promptId: string, comfyUrl?: string) => Promise<ComfyPromptStatus>;
  /** Send a graph to ComfyUI under `promptId`; the prompt id ComfyUI answers with, or null. */
  submit?: (
    graph: Record<string, unknown>,
    comfyUrl: string,
    promptId: string
  ) => Promise<string | null>;
  now?: () => number;
};

async function submitGraph(
  graph: Record<string, unknown>,
  comfyUrl: string,
  promptId: string
): Promise<string | null> {
  const response = await fetch(`${comfyUrl.replace(/\/+$/, '')}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(
      buildComfyPromptPostBody({ prompt: graph, clientId: 'castcut-run-watch', promptId })
    ),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as { prompt_id?: unknown } | null;
  return typeof body?.prompt_id === 'string' && body.prompt_id ? body.prompt_id : null;
}

function jobOf(status: ComfyPromptStatus): WatchedJob | null {
  if (status.status === 'pending' || status.status === 'running') return { state: 'queued' };
  if (status.status === 'completed') return { state: 'done', outputs: status };
  if (status.status === 'error')
    return status.statusMessage === COMFY_PROMPT_LOST_MESSAGE
      ? { state: 'unknown' }
      : { state: 'failed', message: status.statusMessage ?? 'error' };
  // ComfyUI didn't answer: nothing is decided about this job now.
  return null;
}

/**
 * A job ComfyUI lost (a restart, a cleared queue) queued again from the graph it was sent — once
 * per job (claimJobRequeue). Its new id is recorded, so watchedPromptStatus follows it: a take
 * waited for by its first id lands where it was waited for. The new id, or null. A job sent to a
 * ComfyUI this server isn't configured with now stays lost: it isn't sent there or anywhere else.
 */
export async function requeueLostJob(
  promptId: string,
  /** The run it is for, and the run's scope ("user:<id>", or "global"): whose account it is. */
  owner: { runId: string; sceneId: string; scope: string },
  deps: Pick<RunWatchDeps, 'submit' | 'now'> = {}
): Promise<string | null> {
  const now = deps.now?.() ?? Date.now();
  const graph = readSubmittedGraph(promptId);
  if (!graph) return null;
  if (graph.comfyUrl && !isConfiguredComfyUiAddress(graph.comfyUrl)) {
    // Stays unclaimed, so the job can still be queued again once the address is set again.
    noteAddressGone(promptId, owner, graph.comfyUrl, now);
    return null;
  }
  if (!claimJobRequeue(promptId, now)) return null;
  // The run's account may no longer have ComfyUI work done for it (auth/run-owner-server.ts): the
  // claim is kept, so the job is never sent again, and the run says why.
  const refusal = runOwnerRefusal(owner.scope);
  if (refusal) {
    notSentAgain(promptId, owner, refusal, now);
    return null;
  }
  const comfyUrl = graph.comfyUrl || getComfyUiBaseUrl();
  const owners = comfyJobOwners(promptId);
  // What the job again is made from, from the graph sent (graph-job-sources-server.ts), kept
  // before it is sent under the id it is sent with. Not kept: it isn't sent.
  const sentId = randomUUID();
  const first = owners[0] ?? null;
  let recorded = false;
  let recordAgain: (id: string) => Promise<void> = async () => {};
  try {
    const { prepareGraphJobSources, recordGraphJobSources } =
      await import('@/lib/comfyui/graph-job-sources-server');
    const prepared = await prepareGraphJobSources(graph.graph, {
      comfyUrl,
      reader: comfyReaderForOwner(first),
      sounds: true,
    });
    await recordGraphJobSources(sentId, prepared, first);
    recorded = prepared.sources.length > 0 || prepared.ownCheck;
    recordAgain = id => recordGraphJobSources(id, prepared, first);
  } catch (error) {
    releaseJobRequeue(promptId);
    console.error(
      `[run-watch] ${owner.runId}: ${promptId} not queued again: its sources could not be recorded:`,
      error
    );
    return null;
  }
  const next = await (deps.submit ?? submitGraph)(graph.graph, comfyUrl, sentId).catch(() => null);
  if (!next) {
    releaseJobRequeue(promptId);
    return null;
  }
  markJobRequeuedAs(promptId, next);
  // ComfyUI ran it under another id (a build before v0.3.45 ignores `prompt_id`): its sources are
  // kept again under that id. Not kept: it isn't recorded as the owners' and its outputs get the
  // picture check.
  let sourcesKept = !recorded || next === sentId;
  if (!sourcesKept) {
    try {
      await recordAgain(next);
      sourcesKept = true;
    } catch (error) {
      console.error(
        `[run-watch] ${owner.runId}: ComfyUI ran ${promptId} again as ${next}, not ${sentId}, and its sources could not be recorded under it; its result waits for the picture check:`,
        error
      );
    }
  }
  // The job again is the same owners' (the owner rule: comfy-file-owners.ts).
  if (sourcesKept) for (const who of owners) await noteQueuedComfyJob(next, comfyUrl, who);
  // The same job for the same scene: it keeps what is known of its rating.
  recordSubmittedGraph({
    promptId: next,
    comfyUrl,
    model: graph.model,
    graph: graph.graph,
    scene: { repeatOf: promptId },
    now,
  });
  markJobSeen(next, { runId: owner.runId, sceneId: owner.sceneId, comfyUrl }, now);
  console.info(`[run-watch] ${owner.runId}: ${promptId} was lost — queued again as ${next}`);
  return next;
}

/** RUN_LOG_MAX (day/scene-run.ts, Play's): the newest log lines a run keeps. */
const RUN_LOG_KEPT = 200;

type TakeOwner = { runId: string; sceneId: string; scope: string };

/** A lost job not sent again for its account: said once in the server's log and in the run's record. */
function notSentAgain(promptId: string, owner: TakeOwner, why: string, now: number) {
  const detail = `ComfyUI lost ${promptId}; not queued again: ${why}.`;
  console.warn(`[run-watch] ${owner.runId} (${owner.scope}): ${detail}`);
  noteInRun(owner, detail, now);
}

/** Take and reason said by this process already: a page that saves its copy of the run drops the line. */
const addressGoneNoted = new Set<string>();

/**
 * A take on a ComfyUI address this server isn't configured with isn't asked about or sent again.
 * Said in the app as a notice, once per run and reason, to the run's account; and once per take
 * and reason in the run's record on the server, which the page doesn't read. Neither names the
 * address (that is in the server's log).
 */
function noteAddressGone(promptId: string, owner: TakeOwner, comfyUrl: string, now: number) {
  const unreadable = !savedEngineAddressesReadable();
  const noted = `${promptId}:${unreadable ? 'unreadable' : 'unset'}`;
  if (addressGoneNoted.has(noted)) return;
  addressGoneNoted.add(noted);
  const run = readSceneRun(owner.scope, owner.runId) as { label?: unknown; log?: unknown } | null;
  const label = typeof run?.label === 'string' ? run.label.trim() : '';
  addServerNotice({
    key: `run-watch-address:${owner.scope}:${owner.runId}:${unreadable ? 'unreadable' : 'unset'}`,
    owner: ownerOfRunScope(owner.scope),
    title: `Some takes of ${label ? `the run “${label}”` : 'this run'} aren’t followed: ${
      unreadable
        ? 'the saved engine addresses can’t be read.'
        : 'their ComfyUI address is no longer set in Settings.'
    }`,
    body: unreadable
      ? 'Set the address where Castcut is started (COMFYUI_API_URL or COMFYUI_POOL), and Castcut looks for them again.'
      : 'Add it there again and Castcut looks for them again.',
    tone: 'danger',
  });
  const detail = unreadable
    ? `Take ${promptId} isn’t followed: the saved engine addresses can’t be read.`
    : `Take ${promptId} isn’t followed: its ComfyUI address is no longer set in Settings. Add it there again and Castcut looks for the take again.`;
  if (Array.isArray(run?.log) && run.log.some(entry => entry?.detail === detail)) return;
  console.warn(`[run-watch] ${owner.runId} (${owner.scope}): ${detail} (${comfyUrl})`);
  noteInRun(owner, detail, now);
}

function noteInRun(owner: TakeOwner, detail: string, now: number) {
  try {
    const run = readSceneRun(owner.scope, owner.runId) as
      (Record<string, unknown> & { log?: unknown; updatedAt: number }) | null;
    if (!run) return;
    const log = Array.isArray(run.log) ? run.log : [];
    const at = Math.max(now, run.updatedAt + 1);
    writeSceneRun(owner.scope, {
      ...run,
      log: [...log, { at, sceneId: owner.sceneId, event: 'failed', detail }].slice(-RUN_LOG_KEPT),
      updatedAt: at,
    });
  } catch (error) {
    console.error(`[run-watch] ${owner.runId}: could not note this in the run: ${detail}`, error);
  }
}

export type RunWatchTick = { watched: number; landed: number; requeued: number };

export async function tickRunWatcher(deps: RunWatchDeps = {}): Promise<RunWatchTick> {
  const tick: RunWatchTick = { watched: 0, landed: 0, requeued: 0 };
  if (!isServerStorageEnabled()) return tick;
  const now = deps.now?.() ?? Date.now();
  const status =
    deps.status ?? ((id, url) => getComfyUiPromptStatus(id, url ? { apiUrl: url } : undefined));
  const submit = deps.submit ?? submitGraph;
  const scopes = (
    getStudioDb().prepare('SELECT DISTINCT scope FROM scene_runs').all() as Array<{ scope: string }>
  ).map(row => row.scope);
  // Each run with its scope: whose account a job queued again is for.
  const watched = scopes
    .flatMap(scope => readSceneRuns(scope).map(run => ({ scope, run })))
    .filter(
      ({ run }) => run.state === 'handed' && now - run.updatedAt < WATCH_RUNS_UPDATED_WITHIN_MS
    );
  const takes = watched.flatMap(({ scope, run }) =>
    runTakesOut(run).map(take => ({ ...take, scope }))
  );
  if (!takes.length) return tick;
  const state = readRunWatchState(takes.map(take => take.promptId));
  // Each take's job now (through its re-queues), asked once.
  const jobs = new Map<string, WatchedJob>();
  const statuses = new Map<string, ComfyPromptStatus>();
  for (const take of takes) {
    let id = take.promptId;
    for (let hops = 0; state.requeued.has(id) && hops < 8; hops += 1) id = state.requeued.get(id)!;
    if (jobs.has(id) || state.landed.has(id)) continue;
    const comfyUrl = readSubmittedGraph(id)?.comfyUrl;
    if (comfyUrl && !isConfiguredComfyUiAddress(comfyUrl)) {
      noteAddressGone(id, take, comfyUrl, now);
      continue;
    }
    try {
      const answer = await status(id, comfyUrl);
      const job = jobOf(answer);
      if (!job) continue;
      jobs.set(id, job);
      statuses.set(id, answer);
      tick.watched += 1;
      if (job.state === 'queued' || job.state === 'done')
        markJobSeen(id, { runId: take.runId, sceneId: take.sceneId, comfyUrl }, now);
    } catch {
      // ComfyUI unreachable: this job waits for the next tick.
    }
  }
  const seen = new Set([
    ...state.seen,
    ...[...jobs].filter(([, job]) => job.state !== 'unknown').map(([id]) => id),
  ]);
  for (const id of state.cancelled) seen.delete(id);
  // Run by run, so each re-queue knows its run's scope.
  const actions = watched.flatMap(({ scope, run }) =>
    watchRunTakes({
      runs: [run],
      // A job ComfyUI didn't answer about is waited for.
      job: id => jobs.get(id) ?? { state: 'queued' },
      requeued: state.requeued,
      landed: state.landed,
      seen,
    }).map(action => ({ ...action, scope }))
  );
  for (const action of actions) {
    if (action.kind === 'land') {
      markJobLanded(action.promptId, statuses.get(action.promptId), now);
      tick.landed += 1;
    } else if (action.kind === 'requeue') {
      const next = await requeueLostJob(action.promptId, action, { submit, now: () => now });
      if (next) tick.requeued += 1;
    }
  }
  return tick;
}

/**
 * A job's status as the browser should see it: the job it was queued again as (under its own
 * id, so the take lands where it was waited for), or the result the watch kept for one ComfyUI
 * has since forgotten.
 */
export async function watchedPromptStatus(
  promptId: string,
  runtime?: ComfyUiRuntimeConfig,
  ask: (
    promptId: string,
    runtime?: ComfyUiRuntimeConfig
  ) => Promise<ComfyPromptStatus> = getComfyUiPromptStatus
): Promise<ComfyPromptStatus> {
  const next = requeuedJobOf(promptId);
  const asked = next ?? promptId;
  const url = next ? readSubmittedGraph(next)?.comfyUrl : undefined;
  const status = await ask(asked, url ? { apiUrl: url } : runtime);
  if (status.status === 'error' && status.statusMessage === COMFY_PROMPT_LOST_MESSAGE) {
    // A run records a take's landing under the id it waited for, the first one.
    const kept = (landedJobStatus(asked) ?? landedJobStatus(promptId)) as ComfyPromptStatus | null;
    if (kept?.status === 'completed') return { ...kept, promptId };
  }
  return next ? { ...status, promptId } : status;
}
