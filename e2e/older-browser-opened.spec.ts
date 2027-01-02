import { randomUUID } from 'node:crypto';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { closeDaySheets, openDaySlotSheet, openShortSetup } from './helpers/day';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiDelete, apiGet, apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #716: a browser not used for a while put its old copy over newer work only because Short
 * or Shot was opened in it. Two browser profiles, both really used, on the test server's real
 * storage (no isolateServerStorage), with the startup sync on. The server's settings are put back
 * at the end.
 */

type Tools = {
  day?: {
    dayMood?: string;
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

/** The quiet wait before a push (auto-storage-sync.ts, 5 s), and the push. */
const SAVED = { timeout: 30_000 };
/** Two copies less than a minute apart count as the same age (#923). */
const MORE_THAN_A_MINUTE = 65_000;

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

type Short = { morning: string; night: string; mood?: string };
const OLD: Short = { morning: 'old morning', night: 'old night', mood: 'sport' };
const NEW: Short = { morning: 'new morning', night: 'new night', mood: 'vacation' };

/**
 * The Short on the server. Its words are on its Shots once it has a script, and Shots are joined
 * one by one. Its mood is the Short's own: an older copy that wins brings the old one back.
 */
async function onServer(page: Page): Promise<Short> {
  const tools = (await readServer<Settings>(page, 'settings-cache'))?.tools;
  const link = tools?.day?.shortLink;
  const words = (id: string) =>
    tools?.day?.slots?.find(slot => slot.id === id)?.sceneHints ||
    tools?.scene?.scenes?.find(
      scene =>
        scene.fromDaySlot === id &&
        scene.castId === link?.castId &&
        scene.fromScript?.scriptId === link?.scriptId
    )?.slot?.sceneHints ||
    '';
  return { morning: words('morning'), night: words('night'), mood: tools?.day?.dayMood };
}

/** Castcut loaded in a new tab of this profile. */
async function load(profile: BrowserContext, path: string): Promise<Page> {
  const page = await profile.newPage();
  await gotoStable(page, path);
  return page;
}

/** The Short changed in this profile, as a person does, and the tab closed once it is sent. */
async function write(profile: BrowserContext, admin: Page, short: Short): Promise<void> {
  const page = await load(profile, '/day');
  await dismissBlockingOverlays(page);
  for (const id of ['morning', 'night'] as const) {
    await openDaySlotSheet(page, id);
    await page.getByTestId('day-slot-beat').first().fill(short[id]);
    await closeDaySheets(page);
  }
  await openShortSetup(page);
  await page.getByTestId('day-mood').selectOption(short.mood!);
  await expect.poll(() => onServer(admin), SAVED).toEqual(short);
  // The Short's script is made after the first edit: that is saved and sent too.
  await page.waitForTimeout(8_000);
  await page.close();
}

test('an older browser that only opens Short and Shot leaves the newer work on the server', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const castId = `e2e-opened-${randomUUID()}`;
  const newProfile = async () => {
    const profile = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const page = await profile.newPage();
    await ensureAuthenticated(page);
    await page.goto('/manifest.json');
    await page.evaluate(() => window.localStorage.setItem('castcut-e2e-startup-sync', '1'));
    return { profile, page };
  };
  const { profile: setup, page: admin } = await newProfile();
  const before = await readServer<Settings>(admin, 'settings-cache');
  const history = await readServer<unknown[]>(admin, 'prompt-history');
  const profiles: BrowserContext[] = [setup];
  try {
    await writeServer(admin, 'studio-extras', {
      updatedAt: Date.now(),
      characters: [
        { id: castId, name: 'Wren Test', version: 1, updatedAt: Date.now(), descriptor: 'a person' },
      ],
      characterRemovedIds: [],
    });
    await writeServer(admin, 'prompt-history', [
      { id: `e2e-opened-${randomUUID()}`, tool: 'day', prompt: 'e2e', model: 'qwen', timestamp: 1 },
    ]);
    await writeServer(admin, 'settings-cache', {
      shared: { activeCharacterId: castId },
      tools: {
        day: {
          dayLength: 4,
          stillsCharacterId: castId,
          slots: [
            { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'first morning' },
            { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'first night' },
          ],
        },
      },
      updatedAt: Date.now(),
    });

    const { profile: older } = await newProfile();
    profiles.push(older);
    await write(older, admin, OLD);
    await admin.waitForTimeout(MORE_THAN_A_MINUTE);
    const { profile: newer } = await newProfile();
    profiles.push(newer);
    await write(newer, admin, NEW);

    // The older one is only opened: nothing is clicked or typed.
    for (const path of ['/day', '/scene']) {
      const page = await load(older, path);
      // Past the start, and the push that follows a change.
      await page.waitForTimeout(12_000);
      expect(await onServer(admin), `after ${path} was opened`).toEqual(NEW);
      await page.close();
    }
  } finally {
    for (const profile of profiles.slice(1)) await profile.close();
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
