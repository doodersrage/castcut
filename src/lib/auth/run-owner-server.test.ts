import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('jobOwnerRefusalWithRetry (#997)', () => {
  it('waits 500 ms then 1000 ms only on transient lookup failures, stops at once on real refusals', async () => {
    const { jobOwnerRefusalWithRetry } = await import('./run-owner-server');

    // Transient twice, succeeds on 3rd try.
    let calls = 0;
    const waits: number[] = [];
    const okAfterRetry = await jobOwnerRefusalWithRetry('carol', 'lined it up', {
      check: () => {
        calls += 1;
        if (calls < 3) {
          return {
            ok: false,
            reason: 'the account that lined it up could not be looked up',
            transient: true,
          };
        }
        return { ok: true };
      },
      wait: async ms => {
        waits.push(ms);
      },
    });
    assert.equal(okAfterRetry, null);
    assert.equal(calls, 3);
    assert.deepEqual(waits, [500, 1000]);

    // Transient on all 3 tries -> stays refused.
    calls = 0;
    const waits2: number[] = [];
    const alwaysFails = await jobOwnerRefusalWithRetry('carol', 'lined it up', {
      check: () => {
        calls += 1;
        return {
          ok: false,
          reason: 'the account that lined it up could not be looked up',
          transient: true,
        };
      },
      wait: async ms => {
        waits2.push(ms);
      },
    });
    assert.match(alwaysFails ?? '', /could not be looked up/);
    assert.equal(calls, 3);
    assert.deepEqual(waits2, [500, 1000]);

    // Real refusal (transient: false) -> refused immediately with zero waits.
    calls = 0;
    const waits3: number[] = [];
    const realRefusal = await jobOwnerRefusalWithRetry('carol', 'lined it up', {
      check: () => {
        calls += 1;
        return {
          ok: false,
          reason: 'the account that lined it up is disabled',
          transient: false,
        };
      },
      wait: async ms => {
        waits3.push(ms);
      },
    });
    assert.match(realRefusal ?? '', /is disabled/);
    assert.equal(calls, 1);
    assert.deepEqual(waits3, []);
  });
});
