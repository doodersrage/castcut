/**
 * #722: a store whose loader fills in defaults saves them with the first edit. Made before the saved
 * work has loaded, that save must not put the defaults over the settings stored.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';
import { installSyncTestBrowser } from './sync-test-browser';

const kv = new Map<string, unknown>();
let waits: Promise<void> | null = null;
mock.module('../app/db', {
  namedExports: {
    appDb: {
      kv: {
        get: async (key: string) => {
          await waits;
          return kv.has(key) ? { key, value: structuredClone(kv.get(key)) } : undefined;
        },
        put: async ({ key, value }: { key: string; value: unknown }) =>
          void kv.set(key, structuredClone(value)),
        delete: async (key: string) => void kv.delete(key),
        toArray: async () => {
          await waits;
          return [...kv].map(([key, value]) => ({ key, value: structuredClone(value) }));
        },
      },
    },
  },
});

/** Files that save a store and name defaults, but save none of them, with the reason. */
const NOT_NEEDED: Record<string, string> = {
  'settings/cache.ts': 'puts an early save onto the stored settings itself',
  'story/roleplay-library.ts': 'a list; the defaults are for one of its sessions',
  'app/workspace-mode.ts': 'one plain value',
  'app/system-tray-messages.ts': 'one plain value',
  'comfyui/workflow-presets.ts': 'a list',
  'comfyui/workflow-files.ts': 'a list',
  'adult/user-nsfw-generator-presets.ts': 'its defaults are empty lists',
  'server/local-observability.ts': 'its defaults are zeros, which say nothing',
};

describe('an early save carries no defaults over what is stored', async () => {
  installSyncTestBrowser();
  const storage = await import('./browser-storage');
  const batch = await import('../batch/scheduled-batch');
  const webhook = await import('../settings/webhook-settings');
  const queue = await import('../queue/params-settings');
  const gallery = await import('../gallery/comfyui-gallery');
  const lightbox = await import('../gallery/lightbox-prefs');
  const keys = await import('../app/keyboard-shortcuts-store');

  type Store<T> = { load: () => T; save: (value: T) => void; mine: Partial<T>; edit: Partial<T> };
  const check = <T extends object>(name: string, { load, save, mine, edit }: Store<T>) => {
    for (const copy of ['kept', 'gone'] as const) {
      it(`${name} (localStorage copy ${copy})`, async () => {
        const nextPage = (keep: boolean) => {
          storage.resetBrowserStorageCache();
          if (!keep) window.localStorage.clear();
        };
        kv.clear();
        nextPage(false);
        await storage.initBrowserStorage();
        save({ ...load(), ...mine });
        await storage.flushBrowserStorageNow();
        const before = structuredClone(load());
        for (const [field, value] of Object.entries(mine)) {
          assert.deepEqual(before[field as keyof T], value, field);
        }

        nextPage(copy === 'kept');
        let answer = () => {};
        waits = new Promise(resolve => (answer = resolve));
        const loading = storage.initBrowserStorage();
        save({ ...load(), ...edit });
        answer();
        waits = null;
        await loading;
        await storage.flushBrowserStorageNow();
        assert.deepEqual(load(), { ...before, ...edit });
      });
    }
  };

  check('Scheduled batch', {
    load: batch.loadScheduledBatchConfig,
    save: batch.saveScheduledBatchConfig,
    mine: { intervalMinutes: 77, count: 9 },
    edit: { enabled: true },
  });
  check('webhook', {
    load: webhook.loadWebhookSettings,
    save: webhook.saveWebhookSettings,
    mine: { url: 'http://10.0.0.9/hook' } as never,
    edit: { enabled: true } as never,
  });
  check('queue settings', {
    load: queue.loadQueueParamsSettings,
    save: queue.saveQueueParamsSettings,
    mine: { steps: '31', cfg: '4' },
    edit: { width: '640' },
  });
  check('Gallery view', {
    load: gallery.loadGalleryViewPreferences,
    save: gallery.saveGalleryViewPreferences,
    mine: { sort: 'rating-desc' },
    edit: { layout: 'list' },
  });
  check('Lightbox', {
    load: lightbox.loadGalleryLightboxUiPreferences,
    save: lightbox.saveGalleryLightboxUiPreferences,
    mine: { fit: 'actual' },
    edit: { tutorialSeen: true },
  });

  it('keyboard shortcuts', async () => {
    const set = (id: string, combo: string) =>
      keys.saveKeyboardShortcuts(
        keys.loadKeyboardShortcuts().map(item => (item.id === id ? { ...item, combo } : item))
      );
    const combo = (id: string) => keys.loadKeyboardShortcuts().find(item => item.id === id)?.combo;
    const [one, two] = keys.DEFAULT_KEYBOARD_SHORTCUTS.map(item => item.id);
    kv.clear();
    storage.resetBrowserStorageCache();
    window.localStorage.clear();
    await storage.initBrowserStorage();
    set(one!, 'Alt+Shift+1');
    await storage.flushBrowserStorageNow();
    storage.resetBrowserStorageCache();
    window.localStorage.clear();
    const loading = storage.initBrowserStorage();
    set(two!, 'Alt+Shift+2');
    await loading;
    await storage.flushBrowserStorageNow();
    assert.deepEqual([combo(one!), combo(two!)], ['Alt+Shift+1', 'Alt+Shift+2']);
  });

  it('every store that names defaults registers them, or is listed with the reason', () => {
    const lib = join(process.cwd(), 'src/lib');
    const files = readdirSync(lib, { recursive: true, encoding: 'utf8' }).filter(
      file => /\.tsx?$/.test(file) && !/\.test\./.test(file) && !file.endsWith('browser-storage.ts')
    );
    const missing = files.filter(file => {
      const text = readFileSync(join(lib, file), 'utf8');
      return (
        /writeBrowser(Value|String)\(/.test(text) &&
        /DEFAULT_|\.\.\.EMPTY/.test(text) &&
        !text.includes('registerEmptyView(') &&
        !(file in NOT_NEEDED)
      );
    });
    assert.deepEqual(missing, []);
  });
});
