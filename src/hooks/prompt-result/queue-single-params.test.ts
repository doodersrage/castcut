import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { loadSettingsCache, saveSharedSettings } from '@/lib/settings/cache';
import { resetBrowserStorageCache } from '@/lib/storage/browser-storage';
import { buildQueueSingleParams } from './queue-single-params';

const base = {
  config: { tool: 'image-prompt' },
  queueModel: 'qwen-rapid-aio-edit' as never,
  effectiveTool: 'image-prompt',
  effectiveQualityProfile: 'good' as never,
  inputImageFilenames: [],
  controlImageFilenames: [],
};

describe('queue seed', () => {
  it('rolls a new seed for every queue', async () => {
    const a = await buildQueueSingleParams({ ...base, options: { queueParamsBase: { seed: '5' } } });
    assert.notEqual(String(a.seed), '5');
  });

  it('keeps the seed a same-seed redo asks for', async () => {
    const a = await buildQueueSingleParams({ ...base, options: { seed: '123456789' } });
    assert.equal(String(a.seed), '123456789');
  });
});

describe('the face of a job whose Cast is not the active one (#742)', () => {
  const page = new Map<string, string>();
  before(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        localStorage: {
          getItem: (key: string) => page.get(key) ?? null,
          setItem: (key: string, value: string) => void page.set(key, value),
          removeItem: (key: string) => void page.delete(key),
        },
        setTimeout,
        clearTimeout,
      }),
    });
    resetBrowserStorageCache();
    saveSharedSettings({
      ...loadSettingsCache().shared,
      ipAdapterImageFilename: 'active-face.png',
      ipAdapterImageFilenames: ['active-face.png'],
    });
  });
  after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    resetBrowserStorageCache();
  });
  const face = async (options: Parameters<typeof buildQueueSingleParams>[0]['options']) =>
    (await buildQueueSingleParams({ ...base, options })).ipAdapterImageFilename;

  it('its own, or none; never the active Cast’s', async () => {
    assert.equal(await face({}), 'active-face.png');
    assert.equal(await face({ otherCastActive: true }), undefined);
    const own = { queueParamsBase: { ipAdapterImageFilename: 'own-face.png' } };
    assert.equal(await face({ ...own, otherCastActive: true }), 'own-face.png');
  });
});
