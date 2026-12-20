import { test, expect } from '@playwright/test';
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
  await page.getByTestId('cast-bible-jump-places').click();
  const note = page.getByTestId('cast-place-home-note');
  // Her own Location is read first.
  await expect(note).toContainText('White-painted brick walls', { timeout: 30_000 });
  await page.getByTestId('cast-place-home-old-flat').click();
  await expect(note).toContainText('Warm cream walls');
  await expect(page.getByTestId('cast-place-home-refused')).toHaveCount(0);
  await page.reload();
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  await page.getByTestId('cast-bible-jump-places').click();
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
  await page.getByTestId('cast-bible-jump-places').click();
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
