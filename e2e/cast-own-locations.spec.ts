import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cast item 4, PR 1b (no data): a Cast member's own home, once it is a Location she owns (made by
 * a later release's import; seeded here), is hers. It is not on Script's Locations list, and a
 * change on her Places gives the Cast record the say again — refused while a Scene is set there.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-own-place';
const OWNED_ID = `loc-home-${CAST}`;

const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Own Place Cast',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties',
      traits: { sex: 'woman' },
      places: { home: { design: 'scandi' } },
    },
  ],
  removedIds: [],
};

const locations = [
  {
    id: 'loc-e2e-cafe',
    name: 'Corner café',
    setting: 'INT',
    look: 'green tiled counter',
    aliases: [],
    createdAt: 1,
  },
  {
    id: OWNED_ID,
    name: 'Brick loft',
    setting: 'INT',
    look: 'white-painted brick walls, honey oak floorboards',
    aliases: [],
    createdAt: 2,
    castId: CAST,
    kind: 'home',
    rooms: { kitchen: 'sage-green cabinets' },
  },
  {
    // Her Cast was removed: an ordinary Location again.
    id: 'loc-home-e2e-gone',
    name: 'Bright Scandi flat',
    setting: 'INT',
    look: 'white walls, pale ash floors',
    aliases: [],
    createdAt: 3,
    castId: 'e2e-gone',
    kind: 'home',
  },
];

const sceneSetInHerHome = {
  scenes: [
    {
      id: 'scene-e2e-own',
      castId: CAST,
      name: 'Kitchen',
      slot: { id: 'evening', label: 'Evening', location: 'small kitchen', locationId: OWNED_ID },
      dayMood: 'everyday',
      takes: [],
      createdAt: 1,
      updatedAt: 2,
    },
  ],
};

test("Script's Locations list leaves out her own home, keeps the rest", async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    kv: { 'castcut-locations-v1': locations },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const section = page.getByTestId('locations-section');
  await expect(section.getByTestId('location-loc-e2e-cafe')).toBeVisible({ timeout: 60_000 });
  await expect(section.getByTestId('location-loc-home-e2e-gone')).toBeVisible();
  await expect(section.getByTestId(`location-${OWNED_ID}`)).toHaveCount(0);
  await expect(section.locator('[data-testid^="location-loc-"]')).toHaveCount(2);
});

test('a change on her Places gives the Cast record the say, and stays after a reload', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: cast, kv: { 'castcut-locations-v1': locations } },
    { once: true }
  );
  await gotoStable(page, `/characters/${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  const note = page.getByTestId('cast-place-home-note');
  // Her own Location is read first.
  await expect(note).toContainText('White-painted brick walls', { timeout: 30_000 });
  await page.getByTestId('cast-place-home-old-flat').click();
  await expect(note).toContainText('Warm cream walls');
  await expect(page.getByTestId('cast-place-home-refused')).toHaveCount(0);
  await page.reload();
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  await expect(note).toContainText('Warm cream walls', { timeout: 30_000 });
  await expect(page.getByTestId('cast-place-home-old-flat')).toHaveAttribute('aria-pressed', 'true');
});

test('turning her home off is refused while a Scene is set in it', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: sceneSetInHerHome },
    kv: { 'castcut-locations-v1': locations },
  });
  await gotoStable(page, `/characters/${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  const note = page.getByTestId('cast-place-home-note');
  await expect(note).toContainText('White-painted brick walls', { timeout: 30_000 });
  await page.getByTestId('cast-place-home-off').click();
  await expect(page.getByTestId('cast-place-home-refused')).toHaveText(
    'Not turned off: Kitchen is set here. Set it somewhere else first.'
  );
  // Nothing changed: her Location still reads, and the Cast record still has its design.
  await expect(note).toContainText('White-painted brick walls');
  await expect(page.getByTestId('cast-place-home-scandi')).toHaveAttribute('aria-pressed', 'true');
});

