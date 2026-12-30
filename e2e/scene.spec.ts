import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { routeScriptEpisode, routeScriptShots } from './helpers/fake-writer';
import { ensureAuthenticated } from './helpers/auth';
import { editStoredTools, putAppKv, seedSettingsCacheOnNextLoad } from './helpers/idb';
import {
  clickShortOptionUntilAt,
  closeDaySheets,
  openDaySlotSheet,
  openShortOptions,
  openShortSetup,
} from './helpers/day';
import { gotoStable, waitForHydrated } from './helpers/navigation';
import { startRun } from './helpers/scene-run';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { apiGet } from './helpers/read-retry';
import { FAKE_COMFY_URL, isStillJob, allowOnTestServer, startFakeComfyUi } from './helpers/fake-comfyui';
import { dayShortFingerprint } from '../src/lib/day/day-as-short';
import type { DayToolCache } from '../src/lib/play/settings';
import { uploadKind } from '../src/lib/comfyui/upload-kind-test-helper';

/**
 * Scene — one shot, exactly as you want it: Day's slot editor and engine on one shot, the Cast's
 * saved scenes, takes kept, Make it move from the kept take, Day ↔ Scene links and Cut's Scenes
 * source.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-scene';
const SHOTS = process.env.SCENE_SHOTS_DIR;
const PREFIX = 'day-slot-pose-preview';

const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Scene Cast',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties with short dark hair',
      traits: { sex: 'woman' },
      ipAdapter: { imageFilename: 'e2e-scene.png', imageUrl: '/icon.svg' },
    },
  ],
  removedIds: [],
};

let stubUploads = 0;

/**
 * ComfyUI stubbed: queued jobs are captured, uploads accepted (named by the kind of picture they
 * were sent as, so the golden take requests see it), pictures a 1×1 PNG.
 */
async function stubComfyQueue(page: Page) {
  const queued: string[] = [];
  const dressPlates = new Set<string>();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  await page.context().route(/\/api\/comfyui(?:\/|\?|$)/, async route => {
    const request = route.request();
    let path = request.url();
    try {
      path = new URL(request.url()).pathname.replace(/\/$/, '');
    } catch {
      // keep the raw url
    }
    if (request.method() === 'POST' && path === '/api/comfyui') {
      queued.push(request.postData() ?? '');
      const promptId = `e2e-scene-${queued.length}`;
      if (isDressPlateJob(queued.at(-1)!)) dressPlates.add(promptId);
      await route.fulfill({
        json: { ok: true, promptId, comfyUrl: FAKE_COMFY_URL },
      });
      return;
    }
    if (path === '/api/comfyui/upload') {
      await route.fulfill({
        json: {
          name: `e2e-upload-${uploadKind(/filename="([^"]+)"/.exec(request.postDataBuffer()?.toString('latin1') ?? '')?.[1])}-${Date.now()}${++stubUploads}.png`,
          subfolder: '',
          type: 'input',
        },
      });
      return;
    }
    if (path.startsWith('/api/comfyui/view')) {
      await route.fulfill({ status: 200, contentType: 'image/png', body: png });
      return;
    }
    if (path === '/api/comfyui/preview') {
      await route.fulfill({
        json: {
          ok: true,
          workflowSource: 'minimal',
          replacements: { positive: 1, negative: 0, params: {} },
          workflowJson: JSON.stringify({
            '1': {
              class_type: 'CheckpointLoaderSimple',
              inputs: { ckpt_name: 'model.safetensors' },
            },
          }),
        },
      });
      return;
    }
    // A dress plate (the take's auto outfit, put on before the still — 2026-11-13) answers as
    // finished at once: the take behind it isn't held up by a ComfyUI the test doesn't have.
    if (path.startsWith('/api/comfyui/jobs') || path === '/api/comfyui/status') {
      const asked = new URL(request.url()).searchParams.get('promptId') ?? '';
      if (dressPlates.has(asked)) {
        const done = {
          promptId: asked,
          status: 'completed',
          images: [{ filename: 'e2e-dress-plate.png', subfolder: '', type: 'output' }],
        };
        // /jobs wraps its answer ({ status }); /status is the answer.
        await route.fulfill({ json: path.startsWith('/api/comfyui/jobs') ? { status: done } : done });
        return;
      }
    }
    if (path.startsWith('/api/comfyui/object-info')) {
      await route.fulfill({ status: 502, json: { error: 'e2e: no ComfyUI' } });
      return;
    }
    await route.continue();
  });
  return queued;
}

/** A saved scene with two finished takes, open on the page. */
function sceneWithTakes() {
  const slot = {
    id: 'evening',
    label: 'Evening',
    location: 'small kitchen',
    sceneHints: 'stirring a pot of risotto at the stove',
  };
  const takes = [
    { id: 'take-1', promptId: 'take-1', imageUrl: '/icon.svg?take=1', at: 1 },
    { id: 'take-2', promptId: 'take-2', imageUrl: '/icon.svg?take=2', at: 2 },
  ];
  return {
    isolateSubject: false,
    scenes: [
      {
        id: 'scene-e2e',
        castId: CAST,
        name: 'Kitchen',
        slot,
        dayMood: 'everyday',
        takes,
        createdAt: 1,
        updatedAt: 2,
      },
    ],
    activeSceneId: 'scene-e2e',
    slots: [slot],
    stills: [{ slotId: 'evening', promptId: 'take-2', imageUrl: '/icon.svg?take=2', status: 'completed' }],
    stillsCharacterId: CAST,
    dayMood: 'everyday',
  };
}

/** Scripts and Locations have their own page on the desk (/script, 2026-11-08). */
/**
 * No writer job left on the shared server for this Cast: the sheet's "the Cast's latest not yet
 * kept" asks get none (`?castId=`). Its own job (started, polled by `?id=`) still goes through.
 */
async function noLeftoverWriterJob(page: Page): Promise<void> {
  await page.route(/\/api\/script-episode\/writer\?castId=/, route =>
    route.request().method() === 'GET' ? route.fulfill({ json: { job: null } }) : route.fallback()
  );
}

async function openScriptPage(page: Page, query = `character=${CAST}`): Promise<void> {
  await gotoStable(page, `/script?${query}`);
  await dismissBlockingOverlays(page);
}

/** The prompt text of a queued job (the encoder's, wherever it sits in the body). */
function promptOf(body: string): string {
  return body.replace(/\\n/g, '\n').replace(/\\"/g, '"');
}

/** The first stored scene, read from the app's IndexedDB settings ("count|cast|slot|place|cam"). */
async function storedScene(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve('');
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve('');
            return;
          }
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            db.close();
            const scenes = get.result?.value?.tools?.scene?.scenes;
            const scene = Array.isArray(scenes) ? scenes[0] : null;
            resolve(
              scene
                ? `${scenes.length}|${scene.castId}|${scene.slot?.id}|${scene.slot?.location}|${scene.slot?.poseCamera?.height}`
                : ''
            );
          };
          get.onerror = () => {
            db.close();
            resolve('');
          };
        };
      })
  );
}

/**
 * Click until the page moves there: a button drawn before the page hydrates does nothing when
 * clicked that early (Short's links to Scene, on a busy dev server).
 */
async function clickUntilAt(page: Page, target: Locator, url: RegExp): Promise<void> {
  await expect(async () => {
    if (url.test(page.url())) return;
    await target.click({ timeout: 10_000 });
    await expect(page).toHaveURL(url, { timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
}

/**
 * The Scene page's stored settings (tools.scene), as JSON, read from the app's IndexedDB — with
 * `scripts` from their own store (M6 V6: castcut-scene-scripts-v1) once they have moved there.
 */
async function storedSceneTool(page: Page): Promise<string> {
  // A read during a reload (the dev server's) is "nothing yet": polls ask again.
  return readSceneTool(page).catch(() => '');
}

async function readSceneTool(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve('');
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve('');
            return;
          }
          const store = db.transaction('kv', 'readonly').objectStore('kv');
          const get = store.get('comfy-prompt-tool-settings-tools-v1');
          const own = store.get('castcut-scene-scripts-v1');
          own.onsuccess = () => {
            db.close();
            const scene = get.result?.value?.tools?.scene ?? {};
            const scripts = own.result?.value?.scripts;
            resolve(JSON.stringify(Array.isArray(scripts) ? { ...scene, scripts } : scene));
          };
          own.onerror = () => {
            db.close();
            resolve('');
          };
        };
      })
  );
}

/** The stored scripts ("count|cast|name" of the first), from where they are kept. */
async function storedScripts(page: Page): Promise<string> {
  const scripts = JSON.parse((await storedSceneTool(page)) || '{}').scripts;
  const first = Array.isArray(scripts) ? scripts[0] : null;
  return first ? `${scripts.length}|${first.castId}|${first.name}` : '0';
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

test('a new scene: the shot, its pose camera, and a take queued on Day’s engine', async ({
  page,
}) => {
  const queued = await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);

  await expect(page.getByTestId('scene-empty')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('scene-new').click();
  await expect(page.getByTestId('scene-shot')).toBeVisible();
  await expect(page.getByTestId('scene-name')).toHaveValue('Shot 1');
  // Not a Day: no length, one shot.
  await expect(page.getByTestId('scene-plan-bar')).toBeVisible();
  await expect(page.getByTestId('day-length')).toHaveCount(0);

  await page.getByTestId('scene-time-evening').click();
  await expect(page.getByTestId('scene-time-evening')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('day-slot-location').fill('small kitchen');
  await page.getByTestId('day-slot-beat').fill('stirring a pot of risotto at the stove');
  // The slot's Camera row (Day's pose preview).
  await page.getByTestId(`${PREFIX}-camera-height`).selectOption('low');
  await page.getByTestId(`${PREFIX}-camera-shot`).selectOption('waist');
  await expect(page.getByTestId(`${PREFIX}-camera`)).toHaveAttribute('data-from', 'slot');
  await shot(page, 'scene-desk-new');

  await page.getByTestId('scene-queue-take').click();
  await expect.poll(() => queuedTakes(queued).length, { timeout: 60_000 }).toBeGreaterThan(0);
  const prompt = promptOf(queuedTakes(queued)[0]!);
  expect(prompt).toContain('Camera: a low angle looking up at her');
  expect(prompt).toContain('waist-up shot');
  expect(prompt).toMatch(/risotto/);

  // Saved with the Cast: the tools settings (IndexedDB — what syncs and what a reload reads; a
  // real reload here would run the seed again).
  await expect.poll(() => storedScene(page), { timeout: 30_000 }).toBe(
    `1|${CAST}|evening|small kitchen|low`
  );
  await expect(page.getByTestId('scene-list-items')).toBeVisible();
});

test('keep a take, the Director from it, and the kept take in Cut', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: sceneWithTakes() },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);

  const takes = page.getByTestId('scene-take');
  await expect(takes).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByTestId('scene-move-needs-keep')).toBeVisible();
  await expect(page.getByTestId('scene-director')).toBeDisabled();

  // Keep the first take: it goes on the card and Make it move starts from it.
  await page.getByTestId('scene-take-keep-0').click();
  await expect(takes.nth(0)).toHaveAttribute('data-kept', 'true');
  await expect(takes.nth(0)).toHaveAttribute('data-on-card', 'true');
  await expect(page.getByTestId('scene-kept')).toBeVisible();
  await shot(page, 'scene-desk-kept');

  await page.getByTestId('scene-director').click();
  await expect(page.getByTestId('scene-director-sheet')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'scene-desk-director');
  await page.getByTestId('scene-director-sheet-cancel').click();
  await expect(page.getByTestId('scene-director-sheet')).toHaveCount(0);

  // Cut: Scenes is a source, with the kept take (its link, so the seed does not run again).
  await page.getByTestId('scene-open-cut').click();
  await expect(page).toHaveURL(/\/cut\?from=scenes/, { timeout: 60_000 });
  await dismissBlockingOverlays(page);
  const source = page.getByTestId('cut-source-scenes');
  await expect(source).toContainText('Scripts and shots · 1 shot', { timeout: 60_000 });
  await expect(source).toHaveAttribute('aria-checked', 'true');
  await shot(page, 'scene-cut-source');
});

// M7 T3: a verdict on a take without rendering it again — good, rejected (hidden, restorable),
// never the kept one — kept after a reload; and two takes compared side by side.
test('takes are marked good or rejected, survive a reload, and compare side by side', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: sceneWithTakes() },
    },
    // The reload must read what the page saved, not the seed again.
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const takes = page.getByTestId('scene-take');
  await expect(takes).toHaveCount(2, { timeout: 60_000 });

  // Take 2 is on the card; keep it. The kept take can't be rejected.
  await page.getByTestId('scene-take-keep-1').click();
  await expect(takes.nth(1)).toHaveAttribute('data-kept', 'true');
  await expect(page.getByTestId('scene-take-reject-1')).toBeDisabled();
  await page.getByTestId('scene-take-approve-1').click();
  await expect(takes.nth(1)).toHaveAttribute('data-review', 'approved');
  await shot(page, 'scene-take-review');

  // Reject take 1: it leaves the strip (it isn't on the card), and can be shown and restored.
  await page.getByTestId('scene-take-reject-0').click();
  await expect(takes).toHaveCount(1);
  await expect(page.getByTestId('scene-takes-show-rejected')).toHaveText('Show 1 rejected');
  // Saved before the reload (settings are written to IndexedDB on a short debounce).
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<string>(resolve => {
            const request = indexedDB.open('comfy-prompt-studio-v1');
            request.onerror = () => resolve('');
            request.onsuccess = () => {
              const get = request.result
                .transaction('kv', 'readonly')
                .objectStore('kv')
                .get('comfy-prompt-tool-settings-tools-v1');
              get.onsuccess = () => {
                const scene = get.result?.value?.tools?.scene?.scenes?.[0];
                resolve(
                  (scene?.takes ?? [])
                    .map((take: { review?: string }) => take.review ?? '-')
                    .join(',')
                );
              };
              get.onerror = () => resolve('');
            };
          })
      )
    )
    .toBe('rejected,approved');

  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(takes).toHaveCount(1, { timeout: 60_000 });
  await expect(takes.first()).toHaveAttribute('data-review', 'approved');
  await expect(takes.first()).toHaveAttribute('data-kept', 'true');
  await page.getByTestId('scene-takes-show-rejected').click();
  await expect(takes).toHaveCount(2);
  await expect(takes.nth(0)).toHaveAttribute('data-review', 'rejected');
  await page.getByTestId('scene-take-restore-0').click();
  await expect(takes.nth(0)).toHaveAttribute('data-review', 'candidate');
  await expect(page.getByTestId('scene-takes-show-rejected')).toHaveCount(0);

  // Compare: the kept take and the other, side by side; keep the other from there.
  await page.getByTestId('scene-takes-compare').click();
  const compare = page.getByTestId('scene-take-compare');
  await expect(compare).toBeVisible();
  await expect(page.getByTestId('scene-take-compare-0')).toHaveAttribute('data-take', 'take-2');
  await expect(page.getByTestId('scene-take-compare-1')).toHaveAttribute('data-take', 'take-1');
  // No Gallery entries in this fixture: each side says so (the rows are R4's, tested there).
  await expect(page.getByTestId('scene-take-compare-1')).toContainText(
    'no longer has this take’s Gallery entry'
  );
  await page.getByTestId('scene-take-compare-keep-1').click();
  await expect(page.getByTestId('scene-take-compare-keep-1')).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'scene-take-compare');
  await page.keyboard.press('Escape');
  await expect(takes.nth(0)).toHaveAttribute('data-kept', 'true');
  await expect(takes.nth(1)).toHaveAttribute('data-kept', 'false');
});

// The last edit before a reload: settings reach IndexedDB on a short debounce, and a reload inside
// it lost the edit; the page journals what's pending as it goes, and the next load replays it.
test('an edit made just before a reload is kept', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: sceneWithTakes() },
    },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const takes = page.getByTestId('scene-take');
  await expect(takes).toHaveCount(2, { timeout: 60_000 });
  // The page goes before IndexedDB has the edit (here: IndexedDB refuses settings writes, so the
  // timing is the same on every machine).
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args) {
      if (this.name === 'kv') throw new DOMException('Settings writes refused', 'UnknownError');
      return put.apply(this, args);
    } as typeof put;
  });
  await page.getByTestId('scene-take-reject-0').click();
  await expect(takes).toHaveCount(1);
  await page.waitForTimeout(1000);

  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-takes-show-rejected')).toHaveText('Show 1 rejected', {
    timeout: 60_000,
  });
  await expect(takes).toHaveCount(1);
});

// M8 T1: a location is a record of its own — made once, described, kept after a reload — and it
// can't be deleted while a Scene is set there (an unused one can, after asking).
test('a location is made, described, kept after a reload, and not deleted while a Scene uses it', async ({
  page,
}) => {
  const seed = (scene: ReturnType<typeof sceneWithTakes>) =>
    seedSettingsCacheOnNextLoad(
      page,
      { shared: { activeCharacterId: CAST }, characters: cast, tools: { scene } },
      { once: true }
    );
  await seed(sceneWithTakes());
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const section = page.getByTestId('locations-section');
  await expect(section.getByTestId('locations-empty')).toBeVisible({ timeout: 60_000 });

  await section.getByTestId('location-new-name').fill('Corner café');
  await section.getByTestId('location-add').click();
  const rows = section.locator('[data-testid^="location-loc-"]');
  await expect(rows).toHaveCount(1);
  const cafe = rows.first();
  await expect(cafe.getByTestId('location-name')).toHaveValue('Corner café');
  await expect(cafe.getByTestId('location-aliases')).toHaveValue('corner cafe');
  await cafe.getByTestId('location-look').fill('green tiled counter, brass espresso machine');
  await cafe.getByTestId('location-aliases').fill('cafe, the corner cafe');
  await cafe.getByTestId('location-aliases').blur();
  const id = (await cafe.getAttribute('data-testid'))!.slice('location-'.length);

  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(cafe.getByTestId('location-look')).toHaveValue(
    'green tiled counter, brass espresso machine',
    { timeout: 60_000 }
  );
  await expect(cafe.getByTestId('location-aliases')).toHaveValue('cafe, corner cafe');

  // The Scene is set there now (its shot, as the engine holds it): Delete says so and keeps it.
  const setThere = sceneWithTakes();
  const shot = { ...setThere.slots[0]!, locationId: id };
  setThere.scenes[0] = { ...setThere.scenes[0]!, slot: shot };
  setThere.slots = [shot];
  await seed(setThere);
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(rows).toHaveCount(1, { timeout: 60_000 });
  await cafe.getByTestId('location-delete').click();
  await expect(cafe.getByTestId('location-delete-refused')).toContainText('Kitchen is set here');
  await expect(rows).toHaveCount(1);

  // One no Scene uses goes, after asking.
  await section.getByTestId('location-new-name').fill('Hotel bar');
  await section.getByTestId('location-add').click();
  await expect(rows).toHaveCount(2);
  await rows.nth(1).getByTestId('location-delete').click();
  await page.getByRole('button', { name: 'Delete location' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByTestId('location-name')).toHaveValue('Corner café');
});

// M8 T2: a Scene set in a location draws that place's look — its words in the queued prompt.
test('a Scene set in a location queues its take with the location\'s look', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  // Seeded once: the place made on Script stays when Scene opens.
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: { isolateSubject: false } },
    },
    { once: true }
  );
  await openScriptPage(page);
  const section = page.getByTestId('locations-section');
  await expect(section).toBeVisible({ timeout: 60_000 });
  await section.getByTestId('location-new-name').fill('Corner café');
  await section.getByTestId('location-add').click();
  const cafe = section.locator('[data-testid^="location-loc-"]').first();
  await cafe.getByTestId('location-look').fill('green tiled counter, brass espresso machine');
  await cafe.getByTestId('location-look').blur();

  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-empty')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('scene-new').click();
  await expect(page.getByTestId('scene-shot')).toBeVisible();
  // Picked with no words yet: the Setting starts as its name.
  const picker = page.getByTestId('day-slot-location-record');
  await picker.selectOption({ label: 'Corner café' });
  await expect(page.getByTestId('day-slot-location')).toHaveValue('Corner café');
  await page.getByTestId('day-slot-location').fill('at the counter by the window');
  await page.getByTestId('day-slot-beat').fill('orders a coffee from the barista');
  await expect(picker).not.toHaveValue('');

  await page.getByTestId('scene-queue-take').click();
  await expect.poll(() => queuedTakes(queued).length, { timeout: 60_000 }).toBeGreaterThan(0);
  expect(promptOf(queuedTakes(queued)[0]!)).toContain(
    'at the counter by the window, at Corner café: green tiled counter, brass espresso machine'
  );
});

// M8 T2: a script's place resolves to a location by its script names, and a shot made a Scene is
// set there.
test('a script place resolves to a location, and its shot\'s Scene is set there', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const section = page.getByTestId('locations-section');
  await expect(section).toBeVisible({ timeout: 60_000 });
  await section.getByTestId('location-new-name').fill('Corner café');
  await section.getByTestId('location-add').click();
  const cafe = section.locator('[data-testid^="location-loc-"]').first();
  await cafe.getByTestId('location-aliases').fill('cafe');
  await cafe.getByTestId('location-aliases').blur();
  const id = (await cafe.getAttribute('data-testid'))!.slice('location-'.length);

  await page.getByTestId('script-import').click();
  await page
    .getByTestId('script-import-text')
    .fill('INT. CAFE - DAY\n\nNora orders a coffee at the counter.\n');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toBeVisible();
  const place = page.getByTestId('script-place-CAFE');
  await expect(place).toHaveAttribute('data-choice', `location:${id}`);
  await expect(place).toContainText('matched by name');

  const scene = page.getByTestId('script-scene-int-cafe-day');
  if ((await scene.getAttribute('open')) === null) await scene.locator('summary').click();
  await page.getByTestId('script-shots-draft-int-cafe-day').click();
  const make = page.locator('[data-testid^="script-shot-make-"]').first();
  const shotId = (await make.getAttribute('data-testid'))!.slice('script-shot-make-'.length);
  await make.click();
  // Made a Scene, it stays listed here; Open goes to it on Scene.
  await page.getByTestId(`script-shot-open-${shotId}`).click({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/scene\?/, { timeout: 30_000 });
  await expect(page.getByTestId('day-slot-location-record')).toHaveValue(id, { timeout: 30_000 });
  await expect(page.getByTestId('day-slot-location')).toHaveValue('cafe');
});

// M8 T3: a location's picture — a photo of the empty place — is added, shown and removed. (Sent as
// Image 3 with a take set there only beside a dressed plate, which this Cast has none of: the
// prompt side is unit-tested, cast/places.test.ts.)
test('a location\'s picture is added, shown and removed', async ({ page }) => {
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const section = page.getByTestId('locations-section');
  await expect(section).toBeVisible({ timeout: 60_000 });
  await section.getByTestId('location-new-name').fill('Corner café');
  await section.getByTestId('location-add').click();
  const cafe = section.locator('[data-testid^="location-loc-"]').first();
  await cafe.getByTestId('location-photo-input').setInputFiles({
    name: 'cafe.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    ),
  });
  await expect(cafe.getByRole('img', { name: 'Corner café, as it looks' })).toHaveAttribute(
    'src',
    /filename=e2e-upload-[a-z0-9-]+-\d+\.png&type=input/,
    { timeout: 30_000 }
  );
  await cafe.getByTestId('location-photo-remove').click();
  await expect(cafe.getByRole('img')).toHaveCount(0);
  await expect(cafe.getByTestId('location-photo-input')).toBeVisible();
});

// A photo beside the Setting: kept as a new location named from the Setting's words, the shot set
// there (its still is built around the photo, unit-tested in location/records.test.ts); Remove
// unsets it, and the place stays in Locations.
test('a photo of the place added beside the Setting becomes the shot\'s location', async ({
  page,
}) => {
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: cast, tools: { scene: sceneWithTakes() } },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const setting = page.getByTestId('day-slot-location');
  await expect(setting).toBeVisible({ timeout: 60_000 });
  await setting.fill('sunlit café terrace, late afternoon');
  const field = page.getByTestId('day-slot-setting-photo');
  await expect(field.getByTestId('day-slot-setting-photo-add')).toHaveText(
    'Add a photo of the place'
  );
  await field.getByTestId('day-slot-setting-photo-input').setInputFiles({
    name: 'terrace.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    ),
  });
  await expect(field.getByTestId('day-slot-setting-photo-thumb')).toHaveAttribute(
    'src',
    /filename=e2e-upload-[a-z0-9-]+-\d+\.png&type=input/,
    { timeout: 30_000 }
  );
  await expect(field).toContainText('Set at Sunlit café terrace');
  const record = page.getByTestId('day-slot-location-record');
  await expect(record.locator('option:checked')).toHaveText('Sunlit café terrace');
  // The Setting's words stay as they were.
  await expect(setting).toHaveValue('sunlit café terrace, late afternoon');

  await field.getByTestId('day-slot-setting-photo-remove').click();
  await expect(field.getByTestId('day-slot-setting-photo-thumb')).toHaveCount(0);
  await expect(record).toHaveValue('');
  await expect(record.locator('option', { hasText: 'Sunlit café terrace' })).toHaveCount(1);
});

// A place photo with someone in it: they are taken out before it is kept (a still drew the photo's
// woman in place of the Cast) — counted, then edited empty on Qwen-Image 2.1 Turbo.
test('a place photo with someone in it is kept with them taken out', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  await page.route('**/api/duo-still-check', route =>
    route.fulfill({
      json: {
        available: true,
        counts: { faces: 1, hands: 2, people: 1, wrists: 2, ankles: 2, penises: 0, vaginas: 0 },
      },
    })
  );
  await page.route('**/api/comfyui/jobs**', route =>
    route.fulfill({
      json: {
        status: {
          status: 'completed',
          images: [{ filename: 'e2e-place-empty.png', subfolder: '', type: 'output' }],
        },
      },
    })
  );
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: cast, tools: { scene: sceneWithTakes() } },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const field = page.getByTestId('day-slot-setting-photo');
  await expect(field).toBeVisible({ timeout: 60_000 });
  await field.getByTestId('day-slot-setting-photo-input').setInputFiles({
    name: 'room-with-her.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    ),
  });
  await expect(field.getByTestId('day-slot-setting-photo-note')).toContainText(
    'The people in the photo were taken out',
    { timeout: 60_000 }
  );
  await expect(field.getByTestId('day-slot-setting-photo-thumb')).toBeVisible();
  const body = JSON.parse(queued[0]!) as { comfy?: { workflowFinal?: boolean; workflowJson?: string } };
  expect(body.comfy?.workflowFinal).toBe(true);
  expect(body.comfy?.workflowJson).toContain('Remove every person from <image1> completely');
});

// "Continue scene": a new scene from where the kept take's clip ends — its last frame (read on the
// server) as the new scene's kept take, the place kept, the beat left to write.
test('Continue scene starts a new scene from the kept clip\'s last frame', async ({ page }) => {
  await stubComfyQueue(page);
  const clip = '/e2e-scene-clip.mp4';
  await page.route(`**${clip}`, route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
  );
  const frames: string[] = [];
  await page.route('**/api/clip/frame', async route => {
    frames.push(route.request().postData() ?? '');
    // The sharpest of the clip's last frames, with its index and the clip's rate (join-frame.ts).
    await route.fulfill({
      json: { url: '/api/comfyui/view?filename=e2e-last.png&type=input', frame: 118, fps: 24 },
    });
  });
  const seeded = sceneWithTakes();
  const scene = seeded.scenes[0]!;
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          ...seeded,
          scenes: [
            {
              ...scene,
              keptTakeId: 'take-2',
              takes: [scene.takes[0], { ...scene.takes[1], clipUrl: clip, clipPromptId: 'clip-2' }],
            },
          ],
          stills: [
            {
              slotId: 'evening',
              promptId: 'take-2',
              imageUrl: '/icon.svg?take=2',
              status: 'completed',
              clipUrl: clip,
              clipPromptId: 'clip-2',
              clipStatus: 'completed',
            },
          ],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const go = page.getByTestId('scene-continue');
  await expect(go).toBeEnabled({ timeout: 60_000 });
  await go.click();

  await expect(page.getByTestId('scene-name')).toHaveValue('Kitchen, continued', {
    timeout: 30_000,
  });
  expect(JSON.parse(frames[0]!)).toEqual({ clipUrl: clip, sharpest: true });
  await expect(page.getByTestId('scene-kept').getByRole('img', { name: 'Kept take' })).toHaveAttribute(
    'src',
    /filename=e2e-last\.png/
  );
  await expect(page.getByTestId('day-slot-location')).toHaveValue('small kitchen');
  await expect(page.getByTestId('day-slot-beat')).toHaveValue('');
  // No clip on the new scene yet: Animate it first to continue again.
  await expect(go).toBeDisabled();
});

// M8 T5: a shot's story state — what she carries, what changed, the story day — is kept with the
// Scene and shown on its shot in Cut.
test('a shot\'s story state is kept after a reload and shown on its Cut card', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: cast, tools: { scene: sceneWithTakes() } },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
  await page.getByTestId('scene-take-keep-0').click();

  const fields = page.getByTestId('shot-story-state');
  // Folded while empty (2026-11-12); open once it holds something.
  await page.getByTestId('shot-story-state-toggle').click();
  await fields.getByTestId('shot-state-carries').fill('the red umbrella, a paper bag');
  await fields.getByTestId('shot-state-changes').fill('left hand bandaged');
  await fields.getByTestId('shot-state-changes').blur();
  await fields.getByTestId('shot-state-day').fill('2');
  // Stored before the reload: the browser's stores write a moment later, and a reload straight
  // after the last keystroke lost the day 1 run in 3 on CI.
  await expect
    .poll(async () => (await storedSceneTool(page)).includes('"storyDay":2'), { timeout: 15_000 })
    .toBe(true);

  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(fields.getByTestId('shot-state-carries')).toHaveValue(
    'the red umbrella, a paper bag',
    { timeout: 60_000 }
  );
  await expect(fields.getByTestId('shot-state-changes')).toHaveValue('left hand bandaged');
  await expect(fields.getByTestId('shot-state-day')).toHaveValue('2');
  // M8 T6: marked to carry over to the shots after it.
  const carry = fields.getByTestId('shot-state-carry-the red umbrella');
  await carry.click();
  await expect(carry).toHaveAttribute('aria-pressed', 'true');
  await expect(carry).toContainText('carries over');

  await page.getByTestId('scene-open-cut').click();
  await expect(page).toHaveURL(/\/cut\?from=scenes/, { timeout: 60_000 });
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-shot-state-scenes:scene-e2e')).toContainText(
    'Day 2 · Evening · carries the red umbrella, a paper bag · left hand bandaged',
    { timeout: 60_000 }
  );
});

// M8 T6: the audit's example — 6A carries the red umbrella; 7A, at the same story time, doesn't.
test('Cut flags a shot that drops what the shot before it carries over', async ({ page }) => {
  const base = sceneWithTakes();
  const shot = (state: Record<string, unknown>) => ({ ...base.slots[0]!, state });
  const keptScene = (id: string, name: string, state: Record<string, unknown>, at: number) => ({
    ...base.scenes[0]!,
    id,
    name,
    slot: shot(state),
    takes: base.scenes[0]!.takes.map(take => ({ ...take, id: `${id}-${take.id}` })),
    keptTakeId: `${id}-take-1`,
    createdAt: at,
    updatedAt: at,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...base,
        scenes: [
          keptScene('scene-6a', '6A BUS STOP', {
            carries: [{ text: 'the red umbrella', carriesOver: true }],
            storyDay: 2,
          }),
          keptScene('scene-7a', '7A BUS STOP', { storyDay: 2 }, 3),
        ].map((entry, index) => ({ ...entry, createdAt: index + 1, updatedAt: index + 1 })),
        activeSceneId: 'scene-6a',
      },
    },
  });
  await gotoStable(page, `/cut?from=scenes&character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-continuity').click();
  await expect(page.getByTestId('cut-finding-scenes:scene-7a:state-dropped')).toContainText(
    'the red umbrella',
    { timeout: 60_000 }
  );
  await expect(page.locator('[data-testid="cut-finding-scenes:scene-6a:state-dropped"]')).toHaveCount(0);
});

// M8 T3: "Make its picture" — the empty place rendered from its words (a finished graph), kept as
// the location's photo.
test('a location\'s picture is made from its words and kept', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  await page.route('**/api/comfyui/jobs**', route =>
    route.fulfill({
      json: {
        status: {
          status: 'completed',
          images: [{ filename: 'e2e-location.png', subfolder: '', type: 'output' }],
        },
      },
    })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const section = page.getByTestId('locations-section');
  await expect(section).toBeVisible({ timeout: 60_000 });
  await section.getByTestId('location-new-name').fill('Harbour café');
  await section.getByTestId('location-add').click();
  const cafe = section.locator('[data-testid^="location-loc-"]').first();
  // Made from its words: none yet, nothing to make.
  await expect(cafe.getByTestId('location-picture-make')).toBeDisabled();
  await cafe.getByTestId('location-look').fill('pale blue wooden counter, a copper espresso machine');
  await cafe.getByTestId('location-look').blur();
  await cafe.getByTestId('location-picture-make').click();

  await expect(cafe.getByRole('img', { name: 'Harbour café, as it looks' })).toHaveAttribute(
    'src',
    /filename=e2e-upload-[a-z0-9-]+-\d+\.png&type=input/,
    { timeout: 60_000 }
  );
  const body = JSON.parse(queued[0]!) as { comfy?: { workflowFinal?: boolean; workflowJson?: string } };
  expect(body.comfy?.workflowFinal).toBe(true);
  expect(body.comfy?.workflowJson).toContain(
    'A wide photograph of Harbour café, indoors: pale blue wooden counter, a copper espresso machine. Empty'
  );
  await expect(cafe.getByTestId('location-picture-again')).toBeEnabled();
});

// M9 T1: global search finds a Scene by name and opens it.
test('a Scene is found by name in the command palette and opens', async ({ page }) => {
  const scene = sceneWithTakes();
  scene.scenes[0] = { ...scene.scenes[0]!, name: 'Rooftop proposal' };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { ...scene, activeSceneId: undefined } },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.waitForTimeout(1500);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible({ timeout: 30_000 });
  await palette.locator('input').fill('Rooftop proposal');
  const result = palette.getByRole('button', { name: /Rooftop proposal/ }).first();
  await expect(result).toBeVisible({ timeout: 30_000 });
  await result.click();
  await expect(page).toHaveURL(/\/scene\?character=e2e-scene&scene=scene-e2e/, { timeout: 60_000 });
  await expect(page.getByTestId('scene-name')).toHaveValue('Rooftop proposal', { timeout: 60_000 });
});

// M9 T2: a nearly-right shot list is fixed in place — split, moved, merged — its ids kept.
test('a shot list is split, reordered and merged in place', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-scripts')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('script-import').click();
  await page
    .getByTestId('script-import-text')
    .fill('INT. CAFE - DAY\n\nNora opens the door. She looks around. She sits by the window.\n');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toBeVisible();
  const scene = page.getByTestId('script-scene-int-cafe-day');
  if ((await scene.getAttribute('open')) === null) await scene.locator('summary').click();
  await page.getByTestId('script-shots-draft-int-cafe-day').click();
  const rows = page.locator('[data-testid^="script-shot-int-cafe-day~"]');
  await expect(rows).toHaveCount(1);
  const first = rows.first();
  const id = (await first.getAttribute('data-testid'))!.slice('script-shot-'.length);
  await expect(first.getByRole('textbox')).toHaveValue(
    'Nora opens the door. She looks around. She sits by the window.'
  );

  // Split: the first keeps its id and the first half; a new shot takes the rest.
  await page.getByTestId(`script-shot-split-${id}`).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute('data-testid', `script-shot-${id}`);
  await expect(rows.nth(0).getByRole('textbox')).toHaveValue('Nora opens the door. She looks around.');
  await expect(rows.nth(1).getByRole('textbox')).toHaveValue('She sits by the window.');

  // Move it down, then merge the other back into it.
  await page.getByTestId(`script-shot-down-${id}`).click();
  await expect(rows.nth(1)).toHaveAttribute('data-testid', `script-shot-${id}`);
  await page.getByTestId(`script-shot-merge-${id}`).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByRole('textbox')).toHaveValue(
    'She sits by the window. Nora opens the door. She looks around.'
  );
  await page.getByTestId(`script-shot-priority-${(await rows.first().getAttribute('data-testid'))!.slice('script-shot-'.length)}`).selectOption('must');
});

// M9 T3: a script's planned shots as a storyboard — the kept take where there is one, a card where
// there isn't, and a card that makes its Scene.
test('a script is seen as a storyboard: kept takes and cards, a card makes its Scene', async ({ page }) => {
  const scene = sceneWithTakes();
  scene.scenes[0] = { ...scene.scenes[0]!, keptTakeId: 'take-1' };
  const planShot = (n: number, extra: Record<string, unknown>) => ({
    id: `int-kitchen-morning~${n}`,
    sceneId: 'int-kitchen-morning',
    purpose: 'action',
    framing: 'waist',
    who: [],
    seconds: 3,
    ...extra,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...scene,
        scripts: [
          {
            id: 'script-board',
            castId: CAST,
            name: 'Board test',
            source: 'INT. KITCHEN - MORNING\n\nShe pours coffee. She sits down.\n',
            shots: [
              planShot(1, { action: 'She pours coffee.', madeSceneId: 'scene-e2e' }),
              planShot(2, { action: 'She sits down.' }),
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}&script=script-board`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('script-reading')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('script-board-toggle').click();
  const board = page.getByTestId('storyboard');
  await expect(board).toBeVisible();
  const kept = board.getByTestId('storyboard-card-int-kitchen-morning~1');
  await expect(kept).toHaveAttribute('data-picture', 'kept');
  await expect(kept.getByRole('img', { name: 'Shot 1A' })).toHaveAttribute('src', '/icon.svg?take=1');
  const planned = board.getByTestId('storyboard-card-int-kitchen-morning~2');
  await expect(planned).toHaveAttribute('data-picture', 'none');
  await expect(planned).toContainText('She sits down.');
  await expect(planned).toContainText('Planned');
  await planned.click();
  await expect(planned).toContainText('Shot made', { timeout: 30_000 });
  await shot(page, 'scene-storyboard');

  // M9 T4: the board as an animatic in Cut — the kept take, then a timed card.
  await page.getByTestId('script-animatic').click();
  await expect(page).toHaveURL(/\/cut\?from=script&script=script-board/, { timeout: 60_000 });
  await dismissBlockingOverlays(page);
  // The script alone (Scene brief item 4): its made shots and, for the rest, the animatic's cards.
  await expect(page.getByTestId('cut-source-scenes')).toHaveAttribute('aria-checked', 'true', {
    timeout: 60_000,
  });
  await expect(page.getByTestId('cut-script-script-board')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('cut-source-script')).toHaveCount(0);
  await expect(page.getByTestId('cut-animatic')).toBeVisible();
  const list = page.getByTestId('cut-shot-list');
  await expect(list.locator('[data-testid^="cut-shot-script:"]')).toHaveCount(2);
  await expect(page.getByTestId('cut-shot-script:int-kitchen-morning.1')).toBeVisible();
  await expect(page.getByTestId('cut-shot-script:int-kitchen-morning.2')).toBeVisible();
  // The script's coverage, said in Cut too, linking back to the script.
  const coverage = page.getByTestId('cut-script-coverage');
  // Its kept shot is in the cut now (the script plays its made shots): one in the Cut.
  await expect(coverage).toContainText('Script “Board test”: 2 planned · 2 made · 1 kept · 1 in the Cut');
  await expect(coverage.getByRole('link')).toHaveAttribute('href', '/script?script=script-board');
  await shot(page, 'cut-animatic');
});

