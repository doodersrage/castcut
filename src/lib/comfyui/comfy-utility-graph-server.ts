/**
 * Server-only helpers for small "utility" ComfyUI graphs — a few nodes run to measure a
 * finished still (pose detection, face similarity), not to render one.
 *
 * Nodes are discovered through `/object_info` (so a missing node pack is reported, not
 * crashed on), widgets are filled from their declared defaults, the graph jumps the queue, and
 * its history entry is deleted afterwards so checks never show up as gallery items.
 */

import { randomUUID } from 'node:crypto';
import { readEditEncoderImageSlots } from '@/lib/comfyui/object-info';
import { QWEN_EDIT_ENCODER_IMAGE_SLOTS } from '@/lib/workflow/load-image-bindings';
import {
  capQwenEditEncoderImageInputs,
  qwenEditEncoderCapNotes,
} from '@/lib/workflow/lightning-qwen-edit-queue';
import { uploadComfyInputContent } from '@/lib/comfyui/comfy-input-upload-server';
import { castcutPngPrompt } from '@/lib/castcut/routes-server';
import { checkQueueNumber } from '@/lib/comfyui/comfy-model-batch';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { deleteComfyUiHistoryItems } from '@/lib/comfyui/status';
import { extractImagesFromOutputs } from '@/lib/comfyui/outputs';
import {
  currentComfyOwner,
  noteComfyJobOutputs,
  noteQueuedComfyJob,
} from '@/lib/comfyui/file-owner-server';
import { currentComfyReader } from '@/lib/comfyui/graph-file-access-server';
import { parseTextChunks } from '@/lib/history/png-metadata';
import { RequestAbandonedError, throwIfAbandoned } from '@/lib/server/request-abort';
import { honoursTargetedInterrupt, readComfyVersion } from '@/lib/comfyui/targeted-interrupt';
import { COMFY_RUN_READ_MS } from '@/lib/comfyui/read-limits';
import { noteToolJob } from '@/lib/sqlite/tool-jobs';

type NodeInputSpec = [unknown, Record<string, unknown>?];

export type ComfyNodeInfo = {
  input?: {
    required?: Record<string, NodeInputSpec>;
    optional?: Record<string, NodeInputSpec>;
  };
  output?: string[];
};

export type ComfyImageRef = { filename: string; subfolder: string; type: string };

export type ComfyHistoryEntry = {
  outputs?: Record<string, Record<string, unknown[] | undefined>>;
  status?: {
    status_str?: string;
    completed?: boolean;
    /**
     * `[event, data]` pairs; an `execution_error` carries the node's exception message, an
     * `execution_cached` the nodes ComfyUI answered from its cache.
     */
    messages?: Array<[string, { exception_message?: unknown; nodes?: unknown } | undefined]>;
  };
};

/** Whether ComfyUI answered some of the run's nodes from its cache (they ran on an earlier job). */
export function comfyRanFromCache(entry: ComfyHistoryEntry): boolean {
  const cached = entry.status?.messages?.find(message => message?.[0] === 'execution_cached');
  const nodes = cached?.[1]?.nodes;
  return Array.isArray(nodes) && nodes.length > 0;
}

/**
 * The graph with an input ComfyUI ignores when it runs a node but counts in its cache key
 * (`castcut_uncache`) on every node but the model loaders: they run again — and report their
 * output again — while the loaders stay cached.
 */
export function uncachedComfyPrompt(
  prompt: Record<string, unknown>,
  token: string
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, raw] of Object.entries(prompt)) {
    const node = raw as { class_type?: unknown; inputs?: Record<string, unknown> } | null;
    const loader = typeof node?.class_type === 'string' && /Loader$/.test(node.class_type);
    out[id] =
      node && typeof node === 'object' && !loader
        ? { ...node, inputs: { ...(node.inputs ?? {}), castcut_uncache: token } }
        : raw;
  }
  return out;
}

