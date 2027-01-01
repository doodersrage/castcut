import { randomUUID } from 'node:crypto';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { closeDaySheets, openDaySetup, openDaySlotSheet } from './helpers/day';
import { putAppKv } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiDelete, apiGet, apiPost, apiPut } from './helpers/read-retry';

/**
 * Two browsers side by side on one install, each with its own Cast open on Short. Saving in one
 * used to remove the other's Short. On the test server's real storage (no isolateServerStorage),
 * with the startup sync on; the server's settings are put back at the end.
 */

type Slot = { id: string; sceneHints?: string };
type Board = {
  slots?: Slot[];
  shortLink?: { scriptId?: string; castId?: string };
  stillsCharacterId?: string;
};
type Tools = {
  day?: Board & { parkedDays?: Record<string, Board> };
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
type Words = { morning: string; night: string };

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

/** A Cast's Short as stored, open or put away. A card with no words of its own has them on its Shot. */
function wordsOf(tools: Tools | undefined, castId: string): Words | 'no Short' {
  const day = tools?.day;
  const openFor = day?.shortLink?.castId ?? day?.stillsCharacterId;
  const board = openFor === castId ? day : day?.parkedDays?.[castId];
  if (!board) return 'no Short';
  const beat = (id: string) =>
    board.slots?.find(slot => slot.id === id)?.sceneHints ||
    tools?.scene?.scenes?.find(
      scene =>
        scene.castId === castId &&
        scene.fromDaySlot === id &&
        scene.fromScript?.scriptId === board.shortLink?.scriptId
    )?.slot?.sceneHints ||
    '';
  return { morning: beat('morning'), night: beat('night') };
}

const storedTools = (page: Page) =>
  page.evaluate(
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
  );

async function edit(page: Page, id: string, beat: string): Promise<void> {
  await openDaySlotSheet(page, id);
  await page.getByTestId('day-slot-beat').first().fill(beat);
  await closeDaySheets(page);
}

async function expectShown(page: Page, id: string, beat: string): Promise<void> {
  await openDaySlotSheet(page, id);
  await expect(page.getByTestId('day-slot-beat').first()).toHaveValue(beat, SAVED);
  await closeDaySheets(page);
}

const shortFor = (castId: string, name: string, hoursAgo: number): Settings => ({
  shared: { activeCharacterId: castId },
  tools: {
    day: {
      dayLength: 4,
      stillsCharacterId: castId,
      slots: [
        { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: `${name} morning` },
        { id: 'night', label: 'Night', location: 'bedroom', sceneHints: `${name} night` },
      ],
    } as Tools['day'],
  },
  updatedAt: Date.now() - hoursAgo * HOUR,
});

/** A browser of its own; `settings` is what it had stored, nothing for a new one. */
async function openBrowser(browser: Browser, settings?: Settings): Promise<Page> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await ensureAuthenticated(page);
  await page.goto('/manifest.json');
  await page.evaluate(
    keys => {
      for (const key of keys) window.localStorage.removeItem(key);
      window.localStorage.setItem('castcut-e2e-startup-sync', '1');
    },
    [SHARED_KEY, TOOLS_KEY]
  );
  if (settings) {
    const { shared, tools, updatedAt } = settings;
    await putAppKv(page, {
      [SHARED_KEY]: { shared, tools: {}, updatedAt },
      [TOOLS_KEY]: { tools, updatedAt },
      'comfy-prompt-tool-history-v1': [
        { id: `e2e-two-${randomUUID()}`, tool: 'day', prompt: 'e2e', model: 'qwen', timestamp: 1 },
      ],
    });
  }
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  return page;
}

/** The same browser closed and opened again. */
async function startAgain(page: Page): Promise<Page> {
  const next = await page.context().newPage();
  await page.close();
  await gotoStable(next, '/day');
  await dismissBlockingOverlays(next);
  return next;
}

async function openCast(page: Page, castId: string): Promise<void> {
  await openDaySetup(page);
  await page.getByTestId(`cast-picker-character-${castId}`).click();
  await closeDaySheets(page);
}

