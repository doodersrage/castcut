import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('jobOwnerRefusal lookup retries (#997)', () => {
  it('retries only when the lookup throws, and stops at once on a real refusal', async () => {
    const mod = await import('./run-owner-server');
    assert.equal(
      typeof (mod as { jobOwnerRefusalWithLookup?: unknown }).jobOwnerRefusalWithLookup,
      'function'
    );
    const check = mod.jobOwnerRefusalWithLookup;

    // Transient throws twice, succeeds on 3rd try.
    let calls = 0;
    const okAfterRetry = check('carol', 'lined it up', {
      authEnabled: () => true,
      findUser: () => {
        calls += 1;
        if (calls < 3) throw new Error('database busy');
        return { enabled: true };
      },
    });
    assert.equal(okAfterRetry, null);
    assert.equal(calls, 3);

    // Throws all 3 tries -> stays refused.
    calls = 0;
    const alwaysThrows = check('carol', 'lined it up', {
      authEnabled: () => true,
      findUser: () => {
        calls += 1;
        throw new Error('database gone');
      },
    });
    assert.match(alwaysThrows ?? '', /could not be looked up/);
    assert.equal(calls, 3);

    // Account gone -> refused immediately (1 try).
    calls = 0;
    const gone = check('carol', 'lined it up', {
      authEnabled: () => true,
      findUser: () => {
        calls += 1;
        return null;
      },
    });
    assert.match(gone ?? '', /no longer exists/);
    assert.equal(calls, 1);

    // Account disabled -> refused immediately (1 try).
    calls = 0;
    const disabled = check('carol', 'lined it up', {
      authEnabled: () => true,
      findUser: () => {
        calls += 1;
        return { enabled: false };
      },
    });
    assert.match(disabled ?? '', /is disabled/);
    assert.equal(calls, 1);
  });
});