/** Serious or critical WCAG 2.1 A/AA violations on the page as it is now (M10 T1). */
async function axeBlocking(page: Page): Promise<string[]> {
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            animation =>
              animation.playState !== 'running' ||
              animation.effect?.getTiming().iterations === Infinity
          ),
      undefined,
      { timeout: 10_000 }
    )
    .catch(() => undefined);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  return results.violations
    .filter(violation => violation.impact === 'critical' || violation.impact === 'serious')
    .map(violation => `${violation.id} (${violation.impact}): ${violation.help} — ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`);
}

// M10 T1: the production pages with what M7–M9 put on them pass the axe check — a Scene with takes,
// a location and the storyboard; Cut playing the animatic.
test('Scene with takes, a location and the storyboard, and Cut\'s animatic, pass the axe check', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const scene = sceneWithTakes();
  scene.scenes[0] = { ...scene.scenes[0]!, keptTakeId: 'take-1' };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...scene,
        scripts: [
          {
            id: 'script-axe',
            castId: CAST,
            name: 'Axe test',
            source: 'INT. KITCHEN - MORNING\n\nShe pours coffee. She sits down.\n',
            shots: [
              {
                id: 'int-kitchen-morning~1',
                sceneId: 'int-kitchen-morning',
                purpose: 'action',
                framing: 'waist',
                who: [],
                seconds: 3,
                action: 'She pours coffee.',
                madeSceneId: 'scene-e2e',
              },
              {
                id: 'int-kitchen-morning~2',
                sceneId: 'int-kitchen-morning',
                purpose: 'action',
                framing: 'waist',
                who: [],
                seconds: 3,
                action: 'She sits down.',
              },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
  expect(await axeBlocking(page)).toEqual([]);
  await openScriptPage(page, `character=${CAST}&script=script-axe`);
  const section = page.getByTestId('locations-section');
  await expect(section).toBeVisible({ timeout: 60_000 });
  await section.getByTestId('location-new-name').fill('Corner café');
  await section.getByTestId('location-add').click();
  await page.getByTestId('script-board-toggle').click();
  await expect(page.getByTestId('storyboard')).toBeVisible();
  expect(await axeBlocking(page)).toEqual([]);

  await page.getByTestId('script-animatic').click();
  await expect(page.getByTestId('cut-animatic')).toBeVisible({ timeout: 60_000 });
  await dismissBlockingOverlays(page);
  expect(await axeBlocking(page)).toEqual([]);
});

// M3 S2: a screenplay is imported, read scene by scene, kept with the Cast, and deleted.
test('a script is imported, read scene by scene, kept after a reload, and deleted', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: sceneWithTakes() },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-scripts')).toBeVisible({ timeout: 60_000 });

  await page.getByTestId('script-import').click();
  await page
    .getByTestId('script-import-text')
    .fill(
      'Title: The Rooftop\n\nINT. KITCHEN - MORNING\n\nShe pours coffee. [[check the cup\n\nNORA\nCoffee first.\n\nEXT. ROOFTOP - NIGHT\n\nThe city.\n'
    );
  // Read before it is kept: two scenes, one speaking part, and the unclosed note said.
  await expect(page.getByTestId('script-summary')).toContainText('2 scenes · 1 speaking part');
  await expect(page.getByTestId('script-issues')).toContainText('never closed');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toBeVisible();
  await expect(page.getByTestId('script-name')).toHaveValue('The Rooftop');
  await expect(page.getByTestId('script-scene-int-kitchen-morning')).toBeVisible();

  // Who's who (S3): NORA isn't in this Cast — unknown until you say; the kitchen reads as home.
  const nora = page.getByTestId('script-speaker-NORA');
  await expect(nora).toHaveAttribute('data-status', 'unknown');
  await nora.getByRole('combobox').selectOption('none');
  await expect(nora).toHaveAttribute('data-status', 'confirmed');
  await expect(nora).toContainText('Not in the Cast');
  await expect(page.getByTestId('script-place-KITCHEN')).toHaveAttribute('data-choice', 'home');
  await expect(page.getByTestId('script-place-ROOFTOP')).toHaveAttribute('data-choice', 'elsewhere');

  // Kept with the Cast in the app's settings (IndexedDB — what syncs and what a reload reads;
  // a reload here would run the seed again, which replaces the Scene settings).
  await expect
    .poll(() => storedScripts(page), { timeout: 30_000 })
    .toBe(`1|${CAST}|The Rooftop`);

  await page.getByTestId('script-delete').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(page.getByRole('button', { name: 'The Rooftop' })).toHaveCount(0);
  await expect.poll(() => storedScripts(page), { timeout: 30_000 }).toBe('0');
});

// M3 S4: a script scene's shots are drafted, one is made a Scene — filled in and linked both ways.
// M6 V6: scripts saved in the Scene settings (before they had their own store) move there, leave
// the settings, and go to the server one script at a time.
test('a script kept in the settings moves to its own store and is sent on its own', async ({
  page,
}) => {
  const sent: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/scene-scripts$/.test(request.url())) {
      sent.push((request.postDataJSON() as { script?: { id?: string } }).script?.id ?? '');
    }
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [
          {
            id: 'script-old',
            castId: CAST,
            name: 'Kept before',
            source: 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('script-open-script-old')).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => storedScripts(page), { timeout: 30_000 }).toBe(`1|${CAST}|Kept before`);
  // Out of the settings: their record no longer carries it.
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>(resolve => {
              const request = indexedDB.open('comfy-prompt-studio-v1');
              request.onsuccess = () => {
                const get = request.result
                  .transaction('kv', 'readonly')
                  .objectStore('kv')
                  .get('comfy-prompt-tool-settings-tools-v1');
                get.onsuccess = () => {
                  request.result.close();
                  resolve(Array.isArray(get.result?.value?.tools?.scene?.scripts));
                };
              };
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(false);
  await expect.poll(() => sent, { timeout: 30_000 }).toContain('script-old');
});

// Edit in place (Script brief item 3): a scene's text changed on the page goes in as a new version
// does — its shots stay with it — a changed line flags its shot, and Undo puts it back; Rewrite
// this scene shows the old and the new, told the scenes either side.
test('Edit a scene in place: its shots stay, a changed line is flagged, Rewrite shows old and new', async ({ page }) => {
  const source = 'INT. CAFE - DAY\n\nNora opens the door.\n\nNORA\nAnyone here?\n\nEXT. BEACH - EVENING\n\nShe walks by the sea.\n';
  const lineShot = { id: 'int-cafe-day~1', sceneId: 'int-cafe-day', purpose: 'dialogue', framing: 'waist', who: ['NORA'], line: 'Anyone here?', speaker: 'NORA', seconds: 2 };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [{ id: 'script-edit', castId: CAST, name: 'The Cafe', source, shots: [lineShot], createdAt: 1, updatedAt: 1 }],
      },
    },
  });
  const rewrites: Array<Record<string, unknown>> = [];
  await routeScriptEpisode(page, async route => {
    const sent = route.request().postDataJSON() as Record<string, unknown>;
    if (sent.step !== 'rewrite') return route.fulfill({ status: 400, json: { error: 'e2e' } });
    rewrites.push(sent);
    await route.fulfill({ json: { text: 'INT. CAFE - DAY\n\nNora slams the door behind her.\n\nNORA\nAnyone here?\n' } });
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-open-script-edit').click({ timeout: 60_000 });
  const cafe = page.getByTestId('script-scene-int-cafe-day');
  await cafe.locator('summary').click();
  await expect(page.locator('[data-testid^="script-shot-int-cafe-day~"]')).toHaveCount(1);
  await expect(page.getByTestId('script-shot-line-changed')).toHaveCount(0);

  // A line changed by hand: saved, its shot stays and is flagged; Undo puts the line back.
  await page.getByTestId('script-scene-edit-int-cafe-day').click();
  const text = page.getByTestId('script-scene-text');
  await expect(text).toHaveValue(/^INT\. CAFE - DAY\n\nNora opens the door\./);
  await text.fill((await text.inputValue()).replace('Anyone here?', 'Hello? Anyone home?'));
  await page.getByTestId('script-scene-save').click();
  await expect(cafe).toContainText('Hello? Anyone home?');
  await expect(page.locator('[data-testid^="script-shot-int-cafe-day~"]')).toHaveCount(1);
  await expect(page.getByTestId('script-shot-line-changed')).toBeVisible();
  await expect(page.getByTestId('script-reimport-done')).toContainText('Scene 1 is changed.');
  await page.getByTestId('script-reimport-undo').click();
  await expect(cafe).toContainText('Anyone here?');
  await expect(page.getByTestId('script-shot-line-changed')).toHaveCount(0);

  // Rewrite this scene: told the instruction and the scene after; the old and the new side by side.
  await page.getByTestId('script-scene-edit-int-cafe-day').click();
  await page.getByTestId('script-scene-instruction').fill('Nora is angry when she comes in.');
  await page.getByTestId('script-scene-rewrite').click();
  await expect(page.getByTestId('script-scene-old')).toContainText('Nora opens the door.');
  await expect(page.getByTestId('script-scene-text')).toHaveValue(/Nora slams the door behind her\./);
  expect(rewrites).toHaveLength(1);
  expect(rewrites[0]!.instruction).toBe('Nora is angry when she comes in.');
  expect(rewrites[0]!.before).toBeUndefined();
  expect(String(rewrites[0]!.after)).toMatch(/^EXT\. BEACH - EVENING/);
  await page.getByTestId('script-scene-save').click();
  await expect(cafe).toContainText('Nora slams the door behind her.');
  await expect(page.locator('[data-testid^="script-shot-int-cafe-day~"]')).toHaveCount(1);
  await expect(page.getByTestId('script-shot-line-changed')).toHaveCount(0);
  // Kept: the script as stored has the new scene, and the beach as it was.
  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}') as { scripts?: Array<{ id: string; source: string }> };
      return tool.scripts?.find(entry => entry.id === 'script-edit')?.source ?? '';
    }, { timeout: 15_000 })
    .toMatch(/Nora slams the door behind her\.[\s\S]*EXT\. BEACH - EVENING\n\nShe walks by the sea\./);
});

// The table read (Script brief item 4): the script as sound on Script — the heading on a card, the
// lines read by the voice engine (a stand-in voice for a part with none, said so), from any scene,
// the time so far; without the engine the read goes on as text. The animatic with the lines read
// opens Cut (from=script&readLines=1) once shots are planned.
test('Table read: plays the script from any scene, stand-in voices said, text without the engine', async ({ page }) => {
  const source = 'INT. CAFE - DAY\n\nNora opens the door.\n\nNORA\nAnyone here?\n\nEXT. BEACH - EVENING\n\nShe walks by the sea.\n\nNORA\nQuiet out here.\n\nFISHERMAN\nAlways is.\n';
  const lineShot = { id: 'int-cafe-day~1', sceneId: 'int-cafe-day', purpose: 'dialogue', framing: 'waist', who: ['NORA'], line: 'Anyone here?', speaker: 'NORA', seconds: 2 };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [{ id: 'script-table', castId: CAST, name: 'The Cafe', source, shots: [lineShot], castMap: { NORA: CAST }, createdAt: 1, updatedAt: 1 }],
      },
    },
  });
  // A short silent WAV stands in for the voice engine's read line.
  const samples = 2400;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  const asked: Array<Record<string, unknown>> = [];
  let engine = true;
  await page.route('**/api/film/narration', async route => {
    asked.push(route.request().postDataJSON() as Record<string, unknown>);
    if (!engine) return route.fulfill({ status: 502, json: { error: 'The voice engine is not running.' } });
    await route.fulfill({ json: { url: '/e2e-table-read.wav', seconds: 0.3 } });
  });
  await page.route('**/e2e-table-read.wav', route => route.fulfill({ body: wav, contentType: 'audio/wav' }));
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-open-script-table').click({ timeout: 60_000 });
  await expect(page.getByTestId('script-animatic-read')).toHaveAttribute('href', '/cut?from=script&script=script-table&readLines=1');
  const read = page.getByTestId('table-read');
  await read.locator('summary').click();
  // From the beach: its heading on the card, the time so far is the cafe's.
  await page.getByTestId('table-read-from').selectOption('1');
  await expect(page.getByTestId('table-read-card')).toContainText('EXT. BEACH - EVENING');
  await expect(page.getByTestId('table-read-time')).not.toHaveText(/^0:00 \//);
  await page.getByTestId('table-read-play').click();
  // The fisherman is in no Cast: a stand-in, said so; read by the voice engine only.
  await expect(page.getByTestId('table-read-speaker')).toHaveText('Fisherman', { timeout: 20_000 });
  await expect(page.getByTestId('table-read-card')).toContainText('stand-in voice');
  await expect(read).toContainText('A stand-in voice reads');
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every(body => body.engineOnly === true && body.line)).toBe(true);
  expect(asked.some(body => body.line === 'Quiet out here.')).toBe(true);
  // At the end: Play again.
  await expect(page.getByTestId('table-read-play')).toHaveText('Play', { timeout: 20_000 });

  // Without the voice engine: the read goes on as text, and says why.
  engine = false;
  await page.getByTestId('table-read-from').selectOption('0');
  await page.getByTestId('table-read-play').click();
  await expect(page.getByTestId('table-read-silent')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('table-read-speaker')).toHaveText('Scene Cast', { timeout: 20_000 });
  await page.getByTestId('table-read-stop').click();
  await expect(page.getByTestId('table-read-card')).toContainText('INT. CAFE - DAY');
});

// What a script will cost (Script brief item 5): a covered scene's master and its cuts marked in
// the shot list, a time per scene, and Fit to a time budget — nice-to-have shots proposed and left
// out on accept (never a must-have or the master); Undo puts them back.
test('Script cost: masters marked, a time per scene, Fit to a time budget leaves out nice-to-haves', async ({ page }) => {
  const source = 'INT. CAFE - DAY\n\nNora opens the door.\n\nNORA\nAnyone here?\n\nEXT. BEACH - EVENING\n\nShe walks by the sea.\n';
  const s = (id: string, sceneId: string, extra: Record<string, unknown> = {}) => ({ id, sceneId, purpose: 'action', framing: 'waist', who: [], seconds: 3, ...extra });
  const shots = [
    s('int-cafe-day~1', 'int-cafe-day', { framing: 'full' }),
    s('int-cafe-day~2', 'int-cafe-day', { cover: true, framing: 'head', priority: 'nice', action: 'Her hand on the door.' }),
    s('int-cafe-day~3', 'int-cafe-day', { cover: true, purpose: 'reaction', priority: 'must' }),
    s('ext-beach-evening~1', 'ext-beach-evening', { framing: 'full' }),
    s('ext-beach-evening~2', 'ext-beach-evening', { priority: 'nice', action: 'Gulls overhead.' }),
  ];
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [{ id: 'script-cost', castId: CAST, name: 'The Cafe', source, shots, createdAt: 1, updatedAt: 1 }],
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-open-script-cost').click({ timeout: 60_000 });
  // The covered scene's master and the shots cut from it, in its shot list.
  await page.getByTestId('script-scene-int-cafe-day').locator('summary').click();
  await expect(page.getByTestId('script-shot-master-int-cafe-day~1')).toHaveText('Master');
  await expect(page.getByTestId('script-shot-master-int-cafe-day~2')).toHaveText('Cut from the master');
  await expect(page.getByTestId('script-shot-master-int-cafe-day~3')).toHaveAttribute('data-mark', 'cut');
  const cost = page.getByTestId('script-cost');
  await cost.locator('summary').click();
  await expect(page.getByTestId('script-cost-scene-0')).toContainText('1 still · 2 cut from its master');
  await expect(page.getByTestId('script-cost-scene-1')).toContainText('2 stills');
  await page.getByTestId('script-cost-animate').selectOption('all');
  await expect(page.getByTestId('script-cost-scene-1')).toContainText('2 clips');
  // A budget it can only meet by leaving out both nice-to-haves.
  await page.getByTestId('script-cost-budget').fill('1');
  await page.getByTestId('script-cost-fit').click();
  await expect(page.getByTestId('script-cost-drop')).toHaveCount(2);
  await expect(page.getByTestId('script-cost-proposal')).toContainText('Gulls overhead.');
  await expect(page.getByTestId('script-cost-proposal')).toContainText('over the budget even so');
  await page.getByTestId('script-cost-accept').click();
  await expect(page.getByTestId('script-reimport-done')).toContainText('2 nice-to-have shots left out.');
  await expect(page.locator('[data-testid^="script-shot-int-cafe-day~"]')).toHaveCount(2);
  await expect(page.getByTestId('script-shot-int-cafe-day~3')).toBeVisible();
  await page.getByTestId('script-reimport-undo').click();
  await expect(page.locator('[data-testid^="script-shot-int-cafe-day~"]')).toHaveCount(3);
});

test('Draft with the LLM: its shots are planned, and a failure says why', async ({ page }) => {
  const source = 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nNORA\nCoffee first.\n';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [{ id: 'script-llm', castId: CAST, name: 'Morning', source, createdAt: 1, updatedAt: 1 }],
      },
    },
  });
  let calls = 0;
  await page.route('**/api/script-shots', async route => {
    calls += 1;
    const sent = route.request().postDataJSON() as { scene?: { id?: string } };
    if (calls === 1) {
      await route.fulfill({ status: 500, json: { error: 'The LLM did not write a usable shot list. Try again.' } });
      return;
    }
    const id = sent.scene?.id ?? '';
    await route.fulfill({
      json: {
        shots: [
          { id: `${id}~1`, sceneId: id, purpose: 'insert', framing: 'head', who: [], action: 'The coffee pot.', seconds: 2 },
          { id: `${id}~2`, sceneId: id, purpose: 'dialogue', framing: 'waist', who: ['NORA'], line: 'Coffee first.', speaker: 'NORA', seconds: 2 },
        ],
      },
    });
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-open-script-llm').click({ timeout: 60_000 });
  await page.getByTestId('script-scene-int-kitchen-morning').locator('summary').click();
  const llm = page.getByTestId('script-shots-draft-llm-int-kitchen-morning');
  await llm.click();
  await expect(page.getByTestId('script-shots-draft-error-int-kitchen-morning')).toContainText('Try again');
  await llm.click();
  await expect(
    page.getByTestId('script-shot-int-kitchen-morning~1').getByRole('combobox').first()
  ).toHaveValue('insert');
  await expect(page.getByTestId('script-shot-int-kitchen-morning~2')).toContainText('Coffee first.');
  await expect(page.getByTestId('script-shot-int-kitchen-morning~2')).toHaveAttribute('data-status', 'planned');
});

// Part 19 G3: a premise becomes an outline, the outline a screenplay scene by scene, and the
// screenplay goes into the Script box to be read and kept like any script.
test('Write an episode: an outline, scenes written one by one, kept as a script', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: sceneWithTakes() },
  });
  const steps: string[] = [];
  const notes: string[] = [];
  const bibles: string[] = [];
  const reads: string[] = [];
  let sceneCalls = 0;
  let outlineCalls = 0;
  await routeScriptEpisode(page, async route => {
    const sent = route.request().postDataJSON() as { step: string; index?: number; before?: string; outline?: { scenes: { heading: string }[] } };
    // The story bible (Script brief item 1): drafted after the outline.
    if ((sent as { step: string }).step === 'bible') return route.fulfill({ json: { people: 'NORA — dry, few words.', open: 'Who sent the letter?' } });
    // The read of the whole script once it is kept (Script brief item 2).
    if (sent.step === 'read') {
      reads.push((sent as { digest?: string }).digest ?? '');
      return route.fulfill({
        json: { text: 'SCENE 2 | REPEAT | The beach plays the kitchen’s beat again.\nSCENE 0 | TURN | Nothing turns by the end.' },
      });
    }
    // The bible's note after each scene: what it made true, what is unresolved now.
    if (sent.step === 'note') {
      notes.push(JSON.stringify(sent));
      return route.fulfill({ json: { text: `She read the letter (${notes.length}).`, open: 'Who sent the letter?' } });
    }
    // Check each scene's rewrite (a scene with script notes): the scene back as it was.
    if (sent.step === 'revise') return route.fulfill({ json: { text: (sent as { scene?: string }).scene ?? '' } });
    // The editor's read (2026-11-10): no notes.
    if (sent.step === 'critique') return route.fulfill({ json: { notes: [] } });
    if (sent.step === 'scene') bibles.push((sent as { bible?: string }).bible ?? '');
    steps.push(sent.index === undefined ? sent.step : `${sent.step}:${sent.index}`);
    if (sent.step === 'outline') {
      outlineCalls += 1;
      await route.fulfill({
        json: {
          outline: {
            title: 'The Letter',
            logline: 'A letter brings her home.',
            scenes: [
              { heading: 'INT. KITCHEN - MORNING', summary: 'She finds the letter.', who: [] },
              { heading: 'EXT. BEACH - EVENING', summary: 'She walks by the sea.', who: [] },
              { heading: 'INT. CAFE - NIGHT', summary: 'She opens the café again.', who: [] },
            ],
          },
          // The first came back longer than asked: said, with Write it again.
          ...(outlineCalls === 1 ? { overrun: { asked: 2, wrote: 3, kept: 3 } } : {}),
        },
      });
      return;
    }
    sceneCalls += 1;
    // The second scene fails twice (its retry too): the writer stops there, keeping the first.
    if (sceneCalls === 2 || sceneCalls === 3) {
      await route.fulfill({ status: 502, json: { error: 'The model did not write that scene — try again.' } });
      return;
    }
    const heading = sent.outline!.scenes[sent.index!]!.heading;
    await route.fulfill({ json: { text: `${heading}\n\nShe looks around.\n\nNORA\nScene ${sent.index! + 1}.\n` } });
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-scripts')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('script-write-episode').click();
  const sheet = page.getByTestId('episode-writer');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('episode-write-outline')).toBeDisabled();
  await sheet.getByTestId('episode-premise').fill('A letter brings her back to the seaside café.');
  await sheet.getByTestId('episode-minutes').fill('5');
  await sheet.getByTestId('episode-write-outline').click();
  await expect(sheet.getByTestId('episode-outline')).toContainText('The Letter');
  await expect(sheet.getByTestId('episode-outline-overrun')).toContainText('wrote 3 scenes, not the 2 asked');
  await sheet.getByTestId('episode-outline-again').click();
  await expect(sheet.getByTestId('episode-outline-overrun')).toHaveCount(0);
  await expect(sheet.locator('[data-testid^="episode-scene-"]')).toHaveCount(3);
  // Its story bible, drafted from the outline, to read and edit before the scenes are written.
  const bibleBox = sheet.getByTestId('episode-bible');
  await bibleBox.locator('summary').click();
  await expect(sheet.getByTestId('episode-bible-people')).toHaveValue('NORA — dry, few words.');
  await expect(sheet.getByTestId('episode-bible-open')).toHaveValue('Who sent the letter?');
  await sheet.getByTestId('episode-bible-people').fill('NORA — dry, few words. Never says sorry.');
  // A scene changed in the outline is the one written.
  await sheet.getByLabel('Scene 3 heading').fill('INT. CAFE - DAY');

  await sheet.getByTestId('episode-write-scenes').click();
  await expect(sheet.getByText('Scene 2: The model did not write that scene')).toBeVisible();
  await expect(sheet.getByTestId('episode-scene-0')).toHaveAttribute('data-written', 'true');
  await expect(sheet.getByTestId('episode-scene-1')).toHaveAttribute('data-written', 'false');
  await expect(sheet.getByTestId('episode-use')).toContainText('Use the 1 written so far');
  await sheet.getByTestId('episode-write-scenes').click();
  await expect(sheet.getByTestId('episode-use')).toContainText('Put it in the script box');
  // Each scene after the first is told how the one before ended.
  expect(steps).toEqual(['outline', 'outline', 'scene:0', 'scene:1', 'scene:1', 'scene:1', 'scene:2']);
  // Every scene reads the bible (as edited), and what the scenes before made true is in it.
  expect(bibles.every(text => text.includes('Never says sorry.'))).toBe(true);
  expect(bibles.at(-1)).toContain('She read the letter');
  expect(bibles.at(-1)).toContain('Unresolved:\nWho sent the letter?');
  await expect(sheet.getByTestId('episode-bible-happened')).toHaveValue(/She read the letter/);

  await sheet.getByTestId('episode-use').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('script-import-text')).toHaveValue(/^Title: The Letter\n\nINT\. KITCHEN - MORNING/);
  await expect(page.getByTestId('script-import-text')).toHaveValue(/INT\. CAFE - DAY/);
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toBeVisible();
  await expect(page.getByTestId('script-reading')).toContainText('BEACH');
  // Kept, it is read through: its running time, and the editor's notes — each opens its scene.
  const read = page.getByTestId('script-read');
  await expect(read.getByTestId('script-read-note')).toHaveCount(2);
  expect(reads).toHaveLength(1);
  expect(reads[0]).toMatch(/^1\. INT\. KITCHEN - MORNING/);
  await expect(read.getByTestId('script-read-total')).toContainText('3 scenes');
  await expect(read.locator('[data-testid^="script-read-time-"]')).toHaveCount(3);
  await expect(read.getByTestId('script-read-note').first()).toContainText('A beat again · scene 2');
  await read.getByTestId('script-read-open').click();
  await expect(page.locator('[data-testid^="script-scene-"]').nth(1)).toHaveAttribute('open', '');
  await read.getByTestId('script-read-dismiss').first().click();
  await expect(read.getByTestId('script-read-note')).toHaveCount(1);
  await expect(read).toContainText('1 dismissed');
  // Kept with the script, readable and editable on Script.
  await page.getByTestId('script-bible-panel').locator('summary').click();
  await expect(page.getByTestId('script-bible-people')).toHaveValue('NORA — dry, few words. Never says sorry.');
  await page.getByTestId('script-bible-open').fill('Who sent the letter? Will she stay?');
  await page.getByTestId('script-bible-save').click();
  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}') as { scripts?: Array<{ name: string; bible?: { open?: string } }> };
      return tool.scripts?.find(entry => entry.name === 'The Letter')?.bible?.open ?? '';
    }, { timeout: 15_000 })
    .toBe('Who sent the letter? Will she stay?');
});

