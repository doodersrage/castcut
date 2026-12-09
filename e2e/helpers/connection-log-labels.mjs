/**
 * How the e2e connection log (connection-log.mjs, issue #75) names who closed a connection and
 * who opened it. Plain functions, so they can be unit-tested (connection-log-labels.unit.mjs).
 */

/** Socket errors that mean the other side dropped the connection abruptly (an RST, no FIN). */
const PEER_RESET_ERRORS = new Set(['EPIPE', 'ECONNRESET']);

/**
 * Who closed a connection, seen from one side:
 * - 'peer': the other side sent a FIN first (an orderly close);
 * - 'peer-reset': no FIN came, but writing or reading failed with EPIPE / ECONNRESET: the other
 *   side reset the connection (a browser closing a page does this);
 * - 'self': this side closed it (a keep-alive timeout, a destroy), with no sign of the peer.
 */
export function closedByOf({ peerEndedAt, error }) {
  if (peerEndedAt) return 'peer';
  if (error && PEER_RESET_ERRORS.has(error)) return 'peer-reset';
  return 'self';
}

/**
 * Which client opened a connection to the app, as far as one process can tell:
 * - on the server, 'server-internal' when the client end is one of the server's own sockets (its
 *   fetches to itself); otherwise null (another process: the test runner or the browser);
 * - on a client, 'test-runner' in a Playwright process (TEST_WORKER_INDEX is set in workers, and
 *   the runner's main process loads the config), else 'server-internal' when this process also
 *   serves the app's port, else 'other'.
 */
export function openerOf({ side, ownClientPorts, clientPort, isTestProcess, servesAppPort }) {
  if (side === 'server') return ownClientPorts.has(clientPort) ? 'server-internal' : null;
  if (servesAppPort) return 'server-internal';
  return isTestProcess ? 'test-runner' : 'other';
}

/**
 * The opener of a server record once both sides' logs are joined (connection-log-report.mjs):
 * its own label when it has one, else the label of a client record from another process with the
 * same client port and time, else 'browser/other' (Chromium's connections are not logged).
 */
export function joinedOpenerOf(serverRecord, clientRecords) {
  if (serverRecord.opener) return serverRecord.opener;
  const match = clientRecords.find(
    r =>
      r.clientPort === serverRecord.clientPort &&
      r.pid !== serverRecord.pid &&
      Math.abs(r.t - serverRecord.t) < 120_000
  );
  return match ? match.opener || 'test-runner' : 'browser/other';
}
