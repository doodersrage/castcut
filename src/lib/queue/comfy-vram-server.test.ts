/**
 * The VRAM guard on server runs (settings-parity audit B1): a Max take on a full card is lowered
 * to Final on a run as on the page. The page's guard reads the card through /api/health
 * (ComfyUI's /system_stats, service-health.ts); a run never passed a reader, so it read nothing
 * and kept Max.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';

const GB = 1e9;

/** A stand-in ComfyUI whose card has `free` of `total` bytes free (devices[], as ComfyUI says). */
async function comfyWithCard(free: number, total: number) {
  const held: ServerResponse[] = [];
  const server = createServer((request, response) => {
    if (request.url !== '/system_stats') {
      response.statusCode = 404;
      response.end();
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({
        system: { comfyui_version: '0.3.0' },
        devices: [{ name: 'cuda:0', vram_free: free, vram_total: total }],
      })
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    held,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

describe('the VRAM guard reads the run’s card as the page’s does (audit B1)', () => {
  it('a full card: the run lowers Max to Final, as the page does', async () => {
    const comfy = await comfyWithCard(2 * GB, 24 * GB);
    try {
      const { readComfyVramOnServer } = await import('./comfy-vram-server');
      const { checkComfyUiHealthAtCandidate } = await import('../server/service-health');
      const { guardQueueQualityForVram } = await import('./vram-queue-guard');
      const shared = { vramGuardEnabled: true } as never;
      // The page: /api/health's reading of the same ComfyUI.
      const health = await checkComfyUiHealthAtCandidate(comfy.url);
      const page = await guardQueueQualityForVram({
        profile: 'max',
        comfyUrl: comfy.url,
        settings: { shared },
        readVram: async () => health.vram ?? null,
      });
      // The run: its own reader.
      const run = await guardQueueQualityForVram({
        profile: 'max',
        comfyUrl: comfy.url,
        settings: { shared },
        readVram: () => readComfyVramOnServer(comfy.url),
      });
      assert.deepEqual(await readComfyVramOnServer(comfy.url), health.vram);
      assert.equal(page.profile, 'final', 'the page lowers Max on a full card');
      assert.equal(run.profile, page.profile, 'the run does the same');
    } finally {
      await comfy.close();
    }
  });

  it('a card with room keeps Max; an unreadable ComfyUI reads nothing (the guard keeps Max)', async () => {
    const comfy = await comfyWithCard(20 * GB, 24 * GB);
    try {
      const { readComfyVramOnServer } = await import('./comfy-vram-server');
      const { guardQueueQualityForVram } = await import('./vram-queue-guard');
      const run = await guardQueueQualityForVram({
        profile: 'max',
        settings: { shared: { vramGuardEnabled: true } as never },
        readVram: () => readComfyVramOnServer(comfy.url),
      });
      assert.equal(run.profile, 'max');
      assert.equal(await readComfyVramOnServer('http://127.0.0.1:1', { timeoutMs: 500 }), null);
      assert.equal(await readComfyVramOnServer(''), null);
    } finally {
      await comfy.close();
    }
  });

  it('the server run passes the reader to its takes and clips', () => {
    // renderOnServer builds the run's deps; on main it passed no readVram, so queue-request-server
    // read `async () => null` and never lowered Max.
    const source = readFileSync(
      path.join(import.meta.dirname, '../day/run-service-server.ts'),
      'utf8'
    );
    const renderOnServer = source.slice(source.indexOf('async function renderOnServer('));
    assert.match(renderOnServer, /const readVram = \(\) => readComfyVramOnServer\(comfyUrl\)/);
    assert.equal(
      renderOnServer.match(/^\s+readVram,$/gm)?.length,
      2,
      'the take deps and the clip deps both carry it'
    );
  });
});
