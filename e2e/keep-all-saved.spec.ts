import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { openDayAdvanced } from './helpers/day';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #765: templates (40), My poses (40), My pose packs (20) and saved directions (20 per Cast
 * member) were cut whenever they were read, and one more saved marked the oldest deleted
 * everywhere. Here a browser takes one more of each than that from the server, saves a template
 * and a pose pack of its own, and keeps all of them after a reload; so do the server and a second
 * browser. One pose pack and one direction are there twice under one name: both stay.
 *
 * Uses the test server's real storage (no isolateServerStorage); what it changes is put back.
 */

/** Each list with the browser-storage key it is kept under. */
const LISTS = {
  dayTemplates: 'day-templates',
  myPoses: 'comfy-my-poses-v1',
  myPosePacks: 'comfy-my-pose-packs-v1',
  directorDirections: 'castcut-directions-v2',
} as const;
type Field = keyof typeof LISTS;
const FIELDS = Object.keys(LISTS) as Field[];

type Saved = { id: string; name: string };
type StudioExtras = Record<string, unknown> &
  Partial<Record<Field, Saved[]>> & {
    characters?: Array<{ id: string }>;
    characterRemovedIds?: string[];
    characterRemovedAt?: Record<string, number>;
    recordTombstones?: Record<string, Record<string, number>>;
  };
type Settings = Record<string, unknown> & {
  tools?: Record<string, unknown> & {
    scene?: { scenes?: Array<{ id: string }>; removedSceneAt?: Record<string, number> };
  };
};

async function readServer<T>(page: Page, namespace: string): Promise<T | null> {
  const response = await apiPut(
    page.request,
    `/api/storage?namespace=${encodeURIComponent(namespace)}`,
    { headers: e2eApiHeaders() }
  );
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

/** The settings pull of the next page load. */
function settingsPull(page: Page) {
  return page.waitForResponse(
    response =>
      response.request().method() === 'PUT' && response.url().includes('namespace=settings-cache'),
    { timeout: 45_000 }
  );
}

/** Opens the app and waits for its startup pull: leaving the page mid-pull is #402's case. */
async function startAndPull(page: Page): Promise<void> {
  // The startup sync is off in the e2e build unless a spec asks for it (AutoStorageSyncInit).
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('castcut-e2e-startup-sync', '1');
    } catch {
      // ignore
    }
  });
  const pulled = settingsPull(page);
  await ensureAuthenticated(page);
  await pulled;
  // Let what it pulled reach this browser's storage.
  await page.waitForTimeout(2_000);
}

/** A value of the app's own store in this browser (IndexedDB), as it is stored. */
function storedHere(page: Page, key: string): Promise<unknown> {
  return page.evaluate(
    name =>
      new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db.transaction('kv').objectStore('kv').get(name);
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            resolve((get.result as { value?: unknown } | undefined)?.value ?? null);
          };
        };
      }),
    key
  );
}

