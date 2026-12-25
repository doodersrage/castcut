import { test, expect, type Page } from '@playwright/test';
import { withMergedSettingsRecords } from '../src/lib/storage/tool-record-merge';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Issue #763: Cut kept 12 versions; a 13th save dropped the oldest and marked it deleted, so the
 * server and every other browser dropped it too. A used name replaced the version that had it.
 *
 * The server here is a stand-in shared by the test's two browsers (the test server's store is one
 * for every spec). It merges a settings push with the app's own code, as `/api/storage` does.
 */

type Settings = Record<string, unknown> & {
  tools?: { cut?: { versions?: Array<{ name: string }>; removedVersionAt?: unknown } };
};

const CAST = 'e2e-cut-versions';
const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';

async function useSharedServer(page: Page, store: Map<string, unknown>): Promise<void> {
  await isolateServerStorage(page);
  // After isolateServerStorage: the route added last answers.
  await page.route(/\/api\/storage(?:\?.*)?$/, async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      const { namespace, data } = request.postDataJSON() as { namespace: string; data: unknown };
      store.set(
        namespace,
        namespace === 'settings-cache'
          ? withMergedSettingsRecords(data as Settings, store.get(namespace))
          : data
      );
      return route.fulfill({ json: { ok: true, namespace } });
    }
    const namespace = new URL(request.url()).searchParams.get('namespace') ?? '';
    return route.fulfill({ json: { namespace, data: store.get(namespace) ?? null } });
  });
}

/** The startup sync is off in e2e builds until this is set (AutoStorageSyncInit). */
async function turnOnStartupSync(page: Page): Promise<void> {
  await page.addInitScript(() => window.localStorage.setItem('castcut-e2e-startup-sync', '1'));
}

const rows = (page: Page) => page.getByTestId('cut-versions-list').getByRole('listitem');

async function openVersions(page: Page): Promise<void> {
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-versions').click({ timeout: 30_000 });
}

/** Rae's Short with two finished shots. Seeded once: a reload keeps what the test saved. */
async function seedCut(page: Page): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      tools: {
        day: {
          stillsCharacterId: CAST,
          slots: [
            { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
            { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reads' },
          ],
          stills: [
            { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'cv-m' },
            { slotId: 'afternoon', status: 'completed', imageUrl: thumb, promptId: 'cv-a' },
          ],
        },
      },
    },
    { once: true }
  );
}

test('14 saved versions, a reel and a used name are all kept: after a reload, in a second browser', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const store = new Map<string, unknown>();
  const onServer = () => (store.get('settings-cache') as Settings | undefined)?.tools?.cut;

  await useSharedServer(page, store);
  await ensureAuthenticated(page);
  await seedCut(page);
  // Only now: a sync before the seed would send the server this browser's empty settings.
  await turnOnStartupSync(page);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots', { timeout: 30_000 });

  await page.getByTestId('cut-tab-versions').click();
  for (let n = 1; n <= 14; n += 1) {
    await page.getByTestId('cut-version-save').click();
    await expect(rows(page)).toHaveCount(n);
  }
  await page.getByTestId('cut-tab-options').click();
  await page.getByTestId('cut-reel').selectOption('15');
  await page.getByTestId('cut-tab-versions').click();
  await expect(rows(page)).toHaveCount(16);
  // A used name is numbered, and the note says the name it got.
  await page.getByTestId('cut-version-name').fill('Full cut');
  await page.getByTestId('cut-version-save').click();
  await expect(page.getByTestId('cut-versions')).toContainText('Saved “Full cut 2”.');

  const names = [
    'Full cut 2',
    'Reel · 15 s',
    'Full cut',
    ...Array.from({ length: 14 }, (_, i) => `Version ${14 - i}`),
  ];
  // By name, not by count: a second browser may add its own "Edit from another device".
  const allThere = async (target: Page) => {
    for (const name of names) {
      await expect(target.getByTestId(`cut-version-${name}`)).toHaveCount(1, { timeout: 15_000 });
    }
  };
  await expect(rows(page)).toHaveCount(names.length);
  await allThere(page);

  // The list scrolls, and Tab brings the last version into view.
  const list = page.getByTestId('cut-versions-list');
  expect(await list.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
  await page.getByRole('button', { name: 'Delete Version 2', exact: true }).focus();
  await page.keyboard.press('Tab');
  const last = page.getByTestId('cut-version-open-Version 1');
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();

  // The server has them all, and nothing is marked deleted.
  await expect
    .poll(() => onServer()?.versions?.map(entry => entry.name) ?? [], { timeout: 45_000 })
    .toEqual(expect.arrayContaining(names));
  expect(onServer()?.removedVersionAt).toBeUndefined();

  await openVersions(page);
  await allThere(page);

  // A second browser with nothing of its own. The startup pull lands after the page loads, so
  // the page is opened again until it has it.
  const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const second = await other.newPage();
    await useSharedServer(second, store);
    await turnOnStartupSync(second);
    await ensureAuthenticated(second);
    await expect(async () => {
      await openVersions(second);
      await allThere(second);
    }).toPass({ timeout: 90_000 });
  } finally {
    await other.close();
  }
  expect(onServer()?.versions?.map(entry => entry.name)).toEqual(expect.arrayContaining(names));
  expect(onServer()?.removedVersionAt).toBeUndefined();
});

test('a version saved in another tab while the delete question is open stays', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await seedCut(page);
  await openVersions(page);
  for (let n = 1; n <= 2; n += 1) {
    await page.getByTestId('cut-version-save').click();
    await expect(rows(page)).toHaveCount(n);
  }

  // A second tab of the same browser: it has both versions.
  const tab = await context.newPage();
  await isolateServerStorage(tab);
  await openVersions(tab);
  await expect(rows(tab)).toHaveCount(2, { timeout: 30_000 });

  await page.getByTestId('cut-version-delete-Version 1').click();
  const question = page.getByTestId('cut-version-delete-question');
  await expect(question).toBeVisible();
  await tab.getByTestId('cut-version-name').fill('Long cut');
  await tab.getByTestId('cut-version-save').click();
  // By test id: the page behind an open question is hidden from roles.
  await expect(page.getByTestId('cut-version-Long cut')).toHaveCount(1, { timeout: 15_000 });
  await question.getByTestId('confirm-dialog-confirm').click();

  const onlyTheChosenOneWent = async (target: Page) => {
    await expect(target.getByTestId('cut-version-Version 1')).toHaveCount(0, { timeout: 15_000 });
    await expect(target.getByTestId('cut-version-Version 2')).toHaveCount(1);
    await expect(target.getByTestId('cut-version-Long cut')).toHaveCount(1);
  };
  await onlyTheChosenOneWent(page);
  await onlyTheChosenOneWent(tab);
  await tab.close();
  await openVersions(page);
  await expect(page.getByTestId('cut-versions-list')).toBeVisible();
  await onlyTheChosenOneWent(page);
});
