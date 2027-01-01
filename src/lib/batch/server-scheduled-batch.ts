import { queueRatingOf } from '../adult/queue-rating';
import { renderSeed } from '../comfyui/test-seed';
import {
  clampScheduledBatchConfig,
  isRemovedBatchTarget,
  REMOVED_BATCH_TARGET_MESSAGE,
  type ScheduledBatchConfig,
} from './scheduled-batch';
import {
  mergeScheduledBatchProfile,
  normalizeScheduledBatchProfile,
  resolveScheduledBatchProfileFromEnv,
  type ScheduledBatchProfile,
} from './scheduled-batch-profile';
import { mapWithConcurrency } from '../queue/concurrency';
import { getLlmMaxInflight } from '../llm/backpressure';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';

type StoredScheduledBatch = {
  config?: ScheduledBatchConfig;
  lastRunAt?: number;
  /** Server-readable mirror of Studio Automation → Scheduled batch (model/detail/quality/etc). */
  profile?: ScheduledBatchProfile;
  schedulerEnabled?: boolean;
  intervalMinutes?: number;
};

async function loadStored(): Promise<StoredScheduledBatch> {
  const { isServerStorageEnabled, readServerStorage } = await import('../storage/server-storage');
  if (!isServerStorageEnabled()) {
    return {};
  }
  return readServerStorage<StoredScheduledBatch>('scheduled-batch') ?? {};
}

async function saveStored(data: StoredScheduledBatch): Promise<void> {
  const { isServerStorageEnabled, writeServerStorage } = await import('../storage/server-storage');
  if (isServerStorageEnabled()) {
    writeServerStorage('scheduled-batch', data);
  }
}

/** Persisted profile (when server storage is enabled) merged over the `SERVER_SCHEDULED_BATCH_*` env fallback. */
export async function loadServerScheduledBatchProfile(): Promise<ScheduledBatchProfile> {
  const stored = await loadStored();
  return mergeScheduledBatchProfile(resolveScheduledBatchProfileFromEnv(), stored.profile);
}

/** Persists a batch profile update from Settings Automation. No-ops (but still returns the normalized profile) when server storage is disabled. */
export async function saveServerScheduledBatchProfile(
  profile: Partial<ScheduledBatchProfile>
): Promise<{ profile: ScheduledBatchProfile; persisted: boolean }> {
  const normalized = normalizeScheduledBatchProfile(profile);
  const { isServerStorageEnabled } = await import('../storage/server-storage');
  if (!isServerStorageEnabled()) {
    return { profile: normalized, persisted: false };
  }
  const stored = await loadStored();
  await saveStored({ ...stored, profile: normalized });
  return { profile: normalized, persisted: true };
}

export async function saveServerScheduledBatchScheduler(input: {
  enabled?: boolean;
  intervalMinutes?: number;
}): Promise<{ enabled: boolean; intervalMinutes: number; persisted: boolean }> {
  const { isServerStorageEnabled } = await import('../storage/server-storage');
  const stored = isServerStorageEnabled() ? await loadStored() : {};
  const intervalMinutes = Math.max(
    5,
    Math.min(24 * 60, Math.round(Number(input.intervalMinutes ?? stored.intervalMinutes) || 60))
  );
  const enabled =
    input.enabled === undefined ? stored.schedulerEnabled === true : input.enabled === true;
  if (!isServerStorageEnabled()) {
    return { enabled, intervalMinutes, persisted: false };
  }
  await saveStored({
    ...stored,
    schedulerEnabled: enabled,
    intervalMinutes,
  });
  return { enabled, intervalMinutes, persisted: true };
}

/** Profile + last run status for display in Settings, regardless of storage availability. */
export async function loadServerScheduledBatchStatus(): Promise<{
  profile: ScheduledBatchProfile;
  lastRunAt?: number;
  persisted: boolean;
  enabled: boolean;
  intervalMinutes: number;
}> {
  const { isServerStorageEnabled } = await import('../storage/server-storage');
  const stored = await loadStored();
  const intervalMinutes =
    stored.intervalMinutes ?? Number(process.env.SERVER_SCHEDULED_BATCH_INTERVAL_MIN ?? '60');
  return {
    profile: mergeScheduledBatchProfile(resolveScheduledBatchProfileFromEnv(), stored.profile),
    lastRunAt: stored.lastRunAt,
    persisted: isServerStorageEnabled(),
    enabled: isServerScheduledBatchEnabled(stored.schedulerEnabled),
    intervalMinutes: Number.isFinite(intervalMinutes) ? intervalMinutes : 60,
  };
}

