import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  ADULT_CHECK_RETRY_DELAYS_MS,
  ADULT_CHECK_RETRY_GIVE_UP_MS,
  ADULT_CHECK_RETRY_MAX_WAITING,
  adultCheckRetryDelay,
  createAdultCheckRetry,
  isRetryableAdultCheckFailure,
  scheduleOutsidePage,
  type AdultCheckRetry,
} from './adult-check-retry-server';
import type { AdultGateVisionResult } from './adult-appearance-gate-server';
import type { AdultGateReply } from './adult-appearance-gate';
import { adultRecheckOutcome, runAdultRecheckOnce } from '@/lib/gallery/adult-recheck';
import { decideAdultGate } from './adult-appearance-gate';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import { stopsWithPage } from '@/lib/server/request-abort-server';
import { requestAbortSignal } from '@/lib/server/request-abort';

/**
 * Issue #276: a held plate's adult check waited about 6 minutes — the vision model couldn't load
 * with the GPU full, and the only retry was the Gallery's re-check in a page that stayed open.
 * The server now asks again on its own with backoff; the hold never lifts without a clear pass.
 */

const FAILED: AdultGateVisionResult = { available: true, reply: null, model: 'vision' };
const ADULT_REPLY: AdultGateReply = {
  answer: 'yes',
  youngestAge: 30,
  confidence: 95,
  people: 1,
};
const PASSED: AdultGateVisionResult = {
  available: true,
  reply: ADULT_REPLY,
  model: 'vision',
  text: '{"adult":"yes"}',
};
const QUESTION = { imageDataUrl: 'data:image/png;base64,AAAA' };

/** A clock and timers the test moves by hand. */
function fakeTime() {
  let now = 1_000_000;
  const timers: { at: number; fn: () => void; cancelled: boolean }[] = [];
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number) => {
      const timer = { at: now + ms, fn, cancelled: false };
      timers.push(timer);
      return { cancel: () => (timer.cancelled = true) };
    },
    /** The waits of the timers still set, from now. */
    pending: () => timers.filter(timer => !timer.cancelled).map(timer => timer.at - now),
    /** Moves the clock to the next timer and runs it. */
    async fireNext(): Promise<number> {
      const live = timers.filter(timer => !timer.cancelled).sort((a, b) => a.at - b.at);
      const next = live[0];
      if (!next) throw new Error('no timer set');
      next.cancelled = true;
      const waited = next.at - now;
      now = next.at;
      next.fn();
      await new Promise(resolve => setImmediate(resolve));
      return waited;
    },
  };
}

let retry: AdultCheckRetry | null = null;
afterEach(() => {
  retry?.clear();
  retry = null;
});

function setUp(options: { llmBusy?: () => boolean } = {}) {
  const time = fakeTime();
  const logs: string[] = [];
  retry = createAdultCheckRetry({
    now: time.now,
    schedule: time.schedule,
    llmBusy: options.llmBusy ?? (() => false),
    log: line => logs.push(line),
  });
  return { time, logs, retry };
}

