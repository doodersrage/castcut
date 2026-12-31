import { randomUUID } from 'node:crypto';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { closeDaySheets, openDaySlotSheet } from './helpers/day';
import { putAppKv } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiDelete, apiGet, apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #716: a browser with an old Short and no LoRAs or face picture put its old copy over the
 * server's newer one just by starting: the start's own save made it look new.
 *
 * Two browsers on the test server's real storage (no isolateServerStorage), with the startup sync
 * on. The server's settings are put back at the end.
 */

type Tools = {
  day?: {
    slots?: Array<{ id: string; sceneHints?: string }>;
    shortLink?: { scriptId?: string; castId?: string };
  };
  scene?: {
    scenes?: Array<{
      castId?: string;
      fromDaySlot?: string;
      fromScript?: { scriptId?: string };
      slot?: { sceneHints?: string };
    }>;
  };
};
type Settings = { shared?: Record<string, unknown>; tools?: Tools; updatedAt?: number };

const HOUR = 3_600_000;
const SHARED_KEY = 'comfy-prompt-tool-settings-v1';
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';
/** The quiet wait before a push (auto-storage-sync.ts, 5 s), and the push. */
const SAVED = { timeout: 30_000 };

async function readServer<T>(page: Page, namespace: string): Promise<T | null> {
  const response = await apiPut(page.request, `/api/storage?namespace=${namespace}`, {
    headers: e2eApiHeaders(),
  });
  expect(response.ok(), `read ${namespace}`).toBe(true);
  return ((await response.json()) as { data?: T | null }).data ?? null;
}

async function writeServer(page: Page, namespace: string, data: unknown): Promise<void> {
  const response = await apiPost(page.request, '/api/storage', {
    headers: { ...e2eApiHeaders(), 'Content-Type': 'application/json' },
    data: { namespace, data },
  });
  expect(response.ok(), `write ${namespace}`).toBe(true);
}

/**
 * A moment's beat as stored. Once the Short has its script (made 1.5 s after the first edit), the
 * board keeps only the moment's id and its Scene holds the words (day-board-store.ts).
 */
function beatIn(tools: Tools | undefined, id: string): string {
  const slot = tools?.day?.slots?.find(entry => entry.id === id);
  const link = tools?.day?.shortLink;
  if (!slot || slot.sceneHints || !link?.scriptId) return slot?.sceneHints ?? '';
  const scene = tools?.scene?.scenes?.find(
    entry =>
      entry.fromDaySlot === id &&
      entry.castId === link.castId &&
      entry.fromScript?.scriptId === link.scriptId
  );
  return scene?.slot?.sceneHints ?? '';
}

const onServer = async (page: Page, id: string) =>
  beatIn((await readServer<Settings>(page, 'settings-cache'))?.tools, id);

/** The moment's beat in this browser's own store. */
const stored = async (page: Page, id: string) =>
  beatIn(
    await page.evaluate(
      key =>
        new Promise<Tools>((resolve, reject) => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const get = db.transaction('kv', 'readonly').objectStore('kv').get(key);
            get.onsuccess = () => {
              db.close();
              resolve((get.result?.value?.tools ?? {}) as Tools);
            };
            get.onerror = () => reject(get.error);
          };
        }),
      TOOLS_KEY
    ),
    id
  );

/** What the page shows for the moment, in its sheet. */
async function expectShown(page: Page, id: string, beat: string): Promise<void> {
  await openDaySlotSheet(page, id);
  await expect(page.getByTestId('day-slot-beat').first()).toHaveValue(beat, SAVED);
  await closeDaySheets(page);
}

async function edit(page: Page, id: string, beat: string): Promise<void> {
  await openDaySlotSheet(page, id);
  await page.getByTestId('day-slot-beat').first().fill(beat);
  await closeDaySheets(page);
}

