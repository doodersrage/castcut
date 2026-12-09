/**
 * The e2e guard (e2e-comfyui-guard.mjs). Every reachable server here is one this test starts on a
 * random port; the real ComfyUI's port is never connected to (the 8188 cases use a stub).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import {
  isStandInAddress,
  realComfyAddresses,
  refusalMessage,
  testServerComfyAddresses,
} from './e2e-comfyui-guard.mjs';

const GUARD = fileURLToPath(new URL('./e2e-comfyui-guard.mjs', import.meta.url));

let server;
let liveUrl;
let deadUrl;

before(async () => {
  server = http.createServer((_req, res) => res.end('{}'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  liveUrl = `http://127.0.0.1:${server.address().port}`;
  // A port that was just free: open and closed again, so nothing listens there.
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  deadUrl = `http://127.0.0.1:${probe.address().port}`;
  await new Promise(resolve => probe.close(resolve));
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

describe('e2e ComfyUI guard', () => {
  it('reads the addresses the test server will use, the 8188 default included', () => {
    assert.deepEqual(testServerComfyAddresses({}), ['http://127.0.0.1:8188']);
    assert.deepEqual(
      testServerComfyAddresses({
        COMFYUI_API_URL: 'http://127.0.0.1:27942',
        COMFYUI_POOL: 'http://10.0.0.5:8188, http://127.0.0.1:27942',
      }),
      ['http://127.0.0.1:27942', 'http://10.0.0.5:8188']
    );
    assert.deepEqual(testServerComfyAddresses({ COMFY_PROMPT_API_URL: 'http://127.0.0.1:47832' }), [
      'http://127.0.0.1:8188',
    ]);
  });

  it('knows the stand-ins: loopback on a stand-in port only', () => {
    assert.equal(isStandInAddress('http://127.0.0.1:27942'), true);
    assert.equal(isStandInAddress('http://localhost:27942/'), true);
    assert.equal(isStandInAddress('http://[::1]:27942'), true);
    assert.equal(isStandInAddress('http://127.0.0.1:8188'), false);
    assert.equal(isStandInAddress('http://192.168.1.5:27942'), false);
  });

  it('refuses a reachable address that is not a stand-in', async () => {
    assert.deepEqual(await realComfyAddresses([liveUrl, deadUrl]), [liveUrl]);
  });

  it('lets an unreachable address and a stand-in through', async () => {
    assert.deepEqual(await realComfyAddresses([deadUrl]), []);
    // A stand-in is never connected to, even when something answers there.
    const reached = [];
    const found = await realComfyAddresses(['http://127.0.0.1:27942'], {
      reachable: async target => (reached.push(target), true),
    });
    assert.deepEqual(found, []);
    assert.deepEqual(reached, []);
  });

  it('counts the 8188 default when nothing else is set (stubbed: 8188 is never connected to)', async () => {
    const found = await realComfyAddresses(testServerComfyAddresses({}), {
      reachable: async target => target.port === 8188,
    });
    assert.deepEqual(found, ['http://127.0.0.1:8188']);
    assert.match(refusalMessage(found), /Refusing to start the e2e run.*127\.0\.0\.1:8188/);
  });

  it('as a command: exit 1 with the reason for a live address, 0 for a stand-in, 0 in CI', () => {
    const run = env =>
      spawnSync(process.execPath, [GUARD], {
        env: { PATH: process.env.PATH, ...env },
        encoding: 'utf8',
        timeout: 10_000,
      });
    const refused = run({ COMFYUI_API_URL: liveUrl });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, new RegExp(`Refusing to start.*${liveUrl.replace(/\./g, '\\.')}`));
    assert.equal(run({ COMFYUI_API_URL: 'http://127.0.0.1:27942' }).status, 0);
    assert.equal(run({ COMFYUI_API_URL: liveUrl, CI: 'true' }).status, 0);
    assert.equal(run({ COMFYUI_API_URL: deadUrl }).status, 0);
  });
});