describe('adult check retry timing (issue #276)', () => {
  it('backs off 15 s, 30 s, 1, 2, 4 min, then every 5 min', () => {
    assert.deepEqual(
      [0, 1, 2, 3, 4, 5, 6, 20].map(adultCheckRetryDelay),
      [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]
    );
    assert.equal(adultCheckRetryDelay(-3), ADULT_CHECK_RETRY_DELAYS_MS[0]);
  });

  it('retries a failed call or a page that left, never a setting or a read answer', () => {
    assert.equal(isRetryableAdultCheckFailure(FAILED, false), true);
    assert.equal(isRetryableAdultCheckFailure(FAILED, true), true);
    // The model answered but the reply couldn't be read: the model loaded — the page's re-check.
    assert.equal(isRetryableAdultCheckFailure({ ...FAILED, text: 'hmm' }, false), false);
    assert.equal(isRetryableAdultCheckFailure({ ...FAILED, text: 'hmm' }, true), true);
    assert.equal(
      isRetryableAdultCheckFailure({ available: false, why: 'the LLM is off', reply: null }, true),
      false
    );
    assert.equal(isRetryableAdultCheckFailure(PASSED, true), false);
  });

  it('a model that cannot load is tried again on the backoff, with no page asking', async () => {
    const { time, retry } = setUp();
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return calls < 4 ? FAILED : PASSED;
    };
    const first = await retry.ask(QUESTION, ask, () => false);
    assert.equal(first.reply, null, 'the page gets no answer: the picture stays held');
    assert.deepEqual(time.pending(), [15_000]);
    assert.equal(await time.fireNext(), 15_000);
    assert.deepEqual(time.pending(), [30_000]);
    assert.equal(await time.fireNext(), 30_000);
    assert.deepEqual(time.pending(), [60_000]);
    assert.equal(await time.fireNext(), 60_000);
    assert.equal(calls, 4);
    assert.deepEqual(time.pending(), [], 'answered: no more tries');
    assert.deepEqual(retry.counts(), { waiting: 0, answers: 1, hits: 0 });
    // The next ask (the re-check, any page) gets the answer without asking the model.
    const next = await retry.ask(QUESTION, async () => assert.fail('asked again'), () => false);
    assert.equal(next, PASSED);
    assert.deepEqual(retry.counts(), { waiting: 0, answers: 0, hits: 1 });
  });

  it('a check the page left is kept and tried again in the background', async () => {
    const { time, retry } = setUp();
    const results = [FAILED, PASSED];
    const first = await retry.ask(QUESTION, async () => results.shift()!, () => true);
    assert.equal(first.reply, null);
    await time.fireNext();
    assert.equal((await retry.ask(QUESTION, async () => FAILED, () => false)).reply, ADULT_REPLY);
  });

  it('waits its turn while the LLM is busy, backing off', async () => {
    let busy = true;
    const { time, retry } = setUp({ llmBusy: () => busy });
    let calls = 0;
    await retry.ask(
      QUESTION,
      async () => {
        calls += 1;
        return calls === 1 ? FAILED : PASSED;
      },
      () => false
    );
    await time.fireNext();
    assert.equal(calls, 1, 'not asked while the LLM works');
    assert.deepEqual(time.pending(), [30_000]);
    busy = false;
    await time.fireNext();
    assert.equal(calls, 2);
  });

  it('a page asking while a try waits pulls it forward, and only one try runs', async () => {
    const { time, retry } = setUp();
    let calls = 0;
    const ask = async () => {
      calls += 1;
      return calls === 1 ? FAILED : PASSED;
    };
    await retry.ask(QUESTION, ask, () => false);
    const again = await retry.ask(QUESTION, ask, () => false);
    assert.equal(again, PASSED);
    assert.equal(calls, 2);
    assert.deepEqual(time.pending(), [], 'the scheduled try was taken off');
    // The page had the answer itself: it is not handed out a second time.
    assert.deepEqual(retry.counts(), { waiting: 0, answers: 0, hits: 0 });
  });

  it('a page waiting on a running background try gets it once, not again later', async () => {
    const { time, retry } = setUp();
    let release: (result: AdultGateVisionResult) => void = () => undefined;
    let calls = 0;
    const ask = () => {
      calls += 1;
      return calls === 1 ? Promise.resolve(FAILED) : new Promise<AdultGateVisionResult>(r => (release = r));
    };
    await retry.ask(QUESTION, ask, () => false);
    await time.fireNext(); // the background try starts and hangs
    const page = retry.ask(QUESTION, ask, () => false);
    release(PASSED);
    assert.equal(await page, PASSED);
    assert.equal(calls, 2);
    assert.deepEqual(retry.counts(), { waiting: 0, answers: 0, hits: 0 });
  });

  it('one background try at a time across pictures: the others back off', async () => {
    const { time, retry } = setUp();
    let release: (result: AdultGateVisionResult) => void = () => undefined;
    const asked: string[] = [];
    const askFor = (name: string) => {
      let calls = 0;
      return () => {
        calls += 1;
        if (calls > 1) asked.push(name);
        return calls === 1
          ? Promise.resolve(FAILED)
          : new Promise<AdultGateVisionResult>(r => (release = r));
      };
    };
    await retry.ask({ imageDataUrl: 'data:a' }, askFor('a'), () => false);
    await retry.ask({ imageDataUrl: 'data:b' }, askFor('b'), () => false);
    await time.fireNext(); // a's try starts and hangs
    await time.fireNext(); // b's timer fires while a's try runs: backs off
    assert.deepEqual(asked, ['a']);
    assert.ok(time.pending().includes(30_000), 'b waits its next backoff');
    release(FAILED);
  });

  it('gives up after an hour and says so; nothing is answered, nothing released', async () => {
    const { time, logs, retry } = setUp();
    let calls = 0;
    await retry.ask(
      QUESTION,
      async () => {
        calls += 1;
        return FAILED;
      },
      () => false
    );
    let waited = 0;
    while (time.pending().length > 0) waited += await time.fireNext();
    assert.ok(waited <= ADULT_CHECK_RETRY_GIVE_UP_MS);
    assert.ok(calls > 10, `tried ${calls} times`);
    assert.deepEqual(retry.counts(), { waiting: 0, answers: 0, hits: 0 });
    assert.ok(logs.some(line => /stopped retrying/.test(line)));
  });

  it('keeps at most a few questions waiting (each holds its picture)', async () => {
    const { retry } = setUp();
    for (let index = 0; index < ADULT_CHECK_RETRY_MAX_WAITING + 3; index += 1) {
      await retry.ask({ imageDataUrl: `data:image/png;base64,${index}` }, async () => FAILED, () => false);
    }
    assert.equal(retry.counts().waiting, ADULT_CHECK_RETRY_MAX_WAITING);
  });

  it('answers are kept per question: another option or picture is asked fresh', async () => {
    const { time, retry } = setUp();
    const results = [FAILED, PASSED];
    await retry.ask(QUESTION, async () => results.shift()!, () => false);
    await time.fireNext();
    let asked = false;
    await retry.ask({ ...QUESTION, clothed: true }, async () => ((asked = true), FAILED), () => false);
    assert.equal(asked, true);
  });

  it('a background try runs outside the page request that started it', async () => {
    // Set inside a page request that has gone, the timer must not carry its aborted signal.
    const controller = new AbortController();
    let inside: AbortSignal | undefined;
    let fired: Promise<AbortSignal | undefined> | null = null;
    const handler = stopsWithPage(async () => {
      inside = requestAbortSignal();
      controller.abort();
      fired = new Promise(resolve => scheduleOutsidePage(() => resolve(requestAbortSignal()), 0));
      return new Response('ok');
    });
    await handler(new Request('http://localhost/api/adult-check', { signal: controller.signal }));
    assert.equal(inside?.aborted, true, 'the handler ran inside the page request');
    assert.equal(await fired!, undefined);
  });
});