// ── PR 2: the import, and the Cast page writing her Location ──────────────────────────────────

/** A row of the app's kv store (IndexedDB), read from the page: a list, or empty. */
async function storedList(page: Page, key: string): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(
    name =>
      new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const read = db.transaction('kv', 'readonly').objectStore('kv').get(name);
          read.onsuccess = () => {
            db.close();
            const value = (read.result as { value?: unknown } | undefined)?.value;
            resolve(Array.isArray(value) ? (value as Array<Record<string, unknown>>) : []);
          };
          read.onerror = () => reject(read.error);
        };
      }),
    key
  );
}

const storedLocations = (page: Page) => storedList(page, 'castcut-locations-v1');
/** The titles in the app's notifications (Alerts). */
const alertTitles = async (page: Page) =>
  (await storedList(page, 'comfy-notification-center-v1')).map(entry => entry.title);

const startupSyncOn = (page: Page) =>
  page.addInitScript(() => {
    try {
      window.localStorage.setItem('castcut-e2e-startup-sync', '1');
    } catch {
      // ignore
    }
  });

const changedCast = {
  ...cast,
  characters: [{ ...cast.characters[0]!, places: { home: { design: 'old-flat' } } }],
};

test('after the startup pull, her changed home becomes her own Location, and it says so', async ({
  page,
}) => {
  await startupSyncOn(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: changedCast,
  });
  await gotoStable(page, `/characters/${CAST}`);
  await dismissBlockingOverlays(page);
  await expect
    .poll(async () => (await storedLocations(page)).map(entry => [entry.id, entry.name]), {
      timeout: 60_000,
    })
    .toEqual([[OWNED_ID, 'Cozy old flat']]);
  await expect.poll(() => alertTitles(page)).toContain('Homes and workplaces are now Locations');
  // Shown in Alerts.
  await page.getByRole('button', { name: /^Alerts/ }).first().click();
  await expect(page.getByTestId('notification-bell-panel')).toContainText(
    'Homes and workplaces are now Locations'
  );
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The same place as before, now read from her Location.
  await expect(page.getByTestId('cast-place-home-note')).toContainText('Warm cream walls');
  await expect(page.getByTestId('cast-place-home-old-flat')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
});

test('a start whose pull fails moves nothing and says so', async ({ page }) => {
  await startupSyncOn(page);
  // After isolateServerStorage: this route wins, and every pull fails.
  await page.route(/\/api\/storage(?:\?.*)?$/, route =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 503, json: { error: 'down' } })
      : route.fulfill({ json: { ok: true } })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: changedCast,
  });
  await gotoStable(page, `/characters/${CAST}`);
  await dismissBlockingOverlays(page);
  await expect
    .poll(() => alertTitles(page), { timeout: 60_000 })
    .toContain('Homes and workplaces not moved yet');
  expect(await storedLocations(page)).toEqual([]);
});

test('her first change on Places makes her own Location; Off removes it', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: { ...cast, characters: [{ ...cast.characters[0]!, places: undefined }] } },
    { once: true }
  );
  await gotoStable(page, `/characters/${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  await expect(page.getByTestId('cast-place-home-note')).toBeVisible({ timeout: 30_000 });
  expect(await storedLocations(page)).toEqual([]);
  await page.getByTestId('cast-place-home-brick-loft').click();
  await expect(page.getByTestId('cast-place-home-note')).toContainText('White-painted brick walls');
  await expect
    .poll(async () => (await storedLocations(page)).map(entry => [entry.id, entry.name, entry.castId]))
    .toEqual([[OWNED_ID, 'Brick loft', CAST]]);
  await page.reload();
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  await expect(page.getByTestId('cast-place-home-note')).toContainText('White-painted brick walls', {
    timeout: 30_000,
  });
  await page.getByTestId('cast-place-home-off').click();
  await expect(page.getByTestId('cast-place-home-note')).toContainText('Off');
  await expect.poll(async () => storedLocations(page)).toEqual([]);
});
