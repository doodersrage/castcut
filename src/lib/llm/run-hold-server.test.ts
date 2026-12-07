import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { llmIdleTtlBody } from './client';
import { LLM_RUN_TTL_SECONDS, llmHeldForRun, resetLlmRunHoldsForTests } from './run-hold';
import {
  freeRunLoadedLlm,
  isAskedModel,
  releaseLlmAfterRuns,
  resetLlmRunSnapshotsForTests,
  startRunLlmHold,
  type RunLlmRelease,
} from './run-hold-server';
import type { LoadedLlmModel } from './vram-free-server';

const LM = 'http://127.0.0.1:1234/v1';
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

const MODEL = 'qwen3-vl-8b';
/** The run's check: an LLM request for the run's model. */
const ask = () => llmIdleTtlBody(LM, {}, undefined, MODEL);

/**
 * A release that records what it unloaded, never waiting for real. The server has `loadedBefore`
 * loaded when the first run starts (null: can't tell) and `loadedAfter` when the runs end.
 */
function deps(
  extra: {
    inflight?: () => number;
    loadedBefore?: LoadedLlmModel[] | null;
    loadedAfter?: LoadedLlmModel[];
  } = {}
) {
  const freed: string[] = [];
  const released: RunLlmRelease[] = [];
  const unloaded: string[] = [];
  return {
    freed,
    released,
    unloaded,
    deps: {
      inflight: extra.inflight ?? (() => 0),
      wait: async () => undefined,
      env: {},
      servers: () => [LM],
      loaded: async () => (extra.loadedBefore === undefined ? [] : extra.loadedBefore),
      free: async (baseUrl: string, only: (model: LoadedLlmModel) => boolean) => {
        freed.push(baseUrl);
        const picked = (extra.loadedAfter ?? [{ id: MODEL, key: MODEL }])
          .filter(only)
          .map(model => model.id);
        unloaded.push(...picked);
        return { freed: picked };
      },
      onReleased: (release: RunLlmRelease) => void released.push(release),
    },
  };
}