// Day's idea as a short (2026-11-06): Make it a short opens Scene's writer on it — a scene per
// moment, as many as you like there — and the outline asks for that many.
test('Make it a short: Day’s idea opens the writer, counted in scenes', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: { stillsCharacterId: CAST, dayMood: 'everyday' }, scene: sceneWithTakes() },
  });
  const outlines: Array<{ scenes?: number; minutes?: number; premise?: string; tone?: string }> = [];
  await routeScriptEpisode(page, async route => {
    outlines.push(route.request().postDataJSON());
    await route.fulfill({ status: 502, json: { error: 'e2e: no outline' } });
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  // Nothing typed yet: Write it as a script is greyed, its reason beside it (the clickable rule).
  await expect(page.getByTestId('day-idea-short')).toHaveAttribute('aria-disabled', 'true');
  // Typed before the page settles, the text is wiped: type, open, until Script opens.
  await expect(async () => {
    if (!/\/script\?/.test(page.url())) {
      await input.fill('a slow Sunday in Lisbon');
      await page.getByTestId('day-idea-short').first().click({ timeout: 2000 });
    }
    await expect(page).toHaveURL(/\/script\?/, { timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  const sheet = page.getByTestId('episode-writer');
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  await expect(sheet).toContainText('Write a short');
  await expect(sheet.getByTestId('episode-premise')).toHaveValue('a slow Sunday in Lisbon');
  await expect(sheet.getByTestId('episode-tone')).toHaveValue(/everyday/);
  // The Day's four moments to start; any number from here.
  await expect(sheet.getByTestId('episode-scenes')).toHaveValue('4');
  await expect(page).not.toHaveURL(/write=short/);
  await sheet.getByTestId('episode-scenes').fill('11');
  await sheet.getByTestId('episode-write-outline').click();
  await expect.poll(() => outlines.length).toBe(1);
  expect(outlines[0]).toMatchObject({ step: 'outline', scenes: 11, premise: 'a slow Sunday in Lisbon' });
  // In minutes again: an episode's length.
  await sheet.getByTestId('episode-length-unit').click();
  await expect(sheet.getByTestId('episode-minutes')).toBeVisible();
  // Reloaded, the writer doesn't open by itself.
  await page.reload();
  await expect(page.getByTestId('scene-scripts')).toBeAttached({ timeout: 60_000 });
  await expect(page.getByTestId('episode-writer')).toHaveCount(0);
});

// One script path: Short's Import a script… opens Scene's import box (More unfolded), once.
test('Import a script from Short opens Scene’s import box', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: { stillsCharacterId: CAST, dayMood: 'everyday' }, scene: sceneWithTakes() },
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await clickUntilAt(page, page.getByTestId('day-script-open').first(), /\/script\?/);
  await expect(page.getByTestId('script-import-text')).toBeVisible({ timeout: 60_000 });
  await expect(page).not.toHaveURL(/script=import/);
  await page.getByTestId('script-import-text').fill('INT. CAFE - DAY\n\nShe sits by the window.\n');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toContainText('CAFE');
});

// The episode autopilot: from the written episode to a running episode run with no more clicks —
// kept, Who's who confirmed, every scene's shots (the rules when the LLM can't), Scenes made, the
// run started as an episode that cuts itself when done.
test('Make the episode: the autopilot keeps, plans, prepares and starts the run', async ({ page }) => {
  // The run renders on the server (Scene brief item 5): a ComfyUI of its own to queue on.
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    comfyUi: { apiUrl: fake.url },
    tools: { scene: sceneWithTakes() },
  });
  await routeScriptEpisode(page, async route => {
    const sent = route.request().postDataJSON() as {
      step: string;
      index?: number;
      outline?: { scenes: { heading: string }[] };
    };
    // The story bible (Script brief item 1): drafted after the outline.
    if ((sent as { step: string }).step === 'bible') return route.fulfill({ json: { people: 'NORA — dry, few words.', open: 'Who sent the letter?' } });
    if ((sent as { step: string }).step === 'read') return route.fulfill({ json: { text: 'NO NOTES' } });
    // The story-so-far note after each scene (2026-11-08): nothing to add here.
    if (sent.step === 'note') return route.fulfill({ json: { text: '' } });
    // Check each scene's rewrite (a scene with script notes): the scene back as it was.
    if (sent.step === 'revise') return route.fulfill({ json: { text: (sent as { scene?: string }).scene ?? '' } });
    // The editor's read (2026-11-10): no notes.
    if (sent.step === 'critique') return route.fulfill({ json: { notes: [] } });
    if (sent.step === 'outline') {
      await route.fulfill({
        json: {
          outline: {
            title: 'The Letter',
            logline: 'A letter brings her home.',
            scenes: [
              { heading: 'INT. KITCHEN - MORNING', summary: 'She finds the letter.', who: [] },
              { heading: 'EXT. BEACH - EVENING', summary: 'She walks by the sea.', who: [] },
            ],
          },
        },
      });
      return;
    }
    const heading = sent.outline!.scenes[sent.index!]!.heading;
    await route.fulfill({
      json: { text: `${heading}\n\nShe looks around.\n\nSCENE CAST\nScene ${sent.index! + 1}.\n` },
    });
  });
  // The LLM's shot plan fails (asked on the server, autopilot-job-server.ts): the rules draft it.
  await routeScriptShots(page, route => route.fulfill({ status: 502, json: { error: 'down' } }));
  // A fresh writer: an earlier test's writer job for this Cast (not kept) would open in the sheet,
  // and "Write a new outline" now asks before it loses that job's written scenes (#399).
  await noLeftoverWriterJob(page);
  await openScriptPage(page);
  await page.getByTestId('script-write-episode').click({ timeout: 60_000 });
  const sheet = page.getByTestId('episode-writer');
  await sheet.getByTestId('episode-premise').fill('A letter brings her back to the seaside café.');
  await sheet.getByTestId('episode-minutes').fill('3');
  await sheet.getByTestId('episode-write-outline').click();
  await expect(sheet.locator('[data-testid^="episode-scene-"]')).toHaveCount(2);
  await sheet.getByTestId('episode-write-scenes').click();
  // The scenes are written by the server's job and the sheet asks how it went every 1.5 s: more
  // than the usual 5 s where the server is slow to answer (`next dev` under load, #135).
  await expect(sheet.getByTestId('episode-use')).toContainText('Put it in the script box', { timeout: 30_000 });
  // No silent fallbacks: the stand-in's story notes were empty, and the sheet says so.
  await expect(sheet.getByTestId('episode-fallbacks')).toContainText(
    'Story notes: 2 of 2 scenes not added to the story bible, not the LLM — it gave an empty reply (2).'
  );
  await sheet.getByTestId('episode-autopilot-on').check();
  await sheet.getByTestId('episode-autopilot-redo').selectOption('2');
  await expect(sheet.getByTestId('episode-use')).toHaveText('Make the episode');
  await sheet.getByTestId('episode-use').click();
  await expect(sheet).toHaveCount(0);
  // Its steps before the run go on the server; this page goes on from them, and says so.
  await expect(page.getByTestId('script-autopilot')).toContainText(
    /Keep this page open until the run starts \(about \d+ minutes?\)\. After that you can close it\./,
    { timeout: 30_000 }
  );
  await expect(page.getByTestId('script-autopilot')).toContainText(
    /The run has started: \d+ shots, one at a time\. You can close this page now/,
    { timeout: 60_000 }
  );
  // No silent fallbacks: the rules planned both scenes, said here and kept with the run.
  await expect(page.getByTestId('script-autopilot')).toContainText(
    'Shot plans: 2 of 2 scenes planned by the rules, not the LLM'
  );
  await expect(page.getByTestId('scene-run-plan-notes')).toContainText(
    'Shot plans: 2 of 2 scenes planned by the rules, not the LLM',
    { timeout: 60_000 }
  );

  // Its run starts on the server, its panel here on Script, under the script (Script brief item 6).
  await expect(page).toHaveURL(/\/script\?/);
  await expect(page.getByTestId('script-run-panel')).toBeVisible({ timeout: 60_000 });
  // Kept, its lead confirmed (the cue names the Cast), the shots planned, the run going as an episode.
  const stored = async () => JSON.parse((await storedSceneTool(page)) || '{}');
  await expect
    .poll(async () => {
      const tool = await stored();
      const script = (tool.scripts ?? []).find((entry: { name: string }) => entry.name === 'The Letter');
      return [
        script?.castMap?.['SCENE CAST'],
        (script?.shots ?? []).length > 0,
        tool.run?.state,
        JSON.stringify(tool.run?.auto),
      ].join('|');
    }, { timeout: 60_000 })
    .toBe(`${CAST}|true|running|${JSON.stringify({ keep: true, redo: 2, animate: false, cutWhenDone: true })}`);
  // And its first take went to ComfyUI — from the server.
  await expect.poll(() => fake.jobs.length, { timeout: 60_000 }).toBeGreaterThan(0);
  // Cancelled before its ComfyUI goes, or the server keeps waiting on it under the next tests.
  const runId = (await stored()).run?.id as string;
  await page.request.post('/api/scene-runs/server', { data: { runId, action: 'cancel' } });
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/scene-runs/server?runId=${runId}`)).json()) as { active?: boolean })
          .active,
      { timeout: 120_000, intervals: [2000] }
    )
    .toBe(false);
  await fake.close();
});

// The autopilot chosen at writing start (stage 1): the writer job hands on to the autopilot job.
test('the autopilot ticked before writing: the server hands on when written, the page starts the run', async ({ page }) => {
  // The run renders on the server (Scene brief item 5): a ComfyUI of its own to queue on.
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    comfyUi: { apiUrl: fake.url },
    tools: { scene: sceneWithTakes() },
  });
  await routeScriptEpisode(page, async route => {
    const sent = route.request().postDataJSON() as {
      step: string;
      index?: number;
      outline?: { scenes: { heading: string }[] };
    };
    // The story bible (Script brief item 1): drafted after the outline.
    if ((sent as { step: string }).step === 'bible') return route.fulfill({ json: { people: 'NORA — dry, few words.', open: 'Who sent the letter?' } });
    if ((sent as { step: string }).step === 'read') return route.fulfill({ json: { text: 'NO NOTES' } });
    // The story-so-far note after each scene (2026-11-08): nothing to add here.
    if (sent.step === 'note') return route.fulfill({ json: { text: '' } });
    // Check each scene's rewrite (a scene with script notes): the scene back as it was.
    if (sent.step === 'revise') return route.fulfill({ json: { text: (sent as { scene?: string }).scene ?? '' } });
    // The editor's read (2026-11-10): no notes.
    if (sent.step === 'critique') return route.fulfill({ json: { notes: [] } });
    if (sent.step === 'outline') {
      await route.fulfill({
        json: {
          outline: {
            title: 'The Letter',
            logline: 'A letter brings her home.',
            scenes: [
              { heading: 'INT. KITCHEN - MORNING', summary: 'She finds the letter.', who: [] },
              { heading: 'EXT. BEACH - EVENING', summary: 'She walks by the sea.', who: [] },
            ],
          },
        },
      });
      return;
    }
    const heading = sent.outline!.scenes[sent.index!]!.heading;
    await route.fulfill({
      json: { text: `${heading}\n\nShe looks around.\n\nSCENE CAST\nScene ${sent.index! + 1}.\n` },
    });
  });
  // The LLM's shot plan fails (asked on the server, autopilot-job-server.ts): the rules draft it.
  await routeScriptShots(page, route => route.fulfill({ status: 502, json: { error: 'down' } }));
  // A fresh writer: an earlier test's writer job for this Cast (not kept) would open in the sheet,
  // and "Write a new outline" now asks before it loses that job's written scenes (#399).
  await noLeftoverWriterJob(page);
  await openScriptPage(page);
  await page.getByTestId('script-write-episode').click({ timeout: 60_000 });
  const sheet = page.getByTestId('episode-writer');
  await sheet.getByTestId('episode-premise').fill('A letter brings her back to the seaside café.');
  await sheet.getByTestId('episode-minutes').fill('3');
  await sheet.getByTestId('episode-write-outline').click();
  await expect(sheet.locator('[data-testid^="episode-scene-"]')).toHaveCount(2);
  // Ticked before the screenplay is written: the server's writer hands on to it.
  await sheet.getByTestId('episode-autopilot-on').check();
  await sheet.getByTestId('episode-autopilot-redo').selectOption('2');
  await sheet.getByTestId('episode-write-scenes').click();
  await expect(sheet.getByTestId('episode-hands-on')).toContainText(
    'You can close this page now; you’ll get a notice when it’s ready to render.'
  );
  // Written, kept and planned on the server; this page, still open, goes on and starts the run.
  await expect(sheet).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('script-autopilot')).toContainText(
    /The run has started: \d+ shots, one at a time\. You can close this page now/,
    { timeout: 60_000 }
  );
  // No silent fallbacks: the rules planned both scenes, said here and kept with the run.
  await expect(page.getByTestId('script-autopilot')).toContainText(
    'Shot plans: 2 of 2 scenes planned by the rules, not the LLM'
  );
  await expect(page.getByTestId('scene-run-plan-notes')).toContainText(
    'Shot plans: 2 of 2 scenes planned by the rules, not the LLM',
    { timeout: 60_000 }
  );

  // Its run starts on the server, its panel here on Script, under the script (Script brief item 6).
  await expect(page).toHaveURL(/\/script\?/);
  await expect(page.getByTestId('script-run-panel')).toBeVisible({ timeout: 60_000 });
  // Kept, its lead confirmed (the cue names the Cast), the shots planned, the run going as an episode.
  const stored = async () => JSON.parse((await storedSceneTool(page)) || '{}');
  await expect
    .poll(async () => {
      const tool = await stored();
      const script = (tool.scripts ?? []).find((entry: { name: string }) => entry.name === 'The Letter');
      return [
        script?.castMap?.['SCENE CAST'],
        (script?.shots ?? []).length > 0,
        tool.run?.state,
        JSON.stringify(tool.run?.auto),
      ].join('|');
    }, { timeout: 60_000 })
    .toBe(`${CAST}|true|running|${JSON.stringify({ keep: true, redo: 2, animate: false, cutWhenDone: true })}`);
  // And its first take went to ComfyUI — from the server.
  await expect.poll(() => fake.jobs.length, { timeout: 60_000 }).toBeGreaterThan(0);
  // Cancelled before its ComfyUI goes, or the server keeps waiting on it under the next tests.
  const runId = (await stored()).run?.id as string;
  await page.request.post('/api/scene-runs/server', { data: { runId, action: 'cancel' } });
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/scene-runs/server?runId=${runId}`)).json()) as { active?: boolean })
          .active,
      { timeout: 120_000, intervals: [2000] }
    )
    .toBe(false);
  await fake.close();
});

// The autopilot's review point (stage 1): its steps before the run done on the server with no
// page there, the script waits — written, its shots planned, nothing rendered. The notice's link
// opens it; one click starts the run with the page's own code.
test('the autopilot waits at the review point; one click from its link starts the run', async ({ page }) => {
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    comfyUi: { apiUrl: fake.url },
    tools: { scene: sceneWithTakes() },
  });
  // Started as the writer's job hands on (no page): the LLM off, the rules draft every scene.
  const source = `Title: The Pier ${Date.now()}\n\nEXT. PIER - DUSK\n\nShe watches the boats.\n\nINT. CAFE - NIGHT\n\nShe locks up.\n`;
  const started = await page.request.post('/api/script-episode/autopilot', {
    data: {
      action: 'start',
      castId: CAST,
      source,
      pilot: { makeCast: false, redo: 0, animate: 'none', cutWhenDone: false },
      cast: [],
      inUse: [],
      adult: false,
      llmEnabled: false,
    },
  });
  expect(started.ok()).toBe(true);
  const { job } = (await started.json()) as { job: { id: string } };
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/script-episode/autopilot?id=${job.id}`)).json()) as {
          job?: { status?: string };
        }).job?.status,
      { timeout: 30_000 }
    )
    .toBe('ready');
  await openScriptPage(page, `character=${CAST}&autopilot=${job.id}`);
  const review = page.getByTestId('script-autopilot-review');
  await expect(review).toContainText('is ready to render — rendering hasn’t begun', { timeout: 60_000 });
  await expect(review).toContainText(/2 shots planned/);
  await page.getByTestId('script-autopilot-go').click();
  await expect(page.getByTestId('script-autopilot')).toContainText('The run has started', {
    timeout: 60_000,
  });
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/script-episode/autopilot?id=${job.id}`)).json()) as {
          job?: { status?: string };
        }).job?.status
    )
    .toBe('started');
  const runId = JSON.parse((await storedSceneTool(page)) || '{}').run?.id as string;
  expect(runId).toBeTruthy();
  await page.request.post('/api/scene-runs/server', { data: { runId, action: 'cancel' } });
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/scene-runs/server?runId=${runId}`)).json()) as { active?: boolean })
          .active,
      { timeout: 120_000, intervals: [2000] }
    )
    .toBe(false);
  await fake.close();
});

test('a script scene is drafted into shots and a shot is made a Scene', async ({ page }) => {
  const source = [
    'INT. KITCHEN - MORNING',
    '',
    'She pours coffee.',
    '',
    'NORA',
    'Coffee first.',
    '',
    'MATEO',
    'You always say that.',
    '',
  ].join('\n');
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [
          {
            id: 'script-e2e',
            castId: CAST,
            name: 'Morning',
            source,
            castMap: { NORA: CAST },
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-open-script-e2e').click({ timeout: 60_000 });
  await page.getByTestId('script-scene-int-kitchen-morning').locator('summary').click();
  await page.getByTestId('script-shots-draft-int-kitchen-morning').click();

  // The draft: establishing wide, her line, his line, his reaction... as planned shots.
  const lead = page.getByTestId('script-shot-int-kitchen-morning~2');
  await expect(page.getByTestId('script-shot-int-kitchen-morning~1')).toBeVisible();
  await expect(lead).toContainText('Coffee first.');
  await expect(lead).toHaveAttribute('data-status', 'planned');

  await page.getByTestId('script-shot-make-int-kitchen-morning~2').click();
  await expect(lead).toHaveAttribute('data-status', 'made');
  await expect(page.getByTestId('script-shot-status-int-kitchen-morning~2')).toHaveText('Shot made');
  // Opened on Scene, named for the shot.
  await page.getByTestId('script-shot-open-int-kitchen-morning~2').click();
  await expect(page).toHaveURL(/\/scene\?/, { timeout: 30_000 });
  await expect(page.getByTestId('scene-name')).toHaveValue('1B KITCHEN · Dialogue', {
    timeout: 30_000,
  });

  // Stored: the Scene filled in from the script and linked to the shot, and the shot to it.
  await expect
    .poll(
      async () => {
        const tool = JSON.parse((await storedSceneTool(page)) || '{}');
        const made = (tool.scenes ?? []).find(
          (scene: { fromScript?: { shotId: string } }) =>
            scene.fromScript?.shotId === 'int-kitchen-morning~2'
        );
        const shot = tool.scripts?.[0]?.shots?.find(
          (entry: { id: string }) => entry.id === 'int-kitchen-morning~2'
        );
        return made
          ? [
              made.slot.id,
              made.slot.location,
              made.slot.line,
              made.slot.poseCamera?.shot,
              shot?.madeSceneId === made.id,
              tool.activeSceneId === made.id,
            ].join('|')
          : '';
      },
      { timeout: 30_000 }
    )
    .toBe('morning|kitchen at home|Coffee first.|waist|true|true');

  // Back on Script (the link opens the Scene's script), for its coverage.
  await page.getByTestId('scene-open-script').click();
  await expect(page).toHaveURL(/\/script\?.*script=/, { timeout: 30_000 });
  const kitchen = page.getByTestId('script-scene-int-kitchen-morning');
  await expect(kitchen).toBeVisible({ timeout: 60_000 });
  if ((await kitchen.getAttribute('open')) === null) await kitchen.locator('summary').click();

  // Coverage (S5): how far the scene has got, and what looks missing — decided like Cut's.
  await expect(page.getByTestId('script-coverage')).toContainText(
    '1 of 1 scene planned · 1 shot made · 0 kept · 0 in the Cut · 1 to look at'
  );
  await expect(page.getByTestId('script-coverage-int-kitchen-morning')).toContainText(
    '4 planned · 1 made · 0 kept · 0 in the Cut'
  );
  const nothingKept = page.getByTestId('script-finding-coverage-kept');
  await expect(nothingKept).toContainText('1 shot made, none kept');
  await page.getByTestId('script-finding-dismiss-coverage-kept').click();
  await expect(nothingKept).toHaveAttribute('data-decision', 'dismissed');
  await expect(page.getByTestId('script-coverage')).not.toContainText('to look at');
});

// M3 S6: a new version is reviewed before it replaces the script; made shots are never lost.
test('a new version of a script is reviewed, and a removed scene keeps its made shots', async ({
  page,
}) => {
  const v1 = 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nEXT. ROOFTOP - NIGHT\n\nThe city hums.\n\nINT. OFFICE - DAY\n\nPhones ring.\n';
  const v2 = 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nEXT. ROOFTOP - LATE NIGHT\n\nThe city hums. Sirens.\n\nINT. BAR - NIGHT\n\nGlasses clink.\n';
  const shot = (sceneId: string, extra: Record<string, unknown> = {}) => ({
    id: `${sceneId}~1`,
    sceneId,
    purpose: 'establishing',
    framing: 'full',
    who: [],
    seconds: 3,
    ...extra,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [
          {
            id: 'script-e2e',
            castId: CAST,
            name: 'Versions',
            source: v1,
            shots: [
              shot('int-kitchen-morning'),
              shot('ext-rooftop-night'),
              // The office's shot became the seeded Scene (with its two takes).
              shot('int-office-day', { madeSceneId: 'scene-e2e' }),
              { ...shot('int-office-day'), id: 'int-office-day~2', purpose: 'action' },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-open-script-e2e').click({ timeout: 60_000 });
  await page.getByTestId('script-reimport-open').click();
  await page.getByTestId('script-reimport-text').fill(v2);

  await expect(page.getByTestId('script-reimport-summary')).toHaveText(
    '1 same · 1 changed · 1 new · 1 removed'
  );
  await expect(page.getByTestId('script-reimport-row-ext-rooftop-night')).toContainText(
    'matched by heading'
  );
  const office = page.getByTestId('script-reimport-row-int-office-day');
  await expect(office).toHaveAttribute('data-status', 'removed');
  await expect(office).toContainText('1 shot made stays');
  // Drop the office's planned shot; the made one stays whatever.
  await page.getByTestId('script-reimport-drop-int-office-day').check();
  await page.getByTestId('script-reimport-apply').click();
  await page.getByTestId('confirm-dialog-confirm').click();

  await expect(page.getByTestId('script-reimport')).toHaveCount(0);
  await expect(page.getByTestId('script-scene-int-bar-night')).toBeVisible();
  // The office's made shot, listed as no longer in the script, with its Scene's takes.
  const orphan = page.getByTestId('script-orphan-int-office-day~1');
  await expect(orphan).toBeVisible();
  await expect(orphan).toContainText('2 takes');
  await expect(page.getByTestId('script-orphan-int-office-day~2')).toHaveCount(0);

  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}');
      const script = tool.scripts?.[0];
      return script
        ? [
            script.source.includes('INT. BAR - NIGHT'),
            (script.shots ?? []).map((entry: { id: string; sceneId: string }) => `${entry.id}>${entry.sceneId}`).join(','),
          ].join('|')
        : '';
    })
    .toBe(
      'true|int-kitchen-morning~1>int-kitchen-morning,ext-rooftop-night~1>ext-rooftop-late-night,int-office-day~1>int-office-day'
    );

  // Undo puts the version before back: its text and every shot, the dropped one too.
  await page.getByTestId('script-reimport-undo').click();
  await expect(page.getByTestId('script-reimport-done')).toHaveCount(0);
  await expect(page.getByTestId('script-scene-int-bar-night')).toHaveCount(0);
  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}');
      const script = tool.scripts?.[0];
      return script
        ? [script.source.includes('INT. BAR - NIGHT'), (script.shots ?? []).length].join('|')
        : '';
    })
    .toBe('false|4');
});

// M5 W3: a run is prepared from a script — Scenes made, the list and its limits — nothing renders.
test('a run is prepared from a script: its Scenes made, listed within limits, nothing queued', async ({
  page,
}) => {
  const queued = await stubComfyQueue(page);
  const shot = (id: string, sceneId: string, purpose: string, framing: string) => ({
    id,
    sceneId,
    purpose,
    framing,
    who: [],
    seconds: 3,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [
          {
            id: 'script-run',
            castId: CAST,
            name: 'Morning',
            source: 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nEXT. ROOF - NIGHT\n\nWind.\n',
            shots: [
              shot('int-kitchen-morning~1', 'int-kitchen-morning', 'establishing', 'full'),
              shot('int-kitchen-morning~2', 'int-kitchen-morning', 'action', 'waist'),
              shot('ext-roof-night~1', 'ext-roof-night', 'establishing', 'full'),
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await openScriptPage(page, `character=${CAST}&script=script-run`);
  await page.getByTestId('script-prepare-run').click({ timeout: 60_000 });
  await expect(page.getByTestId('script-prepare-note')).toContainText(
    '3 planned shots made'
  );
  // Prepared on Script, the run is set and started here: its panel under the script (item 6).
  await expect(page.getByTestId('script-run-panel')).toBeVisible({ timeout: 60_000 });
  const run = page.getByTestId('scene-run');
  await expect(run).toBeVisible();
  await expect(page.getByTestId('scene-run-summary')).toContainText('3 takes, one at a time');
  await expect(page.getByTestId('scene-run-summary')).toContainText('it never keeps a take');

  // Limits: one take; the rest wait. A Scene can be left out.
  await page.getByTestId('scene-run-max-takes').fill('1');
  await expect(page.getByTestId('scene-run-summary')).toContainText('1 take, one at a time');
  await expect(page.getByTestId('scene-run-summary')).toContainText('2 past the limits');
  await expect(run.locator('li[data-queued="true"]')).toHaveCount(1);

  // Stored: three new Scenes linked to their shots, the open Scene unchanged, and nothing queued.
  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}');
      const made = (tool.scenes ?? []).filter((entry: { fromScript?: unknown }) => entry.fromScript);
      const linked = (tool.scripts?.[0]?.shots ?? []).filter(
        (entry: { madeSceneId?: string }) => entry.madeSceneId
      );
      return [made.length, linked.length, tool.activeSceneId, tool.run?.state, tool.run?.maxTakes].join('|');
    })
    .toBe('3|3|scene-e2e|prepared|1');
  expect(queued).toHaveLength(0);

  // Every run renders on the server (Scene brief item 5): no Queue all, the page can close.
  await expect(page.getByTestId('scene-run-where')).toContainText('Renders on the server');
  await expect(page.getByTestId('scene-run-queue-all')).toHaveCount(0);
  // An episode run (Part 19 G1): it keeps the best take by its checks; the limits still at their
  // defaults fit the script (the take limit was set).
  await expect(page.getByTestId('scene-run-auto-animate')).toBeDisabled();
  await page.getByTestId('scene-run-auto-keep').check();
  await expect(page.getByTestId('scene-run-summary')).toContainText('it keeps the best take by its checks');
  await expect(page.getByTestId('scene-run-queue-all')).toHaveCount(0);
  await expect(page.getByTestId('scene-run-auto-animate')).toBeEnabled();
  await page.getByTestId('scene-run-auto-redo').selectOption('2');
  await expect(page.getByTestId('scene-run-auto-animate-only')).toBeDisabled();
  await page.getByTestId('scene-run-auto-animate').check();
  await expect(page.getByTestId('scene-run-max-takes')).toHaveValue('1');
  await expect(page.getByTestId('scene-run-max-minutes')).toHaveValue('1440');
  await expect
    .poll(async () => JSON.parse((await storedSceneTool(page)) || '{}').run?.auto)
    .toEqual({ keep: true, animate: true, redo: 2 });
  // Only the shots with a line move (talking clips); the choice stays as redos change.
  await page.getByTestId('scene-run-auto-animate-only').selectOption('lines');
  await page.getByTestId('scene-run-auto-redo').selectOption('1');
  await expect
    .poll(async () => JSON.parse((await storedSceneTool(page)) || '{}').run?.auto)
    .toEqual({ keep: true, animate: true, animateOnly: 'lines', redo: 1 });

  // Two tiers (FINISHING_PLAN Phase 5): Preview drafts every shot once on 2.1 Turbo, on the
  // server, keeping nothing; Final renders on Edit 2511 and keeps the best by its checks.
  await page.getByTestId('scene-run-tier-preview').click();
  await expect(page.getByTestId('scene-run-summary')).toContainText('Preview: 3 takes');
  await expect(page.getByTestId('scene-run-summary')).toContainText('Qwen-Image 2.1 Turbo');
  await expect(page.getByTestId('scene-run-summary')).toContainText('never kept');
  await expect(page.getByTestId('scene-run-where')).toContainText('Renders on the server');
  await expect
    .poll(async () => {
      const stored = JSON.parse((await storedSceneTool(page)) || '{}').run;
      return [stored?.tier, stored?.onServer, stored?.auto?.keep, stored?.auto?.redo].join('|');
    })
    .toBe('preview|true|false|0');
  await page.getByTestId('scene-run-tier-final').click();
  await expect(page.getByTestId('scene-run-summary')).toContainText('Final: ');
  await expect(page.getByTestId('scene-run-summary')).toContainText('Qwen-Image-Edit-2511');
  await expect(page.getByTestId('scene-run-summary')).toContainText('it keeps the best take by its checks');
  // The fast Final (Fibo 2.0) is offered only where ComfyUI has it: no inventory here.
  await expect(page.getByTestId('scene-run-final-engine-fibo')).toHaveCount(0);
  // One room a scene comes on with Final, and can be turned off.
  await expect(page.getByTestId('scene-run-one-room')).toBeChecked();
  await page.getByTestId('scene-run-one-room').uncheck();
  await expect
    .poll(async () => JSON.parse((await storedSceneTool(page)) || '{}').run?.auto?.oneRoom ?? false)
    .toBe(false);
  await page.getByTestId('scene-run-tier-none').click();
  await expect
    .poll(async () => JSON.parse((await storedSceneTool(page)) || '{}').run?.tier ?? 'none')
    .toBe('none');
  expect(queued).toHaveLength(0);

  await page.getByTestId('scene-run-discard').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(run).toHaveCount(0);

  // A run for one scene: the roof's shot alone, prepared here on Script.
  const roof = page.getByTestId('script-scene-ext-roof-night');
  if (!(await roof.isVisible({ timeout: 10_000 }).catch(() => false))) {
    await page.getByTestId('script-open-script-run').click();
  }
  await roof.locator('summary').click();
  await page.getByTestId('script-prepare-run-ext-roof-night').click();
  await expect(page.getByTestId('script-prepare-note')).toContainText('Every planned shot is made already');
  await expect(page.getByTestId('scene-run-summary')).toContainText('1 take, one at a time', { timeout: 30_000 });
  expect(queued).toHaveLength(0);
});

test('after a Preview run, Animate the previews makes each preview a Draft clip, on the server', async ({
  page,
}) => {
  test.setTimeout(240_000);
  // Every run renders on the server (Script brief item 6), Animate the previews too.
  const fake = await startFakeComfyUi({ renderMs: 300 });
  await allowOnTestServer(page, fake.url);
  openFakes.push(fake);
  const withPreview = (id: string, name: string, at: number) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
    takes: [{ id: `${id}-p`, promptId: `${id}-p`, imageUrl: `/icon.svg?${id}`, at, tier: 'preview' }],
    createdAt: at,
    updatedAt: at,
  });
  const base = sceneWithTakes();
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      comfyUi: { apiUrl: fake.url },
      tools: {
        video: { dayClips: 'h3' },
        scene: {
          ...base,
          scenes: [
            { ...base.scenes[0]!, keptTakeId: 'take-1' },
            withPreview('prev-a', 'Preview A', 3),
            withPreview('prev-b', 'Preview B', 4),
          ],
          run: {
            id: 'run-preview',
            castId: CAST,
            label: 'Preview run',
            items: [
              { sceneId: 'scene-e2e', include: true },
              { sceneId: 'prev-a', include: true },
              { sceneId: 'prev-b', include: true },
            ],
            maxTakes: 8,
            maxMinutes: 60,
            skipKept: false,
            tier: 'preview',
            onServer: true,
            state: 'done',
            position: 3,
            outcomes: { 'scene-e2e': 'landed', 'prev-a': 'landed', 'prev-b': 'landed' },
            log: [],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  // The kept Scene has its clip from its kept take: two previews to animate.
  const animate = page.getByTestId('scene-run-animate-previews');
  await expect(animate).toContainText('Animate the previews at Draft (2)', { timeout: 60_000 });
  await animate.click();
  await expect(page.getByTestId('scene-run-summary')).toContainText('Animate the previews: 2 clips');
  await startRun(page);
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
    timeout: 180_000,
  });
  // Two clips, no still rendered: each clip joined its preview take, which stays a preview.
  expect(fake.jobs).toHaveLength(2);
  await expect
    .poll(
      async () => {
        const tool = JSON.parse((await storedSceneTool(page)) || '{}');
        return ['prev-a', 'prev-b']
          .map(id => {
            const scene = (tool.scenes ?? []).find((entry: { id: string }) => entry.id === id);
            const take = scene?.takes?.[0];
            return `${take?.tier}:${take?.clipUrl ? 'clip' : 'none'}:${scene?.keptTakeId ?? '-'}:${tool.run?.outcomes?.[id]}`;
          })
          .join('|');
      },
      { timeout: 60_000 }
    )
    .toBe('preview:clip:-:landed|preview:clip:-:landed');
});

// FINISHING_PLAN Phase 3's gate in small: a run rendered by the server goes on with the page
// closed, and the page, opened again, catches up — each Scene's take kept, one take each. The
// server talks to ComfyUI itself, so a stand-in ComfyUI (helpers/fake-comfyui.ts) is its ComfyUI.
test('a run rendered on the server goes on with the page closed; the page catches up', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const fake = await startFakeComfyUi({ renderMs: 800 });
  await allowOnTestServer(page, fake.url);
  try {
    const empty = (id: string, name: string, at: number) => ({
      id,
      castId: CAST,
      name,
      slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
      takes: [],
      createdAt: at,
      updatedAt: at,
    });
    const runId = `run-server-${Date.now()}`;
    const base = sceneWithTakes();
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: cast,
        comfyUi: { apiUrl: fake.url },
        tools: {
          scene: {
            ...base,
            scenes: [empty('srv-a', 'Server A', 3), empty('srv-b', 'Server B', 4)],
            activeSceneId: 'srv-a',
            slots: [empty('srv-a', 'Server A', 3).slot],
            stills: [],
            run: {
              id: runId,
              castId: CAST,
              label: 'Server run',
              items: [
                { sceneId: 'srv-a', include: true },
                { sceneId: 'srv-b', include: true },
              ],
              maxTakes: 6,
              maxMinutes: 60,
              skipKept: false,
              onServer: true,
              auto: { keep: true, redo: 0, animate: false },
              state: 'prepared',
              position: 0,
              log: [],
              createdAt: 1,
              updatedAt: 1,
            },
          },
        },
      },
      { once: true }
    );
    await gotoStable(page, `/script?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-run-state')).toContainText('Ready · 0 of 2 done', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('scene-run-where')).toContainText('Renders on the server');
    await startRun(page);
    await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'running', {
      timeout: 60_000,
    });

    // The page closes; the server goes on.
    await page.goto('/manifest.json');
    await expect
      .poll(
        async () => {
          const answer = (await (
            await page.request.get(`/api/scene-runs/server?runId=${runId}`)
          ).json()) as { patches?: Array<{ patch: { run?: { state?: string } } }> };
          return answer.patches?.at(-1)?.patch.run?.state ?? '';
        },
        { timeout: 150_000, intervals: [2000] }
      )
      .toBe('done');
    const stills = fake.jobs.filter(job => !/outfit try-on/i.test(job.text));
    expect(stills.length, 'one take a Scene, never a second').toBe(2);

    // Opened again: the page applies what the server did — both Scenes kept, the run done.
    await gotoStable(page, `/script?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
      timeout: 60_000,
    });
    await expect(page.getByTestId('scene-run-state')).toContainText('2 of 2 done');
    await expect
      .poll(async () => {
        const tool = JSON.parse((await storedSceneTool(page)) || '{}');
        return (tool.scenes ?? [])
          .map((entry: { id: string; takes: unknown[]; keptTakeId?: string }) =>
            `${entry.id}:${entry.takes.length}${entry.keptTakeId ? 'k' : ''}`
          )
          .sort()
          .join('|');
      }, { timeout: 30_000 })
      .toBe('srv-a:1k|srv-b:1k');

    // Animate the kept takes, after the run the server rendered (#215): the same run id started
    // again. The server must render the new run — each kept take its clip — not resume the run
    // that ended (done at once with its old outcomes, nothing queued).
    const jobsBefore = fake.jobs.length;
    const animate = page.getByTestId('scene-run-animate-kept');
    await waitForHydrated(animate, 60_000);
    await animate.click();
    await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'prepared', {
      timeout: 30_000,
    });
    await startRun(page);
    await expect
      .poll(() => fake.jobs.length, { timeout: 150_000, intervals: [2000] })
      .toBeGreaterThan(jobsBefore);
    await expect
      .poll(
        async () => {
          const answer = (await (
            await page.request.get(`/api/scene-runs/server?runId=${runId}`)
          ).json()) as {
            patches?: Array<{ patch: { run?: { state?: string; auto?: { animate?: boolean } } } }>;
          };
          const run = answer.patches?.at(-1)?.patch.run;
          return run ? `${run.state}:${run.auto?.animate === true}` : '';
        },
        { timeout: 150_000, intervals: [2000] }
      )
      .toBe('done:true');
  } finally {
    await fake.close();
  }
});

// 2026-11-06: an episode's redos and re-rolls dropped 58 of the lead's 78 script lines — a new
// take cleared the slot's line as Day does (there it's written to the picture). A script's line
// is the shot's: it stays through every take. A Scene of no script still starts afresh.
test('a script Scene keeps its line through a new take; a hand-made one clears it', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  // Every job done at once: an auto outfit is dressed first (a dress plate) and the take queues
  // only once that plate is back — on CI, with no ComfyUI, it never was (2026-11-12).
  await page.route('**/api/comfyui/jobs**', route =>
    route.fulfill({
      json: {
        status: {
          status: 'completed',
          images: [{ filename: 'e2e-line.png', subfolder: '', type: 'output' }],
        },
      },
    })
  );
  const base = sceneWithTakes();
  const line = 'You didn’t bring the recipe.';
  const withLine = (fromScript: boolean) => ({
    ...base,
    scenes: [
      {
        ...base.scenes[0]!,
        slot: { ...base.scenes[0]!.slot, line },
        ...(fromScript
          ? { fromScript: { scriptId: 'script-e2e', sceneId: 'int-kitchen', shotId: 'int-kitchen~2' } }
          : {}),
      },
    ],
    slots: [{ ...base.slots[0]!, line }],
  });
  for (const fromScript of [true, false]) {
    await seedSettingsCacheOnNextLoad(
      page,
      { shared: { activeCharacterId: CAST }, characters: cast, tools: { scene: withLine(fromScript) } },
      { once: true }
    );
    await gotoStable(page, `/scene?character=${CAST}`);
    await dismissBlockingOverlays(page);
    // The take itself, not a dress plate rendered for it first.
    const before = queuedTakes(queued).length;
    await page.getByTestId('scene-queue-take').click({ timeout: 60_000 });
    await expect.poll(() => queuedTakes(queued).length, { timeout: 60_000 }).toBeGreaterThan(before);
    await expect
      .poll(
        async () => {
          const tool = JSON.parse((await storedSceneTool(page)) || '{}');
          return tool.slots?.[0]?.line ?? '';
        },
        { timeout: 30_000 }
      )
      .toBe(fromScript ? line : '');
  }
});

// 2026-11-06: an episode's 15 minor parts all spoke over the lead's face. A recurring part not
// in the Cast can be made one: the LLM casts them, the Cast member is made, their plate queued,
// and the part is theirs — never a child or a numbered extra.
test('Who’s who makes a recurring part a Cast member, with a plate, and gives them the part', async ({
  page,
}) => {
  const queued = await stubComfyQueue(page);
  const asked: Array<Record<string, unknown>> = [];
  await routeScriptEpisode(page, async route => {
    const body = JSON.parse(route.request().postData() || '{}') as Record<string, unknown>;
    asked.push(body);
    await route.fulfill({
      json: {
        draft: {
          sex: 'man',
          ageBand: '40s',
          bodyBuild: 'stocky',
          hairColor: 'grey',
          hairLength: 'short',
          ethnicity: 'random',
          height: 'random',
        },
      },
    });
  });
  const source = [
    'INT. CAFE - MORNING',
    '',
    'Tommy wipes the counter.',
    '',
    'TOMMY',
    'You’re late.',
    '',
    'LITTLE GIRL',
    'A cookie?',
    '',
    'LITTLE GIRL',
    'Please?',
    '',
    'LITTLE GIRL',
    'Pretty please?',
    '',
    'INT. CAFE - NIGHT',
    '',
    'TOMMY',
    'Closing time.',
    '',
  ].join('\n');
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [{ id: 'script-cafe', castId: CAST, name: 'Cafe', source, createdAt: 1, updatedAt: 1 }],
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}&script=script-cafe`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('script-reading')).toBeVisible({ timeout: 60_000 });
  // Tommy comes back (two scenes); the little girl is never offered.
  const recurring = page.getByTestId('script-recurring');
  await expect(recurring).toContainText('Tommy (2 lines)');
  await expect(recurring).not.toContainText('Little');
  await page.getByTestId('script-make-cast').click();
  await expect(page.getByTestId('script-speaker-TOMMY')).toHaveAttribute('data-status', 'confirmed', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('script-speaker-TOMMY')).toContainText('Tommy');
  // A supporting part, with the script he came from (Cast brief item 5).
  const tommy = await page.evaluate(() => {
    const raw = window.localStorage.getItem('comfy-prompt-characters-v1');
    const list = raw
      ? (JSON.parse(raw) as { characters: Array<Record<string, unknown>> }).characters
      : [];
    return list.find(entry => entry.name === 'Tommy') ?? null;
  });
  expect(tommy).toMatchObject({
    castRole: 'supporting',
    sourceScript: { scriptId: 'script-cafe', castId: CAST, name: 'Cafe' },
  });
  expect(asked[0]).toMatchObject({ step: 'part', speaker: 'TOMMY' });
  expect(String(asked[0]!.excerpt)).toContain('TOMMY: Closing time.');
  // His plate is asked for (here ComfyUI has no models, so the note says it wasn't made)…
  await expect(page.getByTestId('script-prepare-note')).toContainText('Cast now: Tommy');
  await expect(page.getByTestId('script-prepare-note')).toContainText(
    queued.length ? 'Cast now: Tommy' : 'No plate yet for Tommy'
  );
  // …and the lead stays the active Cast (what the next render reads): a plate render makes its
  // Cast the active one for the job.
  const activeCast = () =>
    page.evaluate(
      () =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve('');
          request.onsuccess = () => {
            const get = request.result
              .transaction('kv', 'readonly')
              .objectStore('kv')
              .get('comfy-prompt-tool-settings-v1');
            get.onsuccess = () => resolve(get.result?.value?.shared?.activeCharacterId ?? '');
            get.onerror = () => resolve('');
          };
        })
    );
  await expect.poll(activeCast, { timeout: 15_000 }).toBe(CAST);
  await expect(page.getByTestId('day-setup-chip')).toContainText('Scene Cast');
});

