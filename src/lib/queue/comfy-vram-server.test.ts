/**
 * The VRAM guard on server runs (settings-parity audit B1): a Max take on a full card is lowered
 * to Final on a run as on the page, and the take says so the same way. The page's guard reads the
 * card through /api/health (service-health.ts checkComfyUiHealth: ComfyUI's /system_stats); a run
 * never passed a reader, so it read nothing and kept Max.
 *
 * Needs --experimental-test-module-mocks (the unit runner passes it).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const GB = 1e9;
const savedComfyUrl = process.env.COMFYUI_API_URL;

/** A stand-in ComfyUI whose card has `free` of `total` bytes free; counts what it was asked. */
async function comfyWithCard(free: number, total: number) {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`);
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
    asked,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

/** This stand-in is the server's configured ComfyUI (env), as on an install. */
async function configure(url: string) {
  process.env.COMFYUI_API_URL = url;
  const { resetEngineAddressesForTests } = await import('../server/engine-addresses');
  resetEngineAddressesForTests();
}

afterEach(async () => {
  if (savedComfyUrl === undefined) delete process.env.COMFYUI_API_URL;
  else process.env.COMFYUI_API_URL = savedComfyUrl;
  const { resetEngineAddressesForTests } = await import('../server/engine-addresses');
  resetEngineAddressesForTests();
});

describe('the VRAM guard reads the run’s card as the page’s does (audit B1)', () => {
  it('a full card: the run lowers Max to Final, as the page does', async () => {
    const comfy = await comfyWithCard(2 * GB, 24 * GB);
    try {
      await configure(comfy.url);
      const { readComfyVramOnServer } = await import('./comfy-vram-server');
      const { checkComfyUiHealth } = await import('../server/service-health');
      const { guardQueueQualityForVram } = await import('./vram-queue-guard');
      const shared = { vramGuardEnabled: true } as never;
      // The page: /api/health's reading of the same ComfyUI.
      const health = await checkComfyUiHealth({ apiUrl: comfy.url });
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

  it('a card with room keeps Max; nothing read keeps Max', async () => {
    const comfy = await comfyWithCard(20 * GB, 24 * GB);
    try {
      await configure(comfy.url);
      const { readComfyVramOnServer } = await import('./comfy-vram-server');
      const { guardQueueQualityForVram } = await import('./vram-queue-guard');
      const run = await guardQueueQualityForVram({
        profile: 'max',
        settings: { shared: { vramGuardEnabled: true } as never },
        readVram: () => readComfyVramOnServer(comfy.url),
      });
      assert.equal(run.profile, 'max');
      assert.equal(await readComfyVramOnServer(''), null);
    } finally {
      await comfy.close();
    }
  });

  it('a ComfyUI address the server isn’t configured with is never asked', async () => {
    const configured = await comfyWithCard(20 * GB, 24 * GB);
    const other = await comfyWithCard(2 * GB, 24 * GB);
    try {
      await configure(configured.url);
      const { readComfyVramOnServer } = await import('./comfy-vram-server');
      assert.equal(await readComfyVramOnServer(other.url), null);
      assert.deepEqual(other.asked, [], 'no request reached it');
    } finally {
      await configured.close();
      await other.close();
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

describe('a take lowered by the VRAM guard says so, on the page and on a run (audit B1)', () => {
  const full = async () => ({ free: 2 * GB, total: 24 * GB });

  it('a run’s take: “Best → Good (VRAM)” in its notes', async () => {
    const { VRAM_DOWNGRADE_NOTE } = await import('./quality-profile');
    const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } = await import(
      '../settings/cache'
    );
    const { loadComfyUiSettings } = await import('../comfyui/settings');
    const { serverDressPlateDeps } = await import('../day/dress-plate-server');
    const shared = { ...DEFAULT_SHARED_SETTINGS, vramGuardEnabled: true };
    normalizeSharedSettingsInPlace(shared);
    const sent: Array<{ comfy?: { queueQualityProfile?: string } }> = [];
    const deps = serverDressPlateDeps({
      settings: { shared, comfyUi: loadComfyUiSettings(), workflowFiles: [] } as never,
      config: { model: shared.model, tool: 'day' },
      comfyUrl: 'http://127.0.0.1:27942',
      store: { all: () => [], find: () => null, save: () => undefined },
      readVram: full,
      queue: (async (body: never) => {
        sent.push(body);
        return { ok: true, promptId: 'job-1' };
      }) as never,
    });
    const notes: string[][] = [];
    await deps.sendComfyUi('A woman reads by the window.', null as never, undefined, {
      qualityProfile: 'max',
      onQueueNotes: (said: string[]) => void notes.push(said),
    } as never);
    assert.equal(sent[0]?.comfy?.queueQualityProfile, 'final');
    assert.equal('vramDowngraded' in (sent[0] ?? {}), false, 'not sent to ComfyUI');
    assert.deepEqual(notes, [[VRAM_DOWNGRADE_NOTE]]);
  });

  it('the page’s take: the same note', async () => {
    const { VRAM_DOWNGRADE_NOTE } = await import('./quality-profile');
    const { postQueueSinglePrompt } = await import(
      '../../hooks/prompt-result/queue-single-post-prompt'
    );
    const notes: string[][] = [];
    await postQueueSinglePrompt({
      engineAdapter: {
        id: 'comfyui',
        postPrompt: async () => ({ ok: true, promptId: 'job-page' }),
      } as never,
      preparedPrompt: 'A woman reads by the window.',
      negativePrompt: undefined,
      queueModel: 'z-image-turbo' as never,
      configModel: 'z-image-turbo' as never,
      effectiveTool: 'day',
      queueParams: {},
      runtime: { queueQualityProfile: 'final' } as never,
      effectiveQualityProfile: 'final',
      inputImageFilename: undefined,
      inputImageFilenames: [],
      clipMode: undefined,
      parentVideoUrl: undefined,
      previewComfyUrlHint: undefined,
      resolvedHistoryId: undefined,
      options: { onQueueNotes: (said: string[]) => void notes.push(said) } as never,
      vramGuard: { downgraded: true },
      tracker: {
        setComfyUiStatus: () => undefined,
        setComfyUiJob: () => undefined,
        trackComfyUiJob: () => undefined,
      } as never,
      identityRelocateAttemptRef: { current: false },
    }).catch(() => undefined);
    assert.deepEqual(notes, [[VRAM_DOWNGRADE_NOTE]]);
  });
});
