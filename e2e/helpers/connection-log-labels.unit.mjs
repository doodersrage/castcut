import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closedByOf, joinedOpenerOf, openerOf } from './connection-log-labels.mjs';

test('who closed: a FIN from the other side, a reset by it, or this side', () => {
  assert.equal(closedByOf({ peerEndedAt: 5, error: undefined }), 'peer');
  assert.equal(closedByOf({ peerEndedAt: 5, error: 'EPIPE' }), 'peer');
  // No FIN, then a write or read failed: the other side reset it (a browser closing a page).
  assert.equal(closedByOf({ peerEndedAt: 0, error: 'EPIPE' }), 'peer-reset');
  assert.equal(closedByOf({ peerEndedAt: 0, error: 'ECONNRESET' }), 'peer-reset');
  // A keep-alive timeout: no FIN, no error.
  assert.equal(closedByOf({ peerEndedAt: 0, error: undefined }), 'self');
  // Another error is not a sign of the peer.
  assert.equal(closedByOf({ peerEndedAt: 0, error: 'ETIMEDOUT' }), 'self');
});

test('who opened it, seen from one process', () => {
  const ownClientPorts = new Set([40001]);
  const server = { side: 'server', ownClientPorts, isTestProcess: false, servesAppPort: true };
  assert.equal(openerOf({ ...server, clientPort: 40001 }), 'server-internal');
  assert.equal(openerOf({ ...server, clientPort: 40002 }), null);
  const client = { side: 'client', ownClientPorts, clientPort: 40003 };
  assert.equal(openerOf({ ...client, isTestProcess: true, servesAppPort: false }), 'test-runner');
  assert.equal(
    openerOf({ ...client, isTestProcess: false, servesAppPort: true }),
    'server-internal'
  );
  assert.equal(openerOf({ ...client, isTestProcess: false, servesAppPort: false }), 'other');
});

test('who opened it, once both sides are joined', () => {
  const server = { pid: 1, t: 1000, clientPort: 50000, opener: null };
  const runner = { pid: 2, t: 1001, clientPort: 50000, side: 'client', opener: 'test-runner' };
  assert.equal(joinedOpenerOf(server, [runner]), 'test-runner');
  // No logged client: Chromium's connections are not logged.
  assert.equal(joinedOpenerOf(server, []), 'browser/other');
  // The same port much later is another connection.
  assert.equal(joinedOpenerOf(server, [{ ...runner, t: 500_000 }]), 'browser/other');
  assert.equal(joinedOpenerOf({ ...server, opener: 'server-internal' }, []), 'server-internal');
});
