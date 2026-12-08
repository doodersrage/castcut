/**
 * Server: the explicit check (explicit-check.ts) on one picture's bytes, as every path asks it —
 * /api/adult-check (the Short / Scene page gate, the Gallery's re-check, a page's clip), a Scene
 * run on the server (run-service-server.ts: stills and clips) and the dry-run script
 * (scripts/explicit-check-dry-run.mts). The server's own setting decides whether it applies (never
 * the page's), and the server's own picture check decides whether a picture is flagged. Adult words
 * in the prompt or graph that made it ask the question whatever the picture check read (words a
 * page sends can only add an ask); with the picture check switched off every picture is asked
 * (fail closed — explicit-check.ts pictureCheckOffAsksAll), and one the vision model can't look at
 * either is listed for the administrator as unchecked.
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
  pictureCheckOffAsksAll,
  strictestExplicitOutcome,
  type ExplicitOutcome,
  type ExplicitRelease,
  type ExplicitReply,
} from './explicit-check';
import { isNsfwGeneratorEnabledServer } from './nsfw-generator-env';
import { adultWordsAsk, type AdultCheckInput } from './adult-check-needed';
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
  /**
   * The picture check on bytes; null when it is switched off — every picture is then asked (fail
   * closed), unless `pictureCheckOffAsksAll` says otherwise (the e2e harness).
   */
  classify?: ((bytes: Uint8Array) => Promise<NudityRead>) | null;
  /** With the picture check off: is every picture asked? Unset: explicit-check.ts's rule. */
  pictureCheckOffAsksAll?: () => boolean;
  ask?: (imageDataUrl: string) => Promise<ExplicitVisionResult>;
  /** A clip's frames to look at (seconds) and one frame as PNG; null: it is a still. */
  frames?: (bytes: Uint8Array, given: readonly number[] | null) => Promise<number[] | null>;
  frameAt?: (bytes: Uint8Array, at: number) => Promise<Buffer | null>;
  /** The release of this content, if the administrator released it. */
  releaseFor?: (sha256: string) => ExplicitRelease | null;
  /**
   * Hold confirmed content (list it for the administrator, withhold it in the register); or, with
   * `unchecked` (the picture check off and the question couldn't run), list it as unchecked.
   */
  hold?: (input: {
    sha256: string;
    kind: 'still' | 'clip';
    reason?: string;
    unchecked?: boolean;
  }) => 'held' | 'released' | 'deleted';
  /** Looked at and not explicit: an unchecked listing of this content comes off. */
  clear?: (sha256: string) => void;
};

/** The words that made the picture, as a caller knows them (any may be missing). */
export type ExplicitWords = {
  /** The prompt sent. */
  prompt?: string | null;
  /** The graph sent (API JSON). */
  graph?: AdultCheckInput['graph'];
  /** A graph's text inputs already joined (adultGraphText), as a page sends them. */
  graphText?: string | null;
};

function offAsksAll(steps: ExplicitCheckSteps): boolean {
  return steps.pictureCheckOffAsksAll
    ? steps.pictureCheckOffAsksAll()
    : pictureCheckOffAsksAll({ adultContentEnabled: false, classifierEnabled: false });
}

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
}): Promise<Pick<ExplicitCheckSteps, 'releaseFor' | 'hold' | 'clear'>> {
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
      hold: ({ sha256, kind, reason, unchecked }) => {
        try {
          return store.recordExplicitHold({
            owner: kvScopeForUser(owner),
            sha256,
            kind,
            ...(input.ref ? { ref: input.ref } : {}),
            ...(input.promptId ? { promptId: input.promptId } : {}),
            ...(reason ? { reason } : {}),
            ...(input.age ? { age: input.age } : {}),
            ...(unchecked ? { unchecked: true } : {}),
          });
        } catch {
          return 'held';
        }
      },
      clear: sha256 => {
        try {
          store.clearExplicitUnchecked(sha256);
        } catch {
          // The list is advisory for an unchecked item: the page's own mark decides.
        }
      },
    };
  } catch {
    return {};
  }
}

