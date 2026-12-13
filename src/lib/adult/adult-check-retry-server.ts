/**
 * Server: the adult check's own retry (issue #276). A held picture's vision question that could
 * not be answered — the call failed (LM Studio could not load the vision model with the GPU full)
 * or the page that asked went away mid-call — is kept here, in memory, and asked again in the
 * background with backoff, whether or not any page stays open. The answer waits here: the next
 * ask about the same picture (the Gallery's re-check, from any page) gets it at once instead of
 * loading the model again.
 *
 * Nothing here releases anything. The hold is the picture's mark, and only the page that owns the
 * mark sets it from an answer, through the same decision as before (adult-recheck.ts
 * adultRecheckOutcome): no answer, or one that isn't a clear adult read, keeps it held. A retry
 * that fails again stays a failure; one that runs out is dropped, and the picture stays held for
 * the page's re-check. Memory only — nothing is stored.
 */

import { createHash } from 'node:crypto';
import { getLlmInflightCount } from '@/lib/llm/backpressure';
import { detachedFromPage } from '@/lib/server/request-abort-server';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';

/** The waits between the server's own tries; the last repeats until ADULT_CHECK_RETRY_GIVE_UP_MS. */
export const ADULT_CHECK_RETRY_DELAYS_MS: readonly number[] = [
  15_000, 30_000, 60_000, 120_000, 240_000, 300_000,
];
/** A question not answered by this long after its first failure is dropped (still held). */
export const ADULT_CHECK_RETRY_GIVE_UP_MS = 60 * 60_000;
/** An answer the retry got is handed to the next ask for this long. */
export const ADULT_CHECK_ANSWER_KEEP_MS = 30 * 60_000;
/** At most this many questions wait (each keeps its picture); more are left to the page. */
export const ADULT_CHECK_RETRY_MAX_WAITING = 12;

/** The wait before the server's try number `attempt` (0 = the first retry). */
export function adultCheckRetryDelay(attempt: number): number {
  const delays = ADULT_CHECK_RETRY_DELAYS_MS;
  const index = Math.min(Math.max(0, Math.floor(attempt)), delays.length - 1);
  return delays[index]!;
}

/**
 * The question couldn't be put to the model: the call failed (no reply and no text — a reply the
 * model gave but that couldn't be read has its text), or the page went away mid-call. `available`
 * false (the LLM off, no vision model) is a setting, not a load: not retried.
 */
export function isRetryableAdultCheckFailure(
  result: AdultGateVisionResult,
  pageGone: boolean
): boolean {
  if (!result.available || result.reply) return false;
  return pageGone || !result.text;
}

/** One vision question: what is asked, and how. */
export type AdultCheckQuestion = {
  imageDataUrl: string;
  clothed?: boolean;
  anatomy?: unknown;
  comfyImageUrl?: string;
};

/** The key of a question: the picture and every option that changes the answer. */
export function adultCheckQuestionKey(question: AdultCheckQuestion): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        question.imageDataUrl,
        question.clothed === true,
        question.anatomy ?? null,
        question.comfyImageUrl ?? null,
      ])
    )
    .digest('hex');
}

export type AdultCheckRetryDeps = {
  now: () => number;
  /** A timer outside any page request (so a page's abort can't stop the try it starts). */
  schedule: (fn: () => void, ms: number) => { cancel: () => void };
  /** Something runs on the LLM now: the try waits for its next turn. */
  llmBusy: () => boolean;
  log: (line: string) => void;
};

type Waiting = {
  key: string;
  ask: () => Promise<AdultGateVisionResult>;
  firstFailedAt: number;
  attempt: number;
  timer: { cancel: () => void } | null;
  running: Promise<AdultGateVisionResult> | null;
  /** A page got the running try's result itself: it isn't kept for another ask. */
  handedOut: boolean;
};

type Answer = { result: AdultGateVisionResult; at: number };

/**
 * A timer that runs `fn` outside any page request: a timer set inside one keeps its async context,
 * so without this the try would join the page's (aborted) signal and stop at once.
 */
export function scheduleOutsidePage(fn: () => void, ms: number): { cancel: () => void } {
  return detachedFromPage(() => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return { cancel: () => clearTimeout(timer) };
  });
}

const defaultDeps = (): AdultCheckRetryDeps => ({
  now: () => Date.now(),
  schedule: scheduleOutsidePage,
  llmBusy: () => getLlmInflightCount() > 0,
  log: line => console.info(line),
});