// M5 W4: Pause stops after the take in flight; nothing else is queued.
test('Pause stops the run after the take rendering now', async ({ page }) => {
  const { fake, takes } = await seedRunPage(page, {});
  fake.control.hold = true;
  await startRun(page);
  // The take in flight (on the server, one take can be two pictures: its candidates).
  await expect.poll(() => takes().length, { timeout: 60_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  const inFlight = takes().length;
  await page.getByTestId('scene-run-pause').click();
  await expect(page.getByTestId('scene-run-state')).toContainText('pausing after this take');
  fake.control.hold = false;
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'paused', {
    timeout: 120_000,
  });
  await expect(page.getByTestId('scene-run-state')).toContainText('1 of 2 done');
  expect(takes()).toHaveLength(inFlight);
  await expect(page.getByTestId('scene-run-start')).toHaveText('Resume');
});

/** A dress-plate render (Edit 2511 auto kits dress her first, 2026-11-12), not a take. */
const isDressPlateJob = (body: string) =>
  String((JSON.parse(body || '{}') as { prompt?: string }).prompt ?? '').includes('outfit try-on');

/** Queued takes only: a run may render one dress plate before them. */
const queuedTakes = (queued: string[]) => queued.filter(body => !isDressPlateJob(body));
/** Fake ComfyUIs a test started (seedRunPage): closed after it, so the server's next run starts clean. */
const openFakes: Array<{ close: () => Promise<void> }> = [];
test.afterEach(async () => {
  while (openFakes.length) await openFakes.pop()!.close();
});

/**
 * A two-Scene run, seeded and opened on Script, rendered by the server against a fake ComfyUI
 * (every run renders on the server; its panel is on Script — Script brief item 6). `fake.control`
 * holds a take in flight or fails each job; `takes()` are the stills it was sent (no dress plates).
 * Close the fake when done (closeFakes).
 */
async function seedRunPage(page: Page, run: Record<string, unknown>) {
  const fake = await startFakeComfyUi({ renderMs: 300 });
  await allowOnTestServer(page, fake.url);
  const runId = `run-w5-${Date.now()}`;
  // After the test: its run cancelled on the server (or it waits on a closed ComfyUI under the
  // next test), then its ComfyUI closed.
  openFakes.push({
    close: async () => {
      fake.control.hold = false;
      await page.request
        .post('/api/scene-runs/server', { data: { runId, action: 'cancel' } })
        .catch(() => undefined);
      // The server stops after the step it is on: let it, while its ComfyUI still answers.
      await expect
        .poll(
          async () =>
            (
              (await (await page.request.get(`/api/scene-runs/server?runId=${runId}`)).json()) as {
                active?: boolean;
              }
            ).active ?? false,
          { timeout: 90_000, intervals: [1000] }
        )
        .toBe(false)
        .catch(() => undefined);
      await fake.close();
    },
  });
  const empty = (id: string, name: string, at: number) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
    takes: [],
    createdAt: at,
    updatedAt: at,
  });
  const base = sceneWithTakes();
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      comfyUi: { apiUrl: fake.url },
      tools: {
        scene: {
          ...base,
          scenes: [base.scenes[0]!, empty('run-a', 'Run A', 3), empty('run-b', 'Run B', 4)],
          run: {
            id: runId,
            castId: CAST,
            label: 'W5 run',
            items: [
              { sceneId: 'run-a', include: true },
              { sceneId: 'run-b', include: true },
            ],
            maxTakes: 8,
            maxMinutes: 60,
            skipKept: true,
            onServer: true,
            state: 'prepared',
            position: 0,
            log: [],
            createdAt: 1,
            updatedAt: 1,
            ...run,
          },
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  return { fake, takes: () => fake.jobs.filter(isStillJob) };
}

// M5 W5: the take limit holds, and Film Director shows what the run did.
test('a run stops at its take limit, and Film Director shows its log', async ({ page }) => {
  const { takes } = await seedRunPage(page, { maxTakes: 1 });
  await startRun(page);
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
    timeout: 120_000,
  });
  expect(takes()).toHaveLength(1);

  await gotoStable(page, '/production');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('director-run-state')).toHaveAttribute('data-state', 'done', {
    timeout: 30_000,
  });
  const log = page.getByTestId('director-run-log');
  await expect(log.locator('[data-event="queued"]')).toHaveCount(1);
  await expect(log.locator('[data-event="landed"]')).toHaveCount(1);
  await expect(log.locator('[data-event="done"]')).toContainText('take limit');
});

// M5 W5: Cancel stops after the take in flight; nothing else is queued.
test('Cancel stops the run after the take in flight, and nothing else is queued', async ({
  page,
}) => {
  const { fake, takes } = await seedRunPage(page, {});
  fake.control.hold = true;
  await startRun(page);
  // The take in flight (on the server, one take can be two pictures: its candidates).
  await expect.poll(() => takes().length, { timeout: 60_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1_000);
  const inFlight = takes().length;
  await page.getByTestId('scene-run-cancel').click();
  await expect(page.getByTestId('scene-run-state')).toContainText('cancelling after this take');
  fake.control.hold = false;
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'cancelled', {
    timeout: 120_000,
  });
  // A moment more: nothing else goes to the engine.
  await page.waitForTimeout(3_000);
  expect(takes()).toHaveLength(inFlight);
  await expect(page.getByTestId('scene-run-start')).toHaveCount(0);
});

// H1 (ROADMAP §10): the engine restarts mid-job and no longer knows it — the run stops with the
// reason, nothing else is queued, and Film Director lists the lost job.
test('engine lost the job mid-run: the run stops with why, and nothing else is queued', async ({
  page,
}) => {
  const { fake, takes } = await seedRunPage(page, {});
  fake.control.fail = 'Prompt not found on the engine (it restarted)';
  await startRun(page);
  await expect(page.getByTestId('scene-run-state')).not.toHaveAttribute('data-state', 'running', {
    timeout: 180_000,
  });
  await expect(page.getByTestId('scene-run-stop-reason')).toBeVisible();
  // Each Shot's take tried, never queued twice past its retry.
  expect(takes().length).toBeLessThanOrEqual(4);
  // #318: the failed take is in the Gallery with the prompt and model it was queued with.
  await expect
    .poll(
      async () =>
        page.evaluate(
          () =>
            new Promise<string>(resolve => {
              const request = indexedDB.open('comfy-prompt-studio-v1');
              request.onerror = () => resolve('no db');
              request.onsuccess = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains('galleryEntries')) {
                  db.close();
                  resolve('no store');
                  return;
                }
                const all = db.transaction('galleryEntries', 'readonly').objectStore('galleryEntries').getAll();
                all.onsuccess = () => {
                  db.close();
                  const stills = (all.result as Array<{ tool?: string; prompt?: string; model?: string }>).filter(
                    item => item.tool === 'day'
                  );
                  if (!stills.length) return resolve('no stills');
                  const bare = stills.filter(item => !item.prompt?.trim() || !item.model);
                  resolve(bare.length ? `${bare.length} of ${stills.length} without prompt or model` : 'ok');
                };
                all.onerror = () => resolve('read failed');
              };
            })
        ),
      { timeout: 30_000 }
    )
    .toBe('ok');
});

// H1 (ROADMAP §10): ComfyUI refuses the job — a model it doesn't have. The error says which,
// and offers the fix (Models) and Retry.
test('a missing model: the error names it and links to Models', async ({ page }) => {
  await stubComfyQueue(page);
  await page.route(/\/api\/comfyui\/?(?:\?|$)/, route =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 400,
          json: {
            error:
              "Prompt outputs failed validation: CheckpointLoaderSimple: Value not in list: ckpt_name: 'missing-model.safetensors' not in ['other.safetensors']",
          },
        })
      : route.fallback()
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: sceneWithTakes() },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('scene-queue-take').click({ timeout: 60_000 });
  const message = page.getByText(/missing-model\.safetensors/).first();
  // The tray shows one notice, newest first: one that lands after the error (no LLM answering, as
  // on CI) hides it behind "+1". Open the rest when it isn't on top.
  await expect(async () => {
    if (await message.isVisible()) return;
    const more = page.getByRole('button', { name: /^Show \d+ more notices?$/ });
    if (await more.isVisible()) await more.click();
    await expect(message).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  const models = page.getByRole('link', { name: 'Models' });
  await expect(models.first()).toHaveAttribute('href', /settings\?tab=comfyui&section=model-assets/);
  await expect(page.getByRole('button', { name: 'Retry' }).first()).toBeVisible();
});

// R4: a take says how it was made — read from its Gallery entry.
test('a take says how it was made, and when its Gallery entry is gone', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: (() => {
        const seeded = sceneWithTakes();
        return {
          ...seeded,
          scenes: seeded.scenes.map(scene => ({
            ...scene,
            takes: [
              ...scene.takes,
              { id: 'take-3', promptId: 'take-3', imageUrl: '/icon.svg?take=3', at: 3 },
            ],
          })),
        };
      })(),
    },
  });
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'comfyui-gallery-v1',
      JSON.stringify([
        {
          id: 'e2e-take-1-entry',
          promptId: 'take-1',
          comfyUrl: 'http://127.0.0.1:27942' /* the stand-in ComfyUI (FAKE_COMFY_URL) */,
          tool: 'image-prompt',
          prompt: 'Edit instruction for a Day still: stirring a pot of risotto at the stove',
          characterId: 'e2e-scene',
          model: 'qwen-e2e-model',
          queueParams: { seed: 777, width: 832, height: 1216, steps: 8 },
          hasStoredWorkflow: true,
          workflowJson: '{"1":{"class_type":"KSampler","inputs":{}}}',
          status: 'completed',
          queuedAt: Date.now() - 60_000,
          completedAt: Date.now() - 18_000,
          renderDurationMs: 42_000,
          images: [{ filename: 'e2e-take-1.png', subfolder: '', type: 'output' }],
        },
        {
          // Came by server sync: says it has a stored graph, but graphs never sync.
          id: 'e2e-take-3-entry',
          promptId: 'take-3',
          comfyUrl: 'http://127.0.0.1:27942' /* the stand-in ComfyUI (FAKE_COMFY_URL) */,
          tool: 'image-prompt',
          prompt: 'Edit instruction for a Day still: by the window',
          model: 'qwen-e2e-model',
          hasStoredWorkflow: true,
          status: 'completed',
          queuedAt: Date.now() - 30_000,
          completedAt: Date.now() - 10_000,
          images: [{ filename: 'e2e-take-3.png', subfolder: '', type: 'output' }],
        },
      ])
    );
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take')).toHaveCount(3, { timeout: 60_000 });

  await page.getByTestId('scene-take-made-0').click();
  const dialog = page.getByTestId('scene-take-provenance');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('How take 1 was made');
  await expect(page.getByTestId('scene-take-provenance-still-made-with')).toContainText('Shot');
  await expect(page.getByTestId('scene-take-provenance-still-model')).toContainText('qwen-e2e-model');
  await expect(page.getByTestId('scene-take-provenance-still-seed')).toContainText('777');
  await expect(page.getByTestId('scene-take-provenance-still-size')).toContainText('832 × 1216');
  await expect(page.getByTestId('scene-take-provenance-still-render-time')).toContainText('42 s');
  await expect(page.getByTestId('scene-take-provenance-still-cast')).toContainText('Scene Cast');
  await expect(page.getByTestId('scene-take-provenance-still-graph')).toContainText('Stored');
  await expect(page.getByTestId('scene-take-provenance-still-prompt')).toContainText('risotto');
  await shot(page, 'scene-desk-take-provenance');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Take 2 has no Gallery entry in this browser: it says so instead of inventing details.
  await page.getByTestId('scene-take-made-1').click();
  await expect(page.getByTestId('scene-take-provenance-missing')).toBeVisible();
  await expect(page.getByTestId('scene-take-provenance-still')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Take 3's entry claims a stored graph it doesn't have here: it says so.
  await page.getByTestId('scene-take-made-2').click();
  await expect(page.getByTestId('scene-take-provenance-still-graph')).toContainText(
    'Not stored with this render'
  );
});

// R7: the kept take is what Cut uses — removing it asks first; deleting the scene says so.
test('removing the kept take asks first, removed takes restore, and deleting a scene says what Cut loses', async ({
  page,
}) => {
  const seeded = sceneWithTakes();
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...seeded,
        scenes: seeded.scenes.map(scene => ({ ...scene, keptTakeId: 'take-1' })),
      },
    },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const takes = page.getByTestId('scene-take');
  await expect(takes).toHaveCount(2, { timeout: 60_000 });
  await expect(takes.nth(0)).toHaveAttribute('data-kept', 'true');

  // The kept take: asked, and Cancel keeps it.
  await page.getByTestId('scene-take-remove-0').click();
  const ask = page.getByTestId('scene-remove-kept-confirm');
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('leaves the cut');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(takes).toHaveCount(2);

  // Delete says Cut loses the shot (and Keep keeps the scene).
  await page.getByTestId('scene-delete').click();
  await expect(page.getByTestId('scene-delete-cut-note')).toContainText('leaves the cut');
  await page.getByRole('button', { name: 'Keep', exact: true }).click();

  // Confirmed, it goes; a take that isn't kept goes at once.
  await page.getByTestId('scene-take-remove-0').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(takes).toHaveCount(1);
  await page.getByTestId('scene-take-remove-0').click();
  await expect(takes).toHaveCount(0);
  await expect(page.getByTestId('scene-remove-kept-confirm')).toHaveCount(0);

  // M10 T2: both are in Recently deleted; the kept one comes back kept, the other where it stood.
  const trash = page.getByTestId('scene-takes-trash');
  await expect(trash).toContainText('Recently deleted takes (2)');
  await trash.locator('summary').click();
  await trash.getByTestId('scene-takes-trash-restore').nth(1).click();
  await expect(takes).toHaveCount(1);
  await expect(takes.nth(0)).toHaveAttribute('data-kept', 'true');
  await trash.getByTestId('scene-takes-trash-restore').click();
  await expect(takes).toHaveCount(2);
  await expect(takes.nth(0)).toHaveAttribute('data-kept', 'true');
  await expect(trash).toHaveCount(0);
  // And still there after a reload (the removal tombstones are for the old ids).
  await page.reload();
  await expect(takes).toHaveCount(2, { timeout: 60_000 });
});

// A board with no short (its short deleted on Script: opening Short doesn't make another) still
// gets a copy. A short's moment opens as its own Scene (next test).
test('Open as Scene from a board with no short copies its shot and take', async ({ page }) => {
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        stillsCharacterId: CAST,
        shortLinkedFor: [CAST],
        isolateSubject: false,
        dayMood: 'everyday',
        slots: ['morning', 'afternoon', 'evening', 'night'].map(id => ({
          id,
          label: id[0]!.toUpperCase() + id.slice(1),
          location: id === 'evening' ? 'rooftop bar' : 'small kitchen',
          sceneHints: id === 'evening' ? 'laughing at the rail' : 'making coffee',
        })),
        stills: [
          { slotId: 'evening', promptId: 'day-evening', imageUrl: '/icon.svg', status: 'completed' },
        ],
      },
    },
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openDaySlotSheet(page, 'evening');
  await page.getByTestId('day-slot-open-as-scene').click();

  await expect(page).toHaveURL(/\/scene/, { timeout: 60_000 });
  await expect(page.getByTestId('scene-name')).toHaveValue('Shot 1', { timeout: 60_000 });
  await expect(page.getByTestId('day-slot-location')).toHaveValue('rooftop bar');
  await expect(page.getByTestId('day-slot-beat')).toHaveValue('laughing at the rail');
  await expect(page.getByTestId('scene-time-evening')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('scene-take')).toHaveCount(1);
});

// Scene brief item 3 (2026-12-03): a short's moment opens as its own Scene — the one its short
// keeps for the card, the same takes and kept take — not a copy.
test("Open as Scene on a short's moment opens its own Scene, not a copy", async ({ page }) => {
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        stillsCharacterId: CAST,
        isolateSubject: false,
        dayMood: 'everyday',
        slots: [
          { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
          { id: 'evening', label: 'Evening', location: 'rooftop bar', sceneHints: 'laughing at the rail' },
        ],
        stills: [{ slotId: 'evening', promptId: 'day-evening', imageUrl: '/icon.svg', status: 'completed' }],
      },
    },
  }, { once: true });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  // Its short is made as Short opens (every short has its script).
  await expect(page.getByTestId('day-short-sync')).toBeVisible({ timeout: 60_000 });
  const own = async () => {
    const tool = JSON.parse((await storedSceneTool(page)) || '{}') as {
      scenes?: Array<{ id: string; fromDaySlot?: string; castId: string }>;
    };
    const mine = (tool.scenes ?? []).filter(scene => scene.castId === CAST);
    return { count: mine.length, evening: mine.find(scene => scene.fromDaySlot === 'evening')?.id ?? '' };
  };
  await expect.poll(async () => (await own()).evening, { timeout: 30_000 }).not.toBe('');
  const before = await own();
  await openDaySlotSheet(page, 'evening');
  await page.getByTestId('day-slot-open-as-scene').click();
  await expect(page).toHaveURL(new RegExp(`/scene\\?.*scene=${before.evening}`), { timeout: 60_000 });
  await expect(page.getByTestId('day-slot-location')).toHaveValue('rooftop bar', { timeout: 60_000 });
  // Its take is the moment's (the still kept on it), and no Scene was copied.
  await expect(page.getByTestId('scene-take')).toHaveCount(1);
  expect((await own()).count).toBe(before.count);
});

// The script-driven Short: a Day's moments copied into a script with a Scene each, the still its
// kept take — the Day left as it is — and opened on the Scene page.
test('This Day as a script: a scene per moment, its still kept, the Day unchanged', async ({ page }) => {
  // Three page loads and four routes (Short, Script, Short, Cut): over a minute on a cold dev server.
  test.setTimeout(180_000);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        slots: [
          { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee', line: 'Coffee first.' },
          { id: 'afternoon', label: 'Afternoon' },
          { id: 'evening', label: 'Evening', location: 'rooftop bar', sceneHints: 'laughing at the rail' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
        ],
        stills: [{ slotId: 'evening', promptId: 'day-evening', imageUrl: '/icon.svg', status: 'completed' }],
      },
    },
  }, { once: true });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await clickShortOptionUntilAt(page, 'day-as-short', /\/script\?.*script=/);
  const reading = page.getByTestId('script-reading');
  await expect(reading).toBeVisible({ timeout: 60_000 });
  await expect(reading).toContainText('SMALL KITCHEN');
  await expect(reading).toContainText('ROOFTOP BAR');
  const tool = JSON.parse((await storedSceneTool(page)) || '{}') as {
    scripts?: Array<{ id: string; name: string; shots?: unknown[]; castMap?: Record<string, string> }>;
    scenes?: Array<{ fromScript?: { scriptId: string }; fromDaySlot?: string; keptTakeId?: string; takes: unknown[] }>;
  };
  const script = tool.scripts?.find(entry => entry.name === 'Scene Cast’s short');
  expect(script, JSON.stringify(tool.scripts?.map(entry => entry.name))).toBeTruthy();
  // Three moments (the empty afternoon is left out), a shot and a Scene each.
  expect(script!.shots).toHaveLength(3);
  expect(script!.castMap?.['SCENE CAST']).toBe(CAST);
  const made = (tool.scenes ?? []).filter(scene => scene.fromScript?.scriptId === script!.id);
  expect(made.map(scene => scene.fromDaySlot)).toEqual(['morning', 'evening', 'night']);
  expect(made[1]!.keptTakeId).toBe('day-evening');
  expect(made[0]!.takes).toHaveLength(0);
  // The Day is as it was.
  await gotoStable(page, `/day?character=${CAST}`);
  await expect(page.getByTestId('day-progress-scene-evening').first()).toContainText('laughing', { timeout: 30_000 });
  // Its one short: Short options' first item opens it again — no second copy.
  await openShortOptions(page);
  const firstOption = page.getByTestId('day-short-options-panel').getByRole('menuitem').first();
  await expect(firstOption).toHaveAttribute('data-testid', 'day-as-short');
  await expect(page.getByTestId('day-as-short').first()).toHaveText('Its script →');
  // Cut this short: Cut on its Scenes only.
  await expect(page.getByTestId('day-cut-short').first()).toHaveAttribute(
    'href',
    new RegExp(`^/cut\\?from=scenes&character=${CAST}&script=${script!.id}$`)
  );
  // After a page load: a click before hydration is lost, so click until it opens.
  await clickShortOptionUntilAt(page, 'day-as-short', new RegExp(`script=${script!.id}`));
  const again = JSON.parse((await storedSceneTool(page)) || '{}') as typeof tool;
  expect(again.scripts?.filter(entry => entry.name === 'Scene Cast’s short')).toHaveLength(1);
  expect((again.scenes ?? []).filter(scene => scene.fromScript?.scriptId === script!.id)).toHaveLength(3);

  // Cut on its script only: the short's kept one (the evening) and cards for the two moments not
  // rendered yet — not the Cast's other Scenes.
  await gotoStable(page, `/cut?from=scenes&character=${CAST}&script=${script!.id}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-scenes-script')).toContainText('Scene Cast’s short', { timeout: 60_000 });
  await expect(page.getByTestId('cut-source-scenes')).toContainText('3 shots');
  await page.getByTestId('cut-scenes-script-all').click();
  await expect(page.getByTestId('cut-scenes-script')).toHaveCount(0);
});

// A finished short's run opens Cut with router.push and autocut (SceneScriptAndRun), not a page
// load: Cut must still take ?script= and show that short's Scenes only, not the Cast's earlier
// shorts' (checked 2026-11-13 while tracing "Cut mixes in earlier shorts").
test('a short sent to Cut by the router shows its own Scenes only', async ({ page }) => {
  test.setTimeout(240_000);
  const older = sceneWithTakes().scenes[0]!;
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          scenes: [
            {
              ...older,
              id: 'scene-older-short',
              name: 'An earlier short',
              keptTakeId: 'take-2',
              fromScript: { scriptId: 'script-older', sceneId: 'int-kitchen', shotId: 'int-kitchen~1' },
            },
          ],
        },
        day: {
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          slots: [
            { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
            { id: 'evening', label: 'Evening', location: 'rooftop bar', sceneHints: 'laughing at the rail' },
          ],
          stills: [{ slotId: 'evening', promptId: 'day-evening', imageUrl: '/icon.svg', status: 'completed' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await clickShortOptionUntilAt(page, 'day-as-short', /\/script\?.*script=/);
  await expect(page.getByTestId('script-reading')).toBeVisible({ timeout: 60_000 });
  const tool = JSON.parse((await storedSceneTool(page)) || '{}') as {
    scripts?: Array<{ id: string; name: string }>;
  };
  const script = tool.scripts?.find(entry => entry.name === 'Scene Cast’s short');
  expect(script, JSON.stringify(tool.scripts?.map(entry => entry.name))).toBeTruthy();

  // Back on Short, then to Cut the way the run goes there: the router, not a page load.
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const to = `/cut?from=scenes&character=${CAST}&script=${script!.id}&autocut=1`;
  // Next's own router (window.next in a build, window.nd under next dev): what router.push uses.
  await page.waitForFunction(() => {
    const w = window as unknown as { next?: { router?: unknown }; nd?: { router?: unknown } };
    return Boolean(w.next?.router ?? w.nd?.router);
  });
  // Once, on a settled page: a second push while /cut still compiles cancels the first.
  await expect(page.getByTestId('day-short-options-trigger').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(3000);
  await page.evaluate(url => {
    type Router = { push: (href: string) => void };
    const w = window as unknown as { next?: { router?: Router }; nd?: { router?: Router } };
    (w.next?.router ?? w.nd?.router)!.push(url);
  }, to);
  await expect(page).toHaveURL(new RegExp(`/cut\\?.*script=${script!.id}`), { timeout: 150_000 });
  await expect(page.getByTestId('cut-scenes-script')).toContainText('Scene Cast’s short', {
    timeout: 60_000,
  });
  // The short's one kept Scene (the evening) and a card for its other moment — not the earlier
  // short's too.
  await expect(page.getByTestId('cut-source-scenes')).toContainText('2 shots');
});

// The board on the script road: a Day with a short and the short stay one — the short's kept
// takes come back as the board's stills, and the board's edits go into the short's Scenes.
test('Short and its short stay in step: kept takes back, beats out', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          stillsCharacterId: CAST,
          isolateSubject: false,
          dayMood: 'everyday',
          slots: [
            { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
            { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reading on a bench' },
            { id: 'evening', label: 'Evening', location: 'rooftop bar', sceneHints: 'laughing at the rail' },
            { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
          ],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await clickShortOptionUntilAt(page, 'day-as-short', /\/script\?.*script=/);
  await expect(page.getByTestId('script-reading')).toBeVisible({ timeout: 60_000 });

  // On Scene, the night's Scene gets a take, kept (as a run would) — written with no app page open.
  await editStoredTools(page, tools => {
    const scenes = tools.scene!.scenes as Array<Record<string, unknown>>;
    const night = scenes.find(scene => scene.fromDaySlot === 'night')!;
    night.takes = [{ id: 'night-take', promptId: 'night-take', imageUrl: '/icon.svg', at: Date.now() }];
    night.keptTakeId = 'night-take';
  });

  // Back on Short: the night shows that take, and the line says they're in step.
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-short-sync').first()).toContainText('stay in step', { timeout: 30_000 });
  const dayStills = async () =>
    page.evaluate(
      () =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onsuccess = () => {
            const db = request.result;
            const get = db.transaction('kv', 'readonly').objectStore('kv').get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              db.close();
              const tools = get.result?.value?.tools ?? {};
              type Take = { id: string; promptId?: string };
              const scene = (tools.scene?.scenes ?? []).find((entry: { fromDaySlot?: string }) => entry.fromDaySlot === 'night') as
                | { keptTakeId?: string; takes?: Take[]; slot?: { sceneHints?: string } }
                | undefined;
              const stored = (tools.day?.stills ?? []).find((still: { slotId: string }) => still.slotId === 'night') as
                | { promptId?: string; fromTake?: string }
                | undefined;
              // The board's still as it reads it: stored, or stored as the take of its Scene it is
              // (`fromTake`: a slim card's still that is exactly that take; Step 5f).
              const ofTake = scene?.takes?.find(take => take.id === stored?.fromTake)?.promptId;
              resolve(
                JSON.stringify({
                  night: stored?.promptId ?? ofTake ?? null,
                  beat: scene?.slot?.sceneHints ?? null,
                  form: stored?.fromTake ? 'take' : stored ? 'still' : 'none',
                })
              );
            };
          };
        })
    );
  await expect.poll(dayStills, { timeout: 30_000 }).toContain('"night":"night-take"');
  // Stored as the take it is (Step 5f): the board's card slim, its still its Scene's take.
  await expect.poll(dayStills, { timeout: 20_000 }).toContain('"form":"take"');

  // The board's edit goes into the short: the night's beat, a moment later.
  await openDaySlotSheet(page, 'night');
  await page.getByTestId('day-slot-sheet').getByTestId('day-slot-beat').fill('asleep over the book');
  await closeDaySheets(page);
  await expect.poll(dayStills, { timeout: 30_000 }).toContain('"beat":"asleep over the book"');
  // The kept take survives the sync.
  expect(await dayStills()).toContain('"night":"night-take"');

  // In Cut once: the short plays as its script (Scene brief item 4) — no Short source beside it.
  await gotoStable(page, `/cut?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-source-scenes')).toHaveAttribute('aria-checked', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('cut-source-day')).toHaveCount(0);
  await expect(page.getByTestId('cut-scripts').locator('[aria-checked="true"]').first()).toBeVisible();
});

// Any number of moments on the board (2–12): the one-tap lengths, then − and + in between and
// past them — a 9-moment Day has a third morning; its plans kept as it grows and shrinks.
test('Short’s board takes any number of moments, 2 to 12', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        slots: [{ id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' }],
      },
    },
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const more = page.getByTestId('day-length-more').first();
  await expect(more).toBeVisible({ timeout: 30_000 });
  // Four to nine, a moment at a time (retried: a tap before the page hydrates does nothing).
  for (const n of [5, 6, 7, 8, 9]) {
    await expect(async () => {
      if ((await page.locator('[data-testid^="day-progress-edit-"]').count()) < n) await more.click();
      await expect(page.locator('[data-testid^="day-progress-edit-"]')).toHaveCount(n, { timeout: 3000 });
    }).toPass({ timeout: 30_000 });
  }
  await expect(page.getByTestId('day-length-count').first()).toHaveText('9');
  await expect(page.getByTestId('day-progress-edit-morning-3').first()).toBeAttached();
  await page.getByTestId('day-length-less').first().click();
  await expect(page.locator('[data-testid^="day-progress-edit-"]')).toHaveCount(8);
  await expect(page.getByTestId('day-progress-edit-morning-3')).toHaveCount(0);
  // The morning's plan stayed through it all.
  await openDaySlotSheet(page, 'morning');
  await expect(page.getByTestId('day-slot-sheet').getByTestId('day-slot-beat')).toHaveValue('making coffee');
});

// Adult writing goes to the script writer only where the server allows adult content: refused
// without the server's setting; with it (an install that has it on), the writer offers Adult.
test('adult writing: refused without the server’s adult setting, offered with it', async ({ page }) => {
  const response = await page.request.post('/api/script-episode', {
    data: { step: 'outline', premise: 'x', lead: 'Mara', cast: [], minutes: 5, adult: true },
  });
  if (response.status() === 403) {
    expect(((await response.json()) as { error?: string }).error).toContain('Adult writing is off');
    return;
  }
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: sceneWithTakes() },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-write-episode').click({ timeout: 60_000 });
  const adult = page.getByTestId('episode-writer').getByTestId('episode-adult');
  await expect(adult).toBeVisible({ timeout: 30_000 });
  await expect(adult).not.toBeChecked();
});

// A short's run that can still go renders on Short (2026-11-08): its controls, how far it got.
test('Short shows its short’s run here: how far, paused, with Resume', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        slots: [{ id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' }],
        shortLink: { castId: CAST, scriptId: 'script-short', fingerprint: '', syncedAt: 0 },
      },
      scene: {
        run: {
          id: 'run-short',
          castId: CAST,
          scriptId: 'script-short',
          label: 'Her day',
          items: [
            { sceneId: 'a', include: true },
            { sceneId: 'b', include: true },
            { sceneId: 'c', include: false },
          ],
          outcomes: { a: 'landed' },
          maxTakes: 4,
          maxMinutes: 60,
          skipKept: true,
          state: 'paused',
          position: 1,
          log: [],
          createdAt: 1,
          updatedAt: 1,
        },
      },
    },
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const here = page.getByTestId('day-short-run-here').first();
  await expect(here).toContainText('Paused', { timeout: 30_000 });
  await expect(here.getByTestId('scene-run-start')).toBeVisible();
  await expect(page.getByTestId('day-short-run')).toHaveCount(0);
});

