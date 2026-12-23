import { randomUUID } from 'node:crypto';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { dayAsShort, dayShortFingerprint } from '../src/lib/day/day-as-short';
import type { SavedScript } from '../src/lib/day/scene-scripts';
import type { DayToolCache } from '../src/lib/play/settings';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { closeDaySheets, openDaySlotSheet } from './helpers/day';
import { putAppKv } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiDelete, apiGet, apiPost, apiPut } from './helpers/read-retry';

/**
 * The app writes a Short that is ahead of its script into it by itself, on any page. A browser
 * with an old copy of the script did that before it had read the server's: another browser's
 * newer script was gone, only because the Gallery was opened.
 *
 * On the test server's real storage (no isolateServerStorage), with the startup sync on. What it
 * puts there is taken out at the end.
 */

const SHARED_KEY = 'comfy-prompt-tool-settings-v1';
const TOOLS_KEY = 'comfy-prompt-tool-settings-tools-v1';
const SCRIPTS_KEY = 'castcut-scene-scripts-v1';
/** A line another browser added to the script. */
const NOTE = '[[note from the other browser]]';
const SAVED = { timeout: 60_000 };
/** A read the server didn't answer is tried again after 30 s. */
const BACK = { timeout: 120_000 };
const HOUR = 3_600_000;

type Seed = { castId: string; script: SavedScript; settings: Record<string, unknown> };

/** A Short in step with its script two hours ago; `ahead`: its mood was changed since. */
function seed(ahead: boolean): Seed {
  const castId = `e2e-old-script-${randomUUID()}`;
  const at = Date.now() - 2 * HOUR;
  const day = {
    stillsCharacterId: castId,
    dayLength: 2,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reads a book' },
    ],
    stills: [],
  } as unknown as DayToolCache;
  const short = dayAsShort({ day, castId, leadName: 'Wren Test', now: at })!;
  const script = { ...short.script, shots: short.shots };
  const link = {
    castId,
    scriptId: script.id,
    fingerprint: dayShortFingerprint(day),
    syncedAt: script.updatedAt,
  };
  return {
    castId,
    script,
    settings: {
      shared: { activeCharacterId: castId },
      tools: {
        day: {
          ...day,
          ...(ahead ? { dayMood: 'vacation' } : {}),
          shortLink: link,
          shortLinkedFor: [castId],
        },
        scene: { scenes: short.scenes },
      },
      updatedAt: at,
    },
  };
}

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

async function serverScripts(page: Page): Promise<SavedScript[]> {
  const response = await apiGet(page.request, '/api/scene-scripts', { headers: e2eApiHeaders() });
  return ((await response.json()) as { scripts?: SavedScript[] }).scripts ?? [];
}

const kvText = (page: Page, key: string) =>
  page.evaluate(
    name =>
      new Promise<string>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db.transaction('kv', 'readonly').objectStore('kv').get(name);
          get.onsuccess = () => {
            db.close();
            resolve(JSON.stringify(get.result?.value ?? null));
          };
          get.onerror = () => reject(get.error);
        };
      }),
    key
  );

/** A browser of its own with the Short and its old script, on a page with no app. */
async function oldBrowser(browser: Browser, { settings, script }: Seed): Promise<Page> {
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
  const { shared, tools, updatedAt } = settings;
  await putAppKv(page, {
    [SHARED_KEY]: { shared, tools: {}, updatedAt },
    [TOOLS_KEY]: { tools, updatedAt },
    [SCRIPTS_KEY]: { version: 1, scripts: [script], removedAt: {} },
    // Not an empty browser.
    'comfy-prompt-tool-history-v1': [
      { id: `e2e-${randomUUID()}`, tool: 'day', prompt: 'e2e', model: 'qwen', timestamp: 1 },
    ],
  });
  return page;
}

async function editBeat(page: Page, id: string, beat: string): Promise<void> {
  await openDaySlotSheet(page, id);
  await page.getByTestId('day-slot-beat').first().fill(beat);
  await closeDaySheets(page);
}

