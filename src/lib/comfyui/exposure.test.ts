import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  comfyUiExposureFromUrl,
  COMFYUI_EXPOSED_WARNING,
  detectComfyUiExposure,
  lanAddresses,
} from './exposure';

describe('is ComfyUI reachable from other machines?', () => {
  it('a non-loopback ComfyUI URL: yes, without probing', async () => {
    let probed = false;
    const connect = async () => {
      probed = true;
      return true;
    };
    for (const url of [
      'http://192.168.1.20:8188',
      'http://host.docker.internal:8188',
      'https://comfy.example.com',
    ]) {
      const result = await detectComfyUiExposure(url, { connect });
      assert.equal(result.exposed, true, url);
      assert.equal(result.exposed && result.reason, 'remote-url');
    }
    assert.equal(probed, false);
    assert.deepEqual(comfyUiExposureFromUrl('https://comfy.example.com'), {
      exposed: true,
      reason: 'remote-url',
      address: 'comfy.example.com:443',
    });
  });

  it('a loopback URL: yes when ComfyUI answers on this machine’s LAN address (listening on 0.0.0.0)', async () => {
    const asked: string[] = [];
    const result = await detectComfyUiExposure('http://127.0.0.1:8188', {
      addresses: () => ['192.168.1.5', '10.0.0.2'],
      connect: async (host, port) => {
        asked.push(`${host}:${port}`);
        return host === '10.0.0.2';
      },
    });
    assert.deepEqual(asked, ['192.168.1.5:8188', '10.0.0.2:8188']);
    assert.deepEqual(result, { exposed: true, reason: 'lan-listen', address: '10.0.0.2:8188' });
  });

  it('a loopback URL bound to 127.0.0.1 (nothing on the LAN addresses): no', async () => {
    for (const url of ['http://localhost:8188', 'http://[::1]:8188', 'http://127.0.0.1:8188']) {
      const result = await detectComfyUiExposure(url, {
        addresses: () => ['192.168.1.5'],
        connect: async () => false,
      });
      assert.deepEqual(result, { exposed: false, reason: 'loopback' }, url);
    }
    const failing = await detectComfyUiExposure('http://127.0.0.1:8188', {
      addresses: () => {
        throw new Error('no interfaces');
      },
    });
    assert.equal(failing.exposed, false);
  });

  it('a Compose service name or an unreadable URL: not warned about', async () => {
    assert.deepEqual(await detectComfyUiExposure('http://comfyui:8188'), {
      exposed: false,
      reason: 'service',
    });
    assert.deepEqual(await detectComfyUiExposure('not a url'), {
      exposed: false,
      reason: 'unknown',
    });
  });

  it('LAN addresses: external IPv4 only', () => {
    assert.deepEqual(
      lanAddresses({
        lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true } as never],
        eth0: [
          { address: '192.168.1.5', family: 'IPv4', internal: false } as never,
          { address: 'fe80::1', family: 'IPv6', internal: false } as never,
        ],
      }),
      ['192.168.1.5']
    );
  });

  it('says the user’s words', () => {
    assert.match(COMFYUI_EXPOSED_WARNING, /--listen 127\.0\.0\.1/);
  });
});