/** Resolves the effective server scheduler config (enabled/interval from env, rest from the batch profile). */
export function isServerScheduledBatchEnabled(
  storedEnabled: boolean | undefined,
  envFlag: string | undefined = process.env.SERVER_SCHEDULED_BATCH
): boolean {
  return storedEnabled === true || envFlag?.trim() === 'true';
}

export async function resolveServerScheduledBatchConfig(
  profile?: ScheduledBatchProfile
): Promise<ScheduledBatchConfig> {
  const resolvedProfile = profile ?? (await loadServerScheduledBatchProfile());
  const stored = await loadStored();
  const intervalMinutes = Number(
    stored.intervalMinutes ?? process.env.SERVER_SCHEDULED_BATCH_INTERVAL_MIN ?? '60'
  );
  return clampScheduledBatchConfig({
    enabled: isServerScheduledBatchEnabled(stored.schedulerEnabled),
    intervalMinutes,
    target: resolvedProfile.target,
    count: resolvedProfile.count,
    autoQueueComfyUi: resolvedProfile.autoQueueComfyUi,
    genre: resolvedProfile.genre,
  });
}

/** A step through the server's own route, on a loopback address (own-call.ts). */
async function fetchJson<T>(path: string, body: unknown): Promise<T> {
  const { postOwnRoute } = await import('../server/own-call');
  const response = await postOwnRoute(path, body).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Server batch call failed: ${detail}`);
  });
  return (await response.json()) as T;
}

/**
 * The Gallery row a server-queued batch job gets. An Adult generator batch carries
 * `adultTarget`, so the browser holds it for the adult check when it arrives (server-sync.ts
 * withArrivalAdultCheck) whatever its words say.
 */
export function serverBatchGalleryEntry(input: {
  id: string;
  promptId: string;
  prompt: string;
  target: ScheduledBatchConfig['target'];
  model?: string;
  comfyUrl?: string;
  queueParams?: ComfyGalleryEntry['queueParams'];
  queueQualityProfile?: ComfyGalleryEntry['queueQualityProfile'];
  queuedAt: number;
}): ComfyGalleryEntry {
  return {
    id: input.id,
    promptId: input.promptId,
    prompt: input.prompt,
    tool: 'scheduled-batch',
    ...(input.target === 'nsfw-generator' ? { adultTarget: true } : {}),
    model: input.model,
    comfyUrl: input.comfyUrl ?? '',
    queueParams: input.queueParams,
    queueQualityProfile: input.queueQualityProfile,
    status: 'pending',
    statusMessage: 'Queued via server scheduled batch',
    queuedAt: input.queuedAt,
    images: [],
  };
}

type ServerScheduledBatchResult = { prompts: string[]; queued: number };

/** The batches running in this server now (globalThis: the tick and the route load apart). */
function runningBatches(): Set<Promise<ServerScheduledBatchResult>> {
  const scope = globalThis as {
    __castcutScheduledBatches?: Set<Promise<ServerScheduledBatchResult>>;
  };
  return (scope.__castcutScheduledBatches ??= new Set());
}

/** The batch running now, or null: a call to its route can give up (5 minutes) long before it ends. */
export function runningServerScheduledBatch(): Promise<ServerScheduledBatchResult> | null {
  return [...runningBatches()].at(-1) ?? null;
}

export async function runServerScheduledBatch(
  configInput?: Partial<ScheduledBatchConfig>
): Promise<ServerScheduledBatchResult> {
  const run = runBatch(configInput);
  runningBatches().add(run);
  try {
    return await run;
  } finally {
    runningBatches().delete(run);
  }
}

async function runBatch(
  configInput?: Partial<ScheduledBatchConfig>
): Promise<ServerScheduledBatchResult> {
  const profile = await loadServerScheduledBatchProfile();
  const baseConfig = await resolveServerScheduledBatchConfig(profile);
  const config = clampScheduledBatchConfig({
    ...baseConfig,
    enabled: true,
    ...configInput,
  });
  // Before anything is written, sent or saved.
  if (isRemovedBatchTarget(config.target)) throw new Error(REMOVED_BATCH_TARGET_MESSAGE);

  const bestOfN = profile.bestOfN ?? 1;
  const generateCount = bestOfN > 1 ? config.count * bestOfN : config.count;
  const useVisionRank = Boolean(profile.bestOfNVision && bestOfN > 1 && config.autoQueueComfyUi);
  const prompts: string[] = [];
  const model = profile.model;
  const detail = profile.detail;

  if (config.target === 'topics') {
    const data = await fetchJson<{ results?: Array<{ prompt?: string }> }>('/api/topics/batch', {
      topics: Array.from({ length: generateCount }, (_, index) =>
        config.genre?.trim()
          ? `${config.genre.trim()} scene ${index + 1}`
          : `Scheduled scene ${index + 1}`
      ),
      target: 'generate',
      model,
      detail,
    });
    for (const entry of data.results ?? []) {
      if (entry.prompt?.trim()) {
        prompts.push(entry.prompt.trim());
      }
    }
  } else if (config.target === 'nsfw-generator') {
    // Each call goes through /api/nsfw-generate -> chatCompletion(), which is throttled to
    // LLM_MAX_INFLIGHT concurrent requests (llm-backpressure.ts) and throws immediately rather
    // than queuing once saturated — so this can't be a flat Promise.all over up to 48 calls
    // without most of them failing outright. Bounding concurrency to the same limit the LLM
    // client itself enforces keeps this safely under that ceiling while still running calls in
    // parallel instead of one at a time.
    const results = await mapWithConcurrency(
      Array.from({ length: generateCount }),
      getLlmMaxInflight(),
      () =>
        fetchJson<{ prompt?: string }>('/api/nsfw-generate', {
          model,
          detail,
          wildness: 55,
          hints: config.genre?.trim() || undefined,
        })
    );
    for (const data of results) {
      if (data.prompt?.trim()) {
        prompts.push(data.prompt.trim());
      }
    }
  } else {
    const results = await mapWithConcurrency(
      Array.from({ length: generateCount }),
      getLlmMaxInflight(),
      () =>
        fetchJson<{ prompt?: string }>('/api/random-scene', {
          model,
          detail,
          genre: config.genre?.trim() || undefined,
          includePeople: true,
          wildness: 50,
        })
    );
    for (const data of results) {
      if (data.prompt?.trim()) {
        prompts.push(data.prompt.trim());
      }
    }
  }

  let finalPrompts = prompts;
  if (!useVisionRank && bestOfN > 1 && prompts.length > config.count) {
    const { rankPromptsWithLlm } = await import('../best-of-n/rank-server');
    finalPrompts = await rankPromptsWithLlm(prompts, config.count);
  } else if (!useVisionRank) {
    finalPrompts = prompts.slice(0, config.count);
  } else {
    finalPrompts = prompts.slice(0, generateCount);
  }

  let queued = 0;
  const queuedPromptIds: string[] = [];
  const queuedPromptTexts: string[] = [];
  let batchComfyUrl: string | undefined;

  if (config.autoQueueComfyUi && finalPrompts.length > 0) {
    const { queueBatchToComfyUi } = await import('../comfyui/client');
    const { resolveQueueParams } = await import('../queue/params-settings');
    const paramsPerPrompt = finalPrompts.map((_, index) =>
      resolveQueueParams({
        model,
        tool: 'scheduled-batch',
        base: { seed: String(renderSeed('scheduled-batch') + index) },
        qualityProfile: profile.qualityProfile,
      })
    );
    // Its takes go to the shared Gallery (server-gallery-storage.ts): shared files too (the owner
    // rule, comfy-file-owners.ts), as every signed-in user's Gallery shows them.
    const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
    const batch = await runAsComfyOwner('', () =>
      queueBatchToComfyUi(
        finalPrompts.map((prompt, index) => ({
          prompt,
          model,
          params: paramsPerPrompt[index],
          rating: queueRatingOf({ tool: config.target }),
        }))
      )
    );
    queued = batch.queued;
    batchComfyUrl = batch.comfyUrl;

    const { appendServerGalleryEntries } = await import('../gallery/server-gallery-storage');
    const queuedAt = Date.now();
    const entries = batch.results.flatMap((result, index) => {
      if (!result.ok || !result.promptId) {
        return [];
      }
      queuedPromptIds.push(result.promptId);
      queuedPromptTexts.push(finalPrompts[index] ?? '');
      return [
        serverBatchGalleryEntry({
          id: crypto.randomUUID(),
          promptId: result.promptId,
          prompt: finalPrompts[index] ?? '',
          target: config.target,
          model,
          comfyUrl: result.comfyUrl,
          queueParams: paramsPerPrompt[index],
          queueQualityProfile: profile.qualityProfile,
          queuedAt,
        }),
      ];
    });
    try {
      await appendServerGalleryEntries(entries);
    } catch (error) {
      // The adult check record can't be read (logged and noticed in sqlite/adult-held.ts). Its new
      // Gallery rows are stored all the same; if they couldn't be, that is said here. The run goes on and counts as run: thrown, it was
      // queued again on the next tick.
      const { isAdultRegisterUnreadable } = await import('../sqlite/adult-held');
      if (!isAdultRegisterUnreadable(error)) throw error;
      if (error.galleryRowsLost) {
        const { addServerNotice } = await import('../sqlite/server-notices');
        const one = entries.length === 1;
        addServerNotice({
          key: `scheduled-batch-not-in-gallery:${queuedAt}`,
          title: `${entries.length} scheduled batch picture${one ? ' is' : 's are'} not in the Gallery`,
          body:
            `${one ? 'It was' : 'They were'} sent to ComfyUI, but could not be saved in the ` +
            `Gallery. Look for ${one ? 'it' : 'them'} in ComfyUI's output folder. The server ` +
            'log says why.',
          tone: 'danger',
        });
      }
    }

    if (useVisionRank && queuedPromptIds.length > config.count) {
      const { runServerPostQueueVisionCull } = await import('../best-of-n/vision-server');
      const { removeServerGalleryEntriesByPromptIds } =
        await import('../gallery/server-gallery-storage');
      const cull = await runServerPostQueueVisionCull({
        promptIds: queuedPromptIds,
        prompts: queuedPromptTexts,
        keep: config.count,
        comfyUrl: batchComfyUrl,
      });
      if (cull.culledPromptIds.length > 0) {
        try {
          await removeServerGalleryEntriesByPromptIds(cull.culledPromptIds);
        } catch (error) {
          // Rows whose holds are still to be recorded stay until they can be (logged and noticed in
          // sqlite/adult-held.ts). The run counts as run, as above.
          const { isAdultRegisterUnreadable } = await import('../sqlite/adult-held');
          if (!isAdultRegisterUnreadable(error)) throw error;
        }
      }
      finalPrompts = cull.keptCandidates.map(entry => entry.prompt);
    }
  }

  const stored = await loadStored();
  await saveStored({ ...stored, config, profile, lastRunAt: Date.now() });
  return { prompts: finalPrompts, queued };
}

