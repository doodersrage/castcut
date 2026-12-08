/**
 * Server: the explicit check (explicit-check.ts) on one picture's bytes, as every path asks it —
 * /api/adult-check (the Short / Scene page gate, the Gallery's re-check, a page's clip), a Scene
 * run on the server (run-service-server.ts: stills and clips) and the dry-run script
 * (scripts/explicit-check-dry-run.mts). The server's own setting decides whether it applies (never
 * the page's), and the server's own picture check decides whether a picture is flagged.
 *
 * No 'server-only' import of its own: the dry-run script loads it under Node. The classifier and
 * the store are loaded when first used.
 */

import { createHash } from 'node:crypto';
import { resolveVisionModel } from '@/lib/vision/model-auto';
import { visionCompletion } from '../llm/client';
import {
  resolveRequestLlmEnabled,
  resolveRequestLlmEndpoint,
  type LlmRequestOptions,
} from '../llm/request-options';
import {
  decideExplicit,
  explicitCheckApplies,
  explicitCheckVisionPrompt,
  parseExplicitReply,
  strictestExplicitOutcome,
  type ExplicitOutcome,
  type ExplicitRelease,
  type ExplicitReply,
} from './explicit-check';
import { isNsfwGeneratorEnabledServer } from './nsfw-generator-env';
import type { NudityRead } from './nudity-classifier';

export type ExplicitVisionResult = {
  available: boolean;
  why?: string;
  reply: ExplicitReply | null;
  model?: string;
  text?: string;
};

/** Ask the vision model the explicit question about one picture (temperature 0, strict JSON). */
export async function askExplicitVision(options: {
  imageDataUrl: string;
  llm?: LlmRequestOptions;
}): Promise<ExplicitVisionResult> {
  if (!resolveRequestLlmEnabled(options.llm))
    return { available: false, why: 'the LLM is off', reply: null };
  const model = await resolveVisionModel(options.llm);
  if (!model) return { available: false, why: 'no vision model found', reply: null };
  try {
    const text = await visionCompletion({
      systemPrompt: '',
      textPrompt: explicitCheckVisionPrompt(),
      imageDataUrl: options.imageDataUrl,
      maxTokens: 200,
      temperature: 0,
      model,
      endpoint: resolveRequestLlmEndpoint(options.llm),
      usageContext: { route: 'adult-check' },
    });
    return { available: true, reply: parseExplicitReply(text), model, text: text?.slice(0, 400) };
  } catch {
    return { available: true, reply: null, model };
  }
}

/** The steps, injectable for tests. Unset ones use the server's own. */
export type ExplicitCheckSteps = {
  /** Adult content on (the server's PROMPT_NSFW_GENERATOR_ENABLED): the check never applies. */
  adultContentEnabled?: () => boolean;
  /** The picture check on bytes; null when it is switched off (nothing is flagged then). */
  classify?: ((bytes: Uint8Array) => Promise<NudityRead>) | null;
  ask?: (imageDataUrl: string) => Promise<ExplicitVisionResult>;
  /** A clip's frames to look at (seconds) and one frame as PNG; null: it is a still. */
  frames?: (bytes: Uint8Array, given: readonly number[] | null) => Promise<number[] | null>;
  frameAt?: (bytes: Uint8Array, at: number) => Promise<Buffer | null>;
  /** The release of this content, if the administrator released it. */
  releaseFor?: (sha256: string) => ExplicitRelease | null;
  /** Hold confirmed content (list it for the administrator, withhold it in the register). */
  hold?: (input: {
    sha256: string;
    kind: 'still' | 'clip';
    reason?: string;
  }) => 'held' | 'released' | 'deleted';
};

export function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function defaultClassify(): Promise<((bytes: Uint8Array) => Promise<NudityRead>) | null> {
  const classifier = await import('./nudity-classifier-server');
  return classifier.nudityClassifierEnabled() ? classifier.classifyPictureBytes : null;
}

function mimeOf(bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  return head.startsWith('\x89PNG')
    ? 'image/png'
    : head.startsWith('\xff\xd8')
      ? 'image/jpeg'
      : head.slice(8, 12) === 'WEBP'
        ? 'image/webp'
        : 'image/png';
}

/** The store's steps for an owner (null store: sign-in and storage off — the page mark is all). */
export async function explicitStoreSteps(input: {
  /** The owner's user id ('' / null with sign-in off). */
  owner: string | null;
  ref?: string | null;
  promptId?: string | null;
  age?: 'passed' | 'failed' | 'unknown';
}): Promise<Pick<ExplicitCheckSteps, 'releaseFor' | 'hold'>> {
  try {
    const [{ isServerStorageEnabled }, store, { kvScopeForUser }] = await Promise.all([
      import('@/lib/storage/server-storage'),
      import('@/lib/sqlite/adult-explicit'),
      import('@/lib/sqlite/kv'),
    ]);
    if (!isServerStorageEnabled()) return {};
    const owner = input.owner?.trim() === '_global' ? '' : (input.owner?.trim() ?? '');
    return {
      releaseFor: sha256 => {
        try {
          return store.explicitReleaseFor(sha256);
        } catch {
          return null;
        }
      },
      hold: ({ sha256, kind, reason }) => {
        try {
          return store.recordExplicitHold({
            owner: kvScopeForUser(owner),
            sha256,
            kind,
            ...(input.ref ? { ref: input.ref } : {}),
            ...(input.promptId ? { promptId: input.promptId } : {}),
            ...(reason ? { reason } : {}),
            ...(input.age ? { age: input.age } : {}),
          });
        } catch {
          return 'held';
        }
      },
    };
  } catch {
    return {};
  }
}

