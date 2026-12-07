import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Loading a page never changes a Scene's line (2026-12-07). A Scene open on Scene (its
 * `activeSceneId`) whose working copy was never put in lost its whole shot — line, place and
 * time — to a blank afternoon as /scene or /script loaded; one whose working copy was left
 * behind without the line lost the line. Both were saved.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-line-kept';
const LINE = 'We were never here.';
const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Mara Quill',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties with short dark hair',
      traits: { sex: 'woman' },
      ipAdapter: { imageFilename: 'e2e-line-kept.png', imageUrl: '/icon.svg' },
    },
  ],
  removedIds: [],
};
const slot = { id: 'evening', label: 'Evening', location: 'cafe', line: LINE };
const { line: _line, ...withoutLine } = slot;
const scene = {
  id: 'e2e-line-scene',
  castId: CAST,
  name: 'Cafe',
  slot,
  dayMood: 'everyday',
  takes: [{ id: 't1', promptId: 't1', imageUrl: '/icon.svg?t=1', at: 1 }],
  keptTakeId: 't1',
  createdAt: 1,
  updatedAt: 1,
};

/** The stored Scene's shot (tools.scene in IndexedDB — what syncs and what a reload reads). */
async function storedShot(page: Page): Promise<{ line?: string; id?: string; location?: string }> {
  const json = await page
    .evaluate(
      () =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve('');
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('kv')) {
              db.close();
              resolve('');
              return;
            }
            const get = db
              .transaction('kv', 'readonly')
              .objectStore('kv')
              .get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              db.close();
              resolve(JSON.stringify(get.result?.value?.tools?.scene?.scenes?.[0]?.slot ?? {}));
            };
            get.onerror = () => {
              db.close();
              resolve('');
            };
          };
        })
    )
    .catch(() => '');
  return JSON.parse(json || '{}');
}

const cases: Array<[string, Record<string, unknown>]> = [
  ['no working copy, no still', { activeSceneId: scene.id }],
  ['a working copy left behind without the line', { activeSceneId: scene.id, slots: [withoutLine] }],
];

for (const route of ['/scene', '/script']) {
  for (const [name, working] of cases) {
    test(`${route} loads with the Scene open (${name}): its line stays`, async ({ page }) => {
      await seedSettingsCacheOnNextLoad(
        page,
        {
          shared: { activeCharacterId: CAST },
          characters: cast,
          tools: { scene: { isolateSubject: false, scenes: [scene], ...working } },
        },
        { once: true }
      );
      await gotoStable(page, `${route}?character=${CAST}`);
      await dismissBlockingOverlays(page);
      // The settings are written on a short debounce: long enough for a load's writes to land.
      await page.waitForTimeout(8000);
      const shot = await storedShot(page);
      expect(shot.line).toBe(LINE);
      expect(shot.id).toBe('evening');
      expect(shot.location).toBe('cafe');
      if (route === '/scene') {
        // The card shows it too.
        await expect(page.getByTestId('day-slot-line-input').first()).toHaveValue(LINE, { timeout: 30_000 });
      }
    });
  }
}