describe('the LLM kept loaded while a run is going (run-hold.ts)', () => {
  afterEach(() => {
    resetLlmRunHoldsForTests();
    resetLlmRunSnapshotsForTests();
  });

  it('a run’s requests ask for the long ttl; before and after it, the normal one', () => {
    assert.deepEqual(llmIdleTtlBody(LM, {}), { ttl: 10 });
    const { deps: release } = deps();
    const end = startRunLlmHold('run-1', release);
    assert.equal(llmHeldForRun(), true);
    assert.deepEqual(llmIdleTtlBody(LM, {}), { ttl: LLM_RUN_TTL_SECONDS });
    end();
    assert.equal(llmHeldForRun(), false);
    assert.deepEqual(llmIdleTtlBody(LM, {}), { ttl: 10 });
  });

  it('the ttl is always finite; a server elsewhere, or an idle ttl switched off, is left as it was', () => {
    assert.ok(Number.isFinite(LLM_RUN_TTL_SECONDS) && LLM_RUN_TTL_SECONDS > 0);
    assert.deepEqual(llmIdleTtlBody(LM, {}, true), { ttl: LLM_RUN_TTL_SECONDS });
    // A longer idle ttl set by hand stays the longer.
    assert.deepEqual(llmIdleTtlBody(LM, { LLM_IDLE_TTL_SECONDS: '7200' }, true), { ttl: 7200 });
    assert.deepEqual(llmIdleTtlBody('https://api.example.com/v1', {}, true), {});
    assert.deepEqual(llmIdleTtlBody(LM, { LLM_IDLE_TTL_SECONDS: '0' }, true), {});
  });

  it('the last run to end unloads the model it kept loaded — whether done, cancelled or failed', async () => {
    for (const how of ['done', 'cancelled', 'failed']) {
      const { deps: release, freed, released } = deps();
      const end = startRunLlmHold(`run-${how}`, release);
      ask(); // the run's check
      end();
      await settle();
      assert.deepEqual(freed, [LM], how);
      assert.equal(released.length, 1, how);
    }
  });

  it('two runs: only the last to end releases; ending twice does nothing more', async () => {
    const one = deps();
    const two = deps();
    const endOne = startRunLlmHold('run-1', one.deps);
    const endTwo = startRunLlmHold('run-2', two.deps);
    ask();
    endOne();
    endOne();
    await settle();
    assert.deepEqual(one.freed, [], 'run 2 still needs it');
    assert.deepEqual(llmIdleTtlBody(LM, {}), { ttl: LLM_RUN_TTL_SECONDS });
    endTwo();
    await settle();
    assert.deepEqual(two.freed, [LM]);
  });

  it('a run that never asked the LLM unloads nothing', async () => {
    const { deps: release, freed, released } = deps();
    startRunLlmHold('run-1', release)();
    await settle();
    assert.deepEqual(freed, []);
    assert.deepEqual(released, [[]]);
  });

  it('waits for requests still in flight before unloading', async () => {
    let inflight = 2;
    const { deps: release, freed } = deps();
    let waits = 0;
    const end = startRunLlmHold('run-1', {
      ...release,
      inflight: () => inflight,
      wait: async () => {
        waits += 1;
        assert.deepEqual(freed, [], 'not while a request is in flight');
        inflight = Math.max(0, inflight - 1);
      },
    });
    ask();
    end();
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(waits, 2, 'a moment (one request finishes), then until the other has');
    assert.deepEqual(freed, [LM]);
  });

  it('a run started meanwhile keeps the model', async () => {
    const { deps: release, freed } = deps();
    const end = startRunLlmHold('run-a', release);
    ask();
    end();
    const endB = startRunLlmHold('run-b', release); // started before the release looked
    await settle();
    assert.deepEqual(freed, [], 'run b keeps it');
    assert.deepEqual(await releaseLlmAfterRuns(release), []);
    endB();
    await settle();
    assert.deepEqual(freed, [LM], 'run b ends: unloaded then');
  });

  it('an idle ttl switched off (kept loaded by choice) is never unloaded at the end', async () => {
    const { deps: release, freed } = deps();
    const end = startRunLlmHold('run-1', { ...release, env: { LLM_IDLE_TTL_SECONDS: '0' } });
    ask(); // noted under the default ttl
    end();
    await settle();
    assert.deepEqual(freed, []);
  });

  it('a model already loaded when the run started (by hand, by another app) is left alone', async () => {
    const byHand = { id: 'my-chat-model', key: 'my-chat-model' };
    const sameAsRunByHand = { id: MODEL, key: MODEL };
    // The run's model was loaded by hand before the run: the run used it, but it stays.
    const one = deps({ loadedBefore: [sameAsRunByHand], loadedAfter: [sameAsRunByHand] });
    const endOne = startRunLlmHold('run-1', one.deps);
    ask();
    endOne();
    await settle();
    assert.deepEqual(one.unloaded, []);
    // Loaded by the run, beside another model loaded by hand: only the run's goes.
    const two = deps({
      loadedBefore: [byHand],
      loadedAfter: [byHand, { id: MODEL, key: MODEL }, { id: 'other-app-model' }],
    });
    const endTwo = startRunLlmHold('run-2', two.deps);
    ask();
    endTwo();
    await settle();
    assert.deepEqual(two.unloaded, [MODEL], 'not the hand-loaded one, not one the run never asked for');
  });

  it('a second copy the run loaded (key:2) goes; the first, loaded before, stays', async () => {
    const first = { id: MODEL, key: MODEL };
    const second = { id: `${MODEL}:2`, key: MODEL };
    const run = deps({ loadedBefore: [first], loadedAfter: [first, second] });
    const end = startRunLlmHold('run-1', run.deps);
    ask();
    end();
    await settle();
    assert.deepEqual(run.unloaded, [`${MODEL}:2`]);
  });

  it('what was loaded before is unknown: nothing is unloaded, its ttl releases it', async () => {
    const run = deps({ loadedBefore: null });
    const end = startRunLlmHold('run-1', run.deps);
    ask();
    end();
    await settle();
    assert.deepEqual(run.freed, []);
    assert.match(run.released[0]?.[0]?.skipped ?? '', /not known/);
  });

  it('what was loaded is read when the first run starts, not when a second joins', async () => {
    let reads = 0;
    const run = deps();
    const counted = {
      ...run.deps,
      loaded: async () => {
        reads += 1;
        return [];
      },
    };
    const endA = startRunLlmHold('run-a', counted);
    const endB = startRunLlmHold('run-b', counted);
    ask();
    endA();
    endB();
    await settle();
    assert.equal(reads, 1);
    assert.deepEqual(run.unloaded, [MODEL]);
  });

  it('isAskedModel matches by key, instance id or a numbered copy, any case', () => {
    assert.equal(isAskedModel({ id: 'Qwen3-VL-8B' }, [MODEL]), true);
    assert.equal(isAskedModel({ id: 'inst-7', key: MODEL }, [MODEL]), true);
    assert.equal(isAskedModel({ id: `${MODEL}:3` }, [MODEL]), true);
    assert.equal(isAskedModel({ id: 'qwen3-vl-8b-instruct' }, [MODEL]), false);
  });

  it('out of memory mid-run: only the run’s model unloads; the hand-loaded one is named, kept', async () => {
    const byHand = { id: 'my-chat-model', key: 'my-chat-model' };
    const runModel = { id: MODEL, key: MODEL };
    let loadedNow: LoadedLlmModel[] = [byHand];
    const unloaded: string[] = [];
    const hold = deps();
    const end = startRunLlmHold('run-1', {
      ...hold.deps,
      loaded: async () => loadedNow,
    });
    loadedNow = [byHand, runModel]; // the run's check loaded its model
    ask();
    await settle();
    const result = await freeRunLoadedLlm({
      loaded: async () => loadedNow,
      free: async (_url, only) => {
        const picked = loadedNow.filter(only).map(model => model.id);
        unloaded.push(...picked);
        loadedNow = loadedNow.filter(model => !picked.includes(model.id));
        return { freed: picked };
      },
    });
    assert.deepEqual(unloaded, [MODEL]);
    assert.deepEqual(result, { freed: [MODEL], alsoLoaded: ['my-chat-model'] });
    assert.equal(llmHeldForRun(), true, 'the run keeps its hold');
    end();
  });

  it('out of memory with what was loaded before unknown: nothing unloaded, the others named', async () => {
    const hold = deps({ loadedBefore: null });
    const end = startRunLlmHold('run-1', hold.deps);
    ask();
    await settle();
    let freedCalls = 0;
    const result = await freeRunLoadedLlm({
      loaded: async () => [{ id: MODEL, key: MODEL }],
      free: async () => {
        freedCalls += 1;
        return { freed: [] };
      },
    });
    assert.equal(freedCalls, 0);
    assert.deepEqual(result, { freed: [], alsoLoaded: [MODEL] });
    end();
  });
});
