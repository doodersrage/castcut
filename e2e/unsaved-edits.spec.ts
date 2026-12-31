import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { closeDaySheets, openDaySetup, openDaySlotSheet } from './helpers/day';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Issue #693: with tool settings over 1.5 million characters, an edit the page closed on was in
 * no unsaved-edits copy, and lost without a word. IndexedDB refuses the settings here until the
 * page is left, as if it had closed before the save landed.
 */
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';
const JOURNAL = 'castcut-unsaved-writes-v1:';
const [ADA, BEA] = ['e2e-unsaved-ada', 'e2e-unsaved-bea'] as const;

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

type Day = {
  slots?: Array<{ sceneHints?: string }>;
  stillsCharacterId?: string;
  parkedDays?: Record<string, Day>;
};

async function storedTools(page: Page): Promise<{ size: number; day?: Day }> {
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
            resolve({ size: JSON.stringify(value ?? null).length, day: value?.tools?.day });
          };
        };
      }),
    TOOLS_KEY
  );
}
const beatOf = async (page: Page) => (await storedTools(page)).day?.slots?.[0]?.sceneHints;
/** The moment's words once the page has settled: the start moves them from the card to the script. */
const beatKept = async (page: Page) =>
  (await beatOf(page)) ??
  (await page.evaluate(
    () =>
      new Promise<string | undefined>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db.transaction('kv').objectStore('kv').get('castcut-scene-scripts-v1');
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            resolve(get.result?.value?.scripts?.[0]?.shots?.[0]?.action);
          };
        };
      })
  ));

/** Two Casts with a plan each, the first on the board, beside very large settings. */
async function seed(page: Page) {
  const now = Date.now();
  const plan = (sceneHints: string) => ({
    slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints }],
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: ADA },
      characters: {
        version: 1,
        characters: [ADA, BEA].map((id, index) => ({
          id,
          name: `Unsaved ${index}`,
          version: 1,
          updatedAt: now - index,
          descriptor: 'a person',
        })),
        removedIds: [],
      },
      tools: {
        day: {
          ...plan('before'),
          stillsCharacterId: ADA,
          parkedDays: { [BEA]: { ...plan('second plan'), at: 1 } },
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
}

async function openShort(page: Page) {
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-setup-chip').first()).toBeVisible({ timeout: 30_000 });
}

/** From here to the next load, IndexedDB refuses this page's settings. */
async function refuseSettings(page: Page) {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value: { key?: string }, ...rest: []) {
      if (value?.key?.startsWith('comfy-prompt-tool-settings'))
        throw new DOMException('refused', 'QuotaExceededError');
      return put.call(this, value, ...rest);
    };
  });
}

async function editBeat(page: Page, from: string, to: string) {
  await openDaySlotSheet(page, 'morning');
  const beat = page.getByTestId('day-slot-beat').first();
  await expect(beat).toHaveValue(from);
  await beat.fill(to);
  await closeDaySheets(page);
}
/** The app says it couldn't save: the edit reached the app's store, and not the disk. */
const expectRefused = (page: Page) =>
  expect(page.getByText('couldn’t save your last changes')).toBeVisible({ timeout: 30_000 });
const copies = (page: Page) =>
  page.evaluate(
    prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)).length,
    JOURNAL
  );

test('an edit made just before closing is kept, with very large settings', async ({ page }) => {
  await seed(page);
  await openShort(page);
  expect((await storedTools(page)).size).toBeGreaterThan(1_500_000);
  await refuseSettings(page);
  await editBeat(page, 'before', 'after');
  await expectRefused(page);
  expect(await beatOf(page)).toBe('before');

  await openShort(page);
  await expect.poll(() => beatKept(page), { timeout: 30_000 }).toBe('after');
  const { size, day } = await storedTools(page);
  expect(size).toBeGreaterThan(1_500_000);
  expect(day?.parkedDays?.[BEA]?.slots?.[0]?.sceneHints).toBe('second plan');
  await expect(page.getByText('wasn’t saved before the page closed')).toHaveCount(0);
  await expect.poll(() => copies(page)).toBe(0);
});

test('two tabs closed on different Casts: one is kept whole, and the other is said to be lost', async ({
  page,
  context,
}) => {
  await seed(page);
  await openShort(page);
  const other = await context.newPage();
  await isolateServerStorage(other);
  await openShort(other);
  await refuseSettings(page);
  await refuseSettings(other);

  // This tab opens the second Cast; then the other tab, still on the first, edits its plan.
  await openDaySetup(page);
  await page.getByTestId(`cast-picker-character-${BEA}`).click();
  await expectRefused(page);
  await closeDaySheets(page);
  await editBeat(other, 'before', 'after');
  await expectRefused(other);
  await page.goto('/manifest.json');
  await other.goto('/manifest.json');
  expect(await copies(page)).toBe(2);
  await other.close();

  await openShort(page);
  await expect(
    // Opening the second Cast changes its Shot too; on a slow page that is stored in time to be named.
    page.getByText(
      /^Your last change in Short(, Shot)? wasn’t saved before the page closed\. Another tab or window saved newer settings\.$/
    )
  ).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => beatKept(page), { timeout: 30_000 }).toBe('after');
  const { day } = await storedTools(page);
  expect(day?.stillsCharacterId).toBe(ADA);
  expect(day?.parkedDays?.[BEA]?.slots?.[0]?.sceneHints).toBe('second plan');
  await openDaySlotSheet(page, 'morning');
  await expect(page.getByTestId('day-slot-beat').first()).toHaveValue('after');
});
