import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectionResetOf, readRetryEnabled, sendReadWithOneRetry } from './read-retry';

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
