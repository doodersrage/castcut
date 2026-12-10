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
import { closedByOf, openerOf } from './connection-log-labels.mjs';

const file = process.env.E2E_CONNECTION_LOG;
if (file) {
  const appPort = Number(
    new URL(process.env.PROMPT_API_URL || 'http://127.0.0.1:47832').port || 80
  );
  const sockets = new WeakMap();
  // This process's own client ports to the app: a server socket from one of them is the server
  // fetching from itself.
  const ownClientPorts = new Set();
  let servesAppPort = false;
  const isTestProcess = Boolean(
    process.env.TEST_WORKER_INDEX || /playwright/.test(process.argv[1] || '')
  );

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

  // Page closes, navigations and failed browser requests beside the connections (E2E_PAGE_LOG=1;
  // page-event-log.mjs), to line the browser's resets up with them.
  if (isTestProcess && process.env.E2E_PAGE_LOG === '1') {
    const { logPageEvents } = await import('./page-event-log.mjs');
    logPageEvents(write);
  }

  const track = (socket, side) => {
    const state = {
      side,
      openedAt: Date.now(),
      requests: 0,
      lastResponseAt: 0,
      peerEndedAt: 0,
      port: 0,
      lastRequest: null,
      lastRequestAt: 0,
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
        // Who closed it: the other side with a FIN ('peer') or a reset ('peer-reset': no FIN,
        // then EPIPE / ECONNRESET), or this side ('self', a keep-alive timeout or a destroy).
        closedBy: closedByOf(state),
        // Who opened it, where this process can tell (connection-log-labels.mjs).
        opener: openerOf({
          side,
          ownClientPorts,
          clientPort: state.port,
          isTestProcess,
          servesAppPort,
        }),
        peerEndedMsBeforeClose: state.peerEndedAt ? now - state.peerEndedAt : null,
        hadError,
        error: state.error || null,
        // The last request on it (server side), e.g. "GET /api/health".
        lastRequest: state.lastRequest,
        // When it arrived: with a page event between it and the close, the page left mid-reply.
        lastRequestMsBeforeClose: state.lastRequestAt ? now - state.lastRequestAt : null,
      });
    });
    socket.on('error', error => {
      state.error = error && error.code ? error.code : String(error);
    });
    return state;
  };

  dc.subscribe('net.server.socket', ({ socket }) => {
    if (socket.localPort !== appPort) return;
    servesAppPort = true;
    track(socket, 'server').port = socket.remotePort;
  });

  dc.subscribe('net.client.socket', ({ socket }) => {
    const state = track(socket, 'client');
    socket.once('connect', () => {
      if (socket.remotePort === appPort) {
        state.port = socket.localPort;
        ownClientPorts.add(socket.localPort);
      }
    });
  });

  dc.subscribe('http.server.request.start', ({ request, socket }) => {
    const state = socket && sockets.get(socket);
    if (state && request) {
      state.lastRequest = `${request.method} ${(request.url || '').split('?')[0]}`;
      state.lastRequestAt = Date.now();
    }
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

  // The server's own fetches (undici) to the app's port: each failed one, with how long it ran.
  const undiciStarted = new WeakMap();
  const undiciToApp = request => {
    try {
      return Number(new URL(request.origin).port || 80) === appPort;
    } catch {
      return false;
    }
  };
  dc.subscribe('undici:request:create', ({ request }) => {
    if (request && undiciToApp(request)) undiciStarted.set(request, Date.now());
  });
  dc.subscribe('undici:request:error', ({ request, error }) => {
    if (!request || !undiciToApp(request)) return;
    const startedAt = undiciStarted.get(request);
    write({
      event: 'request-error',
      side: 'client',
      via: 'undici',
      opener: openerOf({
        side: 'client',
        ownClientPorts,
        clientPort: 0,
        isTestProcess,
        servesAppPort,
      }),
      method: request.method,
      path: request.path,
      code: error && error.code ? error.code : String(error),
      message: error && error.message ? String(error.message).slice(0, 200) : null,
      ranMs: startedAt ? Date.now() - startedAt : null,
    });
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
      opener: openerOf({
        side: 'client',
        ownClientPorts,
        clientPort: state.port,
        isTestProcess,
        servesAppPort,
      }),
      reusedSocket: Boolean(request.reusedSocket),
      requestsBefore: state.requests,
      idleMs: state.lastResponseAt ? now - state.lastResponseAt : null,
      serverEndedMsBefore: state.peerEndedAt ? now - state.peerEndedAt : null,
    });
  });
}
