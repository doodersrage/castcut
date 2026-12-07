import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { llmIdleTtlBody } from './client';
import { LLM_RUN_TTL_SECONDS, llmHeldForRun, resetLlmRunHoldsForTests } from './run-hold';
import { releaseLlmAfterRuns, startRunLlmHold, type RunLlmRelease } from './run-hold-server';

const LM = 'http://127.0.0.1:1234/v1';
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** A release that records what it unloaded, never waiting for real. */
function deps(extra: { inflight?: () => number } = {}) {
  const freed: string[] = [];
  const released: RunLlmRelease[] = [];
  return {
    freed,
    released,
    deps: {
      inflight: extra.inflight ?? (() => 0),
      wait: async () => undefined,
      env: {},
      free: async (baseUrl: string) => {
        freed.push(baseUrl);
        return { freed: ['qwen3-vl-8b'] };
      },
      onReleased: (release: RunLlmRelease) => void released.push(release),
    },
  };
}

describe('the LLM kept loaded while a run is going (run-hold.ts)', () => {
  afterEach(() => resetLlmRunHoldsForTests());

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
      llmIdleTtlBody(LM, {}); // the run's check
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
    llmIdleTtlBody(LM, {});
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
    llmIdleTtlBody(LM, {});
    end();
    for (let i = 0; i < 10; i += 1) await settle();
    assert.equal(waits, 2, 'a moment (one request finishes), then until the other has');
    assert.deepEqual(freed, [LM]);
  });

  it('a run started meanwhile keeps the model', async () => {
    const { deps: release, freed } = deps();
    const end = startRunLlmHold('run-a', release);
    llmIdleTtlBody(LM, {});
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
    llmIdleTtlBody(LM, {}); // noted under the default ttl
    end();
    await settle();
    assert.deepEqual(freed, []);
  });
});