export async function notifyServerScheduledBatchComplete(result: {
  prompts: string[];
  queued: number;
  ranked?: boolean;
}): Promise<void> {
  const { notifyBatchCompleted } = await import('../email/notifications');
  await notifyBatchCompleted({
    kind: 'server-scheduled',
    promptCount: result.prompts.length,
    queued: result.queued,
    ranked: result.ranked,
  });
}

export async function shouldRunServerScheduledBatch(
  config: ScheduledBatchConfig,
  now = Date.now()
): Promise<boolean> {
  const configClamped = clampScheduledBatchConfig(config);
  if (!configClamped.enabled) {
    return false;
  }
  // Its last run is written when it ends: until then it would look due again (#668).
  if (runningServerScheduledBatch()) {
    return false;
  }
  const stored = await loadStored();
  const intervalMs = configClamped.intervalMinutes * 60_000;
  const last = stored.lastRunAt ?? 0;
  return now - last >= intervalMs;
}

/**
 * The server's tick: is a batch due? A schedule that can't be read throws, in words the
 * administrator's notice shows (own-call-notice-server.ts).
 */
export async function serverScheduledBatchDue(): Promise<boolean> {
  let damaged = false;
  let removed = false;
  try {
    const config = await resolveServerScheduledBatchConfig();
    removed = config.enabled && isRemovedBatchTarget(config.target);
    if (!removed && (await shouldRunServerScheduledBatch(config))) return true;
    damaged = await storedScheduleIsDamaged();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Castcut couldn’t read the batch schedule from its database, so it can’t tell whether a batch is due. It looks again every minute. If this comes back after a restart, check that the disk with the data folder works and isn’t full. (${detail})`
    );
  }
  if (removed) throw new Error(REMOVED_BATCH_TARGET_MESSAGE);
  if (damaged) {
    throw new Error(
      'The saved batch schedule is damaged and can’t be read, so no batch will start. Open Settings → Automation → Scheduled batch, switch on “Enable headless server batch” again, and check the options there.'
    );
  }
  return false;
}

/** The schedule's record is there but isn't JSON: read as no schedule at all (kv.ts readKv). */
async function storedScheduleIsDamaged(): Promise<boolean> {
  const { isServerStorageEnabled, readServerStorage } = await import('../storage/server-storage');
  if (!isServerStorageEnabled() || readServerStorage('scheduled-batch') !== null) return false;
  const { kvKeyExists, kvScopeForUser } = await import('../sqlite/kv');
  return kvKeyExists(kvScopeForUser(), 'scheduled-batch');
}