describe('the hold stays until the check passes (issue #276)', () => {
  const heldPlate = (): ComfyGalleryEntry =>
    ({
      id: 'plate-1',
      promptId: 'p-1',
      prompt: '',
      comfyUrl: '',
      status: 'completed',
      queuedAt: 1,
      images: [{ filename: 'plate.png', subfolder: '', type: 'output' }],
      adultCheck: {
        state: 'pending',
        sweep: true,
        at: 1,
        reason: 'held for the adult check',
        picture: { flag: 'adult', score: 0.35 },
      },
    }) as ComfyGalleryEntry;

  /** The re-check's pass with the gate answered by the server's retry. */
  async function recheck(answer: AdultGateVisionResult) {
    const marks: unknown[] = [];
    const persisted: string[] = [];
    const result = await runAdultRecheckOnce(
      {
        llmFree: async () => true,
        entries: () => [heldPlate()],
        imageUrl: () => '/api/comfyui/view?filename=plate.png',
        check: async () => ({
          ...decideAdultGate({ visionAvailable: answer.available, reply: answer.reply, strongTake: true }),
          reply: answer.reply,
        }),
        setMark: (_promptId, check) => marks.push(check),
        persist: entry => persisted.push(entry.id),
      },
      new Set()
    );
    return { result, marks, persisted };
  }

  it('while the server retries, the plate stays held: no mark, no kept copy', async () => {
    const { time, retry } = setUp();
    const answer = await retry.ask(QUESTION, async () => FAILED, () => false);
    for (let tries = 0; tries < 5; tries += 1) await time.fireNext();
    const { result, marks, persisted } = await recheck(answer);
    assert.equal(result.status, 'held');
    assert.deepEqual(marks, []);
    assert.deepEqual(persisted, []);
  });

  it('a failed check never releases it, whatever the model left out', () => {
    for (const failed of [
      FAILED,
      { ...FAILED, text: 'unreadable' },
      { available: false, why: 'no vision model found', reply: null },
    ]) {
      const decision = decideAdultGate({
        visionAvailable: failed.available,
        reply: failed.reply,
        strongTake: true,
      });
      assert.equal(adultRecheckOutcome({ ...decision, reply: failed.reply }), null);
    }
  });

  it('only the retry’s clear pass lets the re-check pass it', async () => {
    const { time, retry } = setUp();
    const results = [FAILED, PASSED];
    await retry.ask(QUESTION, async () => results.shift()!, () => false);
    await time.fireNext();
    const answer = await retry.ask(QUESTION, async () => FAILED, () => false);
    const { result, marks } = await recheck(answer);
    assert.equal(result.status, 'passed');
    assert.equal((marks[0] as { state: string }).state, 'passed');
  });
});