/** The exception message of a failed run, if ComfyUI recorded one. */
export function comfyRunErrorMessage(entry: ComfyHistoryEntry): string {
  const error = entry.status?.messages?.find(message => message?.[0] === 'execution_error');
  const text = error?.[1]?.exception_message;
  return typeof text === 'string' ? text.trim().slice(0, 200) : '';
}

/**
 * A node lookup ComfyUI answered: the node found, or confirmed absent (a good /object_info answer
 * without it). A lookup ComfyUI didn't answer (a timeout, an error, a non-OK answer) is never
 * cached: cached as "no node", one slow read made every later check say the node was missing
 * until the app restarted (#294).
 */
const nodeCache = new Map<
  string,
  { node: string; info: ComfyNodeInfo; at: number } | { missing: true; at: number }
>();
const NODE_CACHE_MS = 5 * 60 * 1000;

export function comfyBaseUrl(comfyUrl?: string): string {
  return getComfyUiBaseUrl(stripEmptyComfyUiRuntime({ apiUrl: comfyUrl })).replace(/\/+$/, '');
}

/**
 * A node lookup: `found`, `missing` (ComfyUI answered, and has none of the candidates) or
 * `unknown` (ComfyUI couldn't be asked: slow, unreachable or a bad answer), with why.
 */
export type ComfyNodeCheck =
  | { state: 'found'; node: string; info: ComfyNodeInfo }
  | { state: 'missing' }
  | { state: 'unknown'; why: string };

/** Why a lookup couldn't be answered, in words for a take or a message. */
function nodeLookupFailure(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') return 'ComfyUI was slow to answer';
  return 'ComfyUI couldn’t be reached';
}

/**
 * First installed node among `candidates` (cached per host), confirmed missing, or unknown when
 * ComfyUI couldn't be asked. `fresh` skips the cache (the readiness check, right after a pack
 * install) and refreshes it for the real checks. Only answers are cached, never `unknown`.
 */
