import { test, expect, type Locator, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { editStoredTools, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { closeDaySheets, openDaySlotSheet } from './helpers/day';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { sceneRunBaseOf, sceneShotFingerprint } from '../src/lib/day/scenes';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';

/**
 * Scene revisions, steps 2 and 3 (2026-12-07): a shot changed in two places is never picked
 * silently. Both versions wait on the Scene; Shot (desk and phone) shows them side by side with
 * the differing fields marked, the Short card says so, and Film Director lists it. Old data with
 * no revision record goes as before: no chooser.
 */

const CAST = 'e2e-versions';
const SHOTS = process.env.SCENE_VERSION_SHOTS_DIR;
const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Vera Lane',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties with short dark hair',
      traits: { sex: 'woman' },
      ipAdapter: { imageFilename: 'e2e-versions.png', imageUrl: '/icon.svg' },
    },
  ],
  removedIds: [],
};
const board = {
  stillsCharacterId: CAST,
  isolateSubject: false,
  dayMood: 'everyday',
  slots: [
    { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee', line: 'Coffee first.' },
    { id: 'afternoon', label: 'Afternoon' },
    { id: 'evening', label: 'Evening' },
    { id: 'night', label: 'Night', location: 'bedroom', sceneHints: 'reading in bed' },
  ],
};

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

async function prepare(page: Page): Promise<void> {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
}

/** Click until the page moves there (a click before hydration is lost). */
async function clickUntilAt(page: Page, target: Locator, url: RegExp): Promise<void> {
  await expect(async () => {
    if (url.test(page.url())) return;
    await target.click({ timeout: 10_000 });
    await expect(page).toHaveURL(url, { timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
}

type StoredScene = {
  id: string;
  name: string;
  fromDaySlot?: string;
  rev?: number;
  slot: { line?: string; sceneHints?: string };
  pendingEdit?: { slot: { line?: string }; from: string };
};
type StoredTool = { scenes?: StoredScene[]; scripts?: Array<{ id: string; source: string }> };

/** tools.scene as stored (with the scripts from their own store). */
async function storedTool(page: Page): Promise<StoredTool> {
  const json = await page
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
    )
    .catch(() => '');
  return JSON.parse(json || '{}') as StoredTool;
}

const morningOf = (tool: StoredTool) => tool.scenes?.find(scene => scene.fromDaySlot === 'morning');

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

/** The Day made a short (its script and a Scene per moment); the morning's Scene id. */
async function makeShort(page: Page): Promise<string> {
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: cast, tools: { day: board } },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await clickUntilAt(page, page.getByTestId('day-as-short').first(), /\/script\?.*script=/);
  await expect(page.getByTestId('script-reading')).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => morningOf(await storedTool(page))?.id ?? '', { timeout: 30_000 }).not.toBe('');
  return morningOf(await storedTool(page))!.id;
}

/** The morning's Scene with a version waiting, as a clash leaves it. */
async function seedClash(page: Page): Promise<void> {
  await editStoredTools(page, tools => {
    const scenes = tools.scene!.scenes as Array<Record<string, unknown>>;
    const morning = scenes.find(scene => scene.fromDaySlot === 'morning')!;
    const slot = morning.slot as Record<string, unknown>;
    morning.slot = { ...slot, line: 'Said on Shot.' };
    morning.rev = 3;
    morning.pendingEdit = {
      slot: { ...slot, line: 'Written on the card.' },
      dayMood: morning.dayMood,
      baseRev: 1,
      at: Date.now(),
      from: 'short',
    };
    morning.updatedAt = Date.now();
  });
}

async function openChooser(page: Page, sceneId: string, path = '/scene'): Promise<Locator> {
  await gotoStable(page, `${path}?character=${CAST}&scene=${sceneId}`);
  await dismissBlockingOverlays(page);
  const chooser = page.getByTestId(`scene-version-choice-${sceneId}`);
  await expect(chooser).toBeVisible({ timeout: 60_000 });
  return chooser;
}

test('a line written on Shot and on its Short card at once: both kept, shown, and chosen', async ({ page }) => {
  test.setTimeout(300_000);
  const sceneId = await makeShort(page);
  // Short open, in step with its short; its timers held while the card is written (the edit
  // waits to go in — as it does for a moment after typing).
  await page.clock.install();
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-short-sync').first()).toContainText('stay in step', { timeout: 60_000 });
  await openDaySlotSheet(page, 'morning');
  const cardLine = page.getByTestId('day-slot-sheet').getByTestId('day-slot-line-input');
  await expect(cardLine).toHaveValue('Coffee first.', { timeout: 30_000 });
  await page.clock.pauseAt(Date.now() + 1000);
  await cardLine.fill('Written on the card.');
  await cardLine.press('Enter');

  // Meanwhile on Shot, in another tab: the same line edited and saved.
  const shotPage = await page.context().newPage();
  await prepare(shotPage);
  await gotoStable(shotPage, `/scene?character=${CAST}&scene=${sceneId}`);
  await dismissBlockingOverlays(shotPage);
  const shotLine = shotPage.getByTestId('day-slot-line-input').first();
  await expect(shotLine).toHaveValue('Coffee first.', { timeout: 60_000 });
  await shotLine.fill('Said on Shot.');
  await shotLine.press('Enter');
  await expect.poll(async () => morningOf(await storedTool(shotPage))?.slot.line, { timeout: 30_000 }).toBe('Said on Shot.');
  await shotPage.close();

  // Short's edit goes in now: not over the Scene — both versions kept.
  await page.clock.resume();
  await expect
    .poll(async () => morningOf(await storedTool(page))?.pendingEdit?.slot.line, { timeout: 60_000 })
    .toBe('Written on the card.');
  const stored = morningOf(await storedTool(page))!;
  expect(stored.slot.line).toBe('Said on Shot.');
  expect(stored.pendingEdit?.from).toBe('short');
  // The script took neither line over the other: still as it was.
  const tool = await storedTool(page);
  expect(tool.scripts?.some(script => script.source.includes('Written on the card.'))).toBe(false);
  await closeDaySheets(page);

  // The Short card says so, and opens Shot.
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const badge = page.getByTestId('short-two-versions-morning').first();
  await expect(badge).toBeVisible({ timeout: 60_000 });
  await expect(badge).toHaveText('Two versions — choose on Shot');
  await expect(badge).toHaveAttribute('href', new RegExp(`scene=${sceneId}`));
  await badge.scrollIntoViewIfNeeded();
  await shot(page, 'short-badge');

  // Reloaded on Shot: both versions, the line marked as the field that differs.
  const chooser = await openChooser(page, sceneId);
  const line = chooser.getByTestId('scene-version-row-line');
  await expect(line).toHaveAttribute('data-differs', 'true');
  await expect(line).toContainText('Written on the card.');
  await expect(line).toContainText('Said on Shot.');
  await expect(chooser.getByTestId('scene-version-row-place')).toHaveAttribute('data-differs', 'false');
  await expect(chooser).toContainText('its Short card');
  // It blocks nothing: the shot's own line can be edited with it there.
  await expect(page.getByTestId('day-slot-line-input').first()).toBeEnabled();
  await chooser.scrollIntoViewIfNeeded();
  await shot(page, 'chooser-shot');

  // Keep this page's (the card's): the Scene's line, and its script's, with no chooser left.
  await chooser.getByTestId('scene-version-keep-page').click();
  await expect(chooser).toHaveCount(0);
  await expect.poll(async () => morningOf(await storedTool(page))?.slot.line, { timeout: 30_000 }).toBe('Written on the card.');
  expect(morningOf(await storedTool(page))?.pendingEdit).toBeUndefined();
  await expect(page.getByTestId('day-slot-line-input').first()).toHaveValue('Written on the card.');
  await expect
    .poll(async () => (await storedTool(page)).scripts?.some(script => script.source.includes('Written on the card.')), {
      timeout: 30_000,
    })
    .toBe(true);
});

test('Keep the saved one, and Keep both; the phone shows the chooser too', async ({ page }) => {
  test.setTimeout(240_000);
  const sceneId = await makeShort(page);

  await seedClash(page);
  // On the phone: the same chooser, under the shot list.
  await page.setViewportSize({ width: 390, height: 844 });
  const phone = await openChooser(page, sceneId, '/m/scene');
  await expect(phone.getByTestId('scene-version-row-line')).toHaveAttribute('data-differs', 'true');
  await phone.scrollIntoViewIfNeeded();
  await shot(page, 'chooser-phone');
  await page.setViewportSize({ width: 1280, height: 900 });

  // Keep the saved one: the card's version dropped, Shot's line stays.
  let chooser = await openChooser(page, sceneId);
  await chooser.getByTestId('scene-version-keep-saved').click();
  await expect(chooser).toHaveCount(0);
  await expect.poll(async () => morningOf(await storedTool(page))?.pendingEdit, { timeout: 30_000 }).toBeUndefined();
  expect(morningOf(await storedTool(page))?.slot.line).toBe('Said on Shot.');
  await expect(page.getByTestId('day-slot-line-input').first()).toHaveValue('Said on Shot.');

  // Keep both: Shot's stays, the card's becomes a shot of its own beside it.
  await seedClash(page);
  chooser = await openChooser(page, sceneId);
  await chooser.getByTestId('scene-version-keep-both').click();
  await expect(chooser).toHaveCount(0);
  await expect
    .poll(async () => (await storedTool(page)).scenes?.find(scene => /other version/.test(scene.name))?.slot.line, {
      timeout: 30_000,
    })
    .toBe('Written on the card.');
  const after = await storedTool(page);
  expect(morningOf(after)?.slot.line).toBe('Said on Shot.');
  expect(morningOf(after)?.pendingEdit).toBeUndefined();
});

test('Film Director lists a shot with two versions in What next, linked to it', async ({ page }) => {
  test.setTimeout(180_000);
  const sceneId = await makeShort(page);
  await seedClash(page);
  await gotoStable(page, `/production?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const entry = page.getByTestId('director-next-choose-version');
  await expect(entry).toBeVisible({ timeout: 60_000 });
  await expect(entry).toContainText('has two versions');
  await expect(entry.getByRole('link', { name: 'Choose' })).toHaveAttribute('href', new RegExp(`scene=${sceneId}`));
  await shot(page, 'film-what-next');
});

test('old data (no revision, no base record): no chooser, the Scene’s line kept', async ({ page }) => {
  test.setTimeout(120_000);
  const scene = {
    id: 'e2e-old-scene',
    castId: CAST,
    name: 'Cafe',
    slot: { id: 'evening', label: 'Evening', location: 'cafe', line: 'We were never here.' },
    dayMood: 'everyday',
    takes: [],
    createdAt: 1,
    updatedAt: 1,
  };
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [scene],
          activeSceneId: scene.id,
          // A working copy left behind with another line, as an older release kept it.
          slots: [{ ...scene.slot, line: 'An old copy.' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-slot-line-input').first()).toHaveValue('We were never here.', { timeout: 60_000 });
  await page.waitForTimeout(4000);
  await expect(page.getByTestId('scene-version-choice')).toHaveCount(0);
  const stored = (await storedTool(page)).scenes?.find(entry => entry.id === scene.id);
  expect(stored?.slot.line).toBe('We were never here.');
  expect(stored?.pendingEdit).toBeUndefined();
});

/**
 * Scene revisions, step 4: a server run's take lands while the line is being edited. The run's
 * patch (GET /api/scene-runs/server, answered here as the server would) carries its copy of the
 * Scene — the line as the run took it — and the shot it last sent (sceneBase). The take lands;
 * the line edited since stays. When the run changed the line too, both wait for the chooser.
 */
async function runPatchLands(
  page: Page,
  runLine: string,
  options: { runSide?: boolean } = {}
): Promise<{ sceneId: string }> {
  const scene = {
    id: 'e2e-run-scene',
    castId: CAST,
    name: 'Cafe',
    slot: {
      id: 'evening',
      label: 'Evening',
      location: 'cafe',
      sceneHints: 'waiting by the window',
      line: 'Before the run.',
      // A two-shot, her on the left (the run sets her side: run-take-server.ts).
      ...(options.runSide ? { poseLead: 'left' } : {}),
    },
    dayMood: 'everyday',
    takes: [],
    rev: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  const run = {
    id: 'e2e-run-versions',
    castId: CAST,
    label: 'One shot',
    items: [{ sceneId: scene.id, include: true }],
    maxTakes: 4,
    maxMinutes: 60,
    skipKept: false,
    state: 'running',
    onServer: true,
    position: 0,
    log: [],
    createdAt: 1,
    updatedAt: 1,
  };
  let landed = false;
  await page.route('**/api/scene-runs/server**', async route => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    if (!landed) return route.fulfill({ json: { active: true, patches: [] } });
    const take = { id: 'job-e2e-1', promptId: 'job-e2e-1', imageUrl: '/icon.svg', at: Date.now() };
    const sent = {
      ...scene,
      slot: { ...scene.slot, line: runLine, ...(options.runSide ? { poseLead: 'right' } : {}) },
      takes: [take],
      keptTakeId: take.id,
      rev: 3,
      updatedAt: Date.now(),
    };
    return route.fulfill({
      json: {
        active: false,
        patches: [
          {
            seq: 1,
            at: Date.now(),
            patch: {
              run: { ...run, state: 'done', position: 1, updatedAt: Date.now() },
              scene: sent,
              sceneBase: options.runSide
                ? sceneRunBaseOf(scene as never)
                : { sceneId: scene.id, rev: 1, shot: sceneShotFingerprint(scene as never) },
            },
          },
        ],
      },
    });
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: { isolateSubject: false, scenes: [scene], activeSceneId: scene.id, slots: [scene.slot], run } },
    },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}&scene=${scene.id}`);
  await dismissBlockingOverlays(page);
  const line = page.getByTestId('day-slot-line-input').first();
  await expect(line).toHaveValue('Before the run.', { timeout: 60_000 });
  // The line edited while the run renders, and saved.
  await expect(async () => {
    await line.fill('Edited while it ran.');
    await line.press('Enter');
    await expect
      .poll(async () => (await storedTool(page)).scenes?.find(entry => entry.id === scene.id)?.slot.line, {
        timeout: 5_000,
      })
      .toBe('Edited while it ran.');
  }).toPass({ timeout: 60_000 });
  // Its take lands.
  landed = true;
  await expect
    .poll(async () => (await storedTool(page)).scenes?.find(entry => entry.id === scene.id)?.keptTakeId, {
      timeout: 60_000,
    })
    .toBe('job-e2e-1');
  return { sceneId: scene.id };
}

test('a server run’s take lands while the line is edited: the take lands, the edited line stays', async ({ page }) => {
  test.setTimeout(180_000);
  const { sceneId } = await runPatchLands(page, 'Before the run.');
  await page.waitForTimeout(3000);
  const stored = (await storedTool(page)).scenes?.find(entry => entry.id === sceneId);
  expect(stored?.slot.line).toBe('Edited while it ran.');
  expect(stored?.pendingEdit).toBeUndefined();
  await expect(page.getByTestId('day-slot-line-input').first()).toHaveValue('Edited while it ran.');
  await expect(page.getByTestId(`scene-version-choice-${sceneId}`)).toHaveCount(0);
});

test('a server run changed the line too: the take lands, both lines wait for the chooser', async ({ page }) => {
  test.setTimeout(180_000);
  const { sceneId } = await runPatchLands(page, 'Rewritten by the run.');
  await expect
    .poll(async () => (await storedTool(page)).scenes?.find(entry => entry.id === sceneId)?.pendingEdit?.slot.line, {
      timeout: 30_000,
    })
    .toBe('Edited while it ran.');
  const stored = (await storedTool(page)).scenes?.find(entry => entry.id === sceneId);
  expect(stored?.slot.line).toBe('Rewritten by the run.');
  const chooser = page.getByTestId(`scene-version-choice-${sceneId}`);
  await expect(chooser).toBeVisible({ timeout: 30_000 });
  const row = chooser.getByTestId('scene-version-row-line');
  await expect(row).toHaveAttribute('data-differs', 'true');
  await expect(row).toContainText('Edited while it ran.');
  await expect(row).toContainText('Rewritten by the run.');
  await shot(page, 'chooser-server-run');
  // Keep this page's: the edited line is the shot again, the run's take still on it.
  await chooser.getByTestId('scene-version-keep-page').click();
  await expect(chooser).toHaveCount(0);
  await expect
    .poll(async () => (await storedTool(page)).scenes?.find(entry => entry.id === sceneId)?.slot.line, { timeout: 30_000 })
    .toBe('Edited while it ran.');
  expect((await storedTool(page)).scenes?.find(entry => entry.id === sceneId)?.keptTakeId).toBe('job-e2e-1');
});

/**
 * Scene revisions, step 4 — the user's decision (2026-12-07): a take kept by hand and a note
 * written during a run are the user's edits too; the run's patch never replaces them. Its base
 * (sceneBase, with `own`) is the Scene as the run last sent it. Both kept a take: the user's wins
 * and the run's choice is listed in What it did (on Script, where the run's panel is).
 */
type StoredTake = { id: string; note?: string };
type StoredRunScene = StoredScene & { keptTakeId?: string; takes: StoredTake[] };
async function storedRunScene(page: Page, id: string): Promise<StoredRunScene | undefined> {
  return ((await storedTool(page)).scenes as StoredRunScene[] | undefined)?.find(entry => entry.id === id);
}

async function keptByHandDuringRun(
  page: Page,
  runKeeps: boolean,
  options: { runAnimates?: boolean } = {}
): Promise<{ sceneId: string }> {
  const before = (id: string, at: number) => ({ id, promptId: id, imageUrl: '/icon.svg', at });
  const scene = {
    id: 'e2e-run-kept',
    castId: CAST,
    name: 'Cafe',
    slot: { id: 'evening', label: 'Evening', location: 'cafe', sceneHints: 'waiting by the window', line: 'Before the run.' },
    dayMood: 'everyday',
    takes: [before('take-a', 1), before('take-b', 2)],
    keptTakeId: 'take-a',
    rev: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  const run = {
    id: 'e2e-run-kept-run',
    castId: CAST,
    label: 'One shot',
    items: [{ sceneId: scene.id, include: true }],
    maxTakes: 4,
    maxMinutes: 60,
    skipKept: false,
    state: 'running',
    onServer: true,
    position: 0,
    log: [],
    createdAt: 1,
    updatedAt: 1,
  };
  let landed = false;
  await page.route('**/api/scene-runs/server**', async route => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    if (!landed) return route.fulfill({ json: { active: true, patches: [] } });
    const take = {
      id: 'job-e2e-k',
      promptId: 'job-e2e-k',
      imageUrl: '/icon.svg',
      at: Date.now(),
      // Make the short / an episode: the run animated the take it kept (its own).
      ...(options.runAnimates ? { clipUrl: '/e2e-run-clip.mp4', clipPromptId: 'clip-e2e-k' } : {}),
    };
    // The run's copy: the Scene as it started (take A kept, no notes), its take landed — kept by
    // its keep-best when `runKeeps`.
    const sent = {
      ...scene,
      takes: [...scene.takes, take],
      keptTakeId: runKeeps ? take.id : scene.keptTakeId,
      rev: 3,
      updatedAt: Date.now(),
    };
    return route.fulfill({
      json: {
        active: false,
        patches: [
          {
            seq: 1,
            at: Date.now(),
            patch: {
              run: { ...run, state: 'done', position: 1, updatedAt: Date.now() },
              scene: sent,
              sceneBase: sceneRunBaseOf(scene as never),
            },
          },
        ],
      },
    });
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: { scene: { isolateSubject: false, scenes: [scene], activeSceneId: scene.id, slots: [scene.slot], run } },
    },
    { once: true }
  );
  await gotoStable(page, `/scene?character=${CAST}&scene=${scene.id}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-take')).toHaveCount(2, { timeout: 60_000 });
  // While the run renders: take B kept by hand, and a note written on it.
  await expect(async () => {
    await page.getByTestId('scene-take-keep-1').click();
    await expect
      .poll(async () => (await storedRunScene(page, scene.id))?.keptTakeId, { timeout: 5_000 })
      .toBe('take-b');
  }).toPass({ timeout: 60_000 });
  await expect(async () => {
    const note = page.getByTestId('scene-take-note-1');
    await note.fill('best face');
    await note.press('Enter');
    await expect
      .poll(async () => (await storedRunScene(page, scene.id))?.takes.find(t => t.id === 'take-b')?.note, {
        timeout: 5_000,
      })
      .toBe('best face');
  }).toPass({ timeout: 60_000 });
  // The run's take lands.
  landed = true;
  await expect
    .poll(async () => (await storedRunScene(page, scene.id))?.takes.some(t => t.id === 'job-e2e-k'), {
      timeout: 60_000,
    })
    .toBe(true);
  return { sceneId: scene.id };
}

test('a take kept by hand and a note written during a server run: the run’s take lands, both stay', async ({ page }) => {
  test.setTimeout(180_000);
  const { sceneId } = await keptByHandDuringRun(page, false);
  await page.waitForTimeout(3000);
  const stored = await storedRunScene(page, sceneId);
  expect(stored?.keptTakeId).toBe('take-b');
  expect(stored?.takes.find(t => t.id === 'take-b')?.note).toBe('best face');
  expect(stored?.takes.map(t => t.id)).toEqual(['take-a', 'take-b', 'job-e2e-k']);
  await expect(page.getByTestId('scene-take-keep-1')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('scene-take-note-1')).toHaveValue('best face');
  const run = (await storedTool(page)) as { run?: { keptByHand?: Record<string, string> } };
  expect(run.run?.keptByHand).toBeUndefined();
});

test('the run and you both keep a take: yours wins, What it did lists the run’s choice', async ({ page }) => {
  test.setTimeout(240_000);
  const { sceneId } = await keptByHandDuringRun(page, true);
  await expect
    .poll(
      async () =>
        ((await storedTool(page)) as { run?: { keptByHand?: Record<string, string> } }).run?.keptByHand?.[sceneId],
      { timeout: 30_000 }
    )
    .toBe('job-e2e-k');
  const stored = await storedRunScene(page, sceneId);
  expect(stored?.keptTakeId).toBe('take-b');
  expect(stored?.takes.find(t => t.id === 'take-b')?.note).toBe('best face');
  await expect(page.getByTestId('scene-take-keep-1')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('scene-take-keep-2')).toHaveAttribute('aria-pressed', 'false');
  // What it did, on Script (the run's panel).
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const log = page.getByTestId('scene-run-log');
  await expect(log).toBeVisible({ timeout: 60_000 });
  await log.locator('summary').click();
  await expect(log.locator('[data-event="kept-by-hand"]')).toHaveText(
    'kept · Kept your take for Cafe; the run would have kept take 3.',
    { timeout: 30_000 }
  );
  await shot(page, 'kept-by-hand-what-it-did');
});

/**
 * The user's rule (2026-12-07), until the run re-reads the kept take before animating: "when my
 * kept take wins and the run animates its own, 'What it did' says so: 'Animated take 3; your kept
 * take 5 has no clip yet', with a button to animate it." The button opens Shot on that Scene with
 * its kept take in the Animate sheet — the Shot page's own Animate.
 */
test('the run animated its take over yours: What it did says so, and Animate take n animates yours', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.route('**/e2e-run-clip.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
  );
  // ComfyUI stubbed: the clip's queue answers, its picture uploads land, nothing else is reached.
  const queued: string[] = [];
  await page.context().route(/\/api\/comfyui(?:\/|\?|$)/, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/\/$/, '');
    if (request.method() === 'POST' && path === '/api/comfyui') {
      queued.push(request.postData() ?? '');
      return route.fulfill({
        json: { ok: true, promptId: `e2e-clip-${queued.length}`, comfyUrl: FAKE_COMFY_URL },
      });
    }
    if (path === '/api/comfyui/upload') {
      return route.fulfill({ json: { name: `e2e-upload-${Date.now()}.png`, subfolder: '', type: 'input' } });
    }
    if (path === '/api/comfyui/preview') {
      return route.fulfill({
        json: {
          ok: true,
          workflowSource: 'minimal',
          replacements: { positive: 1, negative: 0, params: {} },
          workflowJson: JSON.stringify({
            '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
          }),
        },
      });
    }
    if (path.startsWith('/api/comfyui/object-info')) {
      return route.fulfill({ status: 502, json: { error: 'e2e: no ComfyUI' } });
    }
    return route.continue();
  });
  const { sceneId } = await keptByHandDuringRun(page, true, { runAnimates: true });
  await expect
    .poll(
      async () =>
        ((await storedTool(page)) as { run?: { keptByHand?: Record<string, string> } }).run?.keptByHand?.[sceneId],
      { timeout: 30_000 }
    )
    .toBe('job-e2e-k');
  expect((await storedRunScene(page, sceneId))?.keptTakeId).toBe('take-b');

  // What it did, on Script: one line for the shot (not the plain "Kept your take" too), a button.
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const log = page.getByTestId('scene-run-log');
  await expect(log).toBeVisible({ timeout: 60_000 });
  await log.locator('summary').click();
  const line = log.locator('[data-event="kept-no-clip"]');
  await expect(line).toContainText('Cafe · Animated take 3; your kept take 2 has no clip yet.', {
    timeout: 30_000,
  });
  await expect(log.locator('[data-event="kept-by-hand"]')).toHaveCount(0);
  const button = page.getByTestId(`scene-run-animate-kept-${sceneId}`);
  await expect(button).toHaveText('Animate take 2');
  await expect(button).toBeEnabled();
  if (SHOTS) await log.screenshot({ path: `${SHOTS}/kept-no-clip.png` });

  // From the keyboard: Shot opens on the Scene, its kept take (2) in the Animate sheet.
  const sheet = page.getByTestId('day-animate-sheet');
  await expect(async () => {
    if (!/\/scene\?/.test(page.url())) {
      await button.focus();
      await page.keyboard.press('Enter');
    }
    await expect(page).toHaveURL(new RegExp(`/scene\\?.*scene=${sceneId}`), { timeout: 10_000 });
  }).toPass({ timeout: 60_000 });
  await expect(sheet).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('scene-take-keep-1')).toHaveAttribute('aria-pressed', 'true');
  // The `animate` mark is off the address (a reload doesn't open the sheet again).
  await expect.poll(() => new URL(page.url()).searchParams.get('animate'), { timeout: 10_000 }).toBeNull();
  const before = queued.length;
  await sheet.getByTestId('day-animate-submit').click();
  await expect.poll(() => queued.length, { timeout: 60_000 }).toBeGreaterThan(before);
  // The clip queued is your kept take's: the card's still is take B, its clip job on it.
  await expect
    .poll(
      async () => {
        const stills = ((await storedTool(page)) as { stills?: Array<Record<string, unknown>> }).stills ?? [];
        const still = stills.find(entry => entry.clipPromptId);
        return still ? `${still.promptId}:${still.clipStatus}` : '';
      },
      { timeout: 30_000 }
    )
    .toMatch(/^take-b:(queued|running)$/);
  expect(queued.at(-1)).not.toContain('job-e2e-k');

  // Back on Script while it renders: the button waits.
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(log).toBeVisible({ timeout: 60_000 });
  await log.locator('summary').click();
  await expect(button).toHaveText('Animating take 2…', { timeout: 30_000 });
  await expect(button).toBeDisabled();
});

test('a server run set her screen side while the line was edited: no chooser, the line stays, the side lands', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { sceneId } = await runPatchLands(page, 'Before the run.', { runSide: true });
  await page.waitForTimeout(3000);
  const stored = (await storedTool(page)).scenes?.find(entry => entry.id === sceneId) as
    | (StoredScene & { slot: { poseLead?: string } })
    | undefined;
  expect(stored?.slot.line).toBe('Edited while it ran.');
  expect(stored?.slot.poseLead).toBe('right');
  expect(stored?.pendingEdit).toBeUndefined();
  await expect(page.getByTestId(`scene-version-choice-${sceneId}`)).toHaveCount(0);
});

/**
 * 3b (2026-12-07): a server run re-reads each shot as saved before it renders or animates it. Its
 * What it did, on the page: a shot rendered while a version waited for your choice; a take you
 * kept after the run animated its own — "the run animates your kept take next" while it goes on
 * (no button: the run makes that clip), then the clip it made for yours; the Animate button back
 * once the run has stopped. The server's loop itself is covered by run-current-scene.test.ts (a
 * real server run needs ComfyUI); this is what the page shows of its record.
 */
test('a run that re-reads the saved shots: What it did says what it rendered and animated for you', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const RUN_SHOTS = process.env.RUN_CURRENT_SHOTS_DIR;
  const take = (id: string, at: number, clipUrl?: string) => ({
    id,
    promptId: id,
    imageUrl: '/icon.svg',
    at,
    ...(clipUrl ? { clipUrl } : {}),
  });
  const slot = { id: 'evening', label: 'Evening', location: 'cafe', sceneHints: 'waiting by the window' };
  // Cafe: you kept take 2 after the run animated its take 3 — no clip on yours yet.
  const cafe = {
    id: 'e2e-cur-cafe',
    castId: CAST,
    name: 'Cafe',
    slot,
    dayMood: 'everyday',
    takes: [take('take-a', 1), take('take-b', 2), take('job-cur-k', 3, '/e2e-run-clip.mp4')],
    keptTakeId: 'take-b',
    keptBy: { takeId: 'take-b', by: 'hand' },
    rev: 2,
    createdAt: 1,
    updatedAt: 1,
  };
  // Kitchen: a version waits for your choice; the run rendered the saved one.
  const kitchen = {
    id: 'e2e-cur-kitchen',
    castId: CAST,
    name: 'Kitchen',
    slot: { ...slot, location: 'small kitchen', sceneHints: 'stirring a pot' },
    dayMood: 'everyday',
    takes: [take('job-cur-1', 1)],
    pendingEdit: {
      slot: { ...slot, location: 'small kitchen', sceneHints: 'tasting the risotto' },
      dayMood: 'everyday',
      baseRev: 1,
      at: Date.now(),
      from: 'script',
    },
    rev: 3,
    createdAt: 1,
    updatedAt: 1,
  };
  // Hall: you kept take 1 after the run animated take 2; it animated yours too.
  const hall = {
    id: 'e2e-cur-hall',
    castId: CAST,
    name: 'Hall',
    slot: { ...slot, location: 'hallway', sceneHints: 'taking off her coat' },
    dayMood: 'everyday',
    takes: [take('take-h', 1, '/e2e-run-clip.mp4'), take('job-cur-h', 2, '/e2e-run-clip.mp4')],
    keptTakeId: 'take-h',
    keptBy: { takeId: 'take-h', by: 'hand' },
    rev: 4,
    createdAt: 1,
    updatedAt: 1,
  };
  const now = Date.now();
  const run = {
    id: 'e2e-run-current',
    castId: CAST,
    label: 'Three shots',
    items: [cafe, kitchen, hall].map(scene => ({ sceneId: scene.id, include: true })),
    maxTakes: 8,
    maxMinutes: 60,
    skipKept: false,
    state: 'running',
    onServer: true,
    readsSaved: true,
    position: 2,
    outcomes: { [kitchen.id]: 'landed', [hall.id]: 'landed' },
    keptByHand: { [cafe.id]: 'job-cur-k' },
    versionWaiting: { [kitchen.id]: now },
    log: [
      { at: now - 2000, sceneId: hall.id, event: 'animated', detail: 'Hall: animated' },
      {
        at: now - 1000,
        sceneId: hall.id,
        event: 'animated',
        detail: 'Hall: animated your kept take 1; the run’s take 2 keeps its clip',
      },
    ],
    auto: { keep: true, redo: 0, animate: true },
    createdAt: 1,
    updatedAt: now,
  };
  let stopped = false;
  await page.route('**/e2e-run-clip.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.alloc(16) })
  );
  // The server holds the run's lease while it renders (the page leaves the run to it).
  await page.route('**/api/scene-runs/lease**', route =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { lease: { holder: 'castcut-server' }, fresh: !stopped } })
      : route.fulfill({ json: { ok: true } })
  );
  await page.route('**/api/scene-runs/server**', async route => {
    if (route.request().method() !== 'GET') return route.fulfill({ json: {} });
    if (!stopped) return route.fulfill({ json: { active: true, patches: [] } });
    return route.fulfill({
      json: {
        active: false,
        patches: [{ seq: 1, at: Date.now(), patch: { run: { ...run, state: 'done', updatedAt: Date.now() } } }],
      },
    });
  });
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: {
          isolateSubject: false,
          scenes: [cafe, kitchen, hall],
          activeSceneId: cafe.id,
          slots: [cafe.slot],
          run,
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const log = page.getByTestId('scene-run-log');
  await expect(log).toBeVisible({ timeout: 60_000 });
  await expect(async () => {
    await log.locator('summary').click();
    await expect(log.locator('[data-event="version-waiting"]')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(log.locator('[data-event="version-waiting"]')).toHaveText(
    'version · Kitchen: a version is waiting for your choice; the run rendered the saved one'
  );
  await expect(log.locator('[data-event="kept-by-hand"]')).toHaveText(
    'kept · Cafe: animated take 3; the run animates your kept take 2 next.'
  );
  // The run makes that clip: no button while it goes on.
  await expect(page.getByTestId(`scene-run-animate-kept-${cafe.id}`)).toHaveCount(0);
  await expect(log.locator('li[data-event="animated"]').first()).toContainText(
    'Hall · Hall: animated your kept take 1; the run’s take 2 keeps its clip'
  );
  if (RUN_SHOTS) await log.screenshot({ path: `${RUN_SHOTS}/run-current-what-it-did.png` });

  // The run stops before it gets to it: the Animate button is back.
  stopped = true;
  const button = page.getByTestId(`scene-run-animate-kept-${cafe.id}`);
  await expect(button).toHaveText('Animate take 2', { timeout: 60_000 });
  await expect(log.locator('[data-event="kept-no-clip"]')).toContainText(
    'Cafe · Animated take 3; your kept take 2 has no clip yet.'
  );
  if (RUN_SHOTS) await log.screenshot({ path: `${RUN_SHOTS}/run-current-stopped.png` });
});