test('two browsers with a Cast each keep both Shorts', async ({ browser }) => {
  test.setTimeout(300_000);
  const wren = `e2e-two-wren-${randomUUID()}`;
  const robin = `e2e-two-robin-${randomUUID()}`;
  const setup = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const admin = await setup.newPage();
  await ensureAuthenticated(admin);
  const before = await readServer<Settings>(admin, 'settings-cache');
  const history = await readServer<unknown[]>(admin, 'prompt-history');
  const pages = new Map<string, Page>();
  const onServer = async () => {
    const tools = (await readServer<Settings>(admin, 'settings-cache'))?.tools;
    return { wren: wordsOf(tools, wren), robin: wordsOf(tools, robin) };
  };
  const inBrowser = async (page: Page) => {
    const tools = await storedTools(page);
    return { wren: wordsOf(tools, wren), robin: wordsOf(tools, robin) };
  };
  try {
    await writeServer(admin, 'studio-extras', {
      updatedAt: Date.now(),
      characters: [
        { id: wren, name: 'Wren Test', version: 1, updatedAt: Date.now(), descriptor: 'a person' },
        { id: robin, name: 'Robin Test', version: 1, updatedAt: Date.now(), descriptor: 'a person' },
      ],
      characterRemovedIds: [],
    });
    await writeServer(admin, 'settings-cache', {
      shared: {},
      tools: {},
      updatedAt: Date.now() - 3 * HOUR,
    });

    let first = await openBrowser(browser, shortFor(wren, 'wren', 2));
    pages.set('first', first);
    let second = await openBrowser(browser, shortFor(robin, 'robin', 1));
    pages.set('second', second);
    await test.step('the second starts on the Cast last open in the first, and its own is put away', async () => {
      await expect
        .poll(async () => (await inBrowser(second)).robin, SAVED)
        .toEqual({ morning: 'robin morning', night: 'robin night' });
      await openCast(second, robin);
      await expectShown(second, 'morning', 'robin morning');
    });

    await test.step('both open, saving in turns', async () => {
      await edit(first, 'morning', 'wren morning 2');
      await expect
        .poll(async () => (await onServer()).wren, SAVED)
        .toEqual({ morning: 'wren morning 2', night: 'wren night' });
      await edit(second, 'morning', 'robin morning 2');
      await expect.poll(onServer, SAVED).toEqual({
        wren: { morning: 'wren morning 2', night: 'wren night' },
        robin: { morning: 'robin morning 2', night: 'robin night' },
      });
      await edit(first, 'night', 'wren night 2');
      await expect.poll(onServer, SAVED).toEqual({
        wren: { morning: 'wren morning 2', night: 'wren night 2' },
        robin: { morning: 'robin morning 2', night: 'robin night' },
      });
    });

    await test.step('both save at the same time', async () => {
      await Promise.all([
        edit(first, 'morning', 'wren morning 3'),
        edit(second, 'night', 'robin night 3'),
      ]);
    });
    const all = {
      wren: { morning: 'wren morning 3', night: 'wren night 2' },
      robin: { morning: 'robin morning 2', night: 'robin night 3' },
    };
    await expect.poll(onServer, SAVED).toEqual(all);

    await test.step('each page still shows its own', async () => {
      await expectShown(first, 'morning', 'wren morning 3');
      await expectShown(second, 'night', 'robin night 3');
    });

    await test.step('both closed and opened again', async () => {
      first = await startAgain(first);
      pages.set('first', first);
      await expect.poll(() => inBrowser(first), SAVED).toEqual(all);
      second = await startAgain(second);
      pages.set('second', second);
      await expect.poll(() => inBrowser(second), SAVED).toEqual(all);
      // Past the push that may follow a start.
      await second.waitForTimeout(8_000);
      expect(await onServer()).toEqual(all);
    });

    await test.step('the other browser’s Short opens with its words', async () => {
      await openCast(first, robin);
      await expectShown(first, 'night', 'robin night 3');
      await expectShown(first, 'morning', 'robin morning 2');
      await openCast(first, wren);
      await expectShown(first, 'morning', 'wren morning 3');
      await first.waitForTimeout(8_000);
      expect(await onServer()).toEqual(all);
    });

    await test.step('a new browser gets both', async () => {
      const third = await openBrowser(browser);
      pages.set('third', third);
      await expect.poll(() => inBrowser(third), SAVED).toEqual(all);
    });
  } finally {
    for (const page of pages.values()) await page.context().close();
    const scripts = await apiGet(admin.request, '/api/scene-scripts', { headers: e2eApiHeaders() });
    const made = ((await scripts.json()) as { scripts?: Array<{ id: string; castId?: string }> })
      .scripts;
    for (const script of made ?? [])
      if (script.castId === wren || script.castId === robin)
        await apiDelete(admin.request, `/api/scene-scripts?id=${script.id}&at=${Date.now()}`, {
          headers: e2eApiHeaders(),
        });
    await writeServer(admin, 'settings-cache', before ?? { shared: {}, tools: {} });
    await writeServer(admin, 'prompt-history', history ?? []);
    await writeServer(admin, 'studio-extras', {
      updatedAt: Date.now(),
      characters: [],
      characterRemovedIds: [wren, robin],
      characterRemovedAt: { [wren]: Date.now() + 60_000, [robin]: Date.now() + 60_000 },
    });
    await setup.close();
  }
});
