import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { closeDaySheets, openDaySlotSheet } from './helpers/day';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Issue #693: with tool settings over 1.5 million characters, an edit the page closed on was in
 * no unsaved-edits copy, and lost without a word. IndexedDB refuses the tools row here until the
 * page reloads, as if it had closed before the save landed.
 */
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';
const JOURNAL = 'castcut-unsaved-writes-v1:';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

async function storedTools(page: Page): Promise<{ size: number; beat?: string }> {
  return page.evaluate(
    key =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db.transaction('kv').objectStore('kv').get(key);
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            const value = get.result?.value;
            resolve({
              size: JSON.stringify(value ?? null).length,
              beat: value?.tools?.day?.slots?.[0]?.sceneHints,
            });
          };
        };
      }),
    TOOLS_KEY
  );
}

test('an edit made just before closing is kept, with very large settings', async ({ page }) => {
  const now = Date.now();
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: 'e2e-unsaved' },
      characters: {
        version: 1,
        characters: [
          { id: 'e2e-unsaved', name: 'Unsaved', version: 1, updatedAt: now, descriptor: 'a person' },
        ],
        removedIds: [],
      },
      tools: {
        day: {
          slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'before' }],
          stillsCharacterId: 'e2e-unsaved',
        },
        cut: {
          versions: Array.from({ length: 20 }, (_, index) => ({
            id: `v${index}`,
            name: `Version ${index}`,
            savedAt: index + 1,
            sources: [],
            extras: [],
            options: {},
            note: 'x'.repeat(100_000),
          })),
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  await openDaySlotSheet(page, 'morning');
  const beat = page.getByTestId('day-slot-beat').first();
  await expect(beat).toHaveValue('before');
  expect((await storedTools(page)).size).toBeGreaterThan(1_500_000);

  await page.evaluate(key => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: { key?: string }, ...rest: []) {
      if (value?.key === key) throw new DOMException('refused', 'QuotaExceededError');
      return put.call(this, value, ...rest);
    };
  }, TOOLS_KEY);
  await beat.fill('after');
  await closeDaySheets(page);
  // The app says it couldn't save: the edit reached the store, and not the disk.
  await expect(page.getByText('couldn’t save your last changes')).toBeVisible({ timeout: 30_000 });
  expect((await storedTools(page)).beat).toBe('before');

  // The reload's page has a working IndexedDB again.
  await gotoStable(page, '/day');
  await expect.poll(async () => (await storedTools(page)).beat, { timeout: 30_000 }).toBe('after');
  expect((await storedTools(page)).size).toBeGreaterThan(1_500_000);
  await expect(page.getByText('wasn’t saved before the page closed')).toHaveCount(0);
  expect(
    await page.evaluate(
      prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)),
      JOURNAL
    )
  ).toEqual([]);
});
