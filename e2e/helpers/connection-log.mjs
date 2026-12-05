/**
 * Connection log for e2e runs (issue #75: dropped connections, `read ECONNRESET`, on a GET from
 * the test client). Loaded with `NODE_OPTIONS=--import ./e2e/helpers/connection-log.mjs` and
 * active only when E2E_CONNECTION_LOG names a file. It goes into the test server and the test
 * workers alike, and only listens on Node's diagnostics channels: nothing is patched or changed.
 *
 * One JSON line per connection to or from the app's port when it closes, on both sides, and one
 * per failed client request: so a drop can be matched (by the client's port) with the server's
 * record of the same connection: who closed it, and how long it had been idle.
 */
import fs from 'node:fs';
import dc from 'node:diagnostics_channel';

const file = process.env.E2E_CONNECTION_LOG;
if (file) {
  const appPort = Number(
    new URL(process.env.PROMPT_API_URL || 'http://127.0.0.1:47832').port || 80
  );
  const sockets = new WeakMap();

  const write = record => {
    try {
      fs.appendFileSync(
        file,
        JSON.stringify({ t: Date.now(), pid: process.pid, ...record }) + '\n'
      );
    } catch {
      // A log that can't be written must never fail a test.
    }
  };

  const track = (socket, side) => {
    const state = {
      side,
      openedAt: Date.now(),
      requests: 0,
      lastResponseAt: 0,
      peerEndedAt: 0,
      port: 0,
    };
    sockets.set(socket, state);
    socket.once('end', () => {
      state.peerEndedAt = Date.now();
    });
    socket.once('close', hadError => {
      if (!state.port) return;
      const now = Date.now();
      write({
        event: 'close',
        side,
        // The client's own port: the key that joins a client record to the server's.
        clientPort: state.port,
        requests: state.requests,
        openMs: now - state.openedAt,
        idleMs: state.lastResponseAt ? now - state.lastResponseAt : null,
        // Who sent the first FIN: the other side ('peer'), or this side ('self', a keep-alive
        // timeout or a destroy).
        closedBy: state.peerEndedAt ? 'peer' : 'self',
        peerEndedMsBeforeClose: state.peerEndedAt ? now - state.peerEndedAt : null,
        hadError,
        error: state.error || null,
      });
    });
    socket.on('error', error => {
      state.error = error && error.code ? error.code : String(error);
    });
    return state;
  };

  dc.subscribe('net.server.socket', ({ socket }) => {
    if (socket.localPort !== appPort) return;
    track(socket, 'server').port = socket.remotePort;
  });

  dc.subscribe('net.client.socket', ({ socket }) => {
    const state = track(socket, 'client');
    socket.once('connect', () => {
      if (socket.remotePort === appPort) state.port = socket.localPort;
    });
  });

  dc.subscribe('http.server.response.finish', ({ response }) => {
    const state = response && response.socket && sockets.get(response.socket);
    if (state) {
      state.requests += 1;
      state.lastResponseAt = Date.now();
    }
  });

  dc.subscribe('http.client.response.finish', ({ request }) => {
    const state = request && request.socket && sockets.get(request.socket);
    if (state) {
      state.requests += 1;
      state.lastResponseAt = Date.now();
    }
  });

  dc.subscribe('http.client.request.error', ({ request, error }) => {
    const socket = request && request.socket;
    const state = socket && sockets.get(socket);
    if (!state || !state.port) return;
    const now = Date.now();
    write({
      event: 'request-error',
      side: 'client',
      clientPort: state.port,
      method: request.method,
      path: request.path,
      code: error && error.code ? error.code : String(error),
      reusedSocket: Boolean(request.reusedSocket),
      requestsBefore: state.requests,
      idleMs: state.lastResponseAt ? now - state.lastResponseAt : null,
      serverEndedMsBefore: state.peerEndedAt ? now - state.peerEndedAt : null,
    });
  });
}