/** What follows an outcome: a confirmed one is held, an unchecked unread one listed, a clear one cleared. */
function settle(
  outcome: ExplicitOutcome & { sha256: string },
  kind: 'still' | 'clip',
  unread: boolean,
  steps: ExplicitCheckSteps
): ExplicitOutcome {
  const { sha256 } = outcome;
  if (outcome.verdict === 'clear') {
    steps.clear?.(sha256);
    return outcome;
  }
  const listUnchecked = outcome.verdict === 'unchecked' && unread;
  if ((outcome.verdict === 'explicit' || listUnchecked) && steps.hold) {
    const held = steps.hold({
      sha256,
      kind,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      ...(listUnchecked ? { unchecked: true } : {}),
    });
    if (held === 'released') {
      const again = steps.releaseFor?.(sha256);
      if (again) return { verdict: 'released', released: again, sha256 };
    }
  }
  return outcome;
}

/**
 * The explicit check on a still's bytes. Null: it doesn't apply (adult content on; or the picture
 * check reading it clean and its words not adult; or — the e2e harness only — the picture check
 * off). `pictureFlag`: the picture check's read when the caller already has it (else it is read
 * here). The words that made it (`prompt`, `graph`, `graphText`): adult ones ask whatever the read.
 */
export async function explicitCheckForStill(
  input: {
    bytes: Uint8Array;
    llm?: LlmRequestOptions;
    pictureFlag?: NudityRead['flag'] | null;
  } & ExplicitWords,
  steps: ExplicitCheckSteps = {}
): Promise<ExplicitOutcome | null> {
  const adultOn = (steps.adultContentEnabled ?? isNsfwGeneratorEnabledServer)();
  if (adultOn) return null;
  const adultWords = adultWordsAsk(input);
  const classify = steps.classify === undefined ? await defaultClassify() : steps.classify;
  // The picture check switched off: no read is 'unknown' (asked), never clean — fail closed.
  const unread = !classify && offAsksAll(steps);
  let flag = input.pictureFlag ?? null;
  if (!flag && !adultWords) {
    if (classify) flag = (await classify(input.bytes).catch(() => null))?.flag ?? 'unknown';
    else if (unread) flag = 'unknown';
  }
  if (!explicitCheckApplies({ adultContentEnabled: adultOn, pictureFlag: flag, adultWords })) {
    return null;
  }
  const sha256 = sha256Of(input.bytes);
  const released = steps.releaseFor?.(sha256) ?? null;
  if (released) return { verdict: 'released', released, sha256 };
  const ask = steps.ask ?? (imageDataUrl => askExplicitVision({ imageDataUrl, llm: input.llm }));
  const vision = await ask(
    `data:${mimeOf(input.bytes)};base64,${Buffer.from(input.bytes).toString('base64')}`
  ).catch((): ExplicitVisionResult => ({ available: true, reply: null }));
  return settle({ ...decideExplicit(vision), sha256 }, 'still', unread, steps);
}

/** At most this many of a clip's frames are put to the explicit question. */
export const EXPLICIT_CLIP_MAX_FRAMES = 3;

/**
 * The explicit check on a clip: its gate frames (the picture check's highest-scoring ones, or
 * `frames`; with the picture check off, the first, middle and last), at most
 * EXPLICIT_CLIP_MAX_FRAMES. Each frame is read by the picture check and — when flagged or
 * unreadable — asked about; with adult words in the clip's prompt or graph, or the picture check
 * off (fail closed), every one of those frames is asked. Any confirmed frame holds the clip; a
 * frame that couldn't be asked holds it until it can. Null: it doesn't apply (adult content on,
 * every frame read clean with no adult words), or `bytes` is a still.
 */
export async function explicitCheckForClip(
  input: { bytes: Uint8Array; frames?: unknown; llm?: LlmRequestOptions } & ExplicitWords,
  steps: ExplicitCheckSteps = {}
): Promise<ExplicitOutcome | null> {
  const adultOn = (steps.adultContentEnabled ?? isNsfwGeneratorEnabledServer)();
  if (adultOn) return null;
  const adultWords = adultWordsAsk(input);
  const classify = steps.classify === undefined ? await defaultClassify() : steps.classify;
  const unread = !classify && offAsksAll(steps);
  if (!classify && !unread && !adultWords) return null;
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
    // Flagged, or not readable by the picture check ('unknown'): asked (explicit-check.ts). Adult
    // words, or the picture check off: asked whatever a read would say.
    if (classify && !adultWords) {
      const read = await classify(png).catch(() => null);
      if (read?.flag === 'clean') continue;
    }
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
  return settle({ ...strictest, sha256 }, 'clip', unread, steps);
}