/** A browser of its own whose settings are `settings`, with some history so it isn't empty. */
async function openBrowser(browser: Browser, settings: Settings): Promise<Page> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await ensureAuthenticated(page);
  await page.goto('/manifest.json');
  const { shared, tools, updatedAt } = settings;
  await page.evaluate(
    keys => {
      for (const key of keys) window.localStorage.removeItem(key);
      window.localStorage.setItem('castcut-e2e-startup-sync', '1');
    },
    [SHARED_KEY, TOOLS_KEY]
  );
  await putAppKv(page, {
    [SHARED_KEY]: { shared, tools: {}, updatedAt },
    [TOOLS_KEY]: { tools, updatedAt },
    'comfy-prompt-tool-history-v1': [
      { id: `e2e-716-${randomUUID()}`, tool: 'day', prompt: 'e2e', model: 'qwen', timestamp: 1 },
    ],
  });
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  return page;
}

test('an old browser with no LoRAs or face picture takes the server’s newer Short', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const castId = `e2e-716-${randomUUID()}`;
  const setup = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const admin = await setup.newPage();
  await ensureAuthenticated(admin);
  const before = await readServer<Settings>(admin, 'settings-cache');
  const history = await readServer<unknown[]>(admin, 'prompt-history');
  const pages: Page[] = [];
  const old: Settings = {
    shared: { activeCharacterId: castId },
    tools: {
      day: {
        dayLength: 4,
        stillsCharacterId: castId,
        // It had a saved short once: opening Short doesn't make one, which would be a save.
        shortLinkedFor: [castId],
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'old morning' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'old night' },
        ],
      } as Tools['day'],
    },
    updatedAt: Date.now() - 2 * HOUR,
  };
  try {
    await writeServer(admin, 'studio-extras', {
      updatedAt: Date.now(),
      characters: [
        { id: castId, name: 'Wren Test', version: 1, updatedAt: Date.now(), descriptor: 'a person' },
      ],
      characterRemovedIds: [],
    });
    await writeServer(admin, 'settings-cache', old);

    // The second browser changes the morning: the server's copy is the newer one now.
    const second = await openBrowser(browser, old);
    pages.push(second);
    await edit(second, 'morning', 'new morning');
    await expect.poll(() => onServer(admin, 'morning'), SAVED).toBe('new morning');
    await second.context().close();
    pages.pop();

    // The first, last used two hours ago, starts on Short.
    const first = await openBrowser(browser, old);
    pages.push(first);
    await expect.poll(() => stored(first, 'morning'), SAVED).toBe('new morning');
    await expectShown(first, 'morning', 'new morning');
    // Past the push that follows a start: nothing old went to the server.
    await first.waitForTimeout(8_000);
    expect(await onServer(admin, 'morning')).toBe('new morning');

    // The open page doesn't hold the old board: another moment's edit saves the new morning too.
    await edit(first, 'night', 'new night');
    await expect.poll(() => onServer(admin, 'night'), SAVED).toBe('new night');
    expect(await onServer(admin, 'morning')).toBe('new morning');
    expect(await stored(first, 'morning')).toBe('new morning');
    await expectShown(first, 'morning', 'new morning');
  } finally {
    for (const page of pages) await page.context().close();
    // Put the shared test server back: the other specs pull from it.
    const scripts = await apiGet(admin.request, '/api/scene-scripts', { headers: e2eApiHeaders() });
    const made = ((await scripts.json()) as { scripts?: Array<{ id: string; castId?: string }> })
      .scripts;
    for (const script of made ?? [])
      if (script.castId === castId)
        await apiDelete(admin.request, `/api/scene-scripts?id=${script.id}&at=${Date.now()}`, {
          headers: e2eApiHeaders(),
        });
    await writeServer(admin, 'settings-cache', before ?? { shared: {}, tools: {} });
    await writeServer(admin, 'prompt-history', history ?? []);
    await writeServer(admin, 'studio-extras', {
      updatedAt: Date.now(),
      characters: [],
      characterRemovedIds: [castId],
      characterRemovedAt: { [castId]: Date.now() + 60_000 },
    });
    await setup.close();
  }
});
