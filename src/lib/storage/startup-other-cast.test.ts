import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { SharedToolSettings } from '../settings/cache';
import { installSyncTestBrowser, settleSync } from './sync-test-browser';

/**
 * Issue #738: a start gave the active Cast another Cast's face picture and LoRAs. A Cast without
 * them looks like "nothing set yet", and the server's copy, saved with another Cast active, filled
 * the gap. The real sync modules, in a stand-in browser with a stand-in server.
 */
const server = installSyncTestBrowser();
after(() => server.restore());

const HOUR = 3_600_000;
const started = Date.now();
const MODEL = 'qwen-image-2512';

const aldous: Partial<SharedToolSettings> = {
  activeCharacterId: 'aldous',
  activeCharacterDescriptor: 'a tall man in a green raincoat',
  model: MODEL,
  ipAdapterImageFilename: 'aldous-face.png',
  ipAdapterImageFilenames: ['aldous-face.png'],
  ipAdapterImageUrl: '/faces/aldous-face.png',
  ipAdapterStrength: 0.9,
  lockedWardrobeId: 'aldous-coat',
  sessionActiveLoraIds: ['aldous-lora'],
  sessionActiveLoraIdsByModel: { [MODEL]: ['aldous-lora'] },
};
const briony: Partial<SharedToolSettings> = { activeCharacterId: 'briony', model: MODEL };

type Start = {
  here: Partial<SharedToolSettings>;
  hereAt: number;
  there: Partial<SharedToolSettings>;
  thereAt: number;
  /** A browser with no pictures and no prompts: the start fills it from the server. */
  fresh?: boolean;
  /** What the person does while the start waits for the server's settings. */
  meanwhile?: (cache: typeof import('../settings/cache')) => void;
};

async function start({ here, hereAt, there, thereAt, fresh, meanwhile }: Start) {
  const { setGalleryCache } = await import('../gallery/db-store');
  const cache = await import('../settings/cache');
  const { removeBrowserKey, writeBrowserValue } = await import('./browser-storage');
  const sync = await import('./auto-storage-sync');
  const { clearSettingsPushPending, markSettingsNotSyncedWithServer } = await import('../settings/push-flush');
  markSettingsNotSyncedWithServer();
  removeBrowserKey('comfy-session-lora-prefs-v1');
  window.localStorage.clear();
  const picture = {
    id: 'g',
    promptId: 'p',
    prompt: 'a still',
    comfyUrl: 'http://127.0.0.1:27942',
    status: 'completed' as const,
    queuedAt: started - 48 * HOUR,
    completedAt: started - 48 * HOUR,
    images: [],
  };
  setGalleryCache(fresh ? [] : [picture]);
  server.store.delete('comfy-gallery');
  writeBrowserValue('comfy-prompt-tool-settings-v1', null);
  cache.invalidateSettingsCache();
  // Saved as the app saves: the LoRA picks also go to a key of their own, laid over every read.
  cache.saveSettingsCache(
    { shared: { ...cache.DEFAULT_SHARED_SETTINGS, ...here }, tools: {}, updatedAt: hereAt },
    { keepTime: true }
  );
  clearSettingsPushPending();
  cache.invalidateSettingsCache();
  server.store.set('settings-cache', { shared: there, tools: {}, updatedAt: thereAt });
  const answer = globalThis.fetch;
  let waiting = Boolean(meanwhile);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (waiting && init?.method === 'PUT' && String(input).includes('namespace=settings-cache')) {
      waiting = false;
      meanwhile?.(cache);
    }
    return answer(input, init);
  }) as typeof fetch;
  await sync.autoPullStorageIfEmpty();
  globalThis.fetch = answer;
  const { resolveSharedEffectiveSessionLoraIds } = await import('../comfyui/settings');
  const loras = () => resolveSharedEffectiveSessionLoraIds(MODEL) ?? [];
  const lorasAtOnce = loras();
  await settleSync();
  sync.flushAutoPushStorage();
  await settleSync();

  const { resolveQueueParams } = await import('../queue/params-settings');
  // As a reload reads them.
  cache.invalidateSettingsCache();
  const shared = cache.loadSettingsCache().shared;
  const sent = resolveQueueParams({ model: MODEL }) as { ipAdapterImageFilename?: string };
  return {
    shared,
    /** What a still queued now is sent with. */
    still: {
      cast: shared.activeCharacterId,
      face: sent.ipAdapterImageFilename,
      loras: loras(),
    },
    lorasAtOnce,
    there: (server.store.get('settings-cache') as { shared: Partial<SharedToolSettings> }).shared,
  };
}

const ofAldous = /aldous/;
const OLDER = started - 2 * HOUR;
const NEWER = started - HOUR;