export async function checkComfyNode(
  baseUrl: string,
  candidates: readonly string[],
  options?: { fresh?: boolean }
): Promise<ComfyNodeCheck> {
  const key = `${baseUrl}::${candidates.join('|')}`;
  const cached = nodeCache.get(key);
  if (!options?.fresh && cached && Date.now() - cached.at < NODE_CACHE_MS) {
    return 'missing' in cached
      ? { state: 'missing' }
      : { state: 'found', node: cached.node, info: cached.info };
  }
  let unknown: string | null = null;
  for (const node of candidates) {
    try {
      const response = await fetch(`${baseUrl}/object_info/${node}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        unknown ??= `ComfyUI answered ${response.status}`;
        continue;
      }
      let payload: Record<string, ComfyNodeInfo>;
      try {
        payload = (await response.json()) as Record<string, ComfyNodeInfo>;
      } catch (error) {
        const name = error instanceof Error ? error.name : '';
        unknown ??=
          name === 'TimeoutError' || name === 'AbortError'
            ? nodeLookupFailure(error)
            : 'ComfyUI’s answer couldn’t be read';
        continue;
      }
      const info = payload?.[node];
      if (info?.input?.required) {
        nodeCache.set(key, { node, info, at: Date.now() });
        return { state: 'found', node, info };
      }
    } catch (error) {
      unknown ??= nodeLookupFailure(error);
    }
  }
  if (unknown) return { state: 'unknown', why: unknown };
  nodeCache.set(key, { missing: true, at: Date.now() });
  return { state: 'missing' };
}

/**
 * First installed node among `candidates`, or null — when it is missing and when ComfyUI couldn't
 * be asked (checkComfyNode tells them apart).
 */
export async function resolveComfyNode(
  baseUrl: string,
  candidates: readonly string[],
  options?: { fresh?: boolean }
): Promise<{ node: string; info: ComfyNodeInfo } | null> {
  return foundComfyNode(await checkComfyNode(baseUrl, candidates, options));
}

/** The node a check found, or null. */
export function foundComfyNode(
  check: ComfyNodeCheck
): { node: string; info: ComfyNodeInfo } | null {
  return check.state === 'found' ? { node: check.node, info: check.info } : null;
}

/** Why the first of `checks` ComfyUI couldn't answer was unknown; null when all were answered. */
export function comfyNodeCheckUnknown(checks: readonly ComfyNodeCheck[]): string | null {
  for (const check of checks) if (check.state === 'unknown') return check.why;
  return null;
}

/** A node lookup ComfyUI didn't answer, in words: "couldn’t check ComfyUI for X: why". */
export function comfyNodeUncheckedText(what: string, why: string): string {
  return `couldn’t check ComfyUI for ${what}: ${why}`;
}

/**
 * The reason a check can't run for want of a node: `missing` when ComfyUI answered without it,
 * "Couldn’t check ComfyUI for `what`: why." when any of `checks` went unanswered — never
 * "not installed" for a slow ComfyUI (#294).
 */
export function comfyNodeAbsentReason(
  checks: ComfyNodeCheck | readonly ComfyNodeCheck[],
  what: string,
  missing: string
): string {
  const why = comfyNodeCheckUnknown(Array.isArray(checks) ? checks : [checks as ComfyNodeCheck]);
  return why ? `Couldn’t check ComfyUI for ${what}: ${why}.` : missing;
}

/** A combo widget's options: `[[…options]]` (older ComfyUI) or `["COMBO", { options }]`. */
function comboOptions(spec: NodeInputSpec | undefined): unknown[] | null {
  const [type, config] = spec ?? [];
  if (Array.isArray(type)) return type;
  const options = (config as { options?: unknown } | undefined)?.options;
  return type === 'COMBO' && Array.isArray(options) ? options : null;
}

/**
 * Fill every required input: links for the named sockets, declared defaults (or the first
 * option) for widgets, then any overrides whose widget actually exists on this node version —
 * required or optional. Optional widgets left alone are not sent (the node's own defaults
 * apply); an override on one is: DWPose's detect_body / detect_hand / detect_face are optional,
 * and dropping them ran the detector on its Python defaults (hands and face on).
 */
export function fillComfyNodeInputs(
  info: ComfyNodeInfo,
  links: Record<string, [string, number]>,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const inputs: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(info.input?.required ?? {})) {
    const [type, config] = spec ?? [];
    if (links[name]) {
      inputs[name] = links[name];
    } else if (config && 'default' in config) {
      inputs[name] = config.default;
    } else if (Array.isArray(type) && type.length > 0) {
      inputs[name] = type[0];
    }
  }
  for (const [name, value] of Object.entries(overrides)) {
    const spec = info.input?.required?.[name] ?? info.input?.optional?.[name];
    if (!spec) continue;
    const options = comboOptions(spec);
    // Only pick an option the node actually offers.
    if (!options || options.includes(value)) {
      inputs[name] = value;
    }
  }
  return inputs;
}

/** Pull filename / subfolder / type out of a `/api/comfyui/view?…` or Comfy `/view?…` URL. */
export function parseComfyViewRef(imageUrl: string): ComfyImageRef | null {
  try {
    const url = new URL(imageUrl, 'http://local');
    const filename = url.searchParams.get('filename')?.trim();
    if (!filename) return null;
    return {
      filename,
      subfolder: url.searchParams.get('subfolder')?.trim() ?? '',
      type: url.searchParams.get('type')?.trim() || 'output',
    };
  } catch {
    return null;
  }
}

/**
 * LoadImage only reads the input folder: copy an output/temp image there first. The copy follows
 * the picture (held while that is), recorded before it is sent: so it is read and uploaded here,
 * not copied by ComfyUI, whose name for it is known only afterwards.
 */
export async function stageComfyImageAsInput(
  baseUrl: string,
  ref: ComfyImageRef,
  prefix: string
): Promise<string> {
  if (ref.type === 'input') {
    return ref.subfolder ? `${ref.subfolder}/${ref.filename}` : ref.filename;
  }
  const params = new URLSearchParams({
    filename: ref.filename,
    subfolder: ref.subfolder,
    type: ref.type,
  });
  const view = await fetch(`${baseUrl}/view?${params.toString()}`, {
    signal: AbortSignal.timeout(20000),
  });
  if (!view.ok) {
    throw new Error(`Could not read the image from ComfyUI (HTTP ${view.status}).`);
  }
  const bytes = new Uint8Array(await view.arrayBuffer());
  const extension = /\.[A-Za-z0-9]{1,5}$/.exec(ref.filename)?.[0] ?? '.png';
  try {
    // Named by content: checking the same still twice reuses the copy already staged.
    const staged = await uploadComfyInputContent({
      baseUrl,
      bytes,
      filename: `${prefix}${extension}`,
      mimeType: view.headers.get('content-type') || undefined,
      timeoutMs: 30000,
      madeFrom: {
        sources: { url: `/api/comfyui/view?${params.toString()}`, bytes, readFrom: null },
      },
    });
    return staged.subfolder ? `${staged.subfolder}/${staged.name}` : staged.name;
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') {
      throw new Error(`ComfyUI upload for ${prefix} failed (HTTP ${status}).`);
    }
    throw error;
  }
}

/** A link on an edit encoder's `imageN` past core's count (only then is the install asked). */
function hasEditEncoderPicturePast(prompt: Record<string, unknown>): boolean {
  return Object.values(prompt).some(node => {
    const { class_type: type, inputs } = (node ?? {}) as {
      class_type?: string;
      inputs?: Record<string, unknown>;
    };
    const limit = type ? QWEN_EDIT_ENCODER_IMAGE_SLOTS[type] : undefined;
    return (
      limit !== undefined &&
      Object.keys(inputs ?? {}).some(key => Number(/^image(\d+)$/.exec(key)?.[1] ?? 0) > limit)
    );
  });
}

/**
 * A utility job someone stopped in ComfyUI (its history says `execution_interrupted`): not a
 * failure of the graph, so a caller can stop where it is instead of trying something else at once.
 */
export class ComfyJobInterruptedError extends Error {
  constructor(label: string) {
    super(`${label} was stopped in ComfyUI.`);
    this.name = 'ComfyJobInterruptedError';
  }
}

export function isComfyJobInterrupted(error: unknown): error is ComfyJobInterruptedError {
  return error instanceof Error && error.name === 'ComfyJobInterruptedError';
}

function comfyRanInterrupted(entry: ComfyHistoryEntry): boolean {
  const messages = entry.status?.messages;
  return (
    Array.isArray(messages) &&
    messages.some(message => Array.isArray(message) && message[0] === 'execution_interrupted')
  );
}

/**
 * Queue a utility graph at the front, poll history until `read` finds its result (or the run
 * completes without one), then delete the history entry.
 */
export async function runComfyUtilityGraph<T>(input: {
  baseUrl: string;
  prompt: Record<string, unknown>;
  label: string;
  read: (entry: ComfyHistoryEntry) => T | undefined;
  timeoutMs?: number;
  /**
   * `check`: a few seconds of work that loads no diffusion model (DWPose, a face probe) — it
   * runs right after the current job, ahead of every front job (checkQueueNumber). Default
   * `front`: ahead of pending renders, like the app's singles. `queue`: at the back, after what is
   * already waiting (long jobs such as Make it 30 s, so they do not hold up queued renders).
   */
  priority?: 'check' | 'front' | 'queue';
  /**
   * Aborting (the request's page went away, a job cancelled) takes this prompt — only this one,
   * by its id — off ComfyUI's queue, or interrupts it if it is the one running, stops polling,
   * and throws RequestAbandonedError. Aborted before queueing, nothing is queued.
   */
  signal?: AbortSignal;
  /**
   * For a result the server records something about (scene-master's adult-hold link): once
   * aborted and cancelled, the run's history is read again, and a result ComfyUI already wrote
   * is returned instead of throwing. When the prompt could not be taken off (an older ComfyUI
   * left it running), it is waited for until the deadline, for the same reason.
   */
  keepResultOnAbort?: boolean;
  /** Internal: this is the run again past ComfyUI's cache (once). */
  uncached?: boolean;
  /** Told the prompt id once ComfyUI queued it (a Scene run names it to the Queue page). */
  onQueued?: (promptId: string) => void;
}): Promise<{ result: T } | { result: undefined; completed: true }> {
  const { baseUrl, label } = input;
  throwIfAbandoned(input.signal, label);
  // No picture link on an edit encoder input this ComfyUI's node lacks (ComfyUI fails the job on
  // one). The utility graphs (relight, reframe, Face finish) wire image1–image2 only, so nothing
  // is expected here; anything taken off is said in the server log.
  if (hasEditEncoderPicturePast(input.prompt)) {
    const check = await checkComfyNode(baseUrl, Object.keys(QWEN_EDIT_ENCODER_IMAGE_SLOTS));
    // Answered (found, or ComfyUI said it has no such node): the list was read; unknown: not.
    const declared =
      check.state === 'found'
        ? readEditEncoderImageSlots({ [check.node]: check.info as unknown })
        : check.state === 'missing'
          ? {}
          : null;
    const notes = qwenEditEncoderCapNotes(capQwenEditEncoderImageInputs(input.prompt, declared));
    if (notes.length > 0) console.warn(`[${label}] ${notes.join(' ')}`);
  }
  // What the job is made from, kept against the id it is sent with before the send (as
  // queuePromptToComfyUi does: graph-job-sources-server.ts), so its outputs follow each source's
  // holds when noteComfyJobOutputs records them. Not kept: nothing is sent.
  const owner = await currentComfyOwner();
  const { prepareGraphJobSources, recordGraphJobSources } =
    await import('@/lib/comfyui/graph-job-sources-server');
  const jobSources = await prepareGraphJobSources(input.prompt, {
    comfyUrl: baseUrl,
    reader: await currentComfyReader(),
    sounds: true,
  });
  const sentId = randomUUID();
  try {
    await recordGraphJobSources(sentId, jobSources, owner);
  } catch (error) {
    console.error(`[${label}] a job's sources could not be recorded:`, error);
    throw new Error(`${label} not sent: what it is made from could not be recorded.`);
  }
  const queued = await fetch(`${baseUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // Jump pending renders: a check is a few seconds of work and should not wait for them.
    body: JSON.stringify({
      prompt: input.prompt,
      prompt_id: sentId,
      client_id: `castcut-${label}`,
      ...(input.priority === 'check'
        ? { number: checkQueueNumber() }
        : input.priority === 'queue'
          ? {}
          : { front: true }),
    }),
    // Not the request's signal: aborted mid-send, ComfyUI may queue the prompt without our
    // learning its id, and it could not be taken off again. It is cancelled once queued.
    signal: AbortSignal.timeout(15000),
  });
  if (!queued.ok) {
    const text = await queued.text().catch(() => '');
    throw new Error(`${label} queue failed (HTTP ${queued.status}) ${text.slice(0, 160)}`);
  }
  const { prompt_id: promptId } = (await queued.json()) as { prompt_id?: string };
  if (!promptId) {
    throw new Error(`${label} queue returned no prompt id.`);
  }
  // ComfyUI ran it under another id (a build before v0.3.45 ignores `prompt_id`): its sources are
  // kept again under that id. Not kept: the job isn't recorded as the owner's, so its outputs stay
  // untraced and get the picture check.
  let sourcesKept =
    promptId === sentId || (jobSources.sources.length === 0 && !jobSources.ownCheck);
  if (!sourcesKept) {
    try {
      await recordGraphJobSources(promptId, jobSources, owner);
      sourcesKept = true;
    } catch (error) {
      console.error(
        `[${label}] ComfyUI ran the job as ${promptId}, not ${sentId}, and its sources could not be recorded under it; its result waits for the picture check:`,
        error
      );
    }
  }
  // Whose job this is, and (below) whose its outputs are: the owner rule (comfy-file-owners.ts).
  if (sourcesKept) await noteQueuedComfyJob(promptId, baseUrl, owner);
  input.onQueued?.(promptId);
  const deadline = Date.now() + (input.timeoutMs ?? 180_000);
  const readHistory = async (): Promise<ComfyHistoryEntry | undefined> => {
    const response = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
      signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (!response?.ok) return undefined;
    const payload = (await response.json().catch(() => ({}))) as Record<string, ComfyHistoryEntry>;
    return payload[promptId];
  };
  const noteOutputs = (entry: ComfyHistoryEntry) => {
    const files = extractImagesFromOutputs(entry.outputs as Record<string, unknown> | undefined);
    // Only for a result that is kept: a check's preview, or its words alone, needs no row, and each
    // row has what files need worked out again (sqlite/db-changes.ts).
    if (sourcesKept && files.some(file => file.type !== 'temp')) noteToolJob(promptId);
    noteComfyJobOutputs(promptId, files);
  };
  /** After the cancel: what ComfyUI wrote anyway, read once (or waited for, if still queued). */
  const resultAfterCancel = async (stillQueued: boolean): Promise<{ result: T } | null> => {
    do {
      const entry = await readHistory();
      if (entry) {
        const result = entry.status?.status_str === 'error' ? undefined : input.read(entry);
        if (result !== undefined) {
          noteOutputs(entry);
        }
        return result !== undefined ? { result } : null;
      }
      if (!stillQueued) return null;
      await new Promise(resolve =>
        setTimeout(resolve, utilityPollMsOverride ?? DEFAULT_UTILITY_POLL_MS)
      );
    } while (Date.now() < deadline);
    return null;
  };
  const stopIfAbandoned = async (): Promise<{ result: T } | undefined> => {
    if (!input.signal?.aborted) return undefined;
    const cancelled = await cancelComfyPrompt(baseUrl, promptId, label);
    if (input.keepResultOnAbort) {
      const kept = await resultAfterCancel(cancelled.stillQueued);
      if (kept) return kept;
    }
    throw new RequestAbandonedError(label);
  };
  try {
    while (Date.now() < deadline) {
      const keptBefore = await stopIfAbandoned();
      if (keptBefore) return keptBefore;
      await waitOrAbort(utilityPollMsOverride ?? DEFAULT_UTILITY_POLL_MS, input.signal);
      const keptAfterWait = await stopIfAbandoned();
      if (keptAfterWait) return keptAfterWait;
      // A ComfyUI busy loading a big model can stall a request past 8 s: try again, not fail.
      const response = await fetch(`${baseUrl}/history/${encodeURIComponent(promptId)}`, {
        signal: input.signal
          ? AbortSignal.any([input.signal, AbortSignal.timeout(8000)])
          : AbortSignal.timeout(8000),
      }).catch(() => null);
      const keptAfterRead = await stopIfAbandoned();
      if (keptAfterRead) return keptAfterRead;
      if (!response?.ok) continue;
      const payload = (await response.json()) as Record<string, ComfyHistoryEntry>;
      const entry = payload[promptId];
      if (!entry) continue;
      if (entry.status?.status_str === 'error') {
        // Stopped in ComfyUI (Interrupt queue, or its own page): said apart from a failure.
        if (comfyRanInterrupted(entry)) throw new ComfyJobInterruptedError(label);
        const detail = comfyRunErrorMessage(entry);
        throw new Error(
          `${label} failed in ComfyUI — ${detail ? `${detail} (` : ''}check the ComfyUI log${detail ? ')' : ''}.`
        );
      }
      const result = input.read(entry);
      if (result !== undefined || entry.status?.completed) {
        noteOutputs(entry);
      }
      if (result !== undefined) {
        return { result };
      }
      if (entry.status?.completed) {
        // The same graph again (the same still read twice) is answered from ComfyUI's cache,
        // and a cached node reports no output: run it once more past the cache.
        if (!input.uncached && comfyRanFromCache(entry)) {
          return runComfyUtilityGraph({
            ...input,
            prompt: uncachedComfyPrompt(input.prompt, randomUUID()),
            uncached: true,
            timeoutMs: Math.max(30_000, deadline - Date.now()),
          });
        }
        return { result: undefined, completed: true };
      }
    }
    throw new Error(`${label} timed out waiting for ComfyUI.`);
  } finally {
    void deleteComfyUiHistoryItems(baseUrl, [promptId]);
  }
}

const DEFAULT_UTILITY_POLL_MS = 800;
let utilityPollMsOverride: number | undefined;

/** Test hook: shorten polling waits inside {@link runComfyUtilityGraph} without touching callers. */
export function setComfyUtilityPollMsForTest(ms: number | undefined): void {
  utilityPollMsOverride = ms;
}

/** Waits `ms`, or less when `signal` aborts first. Never throws. */
function waitOrAbort(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * Take a prompt off ComfyUI's queue by its id, and stop it if it is the one running — but only
 * on a ComfyUI that honours `/interrupt {prompt_id}` (targeted-interrupt.ts: v0.3.57 or newer).
 * An older or unknown ComfyUI interrupts whatever is running whatever the body says, which could
 * be the owner's own job: there the app's running prompt is left to finish (and said so in the
 * log). Nothing else in the queue is touched. Best-effort; `stillQueued` is whether the prompt was
 * still in ComfyUI's queue afterwards (true when that could not be read).
 */
export async function cancelComfyPrompt(
  baseUrl: string,
  promptId: string,
  label = 'prompt'
): Promise<{ stillQueued: boolean; leftRunning: boolean }> {
  const post = (route: string, body: unknown) =>
    fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
  const readQueue = () =>
    fetch(`${baseUrl}/queue`, { signal: AbortSignal.timeout(COMFY_RUN_READ_MS) })
      .then(response =>
        response.ok
          ? (response.json() as Promise<{
              queue_running?: unknown[][];
              queue_pending?: unknown[][];
            }>)
          : null
      )
      .catch(() => null);
  const has = (list: unknown[][] | undefined) =>
    Boolean(list?.some(item => Array.isArray(item) && item[1] === promptId));
  await post('/queue', { delete: [promptId] });
  const queue = await readQueue();
  let leftRunning = false;
  if (!queue) {
    // Not known to be running, nor known not to be: never interrupted blind, and said so.
    leftRunning = true;
    console.info(
      `[comfyui] ${label} (${promptId}): ComfyUI's queue couldn't be read, so it was not ` +
        'interrupted; if it was running it will finish.'
    );
  } else if (has(queue.queue_running)) {
    const version = await readComfyVersion(baseUrl);
    if (honoursTargetedInterrupt(version)) {
      await post('/interrupt', { prompt_id: promptId });
    } else {
      leftRunning = true;
      console.info(
        `[comfyui] ${label} (${promptId}) left to finish: this ComfyUI (${version ?? 'version unknown'}) ` +
          `would stop whatever is running on /interrupt, not only this prompt.`
      );
    }
  }
  const after = await readQueue();
  const stillQueued = after ? has(after.queue_running) || has(after.queue_pending) : true;
  return { stillQueued, leftRunning };
}

/** The API graph ComfyUI embedded in an output PNG (`prompt` text chunk), or null. */
export async function readComfyImageGraph(
  baseUrl: string,
  ref: ComfyImageRef
): Promise<Record<string, unknown> | null> {
  // With the Castcut pack only the text chunk comes back, not the ~1.5 MB picture.
  let text = await castcutPngPrompt(baseUrl, ref);
  if (text === undefined) {
    const params = new URLSearchParams({
      filename: ref.filename,
      subfolder: ref.subfolder,
      type: ref.type,
    });
    const response = await fetch(`${baseUrl}/view?${params.toString()}`, {
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    text = parseTextChunks(await response.arrayBuffer()).prompt ?? null;
  }
  try {
    const graph = text ? (JSON.parse(text) as unknown) : null;
    return graph && typeof graph === 'object' ? (graph as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Castcut's Whisper node (comfyui-nodes/castcut 1.8.0). */
export const COMFY_TRANSCRIBE_NODE = 'CastcutTranscribe';

/** Why a clip couldn't be heard for want of the transcribe node: missing, or not checked. */
export function transcribeNodeWhy(check: ComfyNodeCheck): string {
  return check.state === 'unknown'
    ? comfyNodeUncheckedText('its Whisper (transcribe) node', check.why)
    : 'ComfyUI has no Whisper (transcribe) node';
}

/**
 * Whether a transcript is Whisper stuck on one word ("people people people …", #376), not what a
 * clip said: at least 12 words, at most 3 different ones, and one of them most of the text. A
 * Whisper in a bad state answered that for every clip, and it was read as the clip's words.
 */
export function transcriptLooksStuck(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  if (words.length < 12) return false;
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  const top = Math.max(...counts.values());
  return counts.size <= 3 && top / words.length >= 0.6;
}

/**
 * What a clip says — `file`, a video already in ComfyUI's input folder — transcribed on ComfyUI
 * by CastcutTranscribe (Whisper). Null when the node is missing, the run fails, the node flags its
 * answer as garbled (castcut_unheard), or Whisper is stuck on one word (transcriptLooksStuck,
 * #376): couldn't be heard, never its words; '' when it is silent.
 */
export async function transcribeInComfy(baseUrl: string, file: string): Promise<string | null> {
  if (!(await resolveComfyNode(baseUrl, [COMFY_TRANSCRIBE_NODE]))) return null;
  const run = await runComfyUtilityGraph<{ text: string; unheard?: string }>({
    baseUrl,
    label: 'transcribe',
    priority: 'front',
    timeoutMs: 5 * 60_000,
    prompt: {
      hear1: { class_type: 'LoadVideo', inputs: { file } },
      hear2: { class_type: 'GetVideoComponents', inputs: { video: ['hear1', 0] } },
      hear3: {
        class_type: COMFY_TRANSCRIBE_NODE,
        inputs: { audio: ['hear2', 1], model: 'openai/whisper-base', language: 'en' },
      },
    },
    read: entry => {
      const out = entry.outputs?.hear3 as
        { castcut_text?: unknown[]; castcut_unheard?: unknown[] } | undefined;
      const text = out?.castcut_text?.[0];
      if (typeof text !== 'string') return undefined;
      const unheard = out?.castcut_unheard?.[0];
      return typeof unheard === 'string' && unheard ? { text, unheard } : { text };
    },
  }).catch(() => null);
  const heard = run?.result;
  if (!heard || typeof heard.text !== 'string') return null;
  // The node says its answer is garbled (castcut-nodes 1.11.0, #376): couldn't hear, never its words
  // and never silence. Read first; the app's own check stays for an older node.
  if (heard.unheard) {
    console.warn(
      `[hear] The transcribe node flagged its answer as garbled (${heard.unheard}); read as couldn't hear.`
    );
    return null;
  }
  if (transcriptLooksStuck(heard.text)) {
    console.warn(
      `[hear] Whisper answered one word over and over ("${heard.text.slice(0, 40)}…"); read as couldn't hear. Restart ComfyUI if it keeps happening.`
    );
    return null;
  }
  return heard.text;
}