// A paused server run says, next to Resume, that changes made while it is paused apply when it is
// started again (settings-parity C8): Resume picks it up as the server saved it.
test('a paused server run says changes made while paused apply when it is started again', async ({ page }) => {
  await isolateServerStorage(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        run: {
          id: 'run-paused-c8',
          castId: CAST,
          label: 'Paused run',
          items: [{ sceneId: 'scene-e2e', include: true }],
          maxTakes: 4,
          maxMinutes: 60,
          skipKept: false,
          onServer: true,
          state: 'paused',
          position: 0,
          log: [],
          createdAt: 1,
          updatedAt: 1,
        },
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const controls = page.getByTestId('scene-run-controls').first();
  await expect(controls.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'paused', {
    timeout: 60_000,
  });
  await expect(controls.getByTestId('scene-run-start')).toHaveText('Resume');
  await expect(controls.getByTestId('scene-run-paused-changes')).toHaveText(
    'Changes made while paused apply when you start the run again.'
  );
});

// Archive and Save as a file (Script brief item 7): Save as a file downloads the whole script and
// changes nothing; Archive keeps it in the app, off the list, and Restore brings it back — the same
// script; Import a script with the file brings it back too, the same id.
test('a script archived in the app is restored, and its file imports as the same script', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-import').click({ timeout: 60_000 });
  await page.getByTestId('script-import-text').fill('Title: Her Day\n\nINT. CAFE - DAY\n\nShe sits by the window.\n');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toContainText('CAFE');
  const scripts = async () =>
    (JSON.parse((await storedSceneTool(page)) || '{}').scripts ?? []) as Array<{ id: string; name: string }>;
  await expect.poll(async () => (await scripts()).map(entry => entry.name)).toEqual(['Her Day']);
  const id = (await scripts())[0]!.id;

  const download = page.waitForEvent('download');
  await page.getByTestId('script-save-file').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('Her-Day.castcut-script.json');
  const path = await file.path();
  await expect(page.getByTestId('script-shelf-note')).toContainText('is saved as Her-Day.castcut-script.json');
  expect((await scripts()).length).toBe(1);

  // Archived in the app: off the list, listed under Archived scripts — kept across a reload.
  await page.getByTestId('script-archive').click();
  await expect(page.getByTestId('script-shelf-note')).toContainText('is archived');
  await expect.poll(async () => (await scripts()).length).toBe(0);
  await page.reload();
  await dismissBlockingOverlays(page);
  const archivedRow = page.getByTestId(`script-archived-${id}`);
  await page.getByTestId('script-archived').locator('summary').click({ timeout: 60_000 });
  await expect(archivedRow).toContainText('Her Day');
  await expect(archivedRow).toContainText('1 scene');
  expect((await scripts()).length).toBe(0);
  await page.getByTestId(`script-restore-${id}`).click();
  await expect(page.getByTestId('script-shelf-note')).toContainText('is back');
  await expect.poll(async () => (await scripts()).map(entry => `${entry.id}|${entry.name}`)).toEqual([`${id}|Her Day`]);
  await expect(page.getByTestId('script-archived')).toHaveCount(0);

  // The file brings back the same script (already on the list: still one).
  await page.getByTestId('script-import').click();
  await page.getByTestId('script-import-file').setInputFiles(path);
  await expect(page.getByTestId('script-shelf-note')).toContainText('is back');
  await expect.poll(async () => (await scripts()).map(entry => `${entry.id}|${entry.name}`)).toEqual([`${id}|Her Day`]);
  await expect(page.getByTestId('script-reading')).toContainText('CAFE');
});

// A Cast keeps 24 scripts on its list besides the ones its Scenes use (12 until Script brief item
// 7): a short's script never counts or goes, and the one making room for a 25th is archived in the
// app — asked first, never deleted or quietly hidden.
test("the scripts a Cast keeps don't count a short's; the oldest is archived for room, never dropped", async ({ page }) => {
  const script = (id: string, n: number) => ({
    id,
    castId: CAST,
    name: `Draft ${id}`,
    source: `INT. ROOM ${n} - DAY\n\nShe reads.\n`,
    createdAt: n,
    updatedAt: n,
  });
  // The short's script is the oldest: before, a 13th hid it.
  const plain = Array.from({ length: 24 }, (_, i) => script(`plain-${i}`, 10 + i));
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          isolateSubject: false,
          scripts: [script('short-old', 1), ...plain],
          scenes: [
            {
              id: 'short-old-morning',
              castId: CAST,
              name: 'Room',
              slot: { id: 'morning', label: 'Morning', location: 'room', sceneHints: 'reads' },
              dayMood: 'everyday',
              takes: [],
              fromDaySlot: 'morning',
              fromScript: { scriptId: 'short-old', sceneId: 'int-room-1-day', shotId: 'int-room-1-day-moment' },
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await openScriptPage(page);
  // All twenty-five are there (the short's too).
  await expect(page.getByTestId('script-open-short-old')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('script-open-plain-0')).toBeVisible();
  await page.getByTestId('script-import').click();
  await page.getByTestId('script-import-text').fill('Title: Newest\n\nINT. CAFE - DAY\n\nShe waits.\n');
  await page.getByTestId('script-keep').click();
  // Asked first, and the one named is the oldest draft no Scene uses — not the short's.
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toContainText('“Draft plain-0”');
  await expect(dialog).toContainText('Archived scripts');
  await page.getByTestId('confirm-dialog-confirm').click();
  const kept = async () => {
    const list = (JSON.parse((await storedSceneTool(page)) || '{}').scripts ?? []) as Array<{ id: string; name: string }>;
    const ids = new Set(list.map(entry => entry.id));
    return `${list.length}|${ids.has('short-old')}|${ids.has('plain-0')}|${list.some(entry => entry.name === 'Newest')}`;
  };
  // Twenty-five: twenty-three drafts, the new one and the short's; Draft plain-0 archived.
  await expect.poll(kept, { timeout: 15_000 }).toBe('25|true|false|true');
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('script-open-short-old')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('script-open-plain-0')).toHaveCount(0);
  // Kept in the app, not deleted.
  await expect(page.getByTestId('script-archived-plain-0')).toBeAttached({ timeout: 30_000 });
});

// A series: Write the next one opens the writer going on from a script — how it ended, as many
// scenes — and the Day's short has the same as "Its next short →".
test('Write the next one: the writer goes on from the script', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-import').click({ timeout: 60_000 });
  await page
    .getByTestId('script-import-text')
    .fill('Title: Her Day\n\nINT. KITCHEN - MORNING\n\nShe pours coffee.\n\nEXT. PIER - NIGHT\n\nSCENE CAST\nTomorrow, then.\n');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toContainText('PIER');
  await page.getByTestId('script-write-next').click();
  const sheet = page.getByTestId('episode-writer');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('episode-premise')).toHaveValue(/^The next episode after “Her Day”\./);
  await expect(sheet.getByTestId('episode-premise')).toHaveValue(/SCENE CAST: Tomorrow, then\./);
  await expect(sheet.getByTestId('episode-scenes')).toHaveValue('2');
});

// Every clothed mood writes a short: Sport has no Write the day, but Make it a short carries its
// tone and mood to the writer, and the script keeps the mood for its Scenes.
test('Make it a short in Sport: the mood goes with the script', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day: { stillsCharacterId: CAST, dayMood: 'sport' }, scene: sceneWithTakes() },
  });
  await routeScriptEpisode(page, async route => {
    const sent = route.request().postDataJSON() as { step: string; index?: number; outline?: { scenes: { heading: string }[] } };
    // The story bible (Script brief item 1): drafted after the outline.
    if ((sent as { step: string }).step === 'bible') return route.fulfill({ json: { people: 'NORA — dry, few words.', open: 'Who sent the letter?' } });
    if ((sent as { step: string }).step === 'read') return route.fulfill({ json: { text: 'NO NOTES' } });
    // The story-so-far note after each scene (2026-11-08): nothing to add here.
    if (sent.step === 'note') return route.fulfill({ json: { text: '' } });
    // Check each scene's rewrite (a scene with script notes): the scene back as it was.
    if (sent.step === 'revise') return route.fulfill({ json: { text: (sent as { scene?: string }).scene ?? '' } });
    // The editor's read (2026-11-10): no notes.
    if (sent.step === 'critique') return route.fulfill({ json: { notes: [] } });
    if (sent.step === 'outline') {
      await route.fulfill({
        json: {
          outline: {
            title: 'Final Whistle',
            logline: 'One last match.',
            scenes: [
              { heading: 'EXT. PITCH - DAY', summary: 'Warm-up.', who: [] },
              { heading: 'INT. LOCKER ROOM - EVENING', summary: 'After.', who: [] },
            ],
          },
        },
      });
      return;
    }
    await route.fulfill({ json: { text: `${sent.outline!.scenes[sent.index!]!.heading}\n\nShe laces her boots.\n` } });
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  // Sport writes its moments too now (Write it beside Write it as a script).
  await expect(page.getByTestId('day-idea-write').first()).toBeVisible();
  // Typed before the page settles, the text is wiped: type, open, until Script opens.
  await expect(async () => {
    if (!/\/script\?/.test(page.url())) {
      await input.fill('the last match of the season');
      await page.getByTestId('day-idea-short').first().click({ timeout: 2000 });
    }
    await expect(page).toHaveURL(/\/script\?/, { timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  const sheet = page.getByTestId('episode-writer');
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  await expect(sheet.getByTestId('episode-tone')).toHaveValue(/sport/);
  await sheet.getByTestId('episode-write-outline').click();
  await sheet.getByTestId('episode-write-scenes').click();
  await sheet.getByTestId('episode-use').click();
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toContainText('PITCH');
  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}') as { scripts?: Array<{ name: string; mood?: string }> };
      return tool.scripts?.find(entry => entry.name === 'Final Whistle')?.mood ?? '';
    })
    .toBe('sport');
});

// Make the short: the Day as a script and its run started — the moments without a kept still
// rendered one at a time, the best take kept, then the cut. Never over a run already going.
test('Render the short: Short’s moments run here on Short, the kept ones left out', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  const day = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
      { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reading on a bench' },
      { id: 'evening', label: 'Evening', location: 'rooftop bar', sceneHints: 'laughing at the rail' },
      { id: 'night', label: 'Night' },
    ],
    stills: [{ slotId: 'morning', promptId: 'day-morning', imageUrl: '/icon.svg', status: 'completed' }],
  };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day, scene: { run: { id: 'run-other', castId: CAST, label: 'Another script', items: [], state: 'paused', position: 0, maxTakes: 4, maxMinutes: 30, skipKept: true, log: [], createdAt: 1, updatedAt: 1 } } },
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('day-make-short').first().click({ timeout: 30_000 });
  // A paused run on Scene is left alone.
  await expect(page.getByTestId('day-as-short-error').first()).toContainText('paused on Shot');
  await expect(page).toHaveURL(/\/day/);

  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { day, scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  // Its clips: the moments with a line (a talking clip each), after the stills.
  await page.getByTestId('day-make-short-animate').first().selectOption('lines');
  // It renders here, on Short (2026-11-08): the run's controls show on the page.
  await expect(async () => {
    await page.getByTestId('day-make-short').first().click({ timeout: 10_000 });
    await expect(page.getByTestId('day-short-run-here').first()).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page).toHaveURL(/\/day/);
  await expect
    .poll(
      async () => {
        const tool = JSON.parse((await storedSceneTool(page)) || '{}');
        const run = tool.run ?? {};
        return [
          run.state,
          (run.items ?? []).filter((item: { include: boolean }) => item.include).length,
          (run.items ?? []).length,
          run.auto?.keep && run.auto?.cutWhenDone && run.auto?.animate && run.auto?.animateOnly,
          run.onServer === true,
        ].join('|');
      },
      { timeout: 60_000 }
    )
    // Three moments (the empty night left out); the morning's still is kept, so two render — on
    // the server, which takes the run (its ComfyUI here is no ComfyUI: it pauses on it soon).
    .toMatch(/^(running|paused)\|2\|3\|lines\|true$/);
  const runId = JSON.parse((await storedSceneTool(page)) || '{}').run?.id as string;
  // The server took it: it is rendering it, or wrote what it did.
  await expect
    .poll(
      async () => {
        const answer = (await (
          await page.request.get(`/api/scene-runs/server?runId=${runId}`)
        ).json()) as { active?: boolean; patches?: unknown[] };
        return Boolean(answer.active || answer.patches?.length);
      },
      { timeout: 60_000 }
    )
    .toBe(true);
  expect(queued.length, 'the page queues nothing of the run').toBe(0);
  await expect(page).not.toHaveURL(/start=/);
  await page.request.post('/api/scene-runs/server', { data: { runId, action: 'cancel' } });
});

test('Short’s review before animating: the animatic first, the estimate, moments left as stills', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const fake = await startFakeComfyUi({ renderMs: 600 });
  await allowOnTestServer(page, fake.url);
  try {
    const day = {
      stillsCharacterId: CAST,
      dayMood: 'everyday',
      slots: [
        { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee', line: 'Did you sleep?' },
        { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reading on a bench' },
      ],
      stills: [],
    };
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: cast,
        comfyUi: { apiUrl: fake.url },
        tools: { day, scene: { isolateSubject: false } },
      },
      { once: true }
    );
    await gotoStable(page, `/day?character=${CAST}`);
    await dismissBlockingOverlays(page);
    // Stills first (the default now).
    await expect(page.getByTestId('day-make-short-animate').first()).toHaveValue('none');
    await expect(async () => {
      await page.getByTestId('day-make-short').first().click({ timeout: 10_000 });
      await expect(page.getByTestId('day-short-run-here').first()).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 90_000 });
    // Rendered, the stills are cut (Cut opens by itself), and Short is opened again.
    await expect(page).toHaveURL(/\/cut\?/, { timeout: 180_000 });
    await gotoStable(page, `/day?character=${CAST}`);
    await dismissBlockingOverlays(page);
    const review = page.getByTestId('day-short-animatic').first();
    await expect(review).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('day-short-animatic-watch').first()).toHaveAttribute(
      'href',
      /\/cut\?from=scenes&.*readLines=1/
    );
    // The lines (one clip) and every moment (two), with a time each.
    await expect(page.getByTestId('day-short-animate-estimate').first()).toContainText(
      /about .+ for the lines \(1 clip\), about .+ for every moment \(2 clips\)/
    );
    // The afternoon stays a still: one shot animated.
    await page.getByTestId('day-short-animate-moment-afternoon').first().uncheck();
    await expect(page.getByTestId('day-short-animate-go').first()).toHaveText(/Animate 1 shot/);
    await page.getByTestId('day-short-animate-go').first().click();
    await expect
      .poll(async () => {
        const tool = JSON.parse((await storedSceneTool(page)) || '{}');
        const run = tool.run ?? {};
        return [
          run.onServer === true,
          run.auto?.animate === true,
          run.skipKept === true,
          (run.items ?? []).length,
        ].join('|');
      }, { timeout: 30_000 })
      .toBe('true|true|true|1');
    const runId = JSON.parse((await storedSceneTool(page)) || '{}').run?.id as string;
    await page.request.post('/api/scene-runs/server', { data: { runId, action: 'cancel' } });
  } finally {
    await fake.close();
  }
});

test('Render the short goes on with Short closed; opened again, it shows the run and cuts the short', async ({
  page,
}) => {
  test.setTimeout(360_000);
  const fake = await startFakeComfyUi({ renderMs: 800 });
  await allowOnTestServer(page, fake.url);
  try {
    const day = {
      stillsCharacterId: CAST,
      dayMood: 'everyday',
      slots: [
        {
          id: 'morning',
          label: 'Morning',
          location: 'small kitchen',
          sceneHints: 'making coffee',
          line: 'Did you sleep at all?',
        },
        {
          id: 'afternoon',
          label: 'Afternoon',
          location: 'park',
          sceneHints: 'reading on a bench',
          line: 'I could stay here all day.',
        },
      ],
      stills: [],
    };
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: cast,
        comfyUi: { apiUrl: fake.url },
        tools: { day, scene: { isolateSubject: false } },
      },
      { once: true }
    );
    await gotoStable(page, `/day?character=${CAST}`);
    await dismissBlockingOverlays(page);
    // The lines animated: each kept take gets its clip on the server (the fake ComfyUI answers a
    // clip job with a picture, which is filed as its clip all the same).
    await page.getByTestId('day-make-short-animate').first().selectOption('lines');
    await expect(async () => {
      await page.getByTestId('day-make-short').first().click({ timeout: 10_000 });
      await expect(page.getByTestId('day-short-run-here').first()).toBeVisible({ timeout: 10_000 });
    }).toPass({ timeout: 90_000 });
    await expect
      .poll(async () => JSON.parse((await storedSceneTool(page)) || '{}').run?.onServer === true, {
        timeout: 60_000,
      })
      .toBe(true);
    const runId = JSON.parse((await storedSceneTool(page)) || '{}').run?.id as string;
    // The page hands it over (its bundle, then start): closed before that, it starts when Short
    // opens again (it resumes by itself); here it waits for the server to hold it.
    await expect
      .poll(
        async () =>
          ((await (await page.request.get(`/api/scene-runs/server?runId=${runId}`)).json()) as {
            active?: boolean;
          }).active,
        { timeout: 60_000 }
      )
      .toBe(true);

    // Short closes; the server renders the short.
    await page.goto('/manifest.json');
    await expect
      .poll(
        async () => {
          const answer = (await (
            await page.request.get(`/api/scene-runs/server?runId=${runId}`)
          ).json()) as { patches?: Array<{ patch: { run?: { state?: string } } }> };
          return answer.patches?.at(-1)?.patch.run?.state ?? '';
        },
        { timeout: 180_000, intervals: [2000] }
      )
      .toBe('done');
    expect(fake.jobs.filter(job => !/outfit try-on/i.test(job.text)).length).toBe(4);

    // Opened again: Short catches up with the server — and, the short done, Cut cuts it.
    await gotoStable(page, `/day?character=${CAST}`);
    await expect(page).toHaveURL(/\/cut\?from=scenes&character=[^&]+&script=/, { timeout: 90_000 });
    // (Cut's autopilot then cuts it; this fake ComfyUI's clips are pictures, so the cut itself
    // is not waited for here — the stills-only test of that is "a run rendered on the server…".)
    const tool = JSON.parse((await storedSceneTool(page)) || '{}');
    expect(tool.run?.state).toBe('done');
    const kept = (tool.scenes ?? []).flatMap(
      (scene: { keptTakeId?: string; takes: Array<{ id: string; clipUrl?: string }> }) =>
        scene.takes.filter(take => take.id === scene.keptTakeId)
    );
    expect(kept.length).toBe(2);
    // Caught up in one go, each kept take keeps its clip (the second's patch wrote over the
    // first's before: live, 2026-12-03).
    expect(kept.filter((take: { clipUrl?: string }) => take.clipUrl).length).toBe(2);
  } finally {
    await fake.close();
  }
});

/** Horizontal overflow (px) of the page, and what sticks out (outside any scrolling strip). */
async function horizontalOverflow(page: Page): Promise<{ over: number; wide: string[] }> {
  return page.evaluate(() => {
    const over = document.documentElement.scrollWidth - window.innerWidth;
    const wide = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter(el => {
        const box = el.getBoundingClientRect();
        if (!box.width || box.right <= window.innerWidth + 1) return false;
        for (let p = el.parentElement; p; p = p.parentElement) {
          if (/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX)) return false;
        }
        return true;
      })
      .slice(0, 8)
      .map(el => `${el.tagName}[${el.dataset.testid ?? ''}] →${Math.round(el.getBoundingClientRect().right)}`);
    return { over, wide };
  });
}

/** Of these bars, the ones whose own background lets what is behind them show (alpha < 1). */
async function translucentBars(page: Page, testIds: string[]): Promise<string[]> {
  return page.evaluate(
    ids =>
      ids.flatMap(id => {
        const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!el) return [`no ${id}`];
        const color = getComputedStyle(el).backgroundColor;
        const parts = (color.match(/\(([^)]*)\)/)?.[1] ?? '').split(/[\s,/]+/).filter(Boolean);
        const alpha = parts.length > 3 ? Number(parts[3]) : color.startsWith('rgb') ? 1 : 0;
        return alpha >= 1 ? [] : [`${id}: ${color}`];
      }),
    testIds
  );
}

/** Visible controls in `selector` smaller than 44 × 44 px (a phone tap target). */
async function smallTapTargets(page: Page, selector: string): Promise<string[]> {
  return page.evaluate(root => {
    const scope = document.querySelector(root);
    if (!scope) return [`no ${root}`];
    const controls: HTMLElement[] = [
      ...scope.querySelectorAll<HTMLElement>(
        'button, a[href], select, input:not([type=hidden]):not(.sr-only), textarea, [role=radio]'
      ),
    ];
    return controls
      // A checkbox is tapped through its label.
      .map(el => (el.matches('input') && el.closest('label')) || el)
      .filter(el => {
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') return false;
        return box.height < 44 || box.width < 44;
      })
      .map(el => {
        const box = el.getBoundingClientRect();
        const name = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24);
        return `${el.tagName}[${el.dataset.testid ?? ''}] "${name}" ${Math.round(box.width)}×${Math.round(box.height)}`;
      });
  }, selector);
}

for (const [width, height] of [
  [360, 780],
  [390, 844],
  [430, 932],
  [844, 390],
] as const) {
  test(`phone ${width}×${height}: its own layout — fits, 44 px targets, sheets, Queue in reach`, async ({
    browser,
  }) => {
    // A phone: touch, mobile viewport.
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      storageState: undefined,
    });
    const page = await context.newPage();
    await isolateServerStorage(page);
    await ensureAuthenticated(page);
    await stubComfyQueue(page);
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: sceneWithTakes() },
    });
    await gotoStable(page, `/m/scene?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-phone')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
    // Not the desk page in the phone shell.
    await expect(page.getByTestId('scene-plan-bar')).toHaveCount(0);
    await expect(page.getByTestId('scene-shot-summary')).toBeVisible();

    const { over, wide } = await horizontalOverflow(page);
    expect(over, wide.join('\n')).toBeLessThanOrEqual(1);
    // Scene's own controls (the shell and the get-started card are other pages' too).
    for (const root of [
      '[data-testid="scene-list"]',
      '[data-testid="scene-shot"]',
      '[data-testid="scene-take-list"]',
      '[data-testid="scene-shot-summary"]',
      '[data-testid="scene-move"]',
      '[data-testid="scene-action-bar"]',
    ]) {
      expect(await smallTapTargets(page, root), root).toEqual([]);
    }
    // Each summary row reads label | value | ›: the label starts inside the card, left-aligned
    // (a long value used to centre the row and push "Shot" off the left edge at 360 px).
    const clipped = await page
      .locator('[data-testid="scene-shot-summary"] button')
      .evaluateAll(rows =>
        rows.flatMap(row => {
          const box = row.getBoundingClientRect();
          const label = row.querySelector('span');
          if (!label) return [];
          const lb = label.getBoundingClientRect();
          return lb.left < box.left - 0.5 || lb.left > box.left + 24
            ? [`${label.textContent}: label at ${Math.round(lb.left)}, row at ${Math.round(box.left)}`]
            : [];
        })
      );
    expect(clipped).toEqual([]);
    // The header, the Film dock and the pinned Queue bar are opaque: scrolled text never shows
    // through them (light and dark).
    for (const theme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);
      expect(
        await translucentBars(page, ['mobile-studio-header', 'mobile-studio-dock', 'scene-action-bar']),
        theme
      ).toEqual([]);
    }
    // The takes: one swipeable strip.
    const strip = await page
      .getByTestId('scene-take-list')
      .evaluate(el => getComputedStyle(el).overflowX);
    expect(strip).toBe('auto');
    await shot(page, `scene-phone-${width}`);

    // Queue a take stays in reach while the page scrolls.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const bar = await page.getByTestId('scene-action-bar').boundingBox();
    expect(bar).not.toBeNull();
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(height + 1);
    await expect(page.getByTestId('scene-queue-take')).toHaveText('Another take');
    await page.evaluate(() => window.scrollTo(0, 0));

    // Each sheet opens as a phone sheet and fits.
    const sheets: Array<[string, string]> = [
      ['scene-edit-shot', 'scene-shot-sheet'],
      ['scene-edit-mood', 'scene-mood-sheet'],
      ['scene-edit-engine', 'scene-engine-sheet'],
      ['scene-send-day', 'scene-send-day-sheet'],
    ];
    for (const [opener, sheet] of sheets) {
      await page.getByTestId(opener).tap();
      const dialog = page.getByTestId(sheet);
      await expect(dialog).toBeVisible({ timeout: 30_000 });
      const box = await dialog.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(-1);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      expect((await horizontalOverflow(page)).over).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
    // The shot sheet holds Day's slot editor; Queue from it too.
    await page.getByTestId('scene-action-edit').tap();
    await expect(page.getByTestId('scene-shot-sheet')).toBeVisible();
    await expect(page.getByTestId('day-slot-location')).toHaveValue('small kitchen');
    await page.keyboard.press('Escape');

    // Make it move from the kept take: Animate and Copy moves open their sheets.
    await page.getByTestId('scene-take-keep-0').tap();
    await expect(page.getByTestId('scene-take').nth(0)).toHaveAttribute('data-kept', 'true');
    await page.getByTestId('scene-animate').tap();
    await expect(page.getByTestId('day-animate-sheet')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await page.getByTestId('scene-copy-moves').tap();
    await expect(page.getByTestId('slot-media-sheet')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await context.close();
  });
}

/** The bar's controls that something else covers at their centre or lower edge (a notice). */
async function barControlsCovered(page: Page, testIds: string[]): Promise<string[]> {
  return page.evaluate(
    ids =>
      ids.flatMap(id => {
        const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!el) return [`no ${id}`];
        const box = el.getBoundingClientRect();
        return (
          [
            ['centre', box.top + box.height / 2],
            ['lower edge', box.bottom - 2],
          ] as const
        ).flatMap(([where, y]) => {
          const hit = document.elementFromPoint(box.left + box.width / 2, y);
          if (hit && el.contains(hit)) return [];
          const over = hit?.closest<HTMLElement>('[data-testid]')?.dataset.testid ?? hit?.tagName;
          return [`${id} ${where}: under ${over}`];
        });
      }),
    testIds
  );
}

/** A notice long enough to wrap to three lines or more on a phone. */
const TALL_NOTICE =
  'A long notice for the layout check: it says enough to take three or four lines in the corner of the screen.';

for (const [width, height, notice] of [
  [360, 780, 'short'],
  [390, 844, 'short'],
  [360, 780, 'tall'],
] as const) {
  test(`phone ${width}×${height}, ${notice} notice: it never covers the Shot bar at the page’s end (#445)`, async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      storageState: undefined,
    });
    const page = await context.newPage();
    await isolateServerStorage(page);
    await ensureAuthenticated(page);
    await stubComfyQueue(page);
    // A notice that stays: a newer release (the test server never asks GitHub, #438), or a
    // server notice long enough to make the tray tall.
    if (notice === 'tall') {
      await page.route('**/api/notices?**', route =>
        route.fulfill({
          json: { notices: [{ key: `e2e-445-${Date.now()}`, title: TALL_NOTICE, at: Date.now() }], seq: 1 },
        })
      );
    } else await page.route('**/api/version', route =>
      route.fulfill({
        json: {
          enabled: true,
          currentVersion: '1.0.0',
          latestVersion: '99.0.0',
          updateAvailable: true,
          releaseUrl: null,
          releaseName: 'v99.0.0',
          publishedAt: null,
          checkedAt: Date.now(),
          error: null,
        },
      })
    );
    // A second shot, so the bar has Next shot too.
    const scene = sceneWithTakes();
    const next = { ...scene.scenes[0], id: 'scene-e2e-next', name: 'Hallway', takes: [], createdAt: 3 };
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: { ...scene, scenes: [...scene.scenes, next] } },
    });
    await gotoStable(page, `/m/scene?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
    await expect(page.getByTestId('scene-next-shot')).toBeVisible();
    const shown = page
      .getByTestId('system-tray')
      .getByText(notice === 'tall' ? TALL_NOTICE : 'Castcut 99.0.0 is available');
    await expect(shown).toBeVisible({ timeout: 20_000 });
    if (notice === 'tall') {
      // Three lines or more: the tray is tall.
      const lines = await shown.evaluate(
        el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)
      );
      expect(lines).toBeGreaterThanOrEqual(2.9);
    }
    const controls = ['scene-action-edit', 'scene-queue-take', 'scene-next-shot'];

    // Scrolling, the bar is pinned above the dock and the notice above it.
    const floor = await page.evaluate(
      () =>
        window.innerHeight -
        (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bottom-dock-height')) || 0)
    );
    const pinned = await page.getByTestId('scene-action-bar').boundingBox();
    expect(Math.abs(pinned!.y + pinned!.height - floor)).toBeLessThanOrEqual(1);
    expect(await barControlsCovered(page, controls)).toEqual([]);

    // At the page's end the bar sits in the page: still clear of the notice.
    await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
    await expect.poll(() => barControlsCovered(page, controls)).toEqual([]);
    await shot(page, `scene-phone-notice-end-${width}-${notice}`);
    // And a tap there opens the shot.
    await page.getByTestId('scene-action-edit').tap();
    await expect(page.getByTestId('scene-shot-sheet')).toBeVisible({ timeout: 30_000 });
    await context.close();
  });
}

// The notice first, then the bar: it slid to its place above the bar over 200 ms, and lay on the
// bar's buttons meanwhile (#751). Measured from the bar's first frame on, inside the page.
test('phone: a Shot bar that comes up under a notice is clear of it from its first frame (#751)', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
    storageState: undefined,
  });
  const page = await context.newPage();
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  await stubComfyQueue(page);
  await page.route('**/api/notices?**', route =>
    route.fulfill({
      json: { notices: [{ key: 'e2e-751-bar', title: TALL_NOTICE, at: Date.now() }], seq: 1 },
    })
  );
  // No shot yet, so no bar.
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { isolateSubject: false } },
  });
  await gotoStable(page, `/m/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-empty')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('scene-new')).toBeEnabled();
  const notice = page.getByTestId('system-tray').getByTestId('tray-notice');
  await expect(notice.getByText(TALL_NOTICE)).toBeVisible({ timeout: 20_000 });
  // Held, as under a pointer: it doesn't fade meanwhile.
  await notice.dispatchEvent('pointerover');
  // At rest: its own way in is over.
  await notice.evaluate(el =>
    Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished))
  );

  // New shot brings the bar. Pressed and watched in one step, so no frame of the bar is missed.
  const seen = await page.evaluate(async () => {
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const barBefore = Boolean(find('scene-action-bar'));
    const rest = find('tray-notice')!.getBoundingClientRect();
    const frames: Array<{ gap: number | null; barTop: number; barBottom: number }> = [];
    find('scene-new')!.click();
    const giveUp = performance.now() + 15_000;
    while (frames.length < 30 && performance.now() < giveUp) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const bar = find('scene-action-bar')?.getBoundingClientRect();
      if (!bar) continue;
      const over = find('tray-notice')?.getBoundingClientRect();
      frames.push({
        gap: over ? Math.round(bar.top - over.bottom) : null,
        barTop: bar.top,
        barBottom: bar.bottom,
      });
    }
    return { barBefore, restTop: rest.top, restBottom: rest.bottom, frames };
  });

  // The notice was up first, and the bar came up where it lay.
  expect(seen.barBefore).toBe(false);
  expect(seen.frames).toHaveLength(30);
  expect(seen.frames[0]!.barTop).toBeLessThan(seen.restBottom);
  expect(seen.frames[0]!.barBottom).toBeGreaterThan(seen.restTop);
  // In every frame the notice is there and lies above the bar.
  expect(seen.frames.filter(frame => frame.gap === null || frame.gap < 0)).toEqual([]);
  expect(await barControlsCovered(page, ['scene-action-edit', 'scene-queue-take'])).toEqual([]);
  await context.close();
});

test('queue: the Scene page’s jobs are labelled Scene, not Day', async ({ page }) => {
  const scene = sceneWithTakes();
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...scene,
        stills: [{ slotId: 'evening', promptId: 'e2e-scene-live', status: 'running' }],
        // A take dropped from the scene: still Scene's job.
        jobLog: [{ promptId: 'e2e-scene-dropped', scene: 'Kitchen', kind: 'still' }],
      },
    },
  });
  await page.addInitScript(cast => {
    const now = Date.now();
    window.localStorage.setItem('comfy-prompt-characters-v1', JSON.stringify(cast));
    const base = {
      comfyUrl: 'http://127.0.0.1:27942' /* the stand-in ComfyUI (FAKE_COMFY_URL) */,
      // Queued like a Day still: the edit pipeline, a Day still's prompt.
      tool: 'image-prompt',
      prompt: 'Edit instruction for a Day still: stirring risotto',
      characterId: 'e2e-scene',
      model: 'qwen-e2e',
      images: [],
    };
    window.localStorage.setItem(
      'comfyui-gallery-v1',
      JSON.stringify([
        { ...base, id: 'e2e-scene-live', promptId: 'e2e-scene-live', status: 'running', queuedAt: now - 20_000 },
        { ...base, id: 'e2e-scene-dropped', promptId: 'e2e-scene-dropped', status: 'pending', queuePosition: 1, queuedAt: now - 10_000 },
      ])
    );
  }, cast);
  await gotoStable(page, '/queue');
  await dismissBlockingOverlays(page);
  const batch = page.getByTestId('queue-batch');
  await expect(batch).toContainText('Shot · 2 jobs', { timeout: 30_000 });
  await expect(batch.getByText('Shot · Kitchen · Scene Cast').first()).toBeVisible();
  await expect(batch.getByRole('link', { name: 'Open in Shot' }).first()).toHaveAttribute(
    'href',
    `/scene?character=${CAST}`
  );
  await expect(page.getByText(/^Short · /)).toHaveCount(0);
});

test('Make it move: the clip engine choice (Day’s), its requirements, and Animate renders on it', async ({
  page,
}) => {
  const queued = await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { ...sceneWithTakes(), dayMood: 'intimate', intimateMix: 'duo' } },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
  // Only once a take is kept (Make it move starts from it).
  await expect(page.getByTestId('scene-clip-engine')).toHaveCount(0);
  await page.getByTestId('scene-take-keep-1').click();
  // The clip engine is with the advanced settings (2026-11-05).
  await page.getByTestId('day-quality-advanced').click();
  const block = page.getByTestId('scene-clip-engine');
  await expect(block).toBeVisible();
  await expect(block).toContainText('Animate clips on');
  await expect(page.getByTestId('scene-clip-engine-hint')).toContainText('Wan Animate');
  // Day's own setting: what Day's Animate uses, so Scene's too.
  await page.getByTestId('clip-engine-day').selectOption('wan');
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<string>(resolve => {
              const request = indexedDB.open('comfy-prompt-studio-v1');
              request.onsuccess = () => {
                const get = request.result
                  .transaction('kv', 'readonly')
                  .objectStore('kv')
                  .get('comfy-prompt-tool-settings-tools-v1');
                get.onsuccess = () => resolve(String(get.result?.value?.tools?.video?.dayClips ?? ''));
              };
            })
        ),
      { timeout: 15_000 }
    )
    .toBe('wan');
  await page.getByTestId('scene-animate').click();
  await expect(page.getByTestId('day-animate-sheet')).toBeVisible({ timeout: 30_000 });
  const before = queued.length;
  await page.getByTestId('day-animate-submit').click();
  await expect.poll(() => queued.length, { timeout: 60_000 }).toBeGreaterThan(before);
  const body = queued.at(-1)!;
  // The clip renders on WAN (the engine picked), not LTX-2.5.
  const model = (JSON.parse(body) as { model?: string }).model ?? '';
  expect(model).toMatch(/^wan-video/);
  await shot(page, 'scene-desk-clip-engine');
});

for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'desk'}: a take with a clip opens the clip in the lightbox, a still-only take the still`, async ({
    page,
  }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    const clip = '/e2e-scene-clip.mp4';
    await page.route(`**${clip}`, route =>
      route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
    );
    const seeded = sceneWithTakes();
    const scene = seeded.scenes[0]!;
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          ...seeded,
          scenes: [
            {
              ...scene,
              keptTakeId: 'take-2',
              takes: [scene.takes[0], { ...scene.takes[1], clipUrl: clip, clipPromptId: 'clip-2' }],
            },
          ],
          stills: [
            {
              slotId: 'evening',
              promptId: 'take-2',
              imageUrl: '/icon.svg?take=2',
              status: 'completed',
              clipUrl: clip,
              clipPromptId: 'clip-2',
              clipStatus: 'completed',
            },
          ],
        },
      },
    });
    await gotoStable(page, `${phone ? '/m/scene' : '/scene'}?character=${CAST}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
    const lightbox = page.getByTestId('image-lightbox');
    // What the lightbox shows (its Open original link is the slide's own file).
    const shown = lightbox.getByRole('link', { name: 'Open original' });

    // The card: its clip (as on Day).
    await page.getByTestId('day-slot-select-evening').click();
    await expect(lightbox).toBeVisible({ timeout: 30_000 });
    await expect(shown).toHaveAttribute('href', clip);
    await page.keyboard.press('Escape');
    await expect(lightbox).toHaveCount(0);

    // The kept take in Make it move: its clip.
    await page.getByTestId('scene-kept-open').click();
    await expect(shown).toHaveAttribute('href', clip);
    await page.keyboard.press('Escape');
    await expect(lightbox).toHaveCount(0);

    // A still-only take on the card opens the still.
    await page.getByTestId('scene-take-show-0').click();
    await expect(page.getByTestId('scene-take').nth(0)).toHaveAttribute('data-on-card', 'true');
    await page.getByTestId('day-slot-select-evening').click();
    await expect(lightbox).toBeVisible({ timeout: 30_000 });
    await expect(shown).toHaveAttribute('href', /take=1/);
  });
}

