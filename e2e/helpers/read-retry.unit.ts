import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  connectionResetOf,
  routeFetchRead,
  readRetryEnabled,
  sendReadWithOneRetry,
  sendWriteAfterFreshRead,
} from './read-retry';

/** A send that fails with each error in turn, then answers 'ok'; counts its calls. */
function sender(...errors: Error[]) {
  const state = { calls: 0 };
  const send = async () => {
    state.calls += 1;
    const error = errors.shift();
    if (error) throw error;
    return 'ok';
  };
  return { state, send };
}

const reset = () =>
  new Error('apiRequestContext.get: read ECONNRESET\nCall log:\n  - → GET http://127.0.0.1:1/x');

test('a read that hits a connection reset is sent once more, and the retry is logged', async () => {
  const { state, send } = sender(reset());
  const lines: string[] = [];
  const got = await sendReadWithOneRetry(
    'GET',
    'http://127.0.0.1:47951/api/gallery/media/a?variant=original',
    send,
    {
      log: line => lines.push(line),
      enabled: true,
    }
  );
  assert.equal(got, 'ok');
  assert.equal(state.calls, 2);
  assert.deepEqual(lines, [
    '[e2e-retry] GET /api/gallery/media/a?variant=original after ECONNRESET',
  ]);
});

test('only once: a second reset fails the read', async () => {
  const { state, send } = sender(reset(), reset());
  await assert.rejects(
    sendReadWithOneRetry('HEAD', '/x', send, { log: () => {}, enabled: true }),
    /ECONNRESET/
  );
  assert.equal(state.calls, 2);
});

test('a timeout, an HTTP error or another network error is never retried', async () => {
  for (const error of [
    new Error(
      'apiRequestContext.get: Timeout 30000ms exceeded.\nCall log:\n  - Received ECONNRESET, will retry'
    ),
    new Error('GET /x: 500'),
    new Error('apiRequestContext.get: connect ECONNREFUSED 127.0.0.1:1'),
  ]) {
    const { state, send } = sender(error);
    await assert.rejects(sendReadWithOneRetry('GET', '/x', send, { log: () => {}, enabled: true }));
    assert.equal(state.calls, 1, error.message);
  }
});

test('a write is never sent through the read retry', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const { state, send } = sender(reset());
    await assert.rejects(
      // @ts-expect-error: only GET and HEAD are accepted (a write would fail the type check too).
      sendReadWithOneRetry(method, '/x', send, { log: () => {}, enabled: true }),
      /never retried/
    );
    assert.equal(state.calls, 0, method);
  }
});

test('E2E_READ_RETRY=off: a reset fails the read and nothing is logged', async () => {
  const { state, send } = sender(reset());
  const lines: string[] = [];
  await assert.rejects(
    sendReadWithOneRetry('GET', '/x', send, { log: line => lines.push(line), enabled: false })
  );
  assert.equal(state.calls, 1);
  assert.deepEqual(lines, []);
  assert.equal(readRetryEnabled({ E2E_READ_RETRY: 'off' }), false);
  assert.equal(readRetryEnabled({ E2E_READ_RETRY: '0' }), false);
  assert.equal(readRetryEnabled({}), true);
});

test('what counts as a connection reset', () => {
  assert.equal(connectionResetOf(reset()), 'ECONNRESET');
  assert.equal(
    connectionResetOf(new Error('apiRequestContext.get: socket hang up')),
    'socket hang up'
  );
  assert.equal(
    connectionResetOf(Object.assign(new Error('x'), { code: 'ECONNRESET' })),
    'ECONNRESET'
  );
  assert.equal(
    connectionResetOf(new Error('Timeout 5000ms exceeded.\nCall log:\n  - read ECONNRESET')),
    null
  );
  assert.equal(connectionResetOf(new Error('read ETIMEDOUT')), null);
});

/** A write's send and its read-before, recording the order of calls. */
function writeParts(readErrors: Error[] = [], writeError?: Error) {
  const calls: string[] = [];
  const write = async () => {
    calls.push('write');
    if (writeError) throw writeError;
    return 'written';
  };
  const warmup = async () => {
    calls.push('read');
    const error = readErrors.shift();
    if (error) throw error;
    return 'read';
  };
  return { calls, write, warmup };
}

test('a write after a pause goes after one fresh read; a reset on that read is retried', async () => {
  const { calls, write, warmup } = writeParts([reset()]);
  const lines: string[] = [];
  const got = await sendWriteAfterFreshRead('POST', '/api/comfyui', write, warmup, {
    log: line => lines.push(line),
    enabled: true,
    now: () => 10_000,
    lastFinishedAt: () => 5_000,
  });
  assert.equal(got, 'written');
  assert.deepEqual(calls, ['read', 'read', 'write']);
  assert.deepEqual(lines, ['[e2e-retry] GET /manifest.json after ECONNRESET']);
});

