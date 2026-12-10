import { clampScheduledBatchConfig, type ScheduledBatchConfig } from './scheduled-batch';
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

/**
 * The batch's prompt steps, in-process: what /api/topics/batch, /api/random-scene and
 * /api/nsfw-generate do with the same body, without a call over HTTP (which sign-in refused when
 * no PROMPT_API_TOKEN was set, #171). Each takes the body its route took, through the same
 * normalisers.
 */
type StepBody = {
  model?: string;
  detail?: string;
  avoidedTokens?: string[];
  avoidedTokensInstruction?: string;
};

async function stepOptions(body: StepBody) {
  const { normalizeSharedGenerationOptions } = await import('../specialized/normalize');
  const { resolveAvoidanceOptions } = await import('../prompt/avoidance-options');
  return {
    shared: normalizeSharedGenerationOptions(body),
    avoidance: resolveAvoidanceOptions(body),
  };
}

async function topicsStep(body: StepBody & { topics: string[] }): Promise<string[]> {
  const { batchGenerateFromTopics } = await import('./from-topics');
  const { parseLlmRequestOptions } = await import('../llm/request-options');
  const { shared, avoidance } = await stepOptions(body);
  const topics = body.topics.map(entry => entry.trim()).filter(Boolean);
  if (topics.length === 0) return [];
  const result = await batchGenerateFromTopics({
    topics,
    target: 'generate',
    model: shared.model,
    detail: shared.detail,
    ...avoidance,
    // The batch sends no LLM settings of its own: the route parsed a body without any.
    llm: parseLlmRequestOptions({}),
  });
  return result.results.map(entry => entry.prompt);
}

async function randomSceneStep(
  body: StepBody & { genre?: string; includePeople: boolean; wildness: number }
): Promise<string> {
  const { generateRandomScene } = await import('../specialized/random-scene');
  const { shared, avoidance } = await stepOptions(body);
  const result = await generateRandomScene({
    ...shared,
    ...avoidance,
    genre: body.genre,
    includePeople: body.includePeople,
    wildness: Math.min(100, Math.max(0, body.wildness)),
    // As the route set them for a body without them.
    alwaysIncludeClothing: false,
    seedLlmWithIngredients: false,
  });
  return result.prompt;
}

/** The adult step: only where the server's adult generator is on, as its route requires. */
async function nsfwStep(body: StepBody & { hints?: string; wildness: number }): Promise<string> {
  const { isNsfwGeneratorEnabledServer } = await import('../adult/nsfw-generator-env');
  if (!isNsfwGeneratorEnabledServer()) {
    throw new Error('Adult generator is not enabled on this server.');
  }
  const { generateNsfwPrompt } = await import('../specialized/nsfw-generator');
  const { shared, avoidance } = await stepOptions(body);
  const result = await generateNsfwPrompt({
    ...shared,
    ...avoidance,
    hints: body.hints?.trim(),
    wildness: body.wildness,
  });
  return result.prompt;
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

export async function runServerScheduledBatch(
  configInput?: Partial<ScheduledBatchConfig>
): Promise<{ prompts: string[]; queued: number }> {
  const profile = await loadServerScheduledBatchProfile();
  const baseConfig = await resolveServerScheduledBatchConfig(profile);
  const config = clampScheduledBatchConfig({
    ...baseConfig,
    enabled: true,
    ...configInput,
  });

  const bestOfN = profile.bestOfN ?? 1;
  const generateCount = bestOfN > 1 ? config.count * bestOfN : config.count;
  const useVisionRank = Boolean(profile.bestOfNVision && bestOfN > 1 && config.autoQueueComfyUi);
  const prompts: string[] = [];
  const model = profile.model;
  const detail = profile.detail;

  if (config.target === 'topics') {
    const written = await topicsStep({
      topics: Array.from({ length: generateCount }, (_, index) =>
        config.genre?.trim()
          ? `${config.genre.trim()} scene ${index + 1}`
          : `Scheduled scene ${index + 1}`
      ),
      model,
      detail,
    });
    for (const prompt of written) {
      if (prompt?.trim()) {
        prompts.push(prompt.trim());
      }
    }
  } else if (config.target === 'nsfw-generator') {
    // Each call goes to generateNsfwPrompt -> chatCompletion(), which is throttled to
    // LLM_MAX_INFLIGHT concurrent requests (llm-backpressure.ts) and throws immediately rather
    // than queuing once saturated — so this can't be a flat Promise.all over up to 48 calls
    // without most of them failing outright. Bounding concurrency to the same limit the LLM
    // client itself enforces keeps this safely under that ceiling while still running calls in
    // parallel instead of one at a time.
    const results = await mapWithConcurrency(
      Array.from({ length: generateCount }),
      getLlmMaxInflight(),
      () =>
        nsfwStep({
          model,
          detail,
          wildness: 55,
          hints: config.genre?.trim() || undefined,
        })
    );
    for (const prompt of results) {
      if (prompt?.trim()) {
        prompts.push(prompt.trim());
      }
    }
  } else {
    const results = await mapWithConcurrency(
      Array.from({ length: generateCount }),
      getLlmMaxInflight(),
      () =>
        randomSceneStep({
          model,
          detail,
          genre: config.genre?.trim() || undefined,
          includePeople: true,
          wildness: 50,
        })
    );
    for (const prompt of results) {
      if (prompt?.trim()) {
        prompts.push(prompt.trim());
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
        base: { seed: String(Math.floor(Math.random() * 2 ** 32) + index) },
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
      // Its Gallery rows are written; the adult check record can't be read, so it isn't
      // (logged and noticed in sqlite/adult-held.ts — every take is held meanwhile). The run
      // goes on and counts as run: thrown, it was queued again on the next tick.
      const { isAdultRegisterUnreadable } = await import('../sqlite/adult-held');
      if (!isAdultRegisterUnreadable(error)) throw error;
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
        await removeServerGalleryEntriesByPromptIds(cull.culledPromptIds);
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
  const stored = await loadStored();
  const intervalMs = configClamped.intervalMinutes * 60_000;
  const last = stored.lastRunAt ?? 0;
  return now - last >= intervalMs;
}

/**
 * The scheduler's tick (instrumentation-node.ts, once a minute, in-process; and the route's
 * `gated` call): runs the batch only when it is on and its interval has passed, then says it ended.
 */
export async function tickServerScheduledBatch(
  configInput?: Partial<ScheduledBatchConfig>
): Promise<{ skipped: true } | { skipped: false; prompts: string[]; queued: number }> {
  const config = await resolveServerScheduledBatchConfig();
  if (!(await shouldRunServerScheduledBatch(config))) {
    return { skipped: true };
  }
  const result = await runServerScheduledBatch(configInput);
  void notifyServerScheduledBatchComplete(result).catch(error => {
    console.error('notifyServerScheduledBatchComplete failed:', error);
  });
  return { skipped: false, ...result };
}
