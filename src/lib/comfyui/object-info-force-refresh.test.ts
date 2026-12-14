/**
 * A forced read of ComfyUI's inventory that fails leaves nothing stale behind: the next read asks
 * ComfyUI again rather than answering with the lists from before (2026-12-14: an e2e spec's
 * stand-in inventory, kept for five minutes, failed the next spec's clip as "not in ComfyUI's
 * UNET list").
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('server object_info cache: a forced read that fails', () => {
  let answer: 'inventory' | 'gone' = 'inventory';
  let reads = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/object_info') {
      reads += 1;
      if (answer === 'gone') {
        res.writeHead(404).end('{}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          UNETLoader: { input: { required: { unet_name: [['old.safetensors']] } } },
        })
      );
      return;
    }
    res.writeHead(404).end('{}');
  });
  const saved = process.env.COMFYUI_API_URL;
  let url = '';
  before(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.COMFYUI_API_URL = url;
  });
  after(async () => {
    if (saved === undefined) delete process.env.COMFYUI_API_URL;
    else process.env.COMFYUI_API_URL = saved;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('does not keep answering with the inventory from before', async () => {
    const { fetchComfyObjectInfoPayload, clearServerComfyObjectInfoCache } = await import(
      './object-info'
    );
    clearServerComfyObjectInfoCache();
    const first = await fetchComfyObjectInfoPayload();
    assert.deepEqual(first?.models.unets, ['old.safetensors']);
    // Cached: no second read.
    await fetchComfyObjectInfoPayload();
    assert.equal(reads, 1);

    answer = 'gone';
    await assert.rejects(fetchComfyObjectInfoPayload(undefined, { forceRefresh: true }));
    // The old lists are gone: ComfyUI is asked again, and its failure shows.
    await assert.rejects(fetchComfyObjectInfoPayload());
    assert.equal(reads, 3);
  });
});