test('one more than the old limits of templates, poses, pose packs and directions: all stay', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const now = Date.now();
  const tag = `e2e765 ${randomUUID().slice(0, 6)}`;
  const castId = `e2e-765-cast-${randomUUID()}`;
  /** `count` entries, the first one the oldest. */
  const entries = (count: number, body: Record<string, unknown>) =>
    Array.from({ length: count }, (_, index) => ({
      id: `e2e-765-${randomUUID()}`,
      name: `${tag} no ${String(index + 1).padStart(2, '0')}`,
      savedAt: now - 600_000 + index * 1_000,
      ...body,
    })).reverse();
  const figure = Array.from({ length: 18 }, (_, index) => ({ x: 0.5, y: 0.1 + index * 0.04 }));
  const stand = { body: 'female', position: [0, 1, 0], bones: { Hips: [0, 0, 0, 1] } };
  const made: Record<Field, Saved[]> = {
    dayTemplates: entries(41, { slots: [{ id: 'morning', label: 'Morning' }] }),
    myPoses: entries(41, { pose: { aspect: 0.75, people: [figure], source: 'edited' } }),
    myPosePacks: entries(21, { mine: true, entries: [{ layout: 'walk' }] }),
    directorDirections: entries(21, {
      castId,
      direction: {
        version: 1,
        body: 'female',
        // A start pose: a stored direction without one is not read.
        beats: [{ id: 'b1', kind: 'pose', name: 'Stand', figure: stand, hold: 1 }],
      },
    }),
  };

  // Two of one name, as two devices make them: the newest pack and direction once more (#765).
  for (const field of ['myPosePacks', 'directorDirections'] as const) {
    made[field].unshift({ ...made[field][0]!, id: `e2e-765-${randomUUID()}` });
  }

  const mine = (list: unknown) =>
    (Array.isArray(list) ? (list as Saved[]) : []).filter(entry => entry.name.includes(tag));
  const namesOf = (list: unknown) =>
    mine(list)
      .map(entry => entry.name)
      .sort();
  /** The names each list should hold, then what a browser or the server holds. */
  const wanted = Object.fromEntries(FIELDS.map(field => [field, namesOf(made[field])]));
  const here = async (target: Page) => {
    const held: Record<string, string[]> = {};
    for (const field of FIELDS) held[field] = namesOf(await storedHere(target, LISTS[field]));
    return held;
  };
  const onServer = async () => {
    const extras = await readServer<StudioExtras>(page, 'studio-extras');
    return Object.fromEntries(FIELDS.map(field => [field, namesOf(extras?.[field])]));
  };
  const templates = (target: Page) => target.getByTestId('day-template-use').filter({ hasText: tag });
  const packs = (target: Page) =>
    target
      .getByTestId('day-pose-pack-select')
      .locator('optgroup[label="My packs"] option')
      .filter({ hasText: tag });
  /** The made-up Cast's Short, seeded in the browser itself on its first load. */
  const seedShort = (target: Page) =>
    seedSettingsCacheOnNextLoad(
      target,
      {
        shared: { activeCharacterId: castId },
        tools: {
          day: {
            stillsCharacterId: castId,
            dayMood: 'everyday',
            // A template saved from this Short is named after its place.
            slots: [
              { id: 'morning', label: 'Morning', location: `${tag} kitchen`, sceneHints: 'coffee' },
              { id: 'evening', label: 'Evening' },
            ],
          },
        },
      },
      { once: true }
    );
  const openShort = async (target: Page) => {
    await gotoStable(target, `/day?character=${castId}`);
    await dismissBlockingOverlays(target);
    await openDayAdvanced(target);
  };

  const before = await readServer<StudioExtras>(page, 'studio-extras');
  const settingsBefore = await readServer<Settings>(page, 'settings-cache');
  const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    await writeServer(page, 'studio-extras', {
      ...(before ?? {}),
      updatedAt: now,
      characters: [
        ...(before?.characters ?? []),
        { id: castId, name: `Keeps All ${tag.slice(-6)}`, version: 1, updatedAt: now },
      ],
      ...Object.fromEntries(
        FIELDS.map(field => [field, [...made[field], ...(before?.[field] ?? [])]])
      ),
    });
    expect(await onServer()).toEqual(wanted);

    // This browser takes them all.
    await startAndPull(page);
    await seedShort(page);
    await openShort(page);
    await expect(templates(page)).toHaveCount(41, { timeout: 60_000 });
    await expect(packs(page)).toHaveCount(22);
    await expect.poll(() => here(page), { timeout: 30_000 }).toEqual(wanted);

    // One more template and one more pose pack, saved here.
    const saveTemplate = page.getByTestId('day-template-save');
    await expect(async () => {
      if (!(await saveTemplate.isVisible())) {
        await page.getByTestId('day-templates-menu-trigger').click();
      }
      await expect(saveTemplate).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await saveTemplate.click();
    await expect(templates(page)).toHaveCount(42);
    await expect(templates(page).filter({ hasText: `${tag} no 01` })).toHaveCount(1);
    await page.keyboard.press('Escape');

    await openDayAdvanced(page);
    await page.getByTestId('day-pose-pack-select').selectOption('fitness');
    await expect(page.getByTestId('day-pose-pack')).toHaveAttribute('data-active-pack', 'fitness');
    await page.getByTestId('day-pose-pack-save').click();
    await page.getByTestId('day-pose-pack-name').fill(`${tag} new`);
    await page.getByTestId('day-pose-pack-save-confirm').click();
    await expect(packs(page)).toHaveCount(23);
    await expect(packs(page).filter({ hasText: `${tag} no 01` })).toHaveCount(1);

    // Named after the Short's place, with its mood in front when it has one.
    const newTemplate = async () =>
      mine(await storedHere(page, LISTS.dayTemplates)).find(entry =>
        entry.name.includes(`${tag} kitchen`)
      )?.name;
    await expect.poll(newTemplate, { timeout: 30_000 }).toBeTruthy();
    wanted.dayTemplates = [...wanted.dayTemplates!, (await newTemplate())!].sort();
    wanted.myPosePacks = [...wanted.myPosePacks!, `${tag} new`].sort();

    // They reach the server, and none of these is marked deleted there.
    await expect.poll(onServer, { timeout: 60_000 }).toEqual(wanted);
    const marks = (await readServer<StudioExtras>(page, 'studio-extras'))?.recordTombstones ?? {};
    for (const field of FIELDS) {
      const ids = new Set(made[field].map(entry => entry.id));
      expect(Object.keys(marks[field] ?? {}).filter(id => ids.has(id))).toEqual([]);
    }

    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);
    await openDayAdvanced(page);
    await expect(templates(page)).toHaveCount(42, { timeout: 60_000 });
    await expect(packs(page)).toHaveCount(23);
    await expect.poll(() => here(page), { timeout: 30_000 }).toEqual(wanted);

    // A second browser with nothing of its own.
    const second = await other.newPage();
    await startAndPull(second);
    await seedShort(second);
    const pulledAgain = settingsPull(second);
    await openShort(second);
    await expect(templates(second)).toHaveCount(42, { timeout: 60_000 });
    await expect(packs(second)).toHaveCount(23);
    await expect.poll(() => here(second), { timeout: 30_000 }).toEqual(wanted);
    // This page pushes only after its own pull; then longer than the push's quiet wait
    // (auto-storage-sync.ts, 5 s): opening it cut nothing.
    await pulledAgain;
    await second.waitForTimeout(7_000);
    expect(await onServer()).toEqual(wanted);
  } finally {
    await other.close();
    // Leave for a page that runs none of the app, so nothing is pushed after the restore.
    await page.goto('/manifest.json').catch(() => undefined);
    // What the pages sent as they closed arrives first.
    await page.waitForTimeout(1_000);
    // Records merge by id on the server, so what was made here goes by a deletion each.
    const at = Date.now();
    const settingsLeft = await readServer<Settings>(page, 'settings-cache');
    const sceneBefore = settingsBefore?.tools?.scene;
    const kept = new Set((sceneBefore?.scenes ?? []).map(scene => scene.id));
    const madeScenes = (settingsLeft?.tools?.scene?.scenes ?? []).filter(
      scene => !kept.has(scene.id)
    );
    await writeServer(page, 'settings-cache', {
      ...(settingsBefore ?? { shared: {} }),
      tools: {
        ...(settingsBefore?.tools ?? {}),
        ...(madeScenes.length
          ? {
              scene: {
                ...(sceneBefore ?? {}),
                removedSceneAt: {
                  ...(sceneBefore?.removedSceneAt ?? {}),
                  ...Object.fromEntries(madeScenes.map(scene => [scene.id, at])),
                },
              },
            }
          : {}),
      },
    });
    const left = await readServer<StudioExtras>(page, 'studio-extras');
    const marks: Record<string, Record<string, number>> = { ...(before?.recordTombstones ?? {}) };
    for (const field of FIELDS) {
      const gone = [...made[field], ...mine(left?.[field])].map(entry => [entry.id, at]);
      marks[field] = { ...(marks[field] ?? {}), ...Object.fromEntries(gone) };
    }
    await writeServer(page, 'studio-extras', {
      ...(before ?? {}),
      updatedAt: at,
      recordTombstones: marks,
      characterRemovedIds: [...(before?.characterRemovedIds ?? []), castId],
      characterRemovedAt: { ...(before?.characterRemovedAt ?? {}), [castId]: at },
    });
  }
});