test('phone: every /m page has an opaque header and Film dock, dark and light', async ({ browser }) => {
  // Ten pages in two colour schemes, each a cold dev compile at first.
  test.setTimeout(240_000);
  for (const colorScheme of ['dark', 'light'] as const) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      colorScheme,
    });
    const page = await context.newPage();
    await isolateServerStorage(page);
    await ensureAuthenticated(page);
    await stubComfyQueue(page);
    await seedSettingsCacheOnNextLoad(page, {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: sceneWithTakes() },
    });
    for (const path of ['/m', '/m/film', '/m/day', '/m/scene', '/m/story', '/m/fitting', '/m/cut', '/m/gallery', '/m/queue', '/m/production']) {
      await gotoStable(page, `${path}?character=${CAST}`);
      await dismissBlockingOverlays(page);
      await expect(page.getByTestId('mobile-studio-dock')).toBeVisible({ timeout: 60_000 });
      expect(
        await translucentBars(page, ['mobile-studio-header', 'mobile-studio-dock']),
        `${path} ${colorScheme}`
      ).toEqual([]);
    }
    await context.close();
  }
});

/** The Scene page seeded with two scenes of the Cast, Kitchen open. */
function twoScenes(stills: Array<Record<string, unknown>>) {
  const seeded = sceneWithTakes();
  return {
    ...seeded,
    scenes: [
      ...seeded.scenes,
      {
        id: 'scene-roof',
        castId: CAST,
        name: 'Rooftop',
        slot: { id: 'night', label: 'Night', location: 'rooftop bar', sceneHints: 'laughing at the rail' },
        dayMood: 'everyday',
        takes: [],
        createdAt: 3,
        updatedAt: 3,
      },
    ],
    stills,
  };
}

test('a take at the adult check: another scene opens, and the verdict lands on its own scene', async ({
  page,
}) => {
  await stubComfyQueue(page);
  // The vision model's answer waits until the other scene is open.
  let answer: () => void = () => {};
  const answered = new Promise<void>(resolve => {
    answer = resolve;
  });
  let asked = 0;
  await page.route('**/api/adult-check', async route => {
    asked += 1;
    await answered;
    await route.fulfill({
      json: { available: true, reply: { answer: 'yes', confidence: 97, youngestAge: 32, people: 1 } },
    });
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: twoScenes([{ slotId: 'evening', promptId: 'e2e-checking', status: 'running' }]),
    },
  });
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'comfyui-gallery-v1',
      JSON.stringify([
        {
          id: 'e2e-checking',
          promptId: 'e2e-checking',
          comfyUrl: 'http://127.0.0.1:27942' /* the stand-in ComfyUI (FAKE_COMFY_URL) */,
          tool: 'image-prompt',
          prompt: 'Edit instruction for a Day still: stirring risotto',
          characterId: 'e2e-scene',
          model: 'qwen-e2e',
          status: 'completed',
          queuedAt: Date.now() - 20_000,
          images: [{ filename: 'e2e-checking.png', subfolder: '', type: 'output' }],
          adultCheck: { state: 'pending', at: Date.now() - 5_000 },
        },
      ])
    );
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
  // Checking, not rendering.
  await expect(page.getByTestId('scene-queue-take')).toHaveText('Checking…', { timeout: 30_000 });
  await expect.poll(() => asked, { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.getByTestId('scene-new')).toBeEnabled();

  // Another scene opens while the take is checked.
  await page.getByTestId('scene-list-item-scene-roof').click();
  await expect(page.getByTestId('scene-name')).toHaveValue('Rooftop');
  await expect(page.getByTestId('scene-note')).toContainText('being checked');
  await expect(page.getByTestId('scene-note')).not.toContainText('rendering');
  await expect(page.getByTestId('scene-take')).toHaveCount(0);

  // The verdict: the take joins Kitchen, not the open Rooftop.
  answer();
  await expect(page.getByTestId('scene-list-item-scene-e2e')).toContainText('3 takes', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('scene-list-item-scene-roof')).toContainText('No takes yet');
  await expect(page.getByTestId('scene-take')).toHaveCount(0);
  await shot(page, 'scene-check-switched');
  await page.getByTestId('scene-list-item-scene-e2e').click();
  await expect(page.getByTestId('scene-name')).toHaveValue('Kitchen');
  await expect(page.getByTestId('scene-take')).toHaveCount(3);
});

test('a take still rendering keeps its scene open (its job lands there)', async ({ page }) => {
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: twoScenes([{ slotId: 'evening', promptId: 'e2e-rendering', status: 'running' }]) },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-queue-take')).toHaveText('Rendering…', { timeout: 60_000 });
  await expect(page.getByTestId('scene-new')).toBeDisabled();
  await page.getByTestId('scene-list-item-scene-roof').click();
  await expect(page.getByTestId('scene-note')).toContainText('A take is rendering');
  await expect(page.getByTestId('scene-name')).toHaveValue('Kitchen');
});

test('mood fit never replaces the scene’s own Setting (a blank beat is filled under it)', async ({
  page,
}) => {
  const queued = await stubComfyQueue(page);
  const setting = 'my grandmother’s sunlit attic studio';
  const seeded = sceneWithTakes();
  const slot = { id: 'evening', label: 'Evening', location: setting };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...seeded,
        scenes: [{ ...seeded.scenes[0]!, slot }],
        slots: [slot],
      },
    },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-slot-location')).toHaveValue(setting, { timeout: 60_000 });
  await expect(page.getByTestId('day-slot-beat')).toHaveValue('');

  // A theme's mood fit: Day rerolls a blank-beat slot's Setting with its beat; a scene's stays.
  await page.getByTestId('day-mood').selectOption('date-night');
  await expect(page.getByTestId('day-mood')).toHaveValue('date-night');
  await expect(page.getByTestId('day-slot-beat')).not.toHaveValue('', { timeout: 15_000 });
  await expect(page.getByTestId('day-slot-location')).toHaveValue(setting);
  await page.getByTestId('day-mood').selectOption('everyday');
  await expect(page.getByTestId('day-slot-location')).toHaveValue(setting);

  // Queue: its fit and beat draw keep the Setting too.
  await page.getByTestId('scene-queue-take').click();
  await expect.poll(() => queuedTakes(queued).length, { timeout: 60_000 }).toBeGreaterThan(0);
  expect(promptOf(queuedTakes(queued)[0]!)).toContain('attic studio');
  await expect(page.getByTestId('day-slot-location')).toHaveValue(setting);
});

