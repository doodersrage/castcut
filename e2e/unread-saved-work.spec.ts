import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * #715, #722: a browser database that fails to open. The page says so at once, and a change made
 * there replaces nothing: before, the next save was built from empty settings and stored.
 */

const CAST = 'e2e-unread';
const FAILS = 'e2e-database-fails';

/** The app's database fails to open for as long as FAILS is set in this tab. */
const breakable = (page: Page) =>
  page.addInitScript(flag => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name: string, version?: number) {
      if (name === 'comfy-prompt-studio-v1' && sessionStorage.getItem(flag)) {
        throw new DOMException('Internal error opening backing store', 'UnknownError');
      }
      return version === undefined ? open.call(this, name) : open.call(this, name, version);
    };
  }, FAILS);

test('a database that fails to open: it is said, and an edit replaces nothing', async ({ page }) => {
  test.setTimeout(180_000);
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  const shot = (id: string, name: string, at: number) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'evening', label: 'Evening', location: 'small kitchen', line: `${name} line.` },
    dayMood: 'everyday',
    takes: [],
    createdAt: at,
    updatedAt: at,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Unread Lead', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [shot('shot-a', 'Kitchen', 1), shot('shot-b', 'Harbour', 2)],
          activeSceneId: 'shot-a',
          openByCast: { [CAST]: 'shot-a' },
        },
      },
    },
    { once: true }
  );
  await breakable(page);
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const line = page.getByTestId('day-slot-line-input').first();
  await expect(line).toHaveValue('Kitchen line.', { timeout: 60_000 });

  // The database fails from the next page on.
  await page.evaluate(flag => sessionStorage.setItem(flag, '1'), FAILS);
  await gotoStable(page, '/settings?tab=data');
  const tray = page.getByTestId('system-tray');
  // The first wording, or the second when the page loaded twice.
  const unread = /Castcut (couldn’t|still can’t) read the work saved in this browser/;
  await expect(tray.getByText(unread)).toBeVisible({ timeout: 60_000 });
  await expect(tray.getByText('Castcut hasn’t deleted anything')).toBeVisible();
  await expect(tray.getByRole('button', { name: 'Reload' })).toBeVisible();

  // An edit there: the settings it is built from are empty.
  const toggle = page.getByTestId('settings-gallery-backups');
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  // Longer than a save waits before it is written.
  await page.waitForTimeout(1_500);

  // It opens again: every Shot is there, and the edit isn't.
  await page.evaluate(flag => sessionStorage.removeItem(flag), FAILS);
  await tray.getByRole('button', { name: 'Reload' }).click();
  await expect(toggle).toBeChecked({ timeout: 60_000 });
  await expect(page.getByText(unread)).toHaveCount(0);
  await gotoStable(page, `/scene?character=${CAST}`);
  await expect(line).toHaveValue('Kitchen line.', { timeout: 60_000 });
  const shots = await page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            const scenes = (get.result?.value?.tools?.scene?.scenes ?? []) as Array<{ id: string }>;
            resolve(scenes.map(scene => scene.id).sort());
          };
        };
      })
  );
  expect(shots).toEqual(['shot-a', 'shot-b']);
});