/**
 * The explicit check on a still's bytes. Null: it doesn't apply (adult content on, the picture
 * check off or reading it clean). `pictureFlag`: the picture check's read when the caller already
 * has it (else it is read here).
 */
export async function explicitCheckForStill(
  input: { bytes: Uint8Array; llm?: LlmRequestOptions; pictureFlag?: NudityRead['flag'] | null },
  steps: ExplicitCheckSteps = {}
): Promise<ExplicitOutcome | null> {
  const adultOn = (steps.adultContentEnabled ?? isNsfwGeneratorEnabledServer)();
  if (adultOn) return null;
  let flag = input.pictureFlag ?? null;
  if (!flag) {
    const classify = steps.classify === undefined ? await defaultClassify() : steps.classify;
    if (!classify) return null;
    flag = (await classify(input.bytes).catch(() => null))?.flag ?? 'unknown';
  }
  if (!explicitCheckApplies({ adultContentEnabled: adultOn, pictureFlag: flag })) return null;
  const sha256 = sha256Of(input.bytes);
  const released = steps.releaseFor?.(sha256) ?? null;
  if (released) return { verdict: 'released', released, sha256 };
  const ask = steps.ask ?? (imageDataUrl => askExplicitVision({ imageDataUrl, llm: input.llm }));
  const vision = await ask(
    `data:${mimeOf(input.bytes)};base64,${Buffer.from(input.bytes).toString('base64')}`
  ).catch((): ExplicitVisionResult => ({ available: true, reply: null }));
  const outcome = { ...decideExplicit(vision), sha256 };
  if (outcome.verdict === 'explicit' && steps.hold) {
    const held = steps.hold({
      sha256,
      kind: 'still',
      ...(outcome.reason ? { reason: outcome.reason } : {}),
    });
    if (held === 'released') {
      const again = steps.releaseFor?.(sha256);
      if (again) return { verdict: 'released', released: again, sha256 };
    }
  }
  return outcome;
}

/** At most this many of a clip's frames are put to the explicit question. */
export const EXPLICIT_CLIP_MAX_FRAMES = 3;

/**
 * The explicit check on a clip: its gate frames (the picture check's highest-scoring ones, or
 * `frames`), each read by the picture check and — when flagged or unreadable — asked about. Any confirmed frame
 * holds the clip; a flagged frame that couldn't be asked holds it until it can. Null: it doesn't
 * apply (adult content on, the check off, every frame read clean), or `bytes` is a still.
 */
export async function explicitCheckForClip(
  input: { bytes: Uint8Array; frames?: unknown; llm?: LlmRequestOptions },
  steps: ExplicitCheckSteps = {}
): Promise<ExplicitOutcome | null> {
  const adultOn = (steps.adultContentEnabled ?? isNsfwGeneratorEnabledServer)();
  if (adultOn) return null;
  const classify = steps.classify === undefined ? await defaultClassify() : steps.classify;
  if (!classify) return null;
  const given = Array.isArray(input.frames)
    ? input.frames.map(Number).filter(value => Number.isFinite(value))
    : null;
  const pick =
    steps.frames ??
    (async (bytes: Uint8Array, frames: readonly number[] | null) => {
      const { gateFrameTimes } = await import('./nudity-classifier-server');
      const found = await gateFrameTimes(bytes, frames);
      return found.motion ? found.times : null;
    });
  const frameAt =
    steps.frameAt ??
    (async (bytes: Uint8Array, at: number) => {
      const { pictureFrameAt } = await import('./nudity-classifier-server');
      return pictureFrameAt(bytes, at);
    });
  const times = await pick(input.bytes, given).catch(() => null);
  if (!times) return null;
  const sha256 = sha256Of(input.bytes);
  const outcomes: ExplicitOutcome[] = [];
  let releaseChecked = false;
  for (const at of times.slice(0, EXPLICIT_CLIP_MAX_FRAMES)) {
    const png = await frameAt(input.bytes, at).catch(() => null);
    if (!png) {
      outcomes.push({ verdict: 'unchecked', reason: 'a frame could not be read' });
      continue;
    }
    // Flagged, or not readable by the picture check ('unknown'): asked (explicit-check.ts).
    const read = await classify(png).catch(() => null);
    if (read?.flag === 'clean') continue;
    if (!releaseChecked) {
      releaseChecked = true;
      const released = steps.releaseFor?.(sha256) ?? null;
      if (released) return { verdict: 'released', released, sha256 };
    }
    const ask = steps.ask ?? (imageDataUrl => askExplicitVision({ imageDataUrl, llm: input.llm }));
    const vision = await ask(`data:image/png;base64,${png.toString('base64')}`).catch(
      (): ExplicitVisionResult => ({ available: true, reply: null })
    );
    const outcome = decideExplicit(vision);
    outcomes.push(outcome);
    if (outcome.verdict === 'explicit') break;
  }
  // Nothing flagged in the frames looked at (and none unreadable): not asked.
  if (!outcomes.length) return null;
  const strictest = strictestExplicitOutcome(outcomes);
  if (!strictest) return null;
  const outcome = { ...strictest, sha256 };
  if (outcome.verdict === 'explicit' && steps.hold) {
    const held = steps.hold({
      sha256,
      kind: 'clip',
      ...(outcome.reason ? { reason: outcome.reason } : {}),
    });
    if (held === 'released') {
      const again = steps.releaseFor?.(sha256);
      if (again) return { verdict: 'released', released: again, sha256 };
    }
  }
  return outcome;
}
