/**
 * The unit tests' network guard (unit-test-network-guard.mjs). The "real service" here is a server
 * this test starts: to the child processes it is somebody else's, as ComfyUI is. Without the guard
 * they reach it, so nothing real is at risk when the guard breaks.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GUARD_LOG_ENV } from './unit-test-network-guard.mjs';

const GUARD = new URL('./unit-test-network-guard.mjs', import.meta.url).href;
const RUNNER = fileURLToPath(new URL('./run-unit-tests.mjs', import.meta.url));

let dir;
let service;
let port;
/** Connections that reached the service. */
let reached = 0;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'castcut-network-guard-'));
  service = http.createServer((_req, res) => res.end('answered'));
  service.on('connection', () => (reached += 1));
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  port = service.address().port;
});

after(async () => {
  service.closeAllConnections();
  await new Promise(resolve => service.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

const start = (args, env) =>
  new Promise(resolve => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env } });
    let output = '';
    child.stdout.on('data', chunk => (output += chunk));
    child.stderr.on('data', chunk => (output += chunk));
    child.on('close', status => resolve({ status, output }));
  });

let runs = 0;
/** Runs a script under the guard, as a process of the test file `some.test.ts`. */
async function guarded(code) {
  const log = join(dir, `refused-${(runs += 1)}.jsonl`);
  writeFileSync(log, '');
  const result = await start(['--input-type=module', '-e', code], {
    NODE_OPTIONS: `--import=${GUARD}`,
    [GUARD_LOG_ENV]: log,
    CASTCUT_UNIT_TEST_FILE: 'src/some.test.ts',
    PORT: String(port),
  });
  const refused = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { ...result, refused };
}

const CLIENTS = {
  fetch: `await fetch('http://127.0.0.1:' + process.env.PORT).catch(() => {});`,
  'fetch, by localhost': `await fetch('http://localhost:' + process.env.PORT).catch(() => {});`,
  http: `import http from 'node:http';
    await new Promise(done => http.get('http://127.0.0.1:' + process.env.PORT, done).on('error', done));`,
  https: `import https from 'node:https';
    await new Promise(done => https.get('https://127.0.0.1:' + process.env.PORT, done).on('error', done));`,
  net: `import net from 'node:net';
    await new Promise(done => net.connect(+process.env.PORT, '127.0.0.1', done).on('error', done));
    process.exit();`,
  WebSocket: `await new Promise(done => { new WebSocket('ws://127.0.0.1:' + process.env.PORT).onerror = done; });`,
  'a Node child': `import { spawnSync } from 'node:child_process';
    spawnSync(process.execPath, ['-e', "fetch('http://127.0.0.1:' + process.env.PORT).catch(() => {})"]);`,
};

describe('unit test network guard', () => {
  for (const [name, code] of Object.entries(CLIENTS)) {
    it(`${name}: a service the test did not start is never reached, though the error is swallowed`, async () => {
      const before = reached;
      const { status, output, refused } = await guarded(code);
      assert.equal(reached, before, 'nothing connected');
      assert.equal(refused.length, 1, output);
      assert.equal(refused[0].file, 'src/some.test.ts');
      assert.match(refused[0].address, new RegExp(`^(127\\.0\\.0\\.1|localhost):${port}$`));
      if (name === 'a Node child') return; // its own exit code; the runner reads the log
      assert.equal(status, 1);
      assert.match(output, new RegExp(`src/some\\.test\\.ts tried to connect to .*:${port}`));
    });
  }

  it('the error reads as a service that is not running', async () => {
    const { output } = await guarded(
      `await fetch('http://127.0.0.1:' + process.env.PORT).catch(e => console.log('code', e.cause.code));`
    );
    assert.match(output, /code ECONNREFUSED/);
  });

  it('refuses the network beyond this machine, by address and by name', async () => {
    // Documentation addresses (RFC 5737, RFC 2606): no host has them.
    const { status, refused } = await guarded(`
      import dns from 'node:dns/promises';
      await fetch('http://192.0.2.1/').catch(() => {});
      await fetch('https://castcut.invalid/').catch(() => {});
      await dns.lookup('castcut.invalid').catch(() => {});`);
    assert.equal(status, 1);
    assert.deepEqual(
      refused.map(entry => entry.address),
      ['192.0.2.1:80', 'castcut.invalid:443', 'castcut.invalid (DNS)']
    );
  });

  it("a test's own servers keep working, and its closed ones refuse as usual", async () => {
    const { status, output, refused } = await guarded(`
      import http from 'node:http';
      const server = http.createServer((_req, res) => res.end('own server'));
      await new Promise(done => server.listen(0, '127.0.0.1', done));
      const url = 'http://127.0.0.1:' + server.address().port;
      console.log(await (await fetch(url)).text());
      server.closeAllConnections();
      await new Promise(done => server.close(done));
      await fetch(url).catch(error => console.log('closed', error.cause.code));`);
    assert.deepEqual(refused, []);
    assert.equal(status, 0, output);
    assert.match(output, /own server\nclosed ECONNREFUSED/);
  });

  it('a name pinned to its own server is let through, pinned anywhere else it is not', async () => {
    const pinned = address => `
      import http from 'node:http';
      const server = http.createServer((_req, res) => res.end('own server'));
      await new Promise(done => server.listen(0, '127.0.0.1', done));
      const lookup = (_name, options, done) =>
        options.all ? done(null, [{ address: '${address}', family: 4 }]) : done(null, '${address}', 4);
      await new Promise(done => http.get(
        { host: 'castcut.invalid', port: server.address().port, lookup },
        response => { console.log('status', response.statusCode); response.resume().on('end', done); }
      ).on('error', done));
      server.closeAllConnections();
      server.close();`;
    const own = await guarded(pinned('127.0.0.1'));
    assert.deepEqual(own.refused, []);
    assert.match(own.output, /status 200/);
    const elsewhere = await guarded(pinned('192.0.2.1'));
    assert.equal(elsewhere.refused.length, 1);
    assert.equal(elsewhere.status, 1);
  });

  it('a local socket file is not a network address', async () => {
    if (process.platform === 'win32') return;
    const file = join(dir, 'own.sock');
    const server = net.createServer(socket => socket.end('hello'));
    await new Promise(resolve => server.listen(file, resolve));
    const { status, refused } = await guarded(`
      import net from 'node:net';
      await new Promise(done => net.connect(${JSON.stringify(file)}).on('data', done));`);
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(refused, []);
    assert.equal(status, 0);
  });

  it('the runner loads it, and fails naming the file when a passing test tried', async () => {
    const file = join(dir, 'swallows.test.mjs');
    writeFileSync(
      file,
      `import { it } from 'node:test';
      it('passes', () => fetch('http://127.0.0.1:' + process.env.PORT).catch(() => {}));`
    );
    const before = reached;
    const { status, output } = await start([RUNNER, file], {
      PORT: String(port),
      NODE_OPTIONS: '', // not inherited from the run this test is part of
      NODE_TEST_CONTEXT: undefined,
      CASTCUT_UNIT_TEST_FILE: undefined,
    });
    assert.equal(reached, before, 'nothing connected');
    assert.equal(status, 1, output);
    assert.match(output, new RegExp(`swallows\\.test\\.mjs → 127\\.0\\.0\\.1:${port}`));
  });
});
