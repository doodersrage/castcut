import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { openStoryOptions } from './helpers/story';

/**
 * #719: a settings save tells the other tabs to read the settings again. An edit made in one of
 * them during that read was built from empty settings, and replaced every Shot and the Story.
 */

const CAST = 'e2e-two-tabs';

type StoredTools = {
  scene?: { scenes?: Array<{ id: string; slot: { line?: string } }> };
  roleplay?: { story?: Array<{ id: string }>; autoQueue?: boolean };
};

/** The tools as the browser has them stored. */
const storedTools = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<StoredTools>((resolve, reject) => {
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
            resolve(get.result?.value?.tools ?? {});
          };
        };
      })
  );

/** Everything else that reads or writes the settings waits until `letGo`. */
async function holdStoredSettings(page: Page): Promise<{ letGo: () => Promise<void> }> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const store = db.transaction('kv', 'readwrite').objectStore('kv');
          const state = window as unknown as { e2eLetGo?: boolean };
          state.e2eLetGo = false;
          // A transaction stays open for as long as it is asked something.
          const ask = () => {
            store.count().onsuccess = () => {
              resolve();
              if (state.e2eLetGo) db.close();
              else ask();
            };
          };
          ask();
        };
      })
  );
  return {
    letGo: () =>
      page.evaluate(() => {
        (window as unknown as { e2eLetGo?: boolean }).e2eLetGo = true;
      }),
  };
}

/** Counts the page's reads of the tools' settings: how many it asked for, how many were answered. */
const countReads = (page: Page) =>
  page.addInitScript(() => {
    const reads = { asked: 0, answered: 0 };
    (window as unknown as { e2eReads: typeof reads }).e2eReads = reads;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (key) {
      const request = get.call(this, key);
      if (key === 'comfy-prompt-tool-settings-tools-v1') {
        reads.asked += 1;
        request.addEventListener('success', () => (reads.answered += 1));
      }
      return request;
    };
  });
const waitingReads = (page: Page) =>
  page.evaluate(() => {
    const { asked, answered } = (
      window as unknown as { e2eReads: { asked: number; answered: number } }
    ).e2eReads;
    return asked - answered;
  });

test('an edit in each of two tabs: after a reload every Shot and the Story are there', async ({
  page,
}) => {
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
  const beat = (id: string, title: string) => ({
    id,
    at: 1,
    kind: 'plot',
    title,
    blurb: `${title}.`,
    stillStatus: 'completed',
    imageUrl: '/icon.svg',
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Tabs Lead', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [shot('shot-a', 'Kitchen', 1), shot('shot-b', 'Harbour', 2)],
          activeSceneId: 'shot-a',
          openByCast: { [CAST]: 'shot-a' },
        },
        roleplay: {
          autoQueue: true,
          activeSessionId: `cast-${CAST}`,
          characterName: 'Tabs Lead',
          bio: { name: 'Tabs Lead', look: 'yellow raincoat', personality: 'curious' },
          story: [beat('b1', 'The letter'), beat('b2', 'The station')],
        },
      },
    },
    { once: true }
  );

  // The first tab: a line edited on Shot.
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const line = page.getByTestId('day-slot-line-input').first();
  await expect(line).toHaveValue('Kitchen line.', { timeout: 60_000 });
  await line.fill('Edited in the first tab.');
  await line.press('Enter');
  const lines = async () =>
    (await storedTools(page)).scene?.scenes
      ?.map(item => `${item.id}: ${item.slot.line}`)
      .sort();
  const bothShots = ['shot-a: Edited in the first tab.', 'shot-b: Harbour line.'];
  await expect.poll(lines, { timeout: 30_000 }).toEqual(bothShots);

  // The second: a Story setting changed while it reads the settings again.
  const second = await page.context().newPage();
  await isolateServerStorage(second);
  await countReads(second);
  await gotoStable(second, `/story?character=${CAST}`);
  await dismissBlockingOverlays(second);
  await expect(second.getByTestId('story-stage-thumb')).toHaveCount(2, { timeout: 60_000 });
  await openStoryOptions(second);
  await second.getByTestId('story-settings').locator('summary').click();
  const manual = second.getByTestId('story-manual-queue');
  await expect(manual).not.toBeChecked();
  const held = await holdStoredSettings(page);
  await page.evaluate(() => {
    const channel = new BroadcastChannel('comfy-prompt-studio-sync-v1');
    channel.postMessage({ type: 'settings-updated' });
    channel.close();
  });
  // The second tab has taken the message, and its read waits.
  await expect.poll(() => waitingReads(second), { timeout: 30_000 }).toBeGreaterThan(0);
  await manual.check();
  await second.waitForTimeout(500);
  expect(await waitingReads(second)).toBeGreaterThan(0);
  await held.letGo();
  await expect
    .poll(async () => (await storedTools(page)).roleplay?.autoQueue, { timeout: 30_000 })
    .toBe(false);

  await second.reload();
  await expect(second.getByTestId('story-stage-thumb')).toHaveCount(2, { timeout: 60_000 });
  await page.reload();
  await expect(line).toHaveValue('Edited in the first tab.', { timeout: 60_000 });
  expect(await lines()).toEqual(bothShots);
  const { roleplay } = await storedTools(page);
  expect(roleplay?.story?.map(item => item.id)).toEqual(['b1', 'b2']);
  expect(roleplay?.autoQueue).toBe(false);
});