/** `run` with the Short on the server, its script there changed since by another browser. */
async function withNewerScript(
  browser: Browser,
  ahead: boolean,
  run: (input: { old: Page; admin: Page; seeded: Seed; script: () => Promise<SavedScript | undefined> }) => Promise<void>
): Promise<void> {
  const seeded = seed(ahead);
  const { castId } = seeded;
  const setup = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const admin = await setup.newPage();
  await ensureAuthenticated(admin);
  const before = await readServer(admin, 'settings-cache');
  const history = await readServer(admin, 'prompt-history');
  let old: Page | null = null;
  try {
    await writeServer(admin, 'studio-extras', {
      updatedAt: Date.now(),
      characters: [
        { id: castId, name: 'Wren Test', version: 1, updatedAt: Date.now(), descriptor: 'a person' },
      ],
      characterRemovedIds: [],
    });
    await writeServer(admin, 'settings-cache', seeded.settings);
    const newer = {
      ...seeded.script,
      source: `${seeded.script.source.trimEnd()}\n\n${NOTE}\n`,
      updatedAt: Date.now() - HOUR,
    };
    const posted = await apiPost(admin.request, '/api/scene-scripts', {
      headers: { ...e2eApiHeaders(), 'Content-Type': 'application/json' },
      data: { script: newer },
    });
    expect(posted.ok()).toBe(true);
    old = await oldBrowser(browser, seeded);
    await run({
      old,
      admin,
      seeded,
      script: async () => (await serverScripts(admin)).find(entry => entry.id === newer.id),
    });
  } finally {
    await old?.context().close();
    for (const script of await serverScripts(admin))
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
}

for (const path of ['/gallery', '/day']) {
  test(`opening ${path} with an old script keeps the server’s newer one`, async ({ browser }) => {
    test.setTimeout(240_000);
    await withNewerScript(browser, true, async ({ old, script }) => {
      await gotoStable(old, path);
      // The Short's own change goes in, on the newer script: its note is still there.
      await expect.poll(async () => (await script())?.mood, SAVED).toBe('vacation');
      expect((await script())?.source).toContain(NOTE);
    });
  });
}

test('an edit on Short with the server out of reach waits, and goes into the newer script once it is back', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  await withNewerScript(browser, false, async ({ old, script }) => {
    const api = /\/api\/(health|storage|scene-scripts)/;
    await old.route(api, route => route.abort());
    await gotoStable(old, '/day');
    await dismissBlockingOverlays(old);
    await editBeat(old, 'night', 'writes a letter');
    await expect.poll(() => kvText(old, TOOLS_KEY), SAVED).toContain('writes a letter');
    // Longer than the board waits before it writes into its script: held.
    await old.waitForTimeout(4_000);
    expect(await kvText(old, SCRIPTS_KEY)).not.toContain('writes a letter');
    await old.unroute(api);
    await expect.poll(async () => (await script())?.source, BACK).toContain('writes a letter');
    expect((await script())?.source).toContain(NOTE);
  });
});

test('an edit made while the scripts are on their way survives a closed tab, and goes in later', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  await withNewerScript(browser, false, async ({ old, script }) => {
    let release = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    // The page never hears about the scripts.
    await old.route(/\/api\/scene-scripts/, async route => {
      await gate;
      await route.abort().catch(() => {});
    });
    await gotoStable(old, '/day');
    await dismissBlockingOverlays(old);
    await editBeat(old, 'night', 'writes a letter');
    await expect.poll(() => kvText(old, TOOLS_KEY), SAVED).toContain('writes a letter');
    // Longer than the board waits before it writes into its script: held.
    await old.waitForTimeout(4_000);
    expect(await kvText(old, SCRIPTS_KEY)).not.toContain('writes a letter');
    const context = old.context();
    await old.close();
    release();

    const next = await context.newPage();
    await next.goto('/manifest.json');
    expect(await kvText(next, TOOLS_KEY)).toContain('writes a letter');
    await gotoStable(next, '/gallery');
    await expect.poll(async () => (await script())?.source, SAVED).toContain('writes a letter');
    expect((await script())?.source).toContain(NOTE);
  });
});