// M10 T5: the phone has the Script and the run — a script imported, a scene drafted, a shot made
// a Scene, a run prepared and started — and the page still fits the phone.
test('phone: a script imported, a shot made a Scene, and a run prepared and started', async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    storageState: undefined,
  });
  const page = await context.newPage();
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  // The run renders on the server (Scene brief item 5): a ComfyUI of its own to queue on.
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfyQueue(page);
  await page.route('**/api/comfyui/jobs**', route =>
    route.fulfill({
      json: {
        status: {
          status: 'completed',
          images: [{ filename: 'e2e-run.png', subfolder: '', type: 'output' }],
        },
      },
    })
  );
  for (const check of ['adult-check', 'play-checks', 'face-match', 'marks-check', 'outfit-check']) {
    await page.route(`**/api/${check}**`, route =>
      route.fulfill({ json: { ok: true, skipped: true } })
    );
  }
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    comfyUi: { apiUrl: fake.url },
    tools: { scene: sceneWithTakes() },
  });
  await gotoStable(page, `/m/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-phone')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('scene-scripts')).toBeVisible({ timeout: 60_000 });

  await page.getByTestId('script-import').click();
  await page
    .getByTestId('script-import-text')
    .fill('Title: Morning\n\nINT. KITCHEN - MORNING\n\nShe pours coffee. She sits down.\n');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toBeVisible();
  await page.getByTestId('script-scene-int-kitchen-morning').locator('summary').click();
  await page.getByTestId('script-shots-draft-int-kitchen-morning').click();
  await expect(page.getByTestId('script-shot-int-kitchen-morning~1')).toBeVisible();
  await page.getByTestId('script-shot-make-int-kitchen-morning~1').click();
  await expect(page.getByTestId('script-shot-int-kitchen-morning~1')).toHaveAttribute(
    'data-status',
    'made',
    { timeout: 30_000 }
  );

  await page.getByTestId('script-prepare-run').click();
  const run = page.getByTestId('scene-run');
  await expect(run).toBeVisible();
  await page.getByTestId('scene-run-max-takes').fill('1');
  await expect(page.getByTestId('scene-run-summary')).toContainText('1 take, one at a time');
  // Fits the phone: nothing wider than the screen.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);
  if (SHOTS) {
    await page.getByTestId('scene-scripts').screenshot({ path: `${SHOTS}/phone-script.png` });
    await run.screenshot({ path: `${SHOTS}/phone-run.png` });
  }
  await startRun(page);
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
    timeout: 120_000,
  });
  expect(fake.jobs.filter(job => !/outfit try-on/i.test(job.text))).toHaveLength(1);
  await fake.close();
  await context.close();
});

// Settings-parity audit A5 (2026-12-14): a script's new Shots take their mood from the script
// (its Short's, when it is one), else the defaults — never the Shot open on the page. The run
// renders each Shot as stored, so the page and the run must agree on that Shot's mood: the open
// Shot's Rain and Suggestive reached the run before.
test('a script’s new Shots: the run renders the mood the page shows for them, not the open Shot’s', async ({
  page,
}) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfyQueue(page);
  for (const check of ['adult-check', 'play-checks', 'face-match', 'marks-check', 'outfit-check']) {
    await page.route(`**/api/${check}**`, route =>
      route.fulfill({ json: { ok: true, skipped: true } })
    );
  }
  // The open Shot: Suggestive, in the rain, with company — all of it its own.
  const open = sceneWithTakes();
  const own = { dayMood: 'suggestive', dayWeather: 'rain', allowCompanions: true };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    comfyUi: { apiUrl: fake.url },
    tools: {
      scene: { ...open, ...own, scenes: open.scenes.map(scene => ({ ...scene, ...own })) },
    },
  }, { once: true });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-weather')).toHaveValue('rain', { timeout: 60_000 });

  await openScriptPage(page);
  await page.getByTestId('script-import').click();
  await page
    .getByTestId('script-import-text')
    .fill('Title: Morning\n\nINT. KITCHEN - MORNING\n\nShe pours coffee. She sits down.\n');
  await page.getByTestId('script-keep').click();
  await expect(page.getByTestId('script-reading')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('script-scene-int-kitchen-morning').locator('summary').click();
  await page.getByTestId('script-shots-draft-int-kitchen-morning').click();
  await expect(page.getByTestId('script-shot-int-kitchen-morning~1')).toBeVisible();
  // One shot made a Shot here ("Make it a Shot"), the rest by Prepare the run.
  await page.getByTestId('script-shot-make-int-kitchen-morning~1').click();
  await expect(page.getByTestId('script-shot-int-kitchen-morning~1')).toHaveAttribute(
    'data-status',
    'made',
    { timeout: 30_000 }
  );
  await page.getByTestId('script-prepare-run').click({ timeout: 60_000 });
  const run = page.getByTestId('scene-run');
  await expect(run).toBeVisible({ timeout: 60_000 });

  const made = async () =>
    (
      JSON.parse((await storedSceneTool(page)) || '{}').scenes as Array<Record<string, unknown>>
    )?.filter(scene => scene.id !== 'scene-e2e') ?? [];
  await expect.poll(async () => (await made()).length, { timeout: 30_000 }).toBeGreaterThan(0);
  // The run renders the new Shots without the open Shot's rain: no rain in any still it queues.
  await page.getByTestId('scene-run-max-takes').fill('1');
  await startRun(page);
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
    timeout: 120_000,
  });
  const stills = fake.jobs.filter(isStillJob);
  expect(stills.length).toBeGreaterThan(0);
  for (const job of stills) {
    expect(job.text).not.toMatch(/rainy day|rain streaking|umbrella/i);
    expect(job.text).not.toMatch(/suggestive/i);
  }
  // Stored as the page shows them: the script's mood (none: Everyday), no weather, alone.
  for (const scene of await made()) {
    expect(scene.dayWeather ?? '', String(scene.name)).toBe('');
    expect(scene.dayMood ?? 'everyday', String(scene.name)).toBe('everyday');
    expect(scene.allowCompanions ?? false, String(scene.name)).toBe(false);
  }

  // And the page shows the same for the Shot it opens: no weather, Everyday.
  const first = (await made())[0]!;
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId(`scene-list-item-${String(first.id)}`).click({ timeout: 60_000 });
  await expect(page.getByTestId('day-weather')).toHaveValue('');
  await expect(page.getByTestId('day-mood')).toHaveValue('everyday');
  await fake.close();
});

// New shot with no script starts at the defaults (audit A5), not as the open Shot.
test('New shot starts at the default mood, not the open Shot’s', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  const open = sceneWithTakes();
  const own = { dayMood: 'suggestive', dayWeather: 'rain', allowCompanions: true };
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: { ...open, ...own, scenes: open.scenes.map(scene => ({ ...scene, ...own })) },
    },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-weather')).toHaveValue('rain', { timeout: 60_000 });
  await page.getByTestId('scene-new').click();
  await expect(page.getByTestId('scene-name')).not.toHaveValue('Kitchen');
  await expect(page.getByTestId('day-weather')).toHaveValue('');
  await expect(page.getByTestId('day-mood')).toHaveValue('everyday');
  await page.getByTestId('day-slot-location').fill('small kitchen');
  await page.getByTestId('day-slot-beat').fill('pouring a cup of coffee');
  await page.getByTestId('scene-queue-take').click();
  await expect.poll(() => queuedTakes(queued).length, { timeout: 60_000 }).toBeGreaterThan(0);
  expect(promptOf(queuedTakes(queued)[0]!)).not.toMatch(/rainy day|rain streaking/i);
});

// Mood plan step 3a (2026-12-15): a mood field you change on the Shot page is recorded on that
// Shot as set by hand, per field; the fields you didn't touch aren't. Nothing reads it yet.
test('a mood change on the Shot page records that field on the Shot as set by hand', async ({
  page,
}) => {
  await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: sceneWithTakes() },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-mood')).toHaveValue('everyday', { timeout: 60_000 });
  const stored = async () =>
    (
      (JSON.parse((await storedSceneTool(page)) || '{}').scenes ?? []) as Array<
        Record<string, unknown>
      >
    ).find(scene => scene.id === 'scene-e2e');
  // Opened as it was saved: no record.
  expect((await stored())?.moodByHand).toBeUndefined();
  await page.getByTestId('day-weather').selectOption('rain');
  await expect
    .poll(async () => (await stored())?.moodByHand, { timeout: 30_000 })
    .toEqual(['dayWeather']);
  await page.getByTestId('day-mood').selectOption('sport');
  await expect
    .poll(async () => (await stored())?.moodByHand, { timeout: 30_000 })
    .toEqual(['dayMood', 'intimatePlayful', 'dayWeather']);
  const shot = await stored();
  expect(shot?.dayMood).toBe('sport');
  expect(shot?.dayWeather).toBe('rain');
});

// Settings-parity audit A4 (2026-12-14): a run renders each Shot with its own mood, whatever Shot
// is open, so the run list says each Shot's — and the run renders what its row says.
test('the run list shows each Shot’s own mood, and the run renders that mood', async ({ page }) => {
  test.setTimeout(240_000);
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  const fake = await startFakeComfyUi({ renderMs: 400 });
  await allowOnTestServer(page, fake.url);
  await stubComfyQueue(page);
  for (const check of ['adult-check', 'play-checks', 'face-match', 'marks-check', 'outfit-check']) {
    await page.route(`**/api/${check}**`, route =>
      route.fulfill({ json: { ok: true, skipped: true } })
    );
  }
  const base = sceneWithTakes();
  const SCRIPT = 'script-moods';
  const kitchen = {
    ...base.scenes[0]!,
    takes: [],
    dayMood: 'everyday',
    fromScript: { scriptId: SCRIPT, sceneId: 'int-kitchen-evening', shotId: 'int-kitchen-evening~1' },
  };
  const roofSlot = { id: 'night', label: 'Night', location: 'city rooftop terrace', sceneHints: 'looking out over the city' };
  const roof = {
    id: 'scene-roof',
    castId: CAST,
    name: 'Rooftop',
    slot: roofSlot,
    dayMood: 'suggestive',
    dayWeather: 'rain',
    allowCompanions: true,
    takes: [],
    fromScript: { scriptId: SCRIPT, sceneId: 'ext-rooftop-night', shotId: 'ext-rooftop-night~1' },
    createdAt: 3,
    updatedAt: 3,
  };
  const planned = (id: string, sceneId: string, madeSceneId: string) => ({
    id,
    sceneId,
    purpose: 'establishing',
    framing: 'full',
    who: [],
    seconds: 3,
    madeSceneId,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      comfyUi: { apiUrl: fake.url },
      tools: {
        scene: {
          ...base,
          // The Kitchen is open: the page's working copy is Everyday, alone, no weather.
          scenes: [kitchen, roof],
          stills: [],
          scripts: [
            {
              id: SCRIPT,
              castId: CAST,
              name: 'Two moods',
              source: 'INT. KITCHEN - EVENING\n\nShe cooks.\n\nEXT. ROOFTOP - NIGHT\n\nShe looks out.\n',
              shots: [
                planned('int-kitchen-evening~1', 'int-kitchen-evening', kitchen.id),
                planned('ext-rooftop-night~1', 'ext-rooftop-night', roof.id),
              ],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  // The Shot page shows the open Kitchen's mood: Everyday, no weather.
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-name')).toHaveValue('Kitchen', { timeout: 60_000 });
  await expect(page.getByTestId('day-weather')).toHaveValue('');
  // The run, prepared on Script over the script's two Shots, says each Shot's own.
  await openScriptPage(page, `character=${CAST}&script=${SCRIPT}`);
  await page.getByTestId('script-prepare-run').click({ timeout: 60_000 });
  await expect(page.getByTestId('scene-run')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId(`scene-run-item-mood-${kitchen.id}`)).toHaveText('Everyday · Solo');
  await expect(page.getByTestId(`scene-run-item-mood-${roof.id}`)).toHaveText(
    'Suggestive · Mixed · Rain'
  );

  await startRun(page);
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'done', {
    timeout: 120_000,
  });
  const stills = fake.jobs.filter(isStillJob);
  const roofJob = stills.find(job => /rooftop terrace/.test(job.text));
  const kitchenJob = stills.find(job => /risotto/.test(job.text));
  expect(roofJob, 'the Rooftop still').toBeTruthy();
  expect(kitchenJob, 'the Kitchen still').toBeTruthy();
  // Rain and Suggestive where its row says so, and only there.
  expect(roofJob!.text).toMatch(/rainy day|wet pavement/i);
  expect(roofJob!.text).toMatch(/suggestive/i);
  expect(kitchenJob!.text).not.toMatch(/rainy day|wet pavement|rain streaking/i);
  expect(kitchenJob!.text).not.toMatch(/MOOD: suggestive/i);
  await fake.close();
});

// M11 T2: a longer MiniMax-H3 clip's parts each with their own beat and length — written by
// Write the beats, one edited and one cut short — kept with the clip until it lands.
test('Animate on MiniMax-H3: each part its own beat and length, written and kept for the clip', async ({
  page,
}) => {
  const queued = await stubComfyQueue(page);
  let asked = 0;
  await page.route('**/api/clip/extend', async route => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { writeBeats?: number };
    if (!body.writeBeats) return route.continue();
    asked = body.writeBeats;
    await route.fulfill({
      json: { beats: ['She looks out at the street.', 'She walks to the window.', 'She turns back and smiles.'] },
    });
  });
  const seeded = sceneWithTakes();
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...seeded,
        scenes: seeded.scenes.map(scene => ({ ...scene, keptTakeId: 'take-1' })),
      },
      video: { dayClips: 'h3' },
    },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
  await page.getByTestId('scene-animate').click();
  const sheet = page.getByTestId('day-animate-sheet');
  await expect(sheet).toBeVisible({ timeout: 30_000 });
  await sheet.getByTestId('day-animate-chain-15').click();
  // The top field is the whole clip's scene; every part, the first clip too, has its own beat.
  const parts = sheet.locator('[data-testid^="day-animate-part-beat-"]');
  await expect(parts).toHaveCount(3);
  await sheet.getByTestId('day-animate-direction').fill('A quiet morning by the window');
  await sheet.getByTestId('day-animate-write-beats').click();
  await expect(sheet.getByTestId('day-animate-part-beat-first')).toHaveValue(
    'She looks out at the street.'
  );
  await expect(sheet.getByTestId('day-animate-part-beat-0')).toHaveValue('She walks to the window.');
  expect(asked).toBe(3);
  await sheet.getByTestId('day-animate-part-beat-1').fill('She sits on the sill.');
  await sheet.getByTestId('day-animate-part-0-sec-3').click();
  await expect(sheet.getByTestId('day-animate-part-0-sec-3')).toHaveAttribute('aria-checked', 'true');
  // A part can say a line; the other stays wordless.
  await sheet.getByTestId('day-animate-part-line-1').fill('The view never gets old.');
  await expect(sheet.getByTestId('day-animate-part-tone-0')).toBeDisabled();
  await sheet.getByTestId('day-animate-part-tone-1').selectOption('whisper');
  const before = queued.length;
  await sheet.getByTestId('day-animate-submit').click();
  await expect.poll(() => queued.length, { timeout: 60_000 }).toBeGreaterThan(before);
  // Kept with the queued clip: each part's beat and length.
  await expect
    .poll(
      async () => {
        const tool = JSON.parse((await storedSceneTool(page)) || '{}');
        const pending = (tool.stills ?? []).find(
          (still: { pendingDialogue?: unknown }) => still.pendingDialogue
        )?.pendingDialogue as
          | {
              beats?: string[];
              partSeconds?: number[];
              lines?: string[];
              tones?: string[];
              scene?: string;
            }
          | undefined;
        return JSON.stringify([
          pending?.beats,
          pending?.partSeconds,
          pending?.lines,
          pending?.tones,
          pending?.scene,
        ]);
      },
      { timeout: 30_000 }
    )
    .toBe(
      JSON.stringify([
        ['She walks to the window.', 'She sits on the sill.'],
        [3, 0],
        ['', 'The view never gets old.'],
        ['', 'whisper'],
        'A quiet morning by the window',
      ])
    );
});

// A continuous take (2026-11-18): a script scene's shot can carry on from the shot before it — offered
// on every shot but the first, stored on the Scene, and said to be stale when the shot before's clip
// has changed since.
test('a shot is marked a continuous take from the shot before; stale when that clip changed', async ({
  page,
}) => {
  const base = sceneWithTakes();
  const take = (id: string, clipUrl?: string, chainFrom?: Record<string, unknown>) => ({
    id,
    promptId: id,
    imageUrl: `/icon.svg?take=${id}`,
    ...(clipUrl ? { clipUrl } : {}),
    ...(chainFrom ? { chainFrom } : {}),
    at: 1,
  });
  const shot = (id: string, name: string, sceneId: string, kept: ReturnType<typeof take>, extra = {}) => ({
    ...base.scenes[0]!,
    id,
    name,
    createdAt: 1,
    takes: [kept],
    keptTakeId: kept.id,
    fromScript: { scriptId: 'script-chain', sceneId, shotId: `${sceneId}~${id}` },
    ...extra,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          ...base,
          scenes: [
            shot('cafe-a', '1A CAFE · Dialogue', 'int-cafe-day', take('ta', '/clip-a.mp4')),
            shot('cafe-b', '1B CAFE · Dialogue', 'int-cafe-day', take('tb', '/clip-b2.mp4')),
            // Chained to 1B's earlier clip (/clip-b.mp4): stale now.
            shot(
              'cafe-c',
              '1C CAFE · Dialogue',
              'int-cafe-day',
              take('tc', '/clip-c.mp4', { sceneId: 'cafe-b', clipUrl: '/clip-b.mp4', atSec: 4.9 }),
              { continuousTake: true }
            ),
            shot('beach-a', '2A BEACH · Action', 'ext-beach-night', take('td')),
          ],
          activeSceneId: 'cafe-b',
          scripts: [
            {
              id: 'script-chain',
              castId: CAST,
              name: 'Chain test',
              source: 'INT. CAFE - DAY\n\nShe pours coffee.\n\nEXT. BEACH - NIGHT\n\nShe walks.\n',
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  // 1B: offered, from 1A; off.
  const toggle = page.getByTestId('scene-continuous-take-toggle');
  await expect(page.getByTestId('scene-continuous-take')).toContainText('Continuous take from 1A', {
    timeout: 60_000,
  });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}');
      return (tool.scenes ?? []).find((entry: { id: string }) => entry.id === 'cafe-b')?.continuousTake;
    })
    .toBe(true);
  // 1C: marked, and its clip started on a clip of 1B's that 1B no longer has — stale.
  await page.getByTestId('scene-list-item-cafe-c').click();
  await expect(page.getByTestId('scene-continuous-take')).toContainText('Continuous take from 1B', {
    timeout: 30_000,
  });
  await expect(toggle).toBeChecked();
  await expect(page.getByTestId('scene-continuous-take-stale')).toBeVisible();
  // A scene's first shot has nothing before it: not offered.
  await page.getByTestId('scene-list-group-toggle-ext-beach-night').click();
  await page.getByTestId('scene-list-item-beach-a').click();
  await expect(page.getByTestId('scene-action-status')).toContainText('2A BEACH', { timeout: 30_000 });
  await expect(page.getByTestId('scene-continuous-take')).toHaveCount(0);
});

// A script's Scenes, listed by its scenes (2026-11-08): an episode's few hundred no longer one strip.
test('the Scene list shows a script’s Scenes by its scenes, filters them, and the ones made by hand', async ({
  page,
}) => {
  const base = sceneWithTakes();
  const scene = (id: string, name: string, sceneId: string | null, createdAt: number, kept = false) => ({
    ...base.scenes[0]!,
    id,
    name,
    createdAt,
    takes: base.scenes[0]!.takes,
    ...(kept ? { keptTakeId: 'take-1' } : {}),
    ...(sceneId ? { fromScript: { scriptId: 'script-list', sceneId, shotId: `${sceneId}~${id}` } } : {}),
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...base,
        scenes: [
          scene('cafe-1', '1A CAFE · Action', 'int-cafe-day', 1, true),
          scene('cafe-2', '1B CAFE · Dialogue', 'int-cafe-day', 2),
          scene('beach-1', '2A BEACH · Action', 'ext-beach-night', 3),
          scene('mine', 'By hand', null, 4),
        ],
        activeSceneId: 'beach-1',
        scripts: [
          {
            id: 'script-list',
            castId: CAST,
            name: 'List test',
            source: 'INT. CAFE - DAY\n\nShe pours coffee.\n\nEXT. BEACH - NIGHT\n\nShe walks.\n',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const list = page.getByTestId('scene-list-grouped');
  await expect(list).toBeVisible({ timeout: 60_000 });
  // The script's scenes as rows, with how far each has got; the open Scene's row is open.
  await expect(page.getByTestId('scene-list-group-toggle-int-cafe-day')).toContainText('1. INT. CAFE - DAY');
  await expect(page.getByTestId('scene-list-group-toggle-int-cafe-day')).toContainText('1 of 2 kept');
  await expect(page.getByTestId('scene-list-group-toggle-ext-beach-night')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('scene-list-item-beach-1')).toBeVisible();
  await expect(page.getByTestId('scene-list-item-cafe-1')).toHaveCount(0);
  // Another row opens; No take kept leaves the kept one out.
  await page.getByTestId('scene-list-group-toggle-int-cafe-day').click();
  await expect(page.getByTestId('scene-list-item-cafe-2')).toBeVisible();
  await page.getByTestId('scene-list-filter-unkept').click();
  await expect(page.getByTestId('scene-list-item-cafe-1')).toHaveCount(0);
  await expect(page.getByTestId('scene-list-item-cafe-2')).toBeVisible();
  await page.getByTestId('scene-list-filter-flagged').click();
  await expect(page.getByTestId('scene-list-none')).toContainText('Nothing here needs a look');
  await page.getByTestId('scene-list-filter-all').click();
  // The ones made by hand are their own source; opening one follows it.
  await page.getByTestId('scene-list-source').selectOption({ label: 'Made by hand (1)' });
  await page.getByTestId('scene-list-item-mine').click();
  await expect(page.getByTestId('scene-name')).toHaveValue('By hand');
  await expect(page.getByTestId('scene-list-source')).toHaveValue('loose');
  expect(await axeBlocking(page)).toEqual([]);
});

// Every Short is a script (2026-11-08): a Short with moments gets its short once when opened
// (step 4c's one-time pass); after that its edits keep it in step — no second short.
test('a Short with moments gets its short when opened, once; its edits keep that one', async ({ page }) => {
  await page.route('**/api/day-premise', route =>
    route.fulfill({
      json: {
        beats: [
          { slotId: 'morning', beat: 'pouring coffee at the counter', setting: 'small kitchen' },
          { slotId: 'afternoon', beat: 'reading on a bench', setting: 'park' },
          { slotId: 'evening', beat: 'laughing at the rail', setting: 'rooftop bar' },
          { slotId: 'night', beat: 'reading in bed', setting: 'bedroom' },
        ],
      },
    })
  );
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          slots: [{ id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => storedScripts(page), { timeout: 30_000 }).toMatch(new RegExp(`^1\\|${CAST}\\|`));
  // An edit: Write it — the same short, not a second.
  await expect(async () => {
    await input.fill('a slow Sunday at home');
    await page.getByTestId('day-idea-write').first().click({ timeout: 2000 });
    await expect(page.getByTestId('day-idea-note').first()).toContainText('Every moment', { timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId('day-short-sync').first()).toContainText('stay in step', { timeout: 30_000 });
  await expect.poll(() => storedScripts(page), { timeout: 30_000 }).toMatch(new RegExp(`^1\\|${CAST}\\|`));
});

// Suggestive is a clothed mood: Write it is there (it vanished on Suggestive, so it looked broken
// — user, 2026-11-13) and writes the moments in Suggestive's own words.
test('Write it on a Suggestive Short writes its moments in the mood', async ({ page }) => {
  const asked: Array<Record<string, unknown>> = [];
  await page.route('**/api/day-premise', route => {
    asked.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      json: {
        beats: [
          { slotId: 'evening', beat: 'leaning on the bar in a black slip dress, smiling', setting: 'dim cocktail bar' },
          { slotId: 'night', beat: 'sitting on the hotel bed, looking over her shoulder', setting: 'hotel suite' },
        ],
      },
    });
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          stillsCharacterId: CAST,
          dayMood: 'suggestive',
          slots: [
            { id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'having a drink' },
            { id: 'night', label: 'Night', location: 'hotel', sceneHints: 'getting ready' },
          ],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-idea-write').first()).toBeVisible();
  await expect(async () => {
    await input.fill('a date night in the city');
    await page.getByTestId('day-idea-write').first().click({ timeout: 2000 });
    // Two written of the board's moments ("2 of 4 moments follow the idea").
    await expect(page.getByTestId('day-idea-note').first()).toContainText(/follows? the idea/, {
      timeout: 5000,
    });
  }).toPass({ timeout: 60_000 });
  expect(asked.at(-1)?.mood).toBe('suggestive');
  await expect(page.getByTestId('day-progress-scene-evening').first()).toContainText('slip dress', {
    timeout: 30_000,
  });
});

// Next short (was Tomorrow): the next day is a short of its own, not written over this one.
// Write it with dialogue (Step 5c, 2026-11-09): each moment's scene written with its lines — her
// partner answers where the beat has him — and the card shows the scene: lines by speaker.
test('Write it with dialogue writes each moment’s scene; the card shows its lines', async ({ page }) => {
  await stubComfyQueue(page);
  await page.route('**/api/day-premise', route =>
    route.fulfill({
      json: {
        beats: [
          { slotId: 'morning', beat: 'standing at the counter pouring coffee with her partner', setting: 'small kitchen' },
          { slotId: 'afternoon', beat: 'walking along the river path', setting: 'river path' },
          { slotId: 'evening', beat: 'sitting on the balcony with a book', setting: 'balcony' },
          { slotId: 'night', beat: 'lying in bed reading', setting: 'bedroom' },
        ],
      },
    })
  );
  const asked: Array<{ heading: string; who: string[] }> = [];
  await routeScriptEpisode(page, async route => {
    const body = route.request().postDataJSON() as {
      step: string;
      index: number;
      scene?: string;
      outline: { scenes: Array<{ heading: string; who: string[] }> };
    };
    // The story bible (Script brief item 1): drafted after the outline.
    if ((body as { step: string }).step === 'bible') return route.fulfill({ json: { people: 'NORA — dry, few words.', open: 'Who sent the letter?' } });
    if ((body as { step: string }).step === 'read') return route.fulfill({ json: { text: 'NO NOTES' } });
    // Checked and read by the editor (2026-11-10): no notes, the scene back as it was.
    if (body.step === 'critique') return route.fulfill({ json: { notes: [] } });
    if (body.step === 'revise') return route.fulfill({ json: { text: body.scene ?? '' } });
    const scene = body.outline.scenes[body.index]!;
    asked.push(scene);
    const text = scene.who.length
      ? `${scene.heading}\n\nShe pours two cups.\n\nTHEO\nIs one mine?\n\nSCENE CAST\nIf you ask nicely.\n`
      : `${scene.heading}\n\nShe walks on.\n\nSCENE CAST\n(to herself)\nAlmost there.\n`;
    await route.fulfill({ json: { text } });
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          allowCompanions: true,
          slots: [{ id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('day-idea-dialogue').first()).toBeChecked();
  await expect(async () => {
    await input.fill('a slow Sunday at home');
    await page.getByTestId('day-idea-write').first().click({ timeout: 2000 });
    await expect(page.getByTestId('day-idea-note').first()).toContainText('Every moment', { timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  // Every moment written; the kitchen with her partner, the rest alone.
  await expect.poll(() => asked.length, { timeout: 60_000 }).toBeGreaterThanOrEqual(4);
  expect(asked[0]!.who.length).toBe(1);
  expect(asked.slice(1).every(scene => scene.who.length === 0)).toBe(true);
  await expect(page.getByTestId('day-idea-dialogue-progress')).toHaveCount(0, { timeout: 30_000 });
  await expect
    .poll(async () => JSON.parse((await storedSceneTool(page)) || '{}').scripts?.[0]?.source ?? '', { timeout: 30_000 })
    .toContain('Is one mine?');
  // The card shows its scene: his line and hers, cues read as names ("Theo", not "THEO").
  const scene = page.getByTestId('short-moment-scene-morning').first();
  await expect(scene).toContainText('Theo: Is one mine?', { timeout: 30_000 });
  await expect(scene).toContainText('If you ask nicely.');
  // Its lines written, the moment's shots were planned again by the rules: said, with Plan with
  // the LLM (2026-12-06) — the LLM's plan replaces those, the kept ones stay.
  const replan = page.getByTestId('short-rules-replan-morning').first();
  await expect(replan).toContainText('planned again by the rules');
  await page.route('**/api/script-shots', async route => {
    const sent = route.request().postDataJSON() as { scene: { id: string } };
    const shot = (n: number, extra: Record<string, unknown>) => ({
      id: `${sent.scene.id}-llm-${n}`,
      sceneId: sent.scene.id,
      framing: 'waist',
      who: [],
      seconds: 3,
      ...extra,
    });
    await route.fulfill({
      json: {
        shots: [
          shot(1, { purpose: 'establishing', action: 'The kitchen, morning light.' }),
          shot(2, { purpose: 'insert', action: 'Two cups steam on the counter.' }),
          shot(3, { purpose: 'dialogue', who: ['THEO'], speaker: 'THEO', line: 'Is one mine?' }),
          shot(4, { purpose: 'dialogue', who: ['SCENE CAST'], speaker: 'SCENE CAST', line: 'If you ask nicely.' }),
          shot(5, { purpose: 'reaction', who: ['THEO'], action: 'Theo smiles.' }),
        ],
      },
    });
  });
  await page.getByTestId('short-plan-llm-morning').first().click();
  await expect(page.getByTestId('short-rules-replan-morning')).toHaveCount(0, { timeout: 15_000 });
  await expect
    .poll(async () => {
      const tool = JSON.parse((await storedSceneTool(page)) || '{}');
      const shots = (tool.scripts?.[0]?.shots ?? []) as Array<{ sceneId: string; action?: string; byRules?: boolean }>;
      const insert = shots.find(shot => shot.action === 'Two cups steam on the counter.');
      // That moment's shots are the LLM's now (the other moments keep theirs, said on their cards).
      return [Boolean(insert), shots.some(shot => shot.sceneId === insert?.sceneId && shot.byRules)];
    })
    .toEqual([true, false]);

  // Render the short (Step 5d): every shot of every moment, animated — the written scenes' new
  // shots made into Scenes first.
  await expect(page.getByTestId('day-make-short-shots').first()).toContainText('shots');
  // Stills first: the animatic is watched, then the moments to animate picked (Short's review).
  await expect(page.getByTestId('day-make-short-animate').first()).toHaveValue('none');
  await expect(async () => {
    await page.getByTestId('day-make-short').first().click({ timeout: 10_000 });
    await expect(page.getByTestId('day-short-run-here').first()).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  await expect
    .poll(
      async () => {
        const tool = JSON.parse((await storedSceneTool(page)) || '{}');
        const shots = (tool.scripts?.[0]?.shots ?? []) as Array<{ madeSceneId?: string }>;
        const items = (tool.run?.items ?? []) as Array<{ include: boolean }>;
        return [
          shots.length > 4 && shots.every(shot => shot.madeSceneId),
          items.length === shots.length,
          // Stills (the default): its clips come after the animatic (Short's review).
          tool.run?.auto?.animate === false,
        ].join('|');
      },
      { timeout: 60_000 }
    )
    .toBe('true|true|true');
});

test('Next short makes a new short; the one before is left as it was', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/day-premise', route => {
    calls += 1;
    const what = calls === 1 ? 'pouring coffee at the counter' : 'walking the dog at dawn';
    return route.fulfill({
      json: {
        beats: ['morning', 'afternoon', 'evening', 'night'].map(slotId => ({
          slotId,
          beat: `${what} (${slotId})`,
          setting: calls === 1 ? 'small kitchen' : 'park path',
        })),
      },
    });
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          slots: [{ id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    await input.fill('a slow Sunday at home');
    await page.getByTestId('day-idea-write').first().click({ timeout: 2000 });
    await expect(page.getByTestId('day-idea-note').first()).toContainText('Every moment', { timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await expect.poll(() => storedScripts(page), { timeout: 30_000 }).toMatch(/^1\|/);

  // Cut's Next short (?tomorrow=1): the next day written, and a second short made for it.
  await gotoStable(page, `/day?character=${CAST}&tomorrow=1`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-progress-scene-morning').first()).toContainText('walking the dog', {
    timeout: 30_000,
  });
  await expect.poll(() => storedScripts(page), { timeout: 30_000 }).toMatch(/^2\|/);
  // The first short still has its own moments.
  const sources = async () =>
    ((JSON.parse((await storedSceneTool(page)) || '{}').scripts ?? []) as Array<{ source: string }>)
      .map(script => (/coffee/.test(script.source) ? 'coffee' : /dog/.test(script.source) ? 'dog' : '?'))
      .sort()
      .join(',');
  await expect.poll(sources, { timeout: 30_000 }).toBe('coffee,dog');
});

// One renderer per run (2026-11-08): a run another tab is rendering (its lock fresh) is left
// running here — not paused as if after a reload, not resumed a second time.
test('a run rendering in another tab is left to it', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  const scene = sceneWithTakes();
  // The other tab's lock, renewed as it would be while it renders.
  await page.addInitScript(() => {
    const hold = () =>
      window.localStorage.setItem(
        'castcut-run-lock-v1',
        JSON.stringify({ runId: 'run-elsewhere', holder: 'tab-other', at: Date.now() })
      );
    hold();
    window.setInterval(hold, 2000);
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...scene,
        run: {
          id: 'run-elsewhere',
          castId: CAST,
          label: 'Overnight',
          items: [{ sceneId: scene.scenes[0]!.id, include: true }],
          maxTakes: 4,
          maxMinutes: 60,
          skipKept: false,
          resumeOnReload: true,
          state: 'running',
          position: 0,
          log: [],
          createdAt: 1,
          updatedAt: 1,
        },
      },
    },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-run')).toBeVisible({ timeout: 60_000 });
  // Past the resume-after-reload delay: still the other tab's, nothing paused or queued here.
  await page.waitForTimeout(8000);
  const run = JSON.parse((await storedSceneTool(page)) || '{}').run ?? {};
  expect(run.state).toBe('running');
  expect((run.log ?? []).map((entry: { event: string }) => entry.event)).not.toContain('paused');
  expect(queued).toHaveLength(0);
});

// Phase 3 (2026-11-13): the server's lease says who renders a run, across devices. A run another
// device renders (its lease fresh) isn't paused by a page opened here, and Resume here leaves it
// to that device. The lease API is stubbed: CI's server has no storage.
test('a run another device renders is left to it (the server’s lease)', async ({ page }) => {
  const queued = await stubComfyQueue(page);
  const scene = sceneWithTakes();
  const lease = { runId: 'run-phone', holder: 'phone-1', renewedAt: Date.now() };
  const claims: string[] = [];
  await page.route(/\/api\/scene-runs\/lease(?:\?.*)?$/, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { lease, fresh: true } });
    const body = route.request().postDataJSON() as { action?: string };
    claims.push(body.action ?? '');
    return route.fulfill({ json: body.action === 'claim' ? { held: false, lease } : { released: false } });
  });
  const runOf = (state: string) => ({
    id: 'run-phone',
    castId: CAST,
    label: 'On the phone',
    items: [{ sceneId: scene.scenes[0]!.id, include: true }],
    maxTakes: 4,
    maxMinutes: 60,
    skipKept: false,
    resumeOnReload: true,
    state,
    position: 0,
    log: [],
    createdAt: 1,
    updatedAt: 1,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: cast, tools: { scene: { ...scene, run: runOf('running') } } },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-run')).toBeVisible({ timeout: 60_000 });
  // Past the resume-after-reload delay: still the phone's — nothing paused or queued here.
  await page.waitForTimeout(8000);
  const run = JSON.parse((await storedSceneTool(page)) || '{}').run ?? {};
  expect(run.state).toBe('running');
  expect((run.log ?? []).map((entry: { event: string }) => entry.event)).not.toContain('paused');
  expect(queued).toHaveLength(0);
});

// A moment's time of day, chosen on Short (2026-11-08): its label says it, and it is kept.
test('a Short moment’s time of day is chosen in its editor', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          slots: [{ id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  await expect(page.getByTestId('day-idea-input').first()).toBeVisible({ timeout: 30_000 });
  await openDaySlotSheet(page, 'morning');
  const time = page.getByTestId('day-slot-sheet').getByTestId('day-slot-time');
  await expect(time).toBeVisible();
  await time.getByTestId('day-slot-time-night').click();
  await expect(page.getByTestId('day-progress-morning').first()).toContainText('Night', { timeout: 10_000 });
  const stored = () =>
    page.evaluate(
      () =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve('');
          request.onsuccess = () => {
            const get = request.result.transaction('kv', 'readonly').objectStore('kv').get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              request.result.close();
              const slot = get.result?.value?.tools?.day?.slots?.[0];
              resolve(slot ? `${slot.id}|${slot.timeOfDay}|${slot.label}` : '');
            };
            get.onerror = () => resolve('');
          };
        })
    );
  await expect.poll(stored, { timeout: 15_000 }).toBe('morning|night|Night');
});

// Step 4b (2026-11-08): the short is the record — a moment edited on its Scene is the board's.
test('a Short moment edited on its Scene shows on the board', async ({ page }) => {
  await page.route('**/api/day-premise', route =>
    route.fulfill({
      json: {
        beats: ['morning', 'afternoon', 'evening', 'night'].map(slotId => ({
          slotId,
          beat: `pouring coffee (${slotId})`,
          setting: 'small kitchen',
        })),
      },
    })
  );
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          slots: [{ id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    await input.fill('a slow Sunday at home');
    await page.getByTestId('day-idea-write').first().click({ timeout: 2000 });
    await expect(page.getByTestId('day-idea-note').first()).toContainText('Every moment', { timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId('day-short-sync').first()).toContainText('stay in step', { timeout: 30_000 });

  // On Scene (written with no app page open): the morning's beat changed.
  await editStoredTools(page, tools => {
    const scenes = tools.scene!.scenes as Array<Record<string, unknown>>;
    const morning = scenes.find(scene => scene.fromDaySlot === 'morning')!;
    morning.slot = { ...(morning.slot as object), sceneHints: 'reads the paper on the porch' };
    morning.updatedAt = Date.now();
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-progress-scene-morning').first()).toContainText('reads the paper', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('day-short-sync').first()).toContainText('stay in step');
  expect(await storedScripts(page)).toMatch(/^1\|/);
});

// A short is one stretch of time (2026-11-08): Write it titles each moment and gives them one
// time; the plan bar's Time sets it on every moment.
test('Write it titles each moment at one time; Time sets every moment', async ({ page }) => {
  await page.route('**/api/day-premise', route =>
    route.fulfill({
      json: {
        beats: [
          { slotId: 'morning', title: 'Last touches', timeOfDay: 'evening', beat: 'standing at the set table straightening a napkin', setting: 'candlelit dining room' },
          { slotId: 'afternoon', title: 'The doorbell', timeOfDay: 'evening', beat: 'standing at the open door smiling', setting: 'warm hallway' },
          { slotId: 'evening', title: 'A toast', timeOfDay: 'evening', beat: 'standing at the table raising a glass', setting: 'candlelit dining room' },
          { slotId: 'night', title: 'Washing up', timeOfDay: 'evening', beat: 'standing at the sink rinsing a glass', setting: 'small kitchen' },
        ],
      },
    })
  );
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { day: { stillsCharacterId: CAST, dayMood: 'everyday' } },
    },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await openShortSetup(page);
  const input = page.getByTestId('day-idea-input').first();
  await expect(input).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    await input.fill('she hosts her first dinner party');
    await page.getByTestId('day-idea-write').first().click({ timeout: 2000 });
    await expect(page.getByTestId('day-idea-note').first()).toContainText('Every moment', { timeout: 5000 });
  }).toPass({ timeout: 60_000 });
  // Each card its title, its time beside it; the bar says the one time.
  await expect(page.getByTestId('day-progress-morning').first()).toContainText('Last touches');
  await expect(page.getByTestId('day-progress-morning').first()).toContainText('Evening');
  await expect(page.getByTestId('day-progress-night').first()).toContainText('Washing up');
  const time = page.getByTestId('day-short-time').first();
  await expect(time).toHaveValue('evening');
  await time.selectOption('night');
  await expect(page.getByTestId('day-progress-morning').first()).toContainText('Night');
  await expect(page.getByTestId('day-progress-morning').first()).toContainText('Last touches');
});

// Script notes (2026-11-08): what a still can't hold, flagged by rule; Fix with the LLM writes a
// new version of that scene, reviewed before it's used.
test('script notes flag a crowded scene; Fix with the LLM offers a new version to review', async ({ page }) => {
  const asked: Array<Record<string, unknown>> = [];
  await routeScriptEpisode(page, async route => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    // The story bible (Script brief item 1): drafted after the outline.
    if ((body as { step: string }).step === 'bible') return route.fulfill({ json: { people: 'NORA — dry, few words.', open: 'Who sent the letter?' } });
    if ((body as { step: string }).step === 'read') return route.fulfill({ json: { text: 'NO NOTES' } });
    asked.push(body);
    await route.fulfill({
      json: { text: 'INT. CAFE - DAY\n\nLena wipes the counter while Rob counts the till.\n\nLENA\nFull day.\n\nROB\nBelieve it.\n' },
    });
  });
  const source = [
    'INT. CAFE - DAY',
    '',
    'A montage of the café filling up.',
    '',
    'LENA',
    'Full day.',
    '',
    'ROB',
    'Believe it.',
    '',
    'MAYA',
    'Me too.',
    '',
    'EXT. BEACH - NIGHT',
    '',
    'Lena walks the shore.',
    '',
  ].join('\n');
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: { scripts: [{ id: 'script-notes', castId: CAST, name: 'Notes', source, createdAt: 1, updatedAt: 1 }] } },
  });
  await openScriptPage(page, `character=${CAST}&script=script-notes`);
  const cafe = page.getByTestId('script-scene-int-cafe-day');
  await expect(cafe).toBeVisible({ timeout: 60_000 });
  if ((await cafe.getAttribute('open')) === null) await cafe.locator('summary').click();
  await expect(page.getByTestId('script-finding-script-many')).toContainText('3 people speak on screen here');
  await expect(page.getByTestId('script-finding-script-unfilmable')).toContainText('montage');
  await page.getByTestId('script-finding-fix-script-many').click();
  // The rewrite comes back as a new version to review, nothing replaced yet.
  await expect(page.getByTestId('script-reimport-text')).toHaveValue(/Lena wipes the counter while Rob counts the till/, { timeout: 30_000 });
  await expect(page.getByTestId('script-reimport-text')).toHaveValue(/EXT\. BEACH - NIGHT/);
  expect(asked[0]).toMatchObject({ step: 'revise' });
  expect(String(asked[0]!.scene)).toContain('A montage of the café filling up.');
  expect(String(asked[0]!.scene)).not.toContain('BEACH');
});

// A cut with a short's scene in it (Step 5e, 2026-11-09): from Short's "Add to a cut", the
// episode's cut takes the short's scene after the scene picked; Take out leaves it out again.
test('a short’s scene added to an episode’s cut, after the scene picked', async ({ page }) => {
  const take = (id: string) => [{ id: `take-${id}`, promptId: `take-${id}`, imageUrl: `/icon.svg?${id}`, at: 1 }];
  const sceneOf = (id: string, scriptId: string, sceneId: string, n: number) => ({
    id,
    castId: CAST,
    name: id,
    slot: { id: 'evening', label: 'Evening', location: 'a place', sceneHints: 'standing still' },
    dayMood: 'everyday',
    takes: take(id),
    keptTakeId: `take-${id}`,
    fromScript: { scriptId, sceneId, shotId: `${sceneId}~1` },
    createdAt: n,
    updatedAt: n,
  });
  const shotOf = (sceneId: string, madeSceneId: string) => ({
    id: `${sceneId}~1`,
    sceneId,
    purpose: 'action',
    framing: 'waist',
    who: [],
    seconds: 3,
    madeSceneId,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        isolateSubject: false,
        scenes: [
          sceneOf('ep-cafe', 'episode', 'int-cafe-day', 1),
          sceneOf('ep-pier', 'episode', 'ext-pier-night', 2),
          sceneOf('sh-kitchen', 'short', 'int-kitchen-morning', 3),
        ],
        scripts: [
          {
            id: 'episode',
            castId: CAST,
            name: 'The episode',
            source: 'INT. CAFE - DAY\n\nShe waits.\n\nEXT. PIER - NIGHT\n\nShe leaves.\n',
            shots: [shotOf('int-cafe-day', 'ep-cafe'), shotOf('ext-pier-night', 'ep-pier')],
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'short',
            castId: CAST,
            name: 'Her morning',
            source: 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n',
            shots: [shotOf('int-kitchen-morning', 'sh-kitchen')],
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      },
    },
  });
  // The scripts go into their own store when Script opens (as a user's did).
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-episode')).toBeVisible({ timeout: 60_000 });
  // The episode's cut (as Script's Cut its Scenes opens it), with Short's Add to a cut.
  await gotoStable(page, `/cut?from=scenes&character=${CAST}&script=episode&add=short`);
  await dismissBlockingOverlays(page);
  const box = page.getByTestId('cut-add-scenes');
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(box.getByTestId('cut-add-scenes-script')).toHaveValue('short');
  await expect(box.getByTestId('cut-add-scenes-scene')).toContainText('INT. KITCHEN - MORNING');
  await box.getByTestId('cut-add-scenes-after').selectOption({ label: 'after INT. CAFE - DAY' });
  await box.getByTestId('cut-add-scenes-add').click();
  const rows = page.getByTestId('cut-shot-list').locator('[data-testid^="cut-shot-scenes:"]');
  await expect
    .poll(async () => rows.evaluateAll(list => list.map(row => row.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['cut-shot-scenes:ep-cafe', 'cut-shot-scenes:sh-kitchen', 'cut-shot-scenes:ep-pier']);
  await expect(page.getByTestId('cut-added-scene')).toContainText('Her morning');
  // Take out: the episode alone again; the short's Scene is left as it is.
  await page.getByTestId('cut-added-scene-remove').click();
  await expect
    .poll(async () => rows.evaluateAll(list => list.map(row => row.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['cut-shot-scenes:ep-cafe', 'cut-shot-scenes:ep-pier']);
});

// Cards in the script's order (Step 5f, 2026-11-09): a Short's board shows its moments as its
// script orders its scenes, not by time of day — a night scene written first comes first.
test('a Short’s cards follow its script’s order', async ({ page }) => {
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string, n: number) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-order', sceneId, shotId: `${sceneId}-moment` },
    createdAt: n,
    updatedAt: n,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        slots: [
          { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
        ],
        dayLength: 2,
        shortLink: { castId: CAST, scriptId: 'short-order', fingerprint: '', syncedAt: 1 },
        shortLinkedFor: [CAST],
      },
      scene: {
        isolateSubject: false,
        scenes: [
          moment('order-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed', 1),
          moment('order-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee', 2),
        ],
        scripts: [
          {
            id: 'short-order',
            castId: CAST,
            name: 'Backwards',
            source: 'INT. BEDROOM - NIGHT\n\nreading in bed\n\nINT. SMALL KITCHEN - MORNING\n\nmaking coffee\n',
            castMap: { 'SCENE CAST': CAST },
            shots: [
              { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'order-night' },
              { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'order-morning' },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  }, { once: true });
  // The scripts go into their own store when Script opens (as a user's did).
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-order')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const cards = page.locator('[data-testid^="day-progress-edit-"]');
  await expect
    .poll(async () => cards.evaluateAll(list => list.map(card => card.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['day-progress-edit-night', 'day-progress-edit-morning']);
});

test('a scene added on Script gets its card on the Short', async ({ page }) => {
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string, n: number) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-grown', sceneId, shotId: `${sceneId}-moment` },
    createdAt: n,
    updatedAt: n,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        slots: [
          { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
          { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
        ],
        dayLength: 2,
        shortLink: { castId: CAST, scriptId: 'short-grown', fingerprint: '', syncedAt: 1 },
        shortLinkedFor: [CAST],
      },
      scene: {
        isolateSubject: false,
        scenes: [
          moment('grown-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee', 1),
          moment('grown-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed', 2),
        ],
        scripts: [
          {
            id: 'short-grown',
            castId: CAST,
            name: 'Grown',
            // The café written on Script, between the two moments the board made.
            source:
              'INT. SMALL KITCHEN - MORNING\n\nmaking coffee\n\nINT. CAFE - AFTERNOON\n\nwaits at the window table\n\nINT. BEDROOM - NIGHT\n\nreading in bed\n',
            castMap: { 'SCENE CAST': CAST },
            shots: [
              { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'grown-morning' },
              { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'grown-night' },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  }, { once: true });
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-grown')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const cards = page.locator('[data-testid^="day-progress-edit-"]');
  // The board grows by one: the café's card, in the script's order.
  await expect
    .poll(async () => cards.evaluateAll(list => list.map(card => card.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['day-progress-edit-morning', 'day-progress-edit-afternoon', 'day-progress-edit-night']);
  await expect(page.getByText('waits at the window table').first()).toBeVisible();
  // Read back after a reload: still three, and the script still has one café.
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect
    .poll(async () => cards.evaluateAll(list => list.map(card => card.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['day-progress-edit-morning', 'day-progress-edit-afternoon', 'day-progress-edit-night']);
  // The board wrote no second café into the short, and the café has one Scene, on its card.
  const cafe = async () => {
    const scene = JSON.parse((await storedSceneTool(page)) || '{}') as {
      scripts?: Array<{ id: string; source: string }>;
      scenes?: Array<{ fromDaySlot?: string; fromScript?: { scriptId: string; sceneId: string } }>;
    };
    const script = scene.scripts?.find(entry => entry.id === 'short-grown');
    const scenes = (scene.scenes ?? []).filter(
      entry => entry.fromScript?.scriptId === 'short-grown' && entry.fromScript.sceneId === 'int-cafe-afternoon'
    );
    return `${(script?.source.match(/INT\. CAFE/g) ?? []).length}|${scenes.map(entry => entry.fromDaySlot).join(',')}`;
  };
  await expect.poll(cafe, { timeout: 15_000 }).toBe('1|afternoon');
});

// A scene removed on Script (a new version imported without it) takes its card with it: the card
// was tied to it through its Scene, and the board's next sync wrote the scene back (2026-11-10).
test('a scene removed on Script empties its card on the Short', async ({ page }) => {
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string, n: number) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-cut', sceneId, shotId: `${sceneId}-moment` },
    createdAt: n,
    updatedAt: n,
  });
  // The board as it last went into its short (in step): the re-import is the only change.
  const board = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
      { id: 'afternoon', label: 'Afternoon', location: 'cafe', sceneHints: 'waits at the window table' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
    ],
    dayLength: 3,
  } as DayToolCache;
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        ...board,
        shortLink: { castId: CAST, scriptId: 'short-cut', fingerprint: dayShortFingerprint(board), syncedAt: 1 },
        shortLinkedFor: [CAST],
      },
      scene: {
        isolateSubject: false,
        scenes: [
          moment('cut-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee', 1),
          moment('cut-cafe', 'afternoon', 'int-cafe-afternoon', 'cafe', 'waits at the window table', 2),
          moment('cut-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed', 3),
        ],
        scripts: [
          {
            id: 'short-cut',
            castId: CAST,
            name: 'Cut down',
            // The café re-imported away on Script; its shot stays, as no longer in the script.
            source: 'INT. SMALL KITCHEN - MORNING\n\nmaking coffee\n\nINT. BEDROOM - NIGHT\n\nreading in bed\n',
            castMap: { 'SCENE CAST': CAST },
            shots: [
              { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'cut-morning' },
              { id: 'int-cafe-afternoon-moment', sceneId: 'int-cafe-afternoon', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'cut-cafe' },
              { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'cut-night' },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  }, { once: true });
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-cut')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByText('reading in bed').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('waits at the window table')).toHaveCount(0, { timeout: 30_000 });
  // The café's Scene stays, untied from the card; the short gets no café back, after a reload too.
  const cafe = async () => {
    const scene = JSON.parse((await storedSceneTool(page)) || '{}') as {
      scripts?: Array<{ id: string; source: string }>;
      scenes?: Array<{ id: string; fromDaySlot?: string }>;
    };
    const script = scene.scripts?.find(entry => entry.id === 'short-cut');
    const own = (scene.scenes ?? []).find(entry => entry.id === 'cut-cafe');
    return `${(script?.source.match(/CAFE/g) ?? []).length}|${own ? (own.fromDaySlot ?? 'untied') : 'gone'}`;
  };
  await expect.poll(cafe, { timeout: 15_000 }).toBe('0|untied');
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByText('reading in bed').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('waits at the window table')).toHaveCount(0);
  await expect.poll(cafe, { timeout: 15_000 }).toBe('0|untied');
});

// An episode opened again (Cast → Films → the season) is not the short it replaces: the board kept
// that short's link, and the episode's moments were written over the short's script (2026-12-02).
test("an episode opened again from the Cast page leaves the current short's script alone", async ({ page }) => {
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string, n: number) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-now', sceneId, shotId: `${sceneId}-moment` },
    createdAt: n,
    updatedAt: n,
  });
  const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
  const board = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
    ],
    stills: [{ slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'now-m' }],
    dayLength: 2,
  } as DayToolCache;
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          ...board,
          shortLink: { castId: CAST, scriptId: 'short-now', fingerprint: dayShortFingerprint(board), syncedAt: 1 },
          shortLinkedFor: [CAST],
        },
        scene: {
          isolateSubject: false,
          scenes: [
            moment('now-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee', 1),
            moment('now-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed', 2),
          ],
          scripts: [
            {
              id: 'short-now',
              castId: CAST,
              name: 'Now',
              source: 'INT. SMALL KITCHEN - MORNING\n\nmaking coffee\n\nINT. BEDROOM - NIGHT\n\nreading in bed\n',
              castMap: { 'SCENE CAST': CAST },
              shots: [
                { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'now-morning' },
                { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'now-night' },
              ],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-now')).toBeVisible({ timeout: 60_000 });
  const now = Date.now();
  await putAppKv(page, {
    'play-series-v1': {
      version: 1,
      series: [
        {
          id: 's1',
          characterId: CAST,
          title: 'Season 1',
          createdAt: now - 2000,
          updatedAt: now,
          episodes: [
            {
              id: 'e1',
              cutAt: now - 1000,
              filename: 'd1.webm',
              places: ['beach'],
              day: {
                slots: [
                  { id: 'morning', label: 'Morning', location: 'beach', sceneHints: 'swims out past the waves' },
                  { id: 'night', label: 'Night', location: 'bonfire', sceneHints: 'sings by the fire' },
                ],
                stills: [{ slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'ep-m' }],
                dayLength: 2,
                dayMood: 'everyday',
              },
            },
          ],
        },
      ],
    },
  });
  await gotoStable(page, `/characters/${CAST}?media=films`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('cast-season-episode-day').locator('summary').click();
  await page.getByTestId('cast-episode-reopen').click();
  await page.waitForURL(/\/day\?/, { timeout: 30_000 });
  await dismissBlockingOverlays(page);
  await expect(page.getByText('swims out past the waves').first()).toBeVisible({ timeout: 30_000 });
  // Short open long enough to sync (1.5 s after a change): the short's script is as it was.
  await page.waitForTimeout(5_000);
  const script = async () => {
    const scene = JSON.parse((await storedSceneTool(page)) || '{}') as {
      scripts?: Array<{ id: string; source: string }>;
    };
    const own = scene.scripts?.find(entry => entry.id === 'short-now');
    return own ? `${/KITCHEN/.test(own.source)}|${/BEACH/.test(own.source)}` : 'gone';
  };
  await expect.poll(script, { timeout: 10_000 }).toBe('true|false');
  // And the short it replaced comes back, still its short.
  await page.getByTestId('day-set-aside-back').click();
  await expect(page.getByText('reading in bed').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3_000);
  await expect.poll(script, { timeout: 10_000 }).toBe('true|false');
});

// Both changed the same moment: no silent winner (Scene revisions, 2026-12-07 — before, the card's
// edit went in over Script's). The script keeps Script's beat and its other edits; the card's
// waits on the moment's Scene, and the card says to choose on Shot. Still no "Use it as it is /
// Copy again" box for the whole short.
test("a moment changed on the board and on Script: both kept, chosen on Shot", async ({ page }) => {
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string, n: number) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-both', sceneId, shotId: `${sceneId}-moment` },
    createdAt: n,
    updatedAt: n,
  });
  // The board as the short last took it…
  const synced = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
    ],
    dayLength: 2,
  } as DayToolCache;
  // …then the night's beat changed on the board, and on Script (with the morning's too).
  const board = {
    ...synced,
    slots: synced.slots!.map(slot => (slot.id === 'night' ? { ...slot, sceneHints: 'turns off the lamp' } : slot)),
  } as DayToolCache;
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          ...board,
          shortLink: { castId: CAST, scriptId: 'short-both', fingerprint: dayShortFingerprint(synced), syncedAt: 1 },
          shortLinkedFor: [CAST],
        },
        scene: {
          isolateSubject: false,
          scenes: [
            moment('both-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee', 1),
            moment('both-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed', 1),
          ],
          scripts: [
            {
              id: 'short-both',
              castId: CAST,
              name: 'Both',
              source:
                'INT. SMALL KITCHEN - MORNING\n\nmaking coffee\n\nThe radio hums.\n\nINT. BEDROOM - NIGHT\n\nfalls asleep over her book\n',
              castMap: { 'SCENE CAST': CAST },
              shots: [
                { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'both-morning' },
                { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'both-night' },
              ],
              createdAt: 1,
              updatedAt: 5,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-both')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByText('turns off the lamp').first()).toBeVisible({ timeout: 30_000 });
  const source = async () => {
    const scene = JSON.parse((await storedSceneTool(page)) || '{}') as { scripts?: Array<{ id: string; source: string }> };
    const own = scene.scripts?.find(entry => entry.id === 'short-both')?.source ?? '';
    return `${/turns off the lamp/.test(own)}|${/falls asleep/.test(own)}|${/The radio hums\./.test(own)}`;
  };
  await expect
    .poll(
      async () => {
        const scene = JSON.parse((await storedSceneTool(page)) || '{}') as {
          scenes?: Array<{ id: string; pendingEdit?: { slot: { sceneHints?: string }; from: string } }>;
        };
        const edit = scene.scenes?.find(entry => entry.id === 'both-night')?.pendingEdit;
        return edit ? `${edit.slot.sceneHints}|${edit.from}` : '';
      },
      { timeout: 15_000 }
    )
    .toBe('turns off the lamp|short');
  await expect.poll(source, { timeout: 15_000 }).toBe('false|true|true');
  await expect(page.getByTestId('short-two-versions-night').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('day-short-sync')).toContainText('stay in step');
  await expect(page.getByTestId('day-short-choice')).toHaveCount(0);
});

// A short's moment changed away from Short (2026-12-03): Send to Short moment on Scene reaches
// its script a moment later, Short never opened — before, Script and Cut read the old moment
// until Short was opened again.
test("a Scene sent to a short's moment reaches its script without opening Short", async ({ page }) => {
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-sent', sceneId, shotId: `${sceneId}-moment` },
    createdAt: 1,
    updatedAt: 1,
  });
  const board = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
    ],
    dayLength: 2,
  } as DayToolCache;
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          ...board,
          shortLink: { castId: CAST, scriptId: 'short-sent', fingerprint: dayShortFingerprint(board), syncedAt: 1 },
          shortLinkedFor: [CAST],
        },
        scene: {
          isolateSubject: false,
          activeSceneId: 'loose-pier',
          // The open Scene's working copy (the page shows and saves this one).
          slots: [{ id: 'morning', label: 'Morning', location: 'pier', sceneHints: 'feeds the gulls' }],
          scenes: [
            moment('sent-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee'),
            moment('sent-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed'),
            {
              id: 'loose-pier',
              castId: CAST,
              name: 'Pier',
              slot: { id: 'morning', label: 'Morning', location: 'pier', sceneHints: 'feeds the gulls' },
              dayMood: 'everyday',
              takes: [],
              createdAt: 2,
              updatedAt: 2,
            },
          ],
          scripts: [
            {
              id: 'short-sent',
              castId: CAST,
              name: 'Sent',
              source: 'INT. SMALL KITCHEN - MORNING\n\nmaking coffee\n\nINT. BEDROOM - NIGHT\n\nreading in bed\n',
              castMap: { 'SCENE CAST': CAST },
              shots: [
                { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'sent-morning' },
                { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'sent-night' },
              ],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-sent')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const pick = page.getByTestId('scene-send-day-slot');
  await expect(pick).toBeVisible({ timeout: 60_000 });
  await pick.focus();
  await pick.selectOption('morning');
  await page.getByTestId('scene-send-day-go').click();
  // Short is never opened: the script has the pier in the morning's place, the night as it was.
  const script = async () => {
    const scene = JSON.parse((await storedSceneTool(page)) || '{}') as { scripts?: Array<{ id: string; source: string }> };
    const own = scene.scripts?.find(entry => entry.id === 'short-sent')?.source ?? '';
    return `${/PIER/.test(own)}|${/feeds the gulls/.test(own)}|${/KITCHEN/.test(own)}|${/reading in bed/.test(own)}`;
  };
  await expect.poll(script, { timeout: 20_000 }).toBe('true|true|false|true');
  // And the board's link moved with it (in step: Short has nothing left to write).
  const linkPrint = async () => {
    const day = JSON.parse((await storedDayTool(page)) || '{}') as { shortLink?: { fingerprint?: string } };
    return Boolean(day.shortLink?.fingerprint) && day.shortLink?.fingerprint !== dayShortFingerprint(board);
  };
  await expect.poll(linkPrint, { timeout: 10_000 }).toBe(true);
});

// Item 5 of the Short brief (2026-12-03): Cover this moment plans a one-shot moment as its wide
// (the card's own shot and Scene) and a close on her; the card shows its shots inside.
test('Cover this moment: a one-shot moment gets its wide and a close, shown on its card', async ({ page }) => {
  const board = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
    ],
    dayLength: 2,
  } as DayToolCache;
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-cover', sceneId, shotId: `${sceneId}-moment` },
    createdAt: 1,
    updatedAt: 1,
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          ...board,
          shortLink: { castId: CAST, scriptId: 'short-cover', fingerprint: dayShortFingerprint(board), syncedAt: 1 },
          shortLinkedFor: [CAST],
        },
        scene: {
          isolateSubject: false,
          scenes: [
            moment('cover-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee'),
            moment('cover-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed'),
          ],
          scripts: [
            {
              id: 'short-cover',
              castId: CAST,
              name: 'Cover',
              source: 'INT. SMALL KITCHEN - MORNING\n\nmaking coffee\n\nINT. BEDROOM - NIGHT\n\nreading in bed\n',
              castMap: { 'SCENE CAST': CAST },
              shots: [
                { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'cover-morning' },
                { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'cover-night' },
              ],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-cover')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const cover = page.getByTestId('short-cover-morning');
  await expect(cover).toBeVisible({ timeout: 30_000 });
  await cover.click();
  // The card shows the moment's shots now; the night is still one shot, still offered.
  await expect(page.getByTestId('short-moment-scene-morning')).toContainText('2 shots', { timeout: 15_000 });
  await expect(page.getByTestId('short-cover-morning')).toHaveCount(0);
  await expect(page.getByTestId('short-cover-night')).toBeVisible();
  const shots = async () => {
    const scene = JSON.parse((await storedSceneTool(page)) || '{}') as {
      scripts?: Array<{ id: string; shots?: Array<{ id: string; sceneId: string; framing: string; cover?: boolean; madeSceneId?: string }> }>;
    };
    const own = (scene.scripts?.find(entry => entry.id === 'short-cover')?.shots ?? []).filter(
      shot => shot.sceneId === 'int-small-kitchen-morning'
    );
    return own.map(shot => `${shot.framing}|${shot.cover ? 'cover' : ''}|${shot.madeSceneId ?? ''}`).join(',');
  };
  // The wide is the card's shot (its Scene kept), covered too (it shows her); the close is new.
  await expect.poll(shots, { timeout: 15_000 }).toBe('full|cover|cover-morning,head|cover|');
  // After a reload too (the board edits that follow keep them: short-cover.test.ts).
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('short-moment-scene-morning')).toContainText('2 shots', { timeout: 30_000 });
});

// Scene brief item 1 (2026-12-03): a shot of a script shows the kept stills of the shot before and
// after; tapping one opens it, and [ ] step through the script's order. A loose shot shows none.
for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'desk'}: the shots either side of a script's shot, and [ ] in its order`, async ({ page }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';
    const made = (id: string, name: string, sceneId: string, shotId: string, createdAt: number, kept: boolean) => ({
      id,
      castId: CAST,
      name,
      slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: name },
      dayMood: 'everyday',
      takes: kept ? [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: thumb, at: 1 }] : [],
      ...(kept ? { keptTakeId: `${id}-t` } : {}),
      fromScript: { scriptId: 'nb-script', sceneId, shotId },
      createdAt,
      updatedAt: createdAt,
    });
    // Made out of order: the script's order (1A, 1B, 2A) decides, not when they were made.
    const scenes = [
      made('nb-2a', '2A Bar', 'int-bar-night', 'b1', 1, true),
      made('nb-1b', '1B Kitchen close', 'int-kitchen-morning', 'k2', 2, false),
      made('nb-1a', '1A Kitchen wide', 'int-kitchen-morning', 'k1', 3, true),
      { ...made('nb-loose', 'Loose', '', '', 4, false), fromScript: undefined },
    ];
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: cast,
        tools: {
          scene: {
            isolateSubject: false,
            activeSceneId: 'nb-1b',
            slots: [scenes[1]!.slot],
            scenes,
            scripts: [
              {
                id: 'nb-script',
                castId: CAST,
                name: 'Neighbours',
                source: 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n\nINT. BAR - NIGHT\n\nShe waits.\n',
                shots: [
                  { id: 'k1', sceneId: 'int-kitchen-morning', purpose: 'establishing', framing: 'full', who: [], seconds: 3, madeSceneId: 'nb-1a' },
                  { id: 'k2', sceneId: 'int-kitchen-morning', purpose: 'action', framing: 'head', who: [], seconds: 3, madeSceneId: 'nb-1b' },
                  { id: 'b1', sceneId: 'int-bar-night', purpose: 'establishing', framing: 'full', who: [], seconds: 3, madeSceneId: 'nb-2a' },
                ],
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          },
        },
      },
      { once: true }
    );
    await gotoStable(page, `/scene?character=${CAST}`);
    await dismissBlockingOverlays(page);
    const strip = page.getByTestId('scene-neighbours').first();
    await expect(strip).toBeVisible({ timeout: 60_000 });
    await expect(strip.getByTestId('scene-neighbour-before')).toContainText('1A Kitchen wide');
    await expect(strip.getByTestId('scene-neighbour-after')).toContainText('2A Bar');
    await expect(strip.getByTestId('scene-neighbour-before').locator('img')).toHaveCount(1);
    // Tapping the one after opens it: now the last shot, with 1B before it.
    await strip.getByTestId('scene-neighbour-after').click();
    await expect(page.getByTestId('scene-neighbours').first().getByTestId('scene-neighbour-before')).toContainText(
      '1B Kitchen close',
      { timeout: 15_000 }
    );
    await expect(page.getByTestId('scene-neighbours').first().getByTestId('scene-neighbour-after-none')).toBeVisible();
    if (!phone) {
      // [ steps back in the script's order (by when they were made it would go to 1A).
      await page.locator('body').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('[');
      await expect(page.getByTestId('scene-neighbours').first().getByTestId('scene-neighbour-after')).toContainText(
        '2A Bar',
        { timeout: 15_000 }
      );
      await expect(page.getByTestId('scene-neighbours').first().getByTestId('scene-neighbour-before')).toContainText(
        '1A Kitchen wide'
      );
    }
  });
}