describe('a start never gives a Cast another Cast’s face or LoRAs (#738)', () => {
  it('this browser’s settings are the newer ones', async () => {
    const result = await start({ here: briony, hereAt: NEWER, there: aldous, thereAt: OLDER });
    assert.deepEqual(result.still, { cast: 'briony', face: undefined, loras: [] });
    assert.doesNotMatch(JSON.stringify(result.shared), ofAldous);
    assert.doesNotMatch(JSON.stringify(result.there), ofAldous);
  });

  it('both were saved at the same moment, so nothing is merged', async () => {
    const result = await start({ here: briony, hereAt: NEWER, there: aldous, thereAt: NEWER });
    assert.deepEqual(result.still, { cast: 'briony', face: undefined, loras: [] });
    assert.doesNotMatch(JSON.stringify(result.shared), ofAldous);
  });

  it('the server’s are newer: its Cast comes with its own face', async () => {
    const result = await start({ here: briony, hereAt: OLDER, there: aldous, thereAt: NEWER });
    assert.deepEqual(result.still, {
      cast: 'aldous',
      face: 'aldous-face.png',
      loras: ['aldous-lora'],
    });
  });

  it('the server’s newer Cast has no face: this browser’s Cast does not lend its own', async () => {
    const result = await start({ here: aldous, hereAt: OLDER, there: briony, thereAt: NEWER });
    assert.deepEqual(result.lorasAtOnce, []);
    assert.deepEqual(result.still, { cast: 'briony', face: undefined, loras: [] });
    assert.doesNotMatch(JSON.stringify(result.shared), ofAldous);
    assert.doesNotMatch(JSON.stringify(result.there), ofAldous);
  });

  it('the server’s newer Cast has a LoRA of its own: this browser’s stay out, for every model', async () => {
    const result = await start({
      here: {
        ...aldous,
        sessionActiveLoraIdsByModel: { [MODEL]: ['aldous-lora'], 'flux-dev': ['aldous-flux'] },
      },
      hereAt: OLDER,
      there: {
        ...briony,
        sessionActiveLoraIds: ['briony-lora'],
        sessionActiveLoraIdsByModel: { [MODEL]: ['briony-lora'] },
      },
      thereAt: NEWER,
    });
    assert.deepEqual(result.lorasAtOnce, ['briony-lora']);
    assert.deepEqual(result.still.loras, ['briony-lora']);
    assert.doesNotMatch(JSON.stringify(result.shared), ofAldous);
    assert.doesNotMatch(JSON.stringify(result.there), ofAldous);
  });

  it('a Cast picked in a fresh browser while the start waits', async () => {
    const result = await start({
      here: {},
      hereAt: OLDER,
      there: aldous,
      thereAt: NEWER,
      fresh: true,
      meanwhile: cache =>
        cache.saveSharedSettings({ ...cache.loadSettingsCache().shared, ...briony } as never),
    });
    assert.deepEqual(result.still, { cast: 'briony', face: undefined, loras: [] });
    assert.doesNotMatch(JSON.stringify(result.shared), ofAldous);
  });

  it('a face with no Cast on the server is not this Cast’s either', async () => {
    const { activeCharacterId: _cast, ...noCast } = aldous;
    void _cast;
    for (const fresh of [true, false]) {
      const result = await start({ here: briony, hereAt: NEWER, there: noCast, thereAt: OLDER, fresh });
      assert.equal(result.still.cast, 'briony');
      assert.equal(result.still.face, undefined, `fresh: ${fresh}`);
    }
  });
});

describe('what the copying is for still works', () => {
  it('a fresh browser takes over the server’s Cast, face and LoRAs', async () => {
    const result = await start({ here: {}, hereAt: OLDER, there: aldous, thereAt: NEWER, fresh: true });
    assert.deepEqual(result.still, {
      cast: 'aldous',
      face: 'aldous-face.png',
      loras: ['aldous-lora'],
    });
    assert.equal(result.shared.lockedWardrobeId, 'aldous-coat');
  });

  it('a browser with pictures but no Cast takes over the server’s, all of it', async () => {
    for (const [hereAt, thereAt] of [
      [OLDER, NEWER],
      [NEWER, OLDER],
    ] as const) {
      const result = await start({ here: {}, hereAt, there: aldous, thereAt });
      assert.equal(result.still.cast, 'aldous');
      assert.equal(result.still.face, 'aldous-face.png');
    }
  });

  it('the same Cast on both sides: the face and LoRAs only the server has', async () => {
    const result = await start({
      here: { ...briony, activeCharacterId: 'aldous' },
      hereAt: NEWER,
      there: aldous,
      thereAt: OLDER,
    });
    assert.deepEqual(result.still, {
      cast: 'aldous',
      face: 'aldous-face.png',
      loras: ['aldous-lora'],
    });
  });

  it('no Cast on either side', async () => {
    const result = await start({
      here: { model: MODEL },
      hereAt: NEWER,
      there: { model: MODEL, sessionActiveLoraIds: ['skin'] },
      thereAt: OLDER,
    });
    assert.deepEqual(result.shared.sessionActiveLoraIds, ['skin']);
  });
});
