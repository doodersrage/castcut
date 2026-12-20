/**
 * Unit tests never reach a real service: preloaded into every test process by
 * scripts/run-unit-tests.mjs (NODE_OPTIONS=--import=…), so Node children a test starts have it too.
 *
 * A developer's machine often runs the real things on the addresses the code falls back to:
 * ComfyUI (8188), LM Studio (1234), Ollama (11434), the app itself (47832), the Diffusers and voice
 * engines (8190, 8191). A test that forgot a fake could read from them, or queue a render there.
 * So a TCP connection is allowed only to a server the same process opened itself (`listen(0)`),
 * and refused at once otherwise — another port on this machine, the network, the internet.
 * A list of known ports would miss the next default, and a ComfyUI on a port of its own.
 *
 * It sits on net.Socket.connect, which fetch (undici), http, https, tls, http2 and WebSocket all
 * end in. The refusal reads as what an absent service gives (ECONNREFUSED), so code under test
 * behaves as on a machine where nothing runs. Code often swallows that, so every attempt is also
 * reported: the test file fails, and the runner lists them all at the end and fails the run.
 *
 * Deliberately no environment variable turns it off. A test of "nothing answers there" opens a
 * server, closes it and uses that port. Not covered: programs that aren't Node (python, ffmpeg) and
 * UDP.
 */
import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { relative } from 'node:path';
import { UNIT_TEST_NAME } from './unit-test-files.mjs';

/** Where attempts are written for the runner (set by it), one JSON line each. */
export const GUARD_LOG_ENV = 'CASTCUT_UNIT_NETWORK_LOG';
/** The test file a process belongs to, handed down to the children it starts. */
const FILE_ENV = 'CASTCUT_UNIT_TEST_FILE';

const reported = new Set();
const script = process.argv[1] ?? '';
if (UNIT_TEST_NAME.test(script)) process.env[FILE_ENV] = relative(process.cwd(), script);

/** The address a net.Socket.connect call names; null for a local socket file or pipe. */
function connectTarget(args) {
  // net.connect and undici hand over an already normalised [options, callback].
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') {
    return first.path && first.port === undefined
      ? null
      : { host: first.host || 'localhost', port: Number(first.port) };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null;
  return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: Number(first) };
}

/** This machine by address. `localhost` too; a name that only resolves here doesn't count. */
function isLoopback(host) {
  const name = host.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    name === 'localhost' ||
    name === '::1' ||
    name === '::' ||
    name === '0.0.0.0' ||
    /^(::ffff:)?127\.\d+\.\d+\.\d+$/.test(name)
  );
}

/**
 * A name pinned to this process's own server by the caller's `lookup` (server/url-safety-server.ts)
 * is let through; the answer is checked, so it can't lead anywhere else.
 */
function pinnedLookup(args, refuse) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const lookup = options?.lookup;
  if (typeof lookup !== 'function') return null;
  const checked = {
    ...options,
    lookup: (name, lookupOptions, callback) =>
      lookup(name, lookupOptions, (error, answer, family) => {
        const addresses = Array.isArray(answer) ? answer.map(entry => entry.address) : [answer];
        if (!error && !addresses.every(address => isLoopback(String(address)))) {
          return callback(refuse());
        }
        return callback(error, answer, family);
      }),
  };
  if (!Array.isArray(args[0])) return [checked, ...args.slice(1)];
  args[0][0] = checked;
  return args;
}

/** Ports this process opened. Kept after a close: "nothing answers there" tests use those. */
const ownPorts = new Set();
const emit = net.Server.prototype.emit;
net.Server.prototype.emit = function (event, ...args) {
  if (event === 'listening') {
    const address = this.address();
    if (address && typeof address === 'object') ownPorts.add(address.port);
  }
  return emit.call(this, event, ...args);
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const target = connectTarget(args);
  if (!target) return connect.apply(this, args);
  if (ownPorts.has(target.port)) {
    if (isLoopback(target.host)) return connect.apply(this, args);
    const pinned = pinnedLookup(args, () => refusal(`${target.host}:${target.port}`, target));
    if (pinned) return connect.apply(this, pinned);
  }
  const error = refusal(`${target.host}:${target.port}`, target);
  // Not at once: callers add their 'error' listener after connect() returns, and write to a socket
  // that is still connecting.
  this.connecting = true;
  process.nextTick(() => this.destroy(error));
  return this;
};

/** Names looked up without a connection of ours: they go to the network's DNS server. */
for (const api of [dns, dns.promises]) {
  const lookup = api.lookup;
  api.lookup = function (name, ...args) {
    if (!name || net.isIP(name) || isLoopback(name)) return lookup.call(this, name, ...args);
    const error = refusal(`${name} (DNS)`, { host: name });
    if (api === dns.promises) return Promise.reject(error);
    process.nextTick(args.at(-1), error);
    return {};
  };
}
syncBuiltinESMExports();

/** The error an attempt gets, reported. */
function refusal(address, { host, port }) {
  const file = process.env[FILE_ENV] || script || 'unknown test';
  const error = Object.assign(
    new Error(
      `Unit tests never reach a real service: ${file} tried to connect to ${address}. ` +
        'Fake the request (and keep the fake until the code under test has stopped asking), or ' +
        'start a server in the test and use its port. See scripts/unit-test-network-guard.mjs.'
    ),
    { code: 'ECONNREFUSED', syscall: 'connect', address: host, ...(port ? { port } : {}) }
  );
  report(file, address, error);
  return error;
}

function report(file, address, error) {
  if (reported.has(address)) return;
  reported.add(address);
  const log = process.env[GUARD_LOG_ENV];
  if (log) appendFileSync(log, `${JSON.stringify({ file, address })}\n`);
  // Said where it happened, as the code under test may swallow the error.
  console.error(error.stack);
}
// The file fails even when every test in it passed.
process.on('exit', () => {
  if (reported.size > 0 && !process.exitCode) process.exitCode = 1;
});