/** The retry's state; one per server (adultCheckRetry), a fresh one per test. */
export function createAdultCheckRetry(overrides: Partial<AdultCheckRetryDeps> = {}) {
  const deps: AdultCheckRetryDeps = { ...defaultDeps(), ...overrides };
  const waiting = new Map<string, Waiting>();
  const answers = new Map<string, Answer>();
  /** A background try is asking now: one at a time across every picture (one model load). */
  let backgroundRunning = false;
  /** Asks answered from a kept answer since the server started (shows the retry is used). */
  let hits = 0;

  const dropOldAnswers = () => {
    const now = deps.now();
    for (const [key, answer] of answers) {
      if (now - answer.at > ADULT_CHECK_ANSWER_KEEP_MS) answers.delete(key);
    }
  };

  /** The next try, after its backoff — or dropped once the question is too old. */
  const scheduleNext = (item: Waiting) => {
    item.timer?.cancel();
    item.timer = null;
    const delay = adultCheckRetryDelay(item.attempt);
    if (deps.now() + delay - item.firstFailedAt > ADULT_CHECK_RETRY_GIVE_UP_MS) {
      waiting.delete(item.key);
      deps.log(
        '[adult-check] the server stopped retrying a held picture’s check; it stays held for the next re-check'
      );
      return;
    }
    item.timer = deps.schedule(() => void backgroundTry(item), delay);
  };

  /** One try now; settles the question (an answer kept) or schedules the next. */
  const tryNow = (
    item: Waiting,
    pageGone: () => boolean,
    forPage: boolean
  ): Promise<AdultGateVisionResult> => {
    if (item.running) {
      // A page waits for the try already running: it gets the result, so it isn't kept.
      if (forPage) item.handedOut = true;
      return item.running;
    }
    item.timer?.cancel();
    item.timer = null;
    item.handedOut = forPage;
    item.running = (async () => {
      let result: AdultGateVisionResult;
      try {
        result = await item.ask();
      } catch {
        result = { available: true, reply: null };
      }
      if (isRetryableAdultCheckFailure(result, pageGone())) {
        item.attempt += 1;
        if (waiting.get(item.key) === item) scheduleNext(item);
      } else {
        waiting.delete(item.key);
        // A reply no page has had yet: the next ask about this picture gets it. Anything else
        // (the LLM off, an unreadable reply) the page asks again as before.
        if (result.reply && !item.handedOut) answers.set(item.key, { result, at: deps.now() });
      }
      return result;
    })().finally(() => {
      item.running = null;
    });
    return item.running;
  };

  const backgroundTry = async (item: Waiting) => {
    item.timer = null;
    if (waiting.get(item.key) !== item) return;
    // The LLM is working (a run's checks, the writer), or another picture's try is: this try
    // waits its turn, backing off — never two model loads at once from here.
    if (backgroundRunning || deps.llmBusy()) {
      item.attempt += 1;
      scheduleNext(item);
      return;
    }
    backgroundRunning = true;
    try {
      // In the background nobody leaves: only a failed call counts as one.
      await tryNow(item, () => false, false);
    } finally {
      backgroundRunning = false;
    }
  };

  return {
    /**
     * Ask `question` through `ask`. An answer the server's retry already got is given at once; a
     * question the retry is asking now is waited for; one waiting for its next try is asked now
     * (the page's ask pulls it forward). A call that fails — or that the page leaves — is kept
     * and tried again in the background. The page gets what came back: a failure is no answer,
     * and its picture stays held.
     */
    async ask(
      question: AdultCheckQuestion,
      ask: () => Promise<AdultGateVisionResult>,
      pageGone: () => boolean
    ): Promise<AdultGateVisionResult> {
      dropOldAnswers();
      const key = adultCheckQuestionKey(question);
      const kept = answers.get(key);
      if (kept) {
        answers.delete(key);
        hits += 1;
        deps.log(
          `[adult-check] answered from the server's retry (${hits} since start), no model load`
        );
        return kept.result;
      }
      const known = waiting.get(key);
      if (known) return tryNow(known, pageGone, true);
      let result: AdultGateVisionResult;
      try {
        result = await ask();
      } catch {
        result = { available: true, reply: null };
      }
      if (isRetryableAdultCheckFailure(result, pageGone()) && !waiting.has(key)) {
        if (waiting.size >= ADULT_CHECK_RETRY_MAX_WAITING) {
          deps.log(
            '[adult-check] too many checks waiting for the vision model; this one is left to the re-check'
          );
          return result;
        }
        const item: Waiting = {
          key,
          // Asked again in the background on the same question, never the page's request.
          ask,
          firstFailedAt: deps.now(),
          attempt: 0,
          timer: null,
          running: null,
          handedOut: false,
        };
        waiting.set(key, item);
        scheduleNext(item);
        deps.log(
          `[adult-check] the vision model gave no answer${pageGone() ? ' (the page left)' : ''}; the server tries again in ${Math.round(adultCheckRetryDelay(0) / 1000)} s`
        );
      }
      return result;
    },
    /** Tests and status: how many questions wait for a try, and answers kept. */
    counts(): { waiting: number; answers: number; hits: number } {
      dropOldAnswers();
      return { waiting: waiting.size, answers: answers.size, hits };
    },
    /** Tests: wait for any try running now. */
    async idle(): Promise<void> {
      for (const item of waiting.values()) await item.running?.catch(() => undefined);
    },
    /** Stops every timer (tests). */
    clear(): void {
      for (const item of waiting.values()) item.timer?.cancel();
      waiting.clear();
      answers.clear();
      hits = 0;
    },
  };
}

export type AdultCheckRetry = ReturnType<typeof createAdultCheckRetry>;

const GLOBAL_KEY = '__castcutAdultCheckRetry';

/** The server's one retry (on globalThis, so every route bundle shares it). */
export function adultCheckRetry(): AdultCheckRetry {
  const scope = globalThis as Record<string, unknown>;
  return (scope[GLOBAL_KEY] ??= createAdultCheckRetry()) as AdultCheckRetry;
}