test('a loose shot (no script) shows no shots either side', async ({ page }) => {
  const seeded = sceneWithTakes();
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: { scene: seeded },
  });
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-takes').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('scene-neighbours')).toHaveCount(0);
});

// Screen direction (2026-12-03): a moment with someone else in it says which side she is on in its
// two-shots (read from the first kept one) — and you can swap it, kept as set.
test("a moment with someone else in it: her side in its two-shots, swapped by hand", async ({ page }) => {
  const board = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [{ id: 'evening', label: 'Evening', location: 'bar', sceneHints: 'waits at the counter', line: 'You came.' }],
    dayLength: 1,
  } as DayToolCache;
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        day: {
          ...board,
          shortLink: { castId: CAST, scriptId: 'short-sides', fingerprint: dayShortFingerprint(board), syncedAt: 1 },
          shortLinkedFor: [CAST],
        },
        scene: {
          isolateSubject: false,
          scenes: [
            {
              id: 'sides-evening',
              castId: CAST,
              name: 'Bar',
              slot: { id: 'evening', label: 'evening', location: 'bar', sceneHints: 'waits at the counter', line: 'You came.' },
              dayMood: 'everyday',
              takes: [],
              fromDaySlot: 'evening',
              fromScript: { scriptId: 'short-sides', sceneId: 'int-bar-evening', shotId: 'int-bar-evening-moment' },
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          scriptSides: { 'short-sides|int-bar-evening': { lead: 'left' } },
          scripts: [
            {
              id: 'short-sides',
              castId: CAST,
              name: 'Sides',
              source: 'INT. BAR - EVENING\n\nwaits at the counter\n\nSCENE CAST\nYou came.\n\nTOM\nOf course.\n',
              castMap: { 'SCENE CAST': CAST },
              shots: [
                { id: 'int-bar-evening-moment', sceneId: 'int-bar-evening', purpose: 'dialogue', framing: 'waist', who: ['SCENE CAST'], line: 'You came.', speaker: 'SCENE CAST', seconds: 3, madeSceneId: 'sides-evening' },
              ],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-sides')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const line = page.getByTestId('short-side-evening');
  await expect(line).toContainText('left (read)', { timeout: 30_000 });
  await expect(line).toContainText('her shots alone look right');
  await page.getByTestId('short-side-swap-evening').click();
  await expect(line).toContainText('right (set)');
  const stored = async () =>
    JSON.stringify((JSON.parse((await storedSceneTool(page)) || '{}') as { scriptSides?: unknown }).scriptSides ?? null);
  await expect.poll(stored, { timeout: 15_000 }).toBe(JSON.stringify({ 'short-sides|int-bar-evening': { lead: 'right', set: true } }));
});

// Scene brief item 2 (2026-12-03): a new shot of a script starts with what the shot before it
// carries over, for the same story day and time of day — and the shot after one that dropped it
// starts without it.
test("a script's next shot made a Scene starts with what the shot before carries over", async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [
            {
              id: 'carry-1a',
              castId: CAST,
              name: '1A KITCHEN',
              slot: {
                id: 'morning',
                label: '1A',
                location: 'kitchen',
                sceneHints: 'she opens the door',
                state: { carries: [{ text: 'the red umbrella', carriesOver: true }, { text: 'a coffee cup' }], storyDay: 2 },
              },
              dayMood: 'everyday',
              takes: [],
              fromScript: { scriptId: 'carry-script', sceneId: 'int-kitchen-morning', shotId: 'k1' },
              createdAt: 1,
              updatedAt: 1,
            },
          ],
          scripts: [
            {
              id: 'carry-script',
              castId: CAST,
              name: 'Carry',
              source: 'INT. KITCHEN - MORNING\n\nShe opens the door.\n\nShe looks out at the rain.\n',
              castMap: { 'SCENE CAST': CAST },
              shots: [
                { id: 'k1', sceneId: 'int-kitchen-morning', purpose: 'establishing', framing: 'full', who: [], seconds: 3, madeSceneId: 'carry-1a' },
                { id: 'k2', sceneId: 'int-kitchen-morning', purpose: 'action', framing: 'waist', who: [], action: 'She looks out at the rain.', seconds: 3 },
              ],
              createdAt: 1,
              updatedAt: 1,
            },
          ],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId('script-open-carry-script').click({ timeout: 60_000 });
  await page.getByTestId('script-scene-int-kitchen-morning').locator('summary').click();
  await page.getByTestId('script-shot-make-k2').click();
  await expect(page.getByTestId('script-shot-k2')).toHaveAttribute('data-status', 'made', { timeout: 15_000 });
  const stateOf = async () => {
    const tool = JSON.parse((await storedSceneTool(page)) || '{}') as {
      scenes?: Array<{ fromScript?: { shotId?: string }; slot: { state?: unknown } }>;
    };
    return JSON.stringify(tool.scenes?.find(scene => scene.fromScript?.shotId === 'k2')?.slot.state ?? null);
  };
  // The umbrella carries (marked so), the coffee cup doesn't; the story day goes with it.
  await expect
    .poll(stateOf, { timeout: 15_000 })
    .toBe(JSON.stringify({ carries: [{ text: 'the red umbrella', carriesOver: true }], storyDay: 2 }));
});

/** The stored Short board (tools.day), as the settings store keeps it. */
async function storedDayTool(page: Page): Promise<string> {
  return page
    .evaluate(
      () =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve('');
          request.onsuccess = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains('kv')) {
              db.close();
              resolve('');
              return;
            }
            const get = db.transaction('kv', 'readonly').objectStore('kv').get('comfy-prompt-tool-settings-tools-v1');
            get.onsuccess = () => {
              db.close();
              resolve(JSON.stringify(get.result?.value?.tools?.day ?? {}));
            };
            get.onerror = () => {
              db.close();
              resolve('');
            };
          };
        })
    )
    .catch(() => '');
}

// Step 5f part 3b: a linked Short stores each moment its Scene holds as its id only, and every
// reader — the board after a reload, Scene — still shows the whole card.
test('a Short stores its board slim and shows it whole', async ({ page }) => {
  const moment = (id: string, slotId: string, sceneId: string, location: string, beat: string, n: number) => ({
    id,
    castId: CAST,
    name: location,
    slot: { id: slotId, label: slotId, location, sceneHints: beat },
    dayMood: 'everyday',
    takes: [],
    fromDaySlot: slotId,
    fromScript: { scriptId: 'short-slim', sceneId, shotId: `${sceneId}-moment` },
    createdAt: n,
    updatedAt: n,
  });
  const board = {
    stillsCharacterId: CAST,
    dayMood: 'everyday',
    slots: [
      { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee' },
      { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
    ],
    dayLength: 2,
  } as DayToolCache;
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      day: {
        ...board,
        // Saved whole by an earlier version, one edit waiting: the board writes it, then slims.
        shortLink: { castId: CAST, scriptId: 'short-slim', fingerprint: '', syncedAt: 1 },
        shortLinkedFor: [CAST],
      },
      scene: {
        isolateSubject: false,
        scenes: [
          moment('slim-morning', 'morning', 'int-small-kitchen-morning', 'small kitchen', 'making coffee', 1),
          moment('slim-night', 'night', 'int-bedroom-night', 'bedroom', 'reading in bed', 2),
        ],
        scripts: [
          {
            id: 'short-slim',
            castId: CAST,
            name: 'Slim',
            source: 'INT. SMALL KITCHEN - MORNING\n\nmaking coffee\n\nINT. BEDROOM - NIGHT\n\nreading in bed\n',
            castMap: { 'SCENE CAST': CAST },
            shots: [
              { id: 'int-small-kitchen-morning-moment', sceneId: 'int-small-kitchen-morning', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'slim-morning' },
              { id: 'int-bedroom-night-moment', sceneId: 'int-bedroom-night', purpose: 'action', framing: 'knees', who: [], seconds: 3, madeSceneId: 'slim-night' },
            ],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  }, { once: true });
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-short-slim')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByText('reading in bed').first()).toBeVisible({ timeout: 30_000 });
  // Stored: the moments as their ids (the Scenes hold the rest), the link in step with that.
  const slim = async () => {
    const day = JSON.parse((await storedDayTool(page)) || '{}') as { slots?: Array<Record<string, unknown>> };
    return JSON.stringify((day.slots ?? []).map(slot => Object.keys(slot).sort().join(',')));
  };
  await expect.poll(slim, { timeout: 20_000 }).toBe(JSON.stringify(['id', 'id']));
  // Read back whole: the board after a reload, and Scene's card.
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByText('making coffee').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('reading in bed').first()).toBeVisible();
  // Nothing written back over it: still slim, the short's text as it was.
  await expect.poll(slim, { timeout: 5_000 }).toBe(JSON.stringify(['id', 'id']));
  const source = JSON.parse((await storedSceneTool(page)) || '{}').scripts?.find((entry: { id: string }) => entry.id === 'short-slim')?.source ?? '';
  expect(source).toContain('making coffee');
  expect(source).toContain('reading in bed');

  // A card's edit (Step 5f part 3c): into its Scene and the script, the board slim after.
  await openDaySlotSheet(page, 'night');
  await page.getByTestId('day-slot-sheet').getByTestId('day-slot-beat').fill('asleep over the book');
  await closeDaySheets(page);
  const night = async () => {
    const tool = JSON.parse((await storedSceneTool(page)) || '{}');
    const scene = (tool.scenes ?? []).find((entry: { id: string }) => entry.id === 'slim-night');
    const text = tool.scripts?.find((entry: { id: string }) => entry.id === 'short-slim')?.source ?? '';
    return JSON.stringify({
      beat: scene?.slot?.sceneHints ?? null,
      waiting: Boolean(scene?.shortSynced),
      script: text.includes('asleep over the book'),
    });
  };
  await expect
    .poll(night, { timeout: 30_000 })
    .toBe(JSON.stringify({ beat: 'asleep over the book', waiting: false, script: true }));
  // Slim: what the board keeps of a card its Scene holds (the beat editor's own sceneHintsDay).
  const slimOnly = async () =>
    JSON.parse(await slim()).every((keys: string) =>
      keys.split(',').every(key => ['id', 'eventMove', 'sceneHintsDay'].includes(key))
    );
  await expect.poll(slimOnly, { timeout: 20_000 }).toBe(true);
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByText('asleep over the book').first()).toBeVisible({ timeout: 30_000 });
});

// An episode just written (no shots of its own yet) takes a short's scene as its first (real
// run, 2026-11-09: its Scenes source couldn't be picked, so the add box never showed).
test('a short’s scene starts an episode’s cut that has no shots yet', async ({ page }) => {
  const take = [{ id: 'take-sh', promptId: 'take-sh', imageUrl: '/icon.svg?sh', at: 1 }];
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        isolateSubject: false,
        scenes: [
          {
            id: 'sh-kitchen',
            castId: CAST,
            name: 'sh-kitchen',
            slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
            dayMood: 'everyday',
            takes: take,
            keptTakeId: 'take-sh',
            fromScript: { scriptId: 'short', sceneId: 'int-kitchen-morning', shotId: 'int-kitchen-morning~1' },
            createdAt: 3,
            updatedAt: 3,
          },
        ],
        scripts: [
          {
            id: 'fresh-episode',
            castId: CAST,
            name: 'The week',
            source: 'INT. OFFICE - DAY\n\nShe works.\n',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'short',
            castId: CAST,
            name: 'Her morning',
            source: 'INT. KITCHEN - MORNING\n\nShe pours coffee.\n',
            shots: [
              { id: 'int-kitchen-morning~1', sceneId: 'int-kitchen-morning', purpose: 'action', framing: 'waist', who: [], seconds: 3, madeSceneId: 'sh-kitchen' },
            ],
            createdAt: 2,
            updatedAt: 2,
          },
        ],
      },
    },
  });
  await openScriptPage(page);
  await expect(page.getByTestId('script-open-fresh-episode')).toBeVisible({ timeout: 60_000 });
  await gotoStable(page, `/cut?from=scenes&character=${CAST}&script=fresh-episode&add=short`);
  await dismissBlockingOverlays(page);
  const box = page.getByTestId('cut-add-scenes');
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(box.getByTestId('cut-add-scenes-script')).toHaveValue('short');
  await box.getByTestId('cut-add-scenes-add').click();
  const rows = page.getByTestId('cut-shot-list').locator('[data-testid^="cut-shot-scenes:"]');
  await expect
    .poll(async () => rows.evaluateAll(list => list.map(row => row.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['cut-shot-scenes:sh-kitchen']);
  await expect(page.getByTestId('cut-added-scene')).toContainText('Her morning');
});

// FINISHING_PLAN Phase 3, step 4: the take builder (queueSlot) is split into a plan and an execute
// step, one path at a time. What each kind of take sends to ComfyUI is frozen here first, and every
// increment of the split must send exactly the same. GOLDEN_TAKES=1 compares (CI's full e2e step
// sets it, #180), UPDATE_GOLDEN=1 writes. The four variants send the same with Adult on or off
// (checked 2026-12-11 on a build, both ways); a new variant whose words depend on it would need
// its own golden file per setting.
const GOLDEN_MODE = process.env.UPDATE_GOLDEN === '1' ? 'write' : process.env.GOLDEN_TAKES === '1' ? 'compare' : null;
const PARTNER = 'e2e-scene-partner';
const goldenCast = {
  ...cast,
  characters: [
    ...cast.characters,
    {
      id: PARTNER,
      name: 'Theo',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a man in his thirties with a short beard',
      traits: { sex: 'man' },
      ipAdapter: { imageFilename: 'e2e-partner.png', imageUrl: '/icon.svg?partner' },
    },
  ],
};
const goldenVariants: Array<{
  name: string;
  scene: (base: ReturnType<typeof sceneWithTakes>) => ReturnType<typeof sceneWithTakes>;
  /** The page refuses the take (says why) and sends no still: what its golden file holds. */
  refused?: RegExp;
}> = [
  { name: 'lead-alone', scene: base => base },
  {
    name: 'suggestive',
    scene: base => ({
      ...base,
      dayMood: 'suggestive',
      scenes: base.scenes.map(entry => ({ ...entry, dayMood: 'suggestive' })),
    }),
  },
  {
    name: 'with-partner',
    scene: base => {
      const slot = {
        id: 'evening',
        label: 'Evening',
        location: 'small kitchen',
        sceneHints: 'Scene Cast and Theo, the two of them together, cooking risotto at the stove',
      };
      return {
        ...base,
        partnerCharacterId: PARTNER,
        allowCompanions: true,
        slots: [slot],
        scenes: base.scenes.map(entry => ({ ...entry, slot, partnerCharacterId: PARTNER })),
      } as ReturnType<typeof sceneWithTakes>;
    },
  },
  {
    name: 'place-no-beat',
    scene: base => {
      const slot = { id: 'evening', label: 'Evening', location: 'rooftop bar' };
      return { ...base, slots: [slot], scenes: base.scenes.map(entry => ({ ...entry, slot })) };
    },
  },
  // People: Mixed, companions allowed (no Cast partner): the take invents a friend, drawn from
  // the take's own seed — the page and the server invent the same one.
  {
    name: 'mixed-companions',
    scene: base => {
      const slot = {
        id: 'evening',
        label: 'Evening',
        location: 'small kitchen',
        sceneHints: 'laughing with a friend over coffee at the counter',
      };
      return {
        ...base,
        allowCompanions: true,
        intimateMix: 'mixed',
        slots: [slot],
        scenes: base.scenes.map(entry => ({ ...entry, slot })),
      } as ReturnType<typeof sceneWithTakes>;
    },
  },
  // An Intimate Shot with Adult off on the server: never rendered — the page says to turn Adult
  // on and sends no still (Adult on: the in-memory comparison below, never a stored file).
  {
    name: 'intimate-adult-off',
    scene: base => intimateShot(base),
    refused: /turn Adult on to render it/,
  },
];

/** An Intimate Shot, its beat short, invented and not explicit (golden variant). */
function intimateShot(base: ReturnType<typeof sceneWithTakes>): ReturnType<typeof sceneWithTakes> {
  const slot = {
    id: 'evening',
    label: 'Evening',
    location: 'bedroom',
    sceneHints: 'stretching slowly on the bed in the evening light',
  };
  return {
    ...base,
    dayMood: 'intimate',
    intimateMix: 'solo',
    slots: [slot],
    scenes: base.scenes.map(entry => ({ ...entry, slot, dayMood: 'intimate' })),
  } as ReturnType<typeof sceneWithTakes>;
}

/** A take's requests with what changes run to run (seeds, upload names) made stable. */
function normalizedTakeRequests(raw: readonly string[]): unknown[] {
  const uploads = new Map<string, string>();
  return raw.map(text => {
    // An upload keeps its kind, so the page and the server must send each picture as the same kind.
    const named = text.replace(/e2e-upload-([a-z0-9-]+)-\d+\.png/g, (name, kind: string) => {
      if (!uploads.has(name)) uploads.set(name, `upload-${kind}-${uploads.size + 1}.png`);
      return uploads.get(name)!;
    });
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [
            key,
            /^(noise_)?seed$/i.test(key) ? 'SEED' : key === 'clientId' ? 'CLIENT' : walk(entry),
          ])
        );
      return value;
    };
    return walk(JSON.parse(named));
  });
}

/**
 * One page take of `scene` and the server's build of the same calls (FINISHING_PLAN Phase 3,
 * queue-request-server.ts), both normalized: what the golden take tests compare.
 */
async function captureGoldenTake(
  page: Page,
  scene: ReturnType<typeof sceneWithTakes>,
  refused?: RegExp,
  /** Adult on, read by the page from /api/health: the take waits until the page knows it. */
  adult?: boolean
): Promise<{ got: unknown[]; rebuilt: unknown[] }> {
  // The app's random picks from a seeded sequence. How many numbers the page draws before the
  // take varies with timing, so the take's own draws (a blank beat filled, a beat drawn again)
  // come from a seed of their own, fresh per take (window.__castcutTakeDrawSeed, #180); the
  // server test (run-take-server.test.ts) passes the same seed.
  await page.addInitScript(() => {
    (window as unknown as { __castcutTakeDrawSeed: number }).__castcutTakeDrawSeed = 0x2f6b1e35;
    let state = 0x2f6b1e35;
    Math.random = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  });
  // Each sendComfyUi call noted (queue-call-record.ts), to rebuild on the server below.
  await page.addInitScript(() => {
    (window as unknown as { __castcutQueueCalls: unknown[] }).__castcutQueueCalls = [];
  });
  // An empty server each time: what one take records (an outfit worn) chose the next one's.
  await isolateServerStorage(page);
  const queued = await stubComfyQueue(page);
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: goldenCast, tools: { scene: scene } },
    { once: true }
  );
  const adultRead = adult
    ? page.waitForResponse(
        response => new URL(response.url()).pathname === '/api/health' && response.ok(),
        { timeout: 90_000 }
      )
    : null;
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  if (adultRead) await adultRead;
  await page.getByTestId('scene-queue-take').click({ timeout: 60_000 });
  // The take's still, not only its dress plate: the still is queued after the plate has been
  // polled done, fetched, shoe-checked and uploaded again, which can take longer than the quiet
  // spell below (on `next dev`, each new route compiles first). Issue #170.
  if (refused) {
    // Refused, said where the take was asked for; nothing reaches the queue.
    await expect(page.getByText(refused).first()).toBeVisible({ timeout: 90_000 });
  } else {
    if (adult) {
      // Until the page has read Adult, an Adult take says to try again in a moment: then it is
      // asked again, as the player would.
      const checking = page.getByText(/still checking whether Adult is on/).first();
      for (let tries = 0; tries < 5 && queuedTakes(queued).length === 0; tries += 1) {
        const said = await checking.isVisible().catch(() => false);
        if (!said) {
          await page.waitForTimeout(3000);
          continue;
        }
        await page.waitForTimeout(3000);
        await page.getByTestId('scene-queue-take').click({ timeout: 60_000 });
      }
    }
    await expect.poll(() => queuedTakes(queued).length, { timeout: 90_000 }).toBeGreaterThan(0);
  }
  // Everything one take sends: settled once nothing new comes.
  let count = -1;
  while (count !== queued.length) {
    count = queued.length;
    await page.waitForTimeout(4000);
  }
  if (refused) expect(queuedTakes(queued), 'no still is sent').toEqual([]);
  const got = normalizedTakeRequests(queued);
  // The server's build of the same calls (FINISHING_PLAN Phase 3, queue-request-server.ts) sends
  // exactly what the page sent.
  const calls = await page.evaluate(
    () => (window as unknown as { __castcutQueueCalls: unknown[] }).__castcutQueueCalls
  );
  const { buildServerQueueRequest } = await import('../src/lib/queue/queue-request-server');
  let uploadsOnServer = 0;
  const rebuilt: string[] = [];
  for (const call of calls as Array<Parameters<typeof buildServerQueueRequest>[0] extends string
    ? {
        prompt: string;
        sport?: Parameters<typeof buildServerQueueRequest>[4];
        options?: Parameters<typeof buildServerQueueRequest>[1];
        config: Parameters<typeof buildServerQueueRequest>[2];
        settings: Parameters<typeof buildServerQueueRequest>[3]['settings'];
        inventory: Parameters<typeof buildServerQueueRequest>[3]['inventory'];
        character?: Parameters<typeof buildServerQueueRequest>[3]['character'];
      }
    : never>) {
    const body = await buildServerQueueRequest(
      call.prompt,
      call.options,
      call.config,
      {
        settings: call.settings,
        inventory: call.inventory,
        character: call.character,
        // As the page's upload: a name in ComfyUI, and the size of the picture it got.
        upload: async (url: string, name?: string) => {
          // Measured as the page measures it (its routes, its decoder).
          const size = await page.evaluate(async src => {
            try {
              const bitmap = await createImageBitmap(await (await fetch(src)).blob());
              return { width: bitmap.width, height: bitmap.height };
            } catch {
              // probeImageUrlDimensions' fallback (an SVG plate): an <img>.
              return new Promise<{ width?: number; height?: number }>(resolve => {
                const img = new Image();
                img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
                img.onerror = () => resolve({});
                img.src = src;
              });
            }
          }, url);
          return { filename: `e2e-upload-${uploadKind(name)}-${900_000 + ++uploadsOnServer}.png`, ...size };
        },
      },
      call.sport
    );
    rebuilt.push(JSON.stringify({ ...body, clientId: 'server' }));
  }
  return { got, rebuilt: normalizedTakeRequests(rebuilt) };
}

for (const variant of goldenVariants) {
  test(`golden take requests: ${variant.name}`, async ({ page }) => {
    test.skip(!GOLDEN_MODE, 'GOLDEN_TAKES=1 or UPDATE_GOLDEN=1 (CI sets GOLDEN_TAKES)');
    test.setTimeout(240_000);
    const { got, rebuilt } = await captureGoldenTake(
      page,
      variant.scene(sceneWithTakes()),
      variant.refused
    );
    expect(rebuilt, 'the server builds the requests the page sent').toEqual(got);
    const file = path.join(__dirname, 'golden', 'take-requests', `${variant.name}.json`);
    if (GOLDEN_MODE === 'write') {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${JSON.stringify(got, null, 1)}\n`);
      return;
    }
    expect(got).toEqual(JSON.parse(fs.readFileSync(file, 'utf8')));
  });
}

/**
 * Where two requests differ, as field paths and the first differing character's offset only —
 * never their text (an Adult take's prompt; CI logs are public).
 */
function requestDifferences(a: unknown, b: unknown, at = '$'): string[] {
  if (typeof a === 'string' && typeof b === 'string') {
    if (a === b) return [];
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
    return [`${at} (first difference at character ${i}; lengths ${a.length} and ${b.length})`];
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].flatMap(key =>
      requestDifferences(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${at}.${key}`
      )
    );
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [`${at} (a different value or type)`];
}

// An Intimate Shot with Adult on: the page's requests and the server's build of the same take,
// compared in memory — no stored file (the app's Adult-on wording is not kept in the repo). CI
// runs it in the Adult step (E2E_EXPECT_ADULT), where it must run, never skip.
test('golden take requests, Adult on: an Intimate Shot, page and server alike (in memory)', async ({ page }) => {
  test.skip(!GOLDEN_MODE, 'GOLDEN_TAKES=1 or UPDATE_GOLDEN=1');
  test.setTimeout(240_000);
  const health = (await (await apiGet(page.request, '/api/health')).json()) as {
    serverEnv?: { groups?: { fields: { key: string; value: string }[] }[] };
  };
  const adultOn = (health.serverEnv?.groups ?? []).some(group =>
    group.fields.some(field => field.key === 'PROMPT_NSFW_GENERATOR_ENABLED' && field.value === 'true')
  );
  if (process.env.E2E_EXPECT_ADULT === '1') expect(adultOn, 'Adult on on the test server').toBe(true);
  test.skip(!adultOn, 'Adult is off on this test server (PROMPT_NSFW_GENERATOR_ENABLED)');
  const { got, rebuilt } = await captureGoldenTake(
    page,
    intimateShot(sceneWithTakes()),
    undefined,
    true
  );
  expect(got.length, 'the take sent its requests').toBeGreaterThan(0);
  const differences = requestDifferences(rebuilt, got);
  expect(differences, 'the server builds the requests the page sent').toEqual([]);
});

// The run on Script (Script brief item 6): a shot the run left to check shows its place in the
// run on Shot, with Next to check → and Back to the run; another script open says where the run
// is; and the run's end is said on any page (here Cut), with a link to it on Script.
test('the run on Script: to check on Shot with Next and Back, the run elsewhere, its end on any page', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const fake = await startFakeComfyUi({ renderMs: 300 });
  await allowOnTestServer(page, fake.url);
  openFakes.push(fake);
  const base = sceneWithTakes();
  const shot = (id: string, name: string, at: number) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: `/icon.svg?${id}`, at }],
    keptTakeId: `${id}-t`,
    fromScript: { scriptId: 'script-runs', sceneId: 'int-kitchen-day', shotId: `int-kitchen-day~${at}` },
    createdAt: at,
    updatedAt: at,
  });
  const source = 'INT. KITCHEN - DAY\n\nShe pours coffee.\n';
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      comfyUi: { apiUrl: fake.url },
      tools: {
        scene: {
          ...base,
          scenes: [shot('chk-a', 'Check A', 1), shot('chk-b', 'Check B', 2), shot('chk-c', 'Check C', 3)],
          activeSceneId: 'chk-a',
          scripts: [
            { id: 'script-runs', castId: CAST, name: 'The Kitchen', source, createdAt: 1, updatedAt: 1 },
            { id: 'script-other', castId: CAST, name: 'Another', source, createdAt: 2, updatedAt: 2 },
          ],
          run: {
            id: 'run-checks',
            castId: CAST,
            scriptId: 'script-runs',
            label: 'The Kitchen',
            items: ['chk-a', 'chk-b', 'chk-c'].map(sceneId => ({ sceneId, include: true })),
            maxTakes: 6,
            maxMinutes: 60,
            skipKept: false,
            onServer: true,
            state: 'paused',
            position: 3,
            outcomes: { 'chk-a': 'landed', 'chk-b': 'landed', 'chk-c': 'landed' },
            flagged: { 'chk-a': 'her outfit changed', 'chk-c': 'two of her' },
            log: [],
            createdAt: 1,
            updatedAt: 1,
          },
        },
      },
    },
    { once: true }
  );
  // On Shot: the first to check, its reason; Next to check → the other; Back to the run → Script.
  await gotoStable(page, `/scene?character=${CAST}&scene=chk-a`);
  await dismissBlockingOverlays(page);
  const status = page.getByTestId('shot-run-status');
  await expect(status).toContainText('To check — her outfit changed', { timeout: 60_000 });
  await page.getByTestId('shot-run-next-check').click();
  await expect(status).toContainText('To check — two of her');
  await page.getByTestId('shot-run-back').click();
  await expect(page).toHaveURL(/\/script\?character=[^&]+&script=script-runs#run/, { timeout: 60_000 });
  await expect(page.getByTestId('script-run-panel')).toBeVisible({ timeout: 60_000 });
  // Another script open: where the run is, and a way to it.
  await page.getByTestId('script-open-script-other').click();
  await expect(page.getByTestId('script-run-elsewhere')).toContainText('A run is paused on “The Kitchen”');
  await page.getByTestId('script-run-elsewhere-open').click();
  await expect(page.getByTestId('script-run-panel')).toBeVisible();

  // Its end said on any page: a run the server renders, done while Cut is open.
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      comfyUi: { apiUrl: fake.url },
      tools: {
        scene: {
          ...base,
          scenes: [shot('chk-a', 'Check A', 1)],
          activeSceneId: 'chk-a',
          scripts: [{ id: 'script-runs', castId: CAST, name: 'The Kitchen', source, createdAt: 1, updatedAt: 1 }],
          run: {
            id: `run-end-${Date.now()}`,
            castId: CAST,
            scriptId: 'script-runs',
            label: 'Ends on Cut',
            items: [{ sceneId: 'chk-a', include: true }],
            maxTakes: 1,
            maxMinutes: 60,
            skipKept: false,
            onServer: true,
            state: 'prepared',
            position: 0,
            log: [],
            createdAt: 3,
            updatedAt: 3,
          },
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}&script=script-runs`);
  await dismissBlockingOverlays(page);
  await startRun(page);
  await expect(page.getByTestId('scene-run-state')).toHaveAttribute('data-state', 'running', { timeout: 60_000 });
  await gotoStable(page, `/cut?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByText(/“Ends on Cut” is done/)).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole('link', { name: 'The run on Script' }).first()).toHaveAttribute(
    'href',
    /\/script\?character=[^&]+&script=script-runs#run/
  );
});

// #958: a very long unbroken word (e.g. a long URL) in a scene's reading text wraps instead of
// widening the whole page sideways.
test('Script: a very long word in an unfolded scene wraps at every width (#958)', async ({ page }) => {
  const longWord = 'a'.repeat(230);
  const source = `INT. CAFE - DAY\n\nNora reads ${longWord} on her phone.\n`;
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: cast,
    tools: {
      scene: {
        ...sceneWithTakes(),
        scripts: [
          {
            id: 'script-long-word',
            castId: CAST,
            name: 'Long Word',
            source,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const dismissOffline = page.getByTestId('llm-offline-dismiss');
  if (await dismissOffline.isVisible().catch(() => false)) {
    await dismissOffline.click();
  }
  await page.getByTestId('script-open-script-long-word').click({ timeout: 60_000 });
  const cafe = page.getByTestId('script-scene-int-cafe-day');
  await cafe.locator('summary').click();
  await expect(cafe).toContainText(longWord.slice(0, 40));

  for (const width of [320, 390, 768, 900, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(100);
    if (await dismissOffline.isVisible().catch(() => false)) {
      await dismissOffline.click();
    }
    const sizes = await cafe.evaluate(el => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      sceneScrollWidth: el.scrollWidth,
      sceneClientWidth: el.clientWidth,
    }));
    expect(sizes.sceneScrollWidth, `scene overflow at ${width}px`).toBeLessThanOrEqual(
      sizes.sceneClientWidth + 1
    );
    expect(sizes.scrollWidth, `page overflow at ${width}px`).toBeLessThanOrEqual(
      sizes.clientWidth + 1
    );
  }
});