test('a write straight after another request sends no read first', async () => {
  const { calls, write, warmup } = writeParts();
  await sendWriteAfterFreshRead('POST', '/x', write, warmup, {
    enabled: true,
    now: () => 10_000,
    lastFinishedAt: () => 9_500,
  });
  assert.deepEqual(calls, ['write']);
});

test('a write is sent once: a reset on the write itself is thrown, never retried', async () => {
  const { calls, write, warmup } = writeParts([], reset());
  await assert.rejects(
    sendWriteAfterFreshRead('POST', '/x', write, warmup, {
      log: () => {},
      enabled: true,
      now: () => 10_000,
      lastFinishedAt: () => 0,
    }),
    /ECONNRESET/
  );
  assert.deepEqual(calls, ['read', 'write']);
});

test('a read before a write that fails twice fails the step before the write is sent', async () => {
  const { calls, write, warmup } = writeParts([reset(), reset()]);
  await assert.rejects(
    sendWriteAfterFreshRead('PUT', '/x', write, warmup, {
      log: () => {},
      enabled: true,
      now: () => 10_000,
      lastFinishedAt: () => 0,
    }),
    /ECONNRESET/
  );
  assert.deepEqual(calls, ['read', 'read']);
});

test('E2E_READ_RETRY=off: no read before a write, and a read is never sent through it', async () => {
  const { calls, write, warmup } = writeParts();
  await sendWriteAfterFreshRead('DELETE', '/x', write, warmup, {
    enabled: false,
    now: () => 10_000,
    lastFinishedAt: () => 0,
  });
  assert.deepEqual(calls, ['write']);
  await assert.rejects(
    // @ts-expect-error: only writes are accepted.
    sendWriteAfterFreshRead('GET', '/x', write, warmup, { enabled: true }),
    /only writes/
  );
});

/** A stand-in for a page.route handler's route: its fetch fails with each error in turn. */
function fakeRoute(method: string, url: string, ...errors: Error[]) {
  const { state, send } = sender(...errors);
  const calls: unknown[] = [];
  const route = {
    request: () => ({ method: () => method, url: () => url }),
    fetch: async (options?: unknown) => {
      calls.push(options);
      return (await send()) as unknown;
    },
  } as unknown as Parameters<typeof routeFetchRead>[0];
  return { route, state, calls };
}

const routeReset = () =>
  new Error('route.fetch: read ECONNRESET\nCall log:\n  - → GET /api/health');

test('route.fetch read: a reset is sent once more, with the same retry line', async () => {
  const { route, state } = fakeRoute('GET', 'http://127.0.0.1:47951/api/health', routeReset());
  const lines: string[] = [];
  const got = await routeFetchRead(route, undefined, { log: l => lines.push(l), enabled: true });
  assert.equal(got, 'ok');
  assert.equal(state.calls, 2);
  assert.deepEqual(lines, ['[e2e-retry] GET /api/health after ECONNRESET']);
});

test('route.fetch read: a second reset fails it', async () => {
  const { route, state } = fakeRoute('HEAD', '/x', routeReset(), routeReset());
  await assert.rejects(
    routeFetchRead(route, undefined, { log: () => {}, enabled: true }),
    /ECONNRESET/
  );
  assert.equal(state.calls, 2);
});

test('route.fetch read: a timeout or an HTTP error is never retried', async () => {
  for (const error of [
    new Error('route.fetch: Timeout 30000ms exceeded.\nCall log:\n  - Received ECONNRESET'),
    new Error('GET /api/health: 500'),
  ]) {
    const { route, state } = fakeRoute('GET', '/api/health', error);
    await assert.rejects(routeFetchRead(route, undefined, { log: () => {}, enabled: true }));
    assert.equal(state.calls, 1, error.message);
  }
});

test('route.fetch: a write is sent once and never retried, by its own method or options.method', async () => {
  for (const [method, options] of [
    ['POST', undefined],
    ['PUT', undefined],
    ['DELETE', undefined],
    ['GET', { method: 'POST' }],
  ] as const) {
    const { route, state, calls } = fakeRoute(method, '/api/x', routeReset());
    const lines: string[] = [];
    await assert.rejects(
      routeFetchRead(route, options, { log: l => lines.push(l), enabled: true }),
      /ECONNRESET/
    );
    assert.equal(state.calls, 1, `${method} ${JSON.stringify(options)}`);
    assert.deepEqual(lines, []);
    assert.deepEqual(calls, [options]);
  }
});

test('route.fetch read: E2E_READ_RETRY=off sends it once', async () => {
  const { route, state } = fakeRoute('GET', '/api/health', routeReset());
  await assert.rejects(routeFetchRead(route, undefined, { log: () => {}, enabled: false }));
  assert.equal(state.calls, 1);
});
