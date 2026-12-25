import { expect, test, type Page } from '@playwright/test';
import { SHORT_SCENE_SWITCH_KEYS } from '../src/lib/day/short-scene-switches';
import { DEFAULT_SCENE_TOOL_CACHE } from '../src/lib/play/settings';
import { openDayAdvanced } from './helpers/day';
import { NORA, sample, SETTINGS } from './helpers/demo-install';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Short's quality switches live in Scene's settings (settings-parity B2). Set differently on the
 * two, Short asks which to keep (no silent winner); a pick writes Scene's settings, and the ask
 * goes. On the demo install (e2e/helpers/demo-install.ts), with Auto-review stills seeded on for
 * Short and off for Scene. What Short saves by itself (the plate's cut-out, a new short, a Look)
 * leaves Scene's switches alone (the failed upgrade check of 2026-12-22).
 */

async function openShort(
  page: Page,
  path = '/day',
  differ: { day: Record<string, unknown>; scene: Record<string, unknown> } = {
    day: { autoReviewStills: true },
    scene: { autoReviewStills: false },
  },
  {
    query = '',
    nora,
    tools,
  }: {
    query?: string;
    /** Changes to Nora's Cast record. */
    nora?: Record<string, unknown>;
    /** Other pages' settings. */
    tools?: Record<string, unknown>;
  } = {}
): Promise<void> {
  const baseURL = test.info().project.use.baseURL ?? 'http://127.0.0.1:47832';
  await page
    .context()
    .addCookies([{ name: 'comfy-workspace-mode-v1', value: 'play', url: new URL(baseURL).origin }]);
  await page.addInitScript(characterId => {
    try {
      localStorage.setItem('comfy-workspace-mode-v1', 'play');
      localStorage.setItem('comfy-workspace-mode-chosen-v1', '1');
      localStorage.setItem(
        'comfy-play-metrics-v1',
        JSON.stringify({ version: 1, firstFilmCutAt: Date.now() })
      );
      sessionStorage.setItem(
        'play-campaign-v1',
        JSON.stringify({ version: 1, characterId, stepIndex: 3, updatedAt: Date.now() })
      );
    } catch {
      /* storage unavailable */
    }
  }, NORA);
  await isolateServerStorage(page);
  await page.goto('/manifest.json');
  await seedSettingsCacheOnNextLoad(
    page,
    {
      ...SETTINGS,
      ...(nora
        ? {
            characters: {
              ...SETTINGS.characters,
              characters: SETTINGS.characters.characters.map(record =>
                record.id === NORA ? { ...record, ...nora } : record
              ),
            },
          }
        : {}),
      tools: {
        ...SETTINGS.tools,
        ...tools,
        day: { ...(SETTINGS.tools.day as Record<string, unknown>), ...differ.day },
        scene: { ...(SETTINGS.tools.scene as Record<string, unknown>), ...differ.scene },
      },
    },
    { once: true }
  );
  await page.goto(`${path}?character=${NORA}${query}`, { waitUntil: 'domcontentloaded' });
  await dismissBlockingOverlays(page);
}

type Stored = Record<'day' | 'scene', Record<string, unknown>>;

/** Short's and Scene's settings as stored. */
async function storedTools(page: Page): Promise<Stored> {
  const read = () =>
    page.evaluate(
    () =>
      new Promise<string>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve('');
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            db.close();
            resolve(JSON.stringify(get.result?.value?.tools ?? {}));
          };
          get.onerror = () => {
            db.close();
            resolve('');
          };
        };
      })
  );
  // A read can land while the page navigates (a link's query being replaced): read again, once.
  const json = await read().catch(async (error: Error) => {
    if (!/Execution context was destroyed/.test(error.message)) throw error;
    await page.waitForLoadState('domcontentloaded');
    return read();
  });
  const tools = JSON.parse(json || '{}') as Partial<Stored>;
  return { day: tools.day ?? {}, scene: tools.scene ?? {} };
}

/** Scene's stored settings, as the run reads them. */
const storedScene = async (page: Page) => (await storedTools(page)).scene;

/**
 * The twelve switches as a run reads them, and which were chosen (not all of Scene's settings:
 * Short syncs `scenes`, and that save stores the defaults of switches never set, as before #424).
 */
const switchesOf = (scene: Record<string, unknown>) => {
  const defaults = DEFAULT_SCENE_TOOL_CACHE as unknown as Record<string, unknown>;
  return {
    ...Object.fromEntries(
      SHORT_SCENE_SWITCH_KEYS.map(key => [key, scene[key] ?? defaults[key] ?? null])
    ),
    shortSwitchesChosen: scene.shortSwitchesChosen ?? null,
  };
};

for (const [where, path, viewport] of [
  ['desk', '/day', { width: 1440, height: 900 }],
  ['phone', '/m/day', { width: 390, height: 844 }],
] as const) {
  test(`${where}: set differently, Short asks; Keep Short's writes it to Scene's settings and the ask goes`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openShort(page, path);
    const ask = page.getByTestId('short-scene-switches-ask');
    await expect(ask).toBeVisible({ timeout: 60_000 });
    await expect(ask).toContainText('Short and Scene now share these settings');
    const row = page.getByTestId('short-scene-switch-autoReviewStills');
    await expect(row).toContainText('Auto-review stills: Short on, Scene off');
    // Only the switch set differently is asked about.
    await expect(ask.locator('li')).toHaveCount(1);
    await expect(page.getByTestId('short-scene-switches-all')).toHaveCount(0);
    // The actions sit on their own line under the row's text.
    const text = await row.locator('p').boundingBox();
    const action = await page.getByTestId('short-scene-switch-autoReviewStills-keep-short').boundingBox();
    expect(action!.y + action!.height / 2).toBeGreaterThan(text!.y + text!.height);
    await page.getByTestId('short-scene-switch-autoReviewStills-keep-short').click();
    await expect(ask).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(async () => {
        const scene = await storedScene(page);
        return [scene.autoReviewStills, scene.shortSwitchesChosen];
      })
      .toEqual([true, ['autoReviewStills']]);
    // Asked no more after a reload.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);
    // The Short's stills are drawn from the same settings the ask reads: loaded by then.
    await expect(page.locator('img[src*="day-night"]').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('short-scene-switches-ask')).toHaveCount(0);
  });
}

const SHORT_NOTES =
  'Golden hour through the café window, warm light on her face, and the notebook open on the table in every moment of the morning.';
const SCENE_NOTES =
  'Keep the kitchen in every shot, the same blue mug on the counter, and never a second person in frame unless the beat says so.';

for (const [where, path, viewport] of [
  ['desk', '/day', { width: 1440, height: 900 }],
  ['phone', '/m/day', { width: 390, height: 844 }],
] as const) {
  test(`${where}: the notes row shows both notes in full, each wrapping on its own line`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openShort(page, path, { day: { notes: SHORT_NOTES }, scene: { notes: SCENE_NOTES } });
    const row = page.getByTestId('short-scene-switch-notes');
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toContainText(`Short: “${SHORT_NOTES}”`);
    await expect(row).toContainText(`Scene: “${SCENE_NOTES}”`);
    // Nothing cut: the row is no wider than the ask, its text wraps.
    const ask = await page.getByTestId('short-scene-switches-ask').boundingBox();
    const box = await row.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(ask!.x + ask!.width + 1);
  });
}

const SIZES = [
  ['desk', '', { width: 1440, height: 900 }],
  ['phone', '/m', { width: 390, height: 844 }],
] as const;

const OWN_NOTES = 'Short: rain all day';
const LOOK_NOTES = 'mood: overcast\nlighting: flat grey light';

/** A Look staged for `from=look` (sessionStorage, as Outfit and Cast stage it). */
async function stageLook(page: Page, look: Record<string, string>): Promise<void> {
  await page.addInitScript(
    pack => sessionStorage.setItem('moodboard-look-pack-v1', JSON.stringify(pack)),
    { version: 1, source: 'moodboard', characterId: NORA, savedAt: Date.now(), ...look }
  );
}
const MOOD_LOOK = { moodNotes: 'overcast', lightingNotes: 'flat grey light' };

for (const [where, base, viewport] of SIZES) {
  // Every save Short makes by itself that carries a note. Before the fix each one put it into
  // Scene's settings and counted Short notes as chosen.
  for (const [what, query, saved, click] of [
    ['a new short by its link', '&remix=1', /^Same look · new short/, null],
    ['a themed new short by its link', '&remix=1&theme=workday', /^Workday day/, null],
    ['a Look by its link', '&from=look', /^mood: overcast/, null],
    ['Same look, new short', '&from=look', /^Same look · new short/, 'day-remix-day'],
    ['a theme', '&from=look', /^Workday day/, 'day-remix-theme'],
    ['a new outfit', '&from=look', /^Same short · new outfit/, 'day-remix-new-outfit'],
  ] as const) {
    test(`${where}: ${what} leaves Scene's switches and notes alone`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await stageLook(page, MOOD_LOOK);
      await openShort(
        page,
        `${base}/day`,
        {
          day: { notes: OWN_NOTES, autoReviewStills: true },
          scene: { notes: SCENE_NOTES, autoReviewStills: false },
        },
        { query }
      );
      const before = switchesOf(await storedScene(page));
      expect(before).toMatchObject({ notes: SCENE_NOTES, shortSwitchesChosen: null });
      if (click) {
        await expect
          .poll(async () => (await storedTools(page)).day.notes, { timeout: 60_000 })
          .toBe(LOOK_NOTES);
        if (click === 'day-remix-day') {
          await page.getByTestId('day-after-cut-menu').first().click();
        }
        if (click === 'day-remix-theme') {
          await page.getByTestId(click).first().selectOption('workday');
        } else await page.getByTestId(click).first().click();
      }
      await expect
        .poll(async () => String((await storedTools(page)).day.notes), { timeout: 60_000 })
        .toMatch(saved);
      expect(switchesOf(await storedScene(page))).toEqual(before);
    });
  }

  test(`${where}: the plate's cut-out on opening leaves Scene's switch off, and Short still asks`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    let uploads = 0;
    await page.route('**/api/comfyui/upload', route => {
      uploads += 1;
      return route.fulfill({ json: { name: `e2e-plate-${uploads}.png` } });
    });
    await page.route('**/api/isolate-subject', route =>
      route.fulfill({ status: 500, json: { error: 'no matte in this test' } })
    );
    await openShort(
      page,
      `${base}/day`,
      { day: { isolateSubject: true }, scene: { isolateSubject: false } },
      {
        // A photo with its background still on.
        nora: {
          ipAdapter: { imageUrl: sample('morning'), imageFilename: 'Nora.webp', kind: 'ipadapter' },
          reference: { originalUrl: sample('morning'), isolated: false },
        },
      }
    );
    await expect
      .poll(async () => Boolean((await storedTools(page)).day.plateIsolateSourceKey), {
        timeout: 60_000,
      })
      .toBe(true);
    expect(uploads).toBeGreaterThan(0);
    const scene = await storedScene(page);
    expect([scene.isolateSubject, scene.shortSwitchesChosen]).toEqual([false, undefined]);
    await expect(page.getByTestId('short-scene-switch-isolateSubject')).toContainText(
      'Cut out background: Short on, Scene off'
    );
  });

  test(`${where}: Short notes and a Quality preset, changed by hand, go to Scene's settings`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openShort(page, `${base}/day`, { day: {}, scene: {} });
    await openDayAdvanced(page);
    await page.getByTestId('day-notes').first().fill('typed on Short');
    await expect
      .poll(async () => {
        const { day, scene } = await storedTools(page);
        return [scene.notes, scene.shortSwitchesChosen, day.notes ?? ''];
      })
      .toEqual(['typed on Short', ['notes'], '']);
    await page.getByTestId('day-quality-preset-best').first().click();
    await expect
      .poll(async () => {
        const scene = await storedScene(page);
        return [scene.identityBoost, scene.autoReviewStills, scene.bestOfTwoHardPoses];
      })
      .toEqual([true, true, true]);
    expect((await storedScene(page)).shortSwitchesChosen).toEqual([
      'identityBoost',
      'faceFinish',
      'autoReviewStills',
      'redoPoseMisses',
      'bestOfTwoHardPoses',
      'bestEnginePerPose',
      'notes',
    ]);
  });

  test(`${where}: Short notes keep what you type, key by key, at the end and in the middle`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openShort(page, `${base}/day`, { day: {}, scene: {} });
    await openDayAdvanced(page);
    const notes = page.getByTestId('day-notes').first();
    await notes.click();
    // Real key presses: fill() sets the whole text at once and can't show a lost space or caret.
    await page.keyboard.type('rain today');
    await expect(notes).toHaveValue('rain today');
    await page.keyboard.press('Home');
    await page.keyboard.type('heavy ');
    await expect(notes).toHaveValue('heavy rain today');
    expect(await notes.evaluate(node => (node as HTMLTextAreaElement).selectionStart)).toBe(6);
    await expect.poll(async () => (await storedScene(page)).notes).toBe('heavy rain today');
  });

  test(`${where}: a Look's notes after Short notes was chosen ask again; a pick, and typing, end it`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await stageLook(page, MOOD_LOOK);
    const chosen = { notes: 'typed on Short', shortSwitchesChosen: ['notes'] };
    await openShort(page, `${base}/day`, { day: { notes: '' }, scene: chosen }, { query: '&from=look' });
    const row = page.getByTestId('short-scene-switch-notes');
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toContainText('Scene: “typed on Short”');
    await expect(row).toContainText('mood: overcast');
    await openDayAdvanced(page);
    await expect(page.getByTestId('day-notes').first()).toHaveValue(LOOK_NOTES);
    expect(switchesOf(await storedScene(page))).toMatchObject(chosen);
    // Use Scene's: only the marker goes from Short's own copy, and the ask with it.
    await page.getByTestId('short-scene-switch-notes-use-scene').click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(async () => {
        const { day, scene } = await storedTools(page);
        return [day.notes, day.lookNotesWaiting ?? null, scene.notes];
      })
      .toEqual([LOOK_NOTES, null, 'typed on Short']);
    await expect(page.getByTestId('day-notes').first()).toHaveValue('typed on Short');
    // The same link opened again asks no more.
    await page.goto(`${base}/day?character=${NORA}&from=look`, { waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);
    await expect(page.locator('img[src*="day-night"]').first()).toBeVisible({ timeout: 60_000 });
    await openDayAdvanced(page);
    await expect(page.getByTestId('day-notes').first()).toHaveValue('typed on Short');
    await expect(row).toHaveCount(0);
    // Another Look asks again; typing answers it.
    await stageLook(page, { moodNotes: 'sunny' });
    await page.goto(`${base}/day?character=${NORA}&from=look`, { waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);
    await expect(row).toContainText('mood: sunny', { timeout: 60_000 });
    await openDayAdvanced(page);
    await page.getByTestId('day-notes').first().fill('typed again');
    await expect(row).toHaveCount(0, { timeout: 15_000 });
    await expect
      .poll(async () => {
        const { day, scene } = await storedTools(page);
        return [day.notes, day.lookNotesWaiting ?? null, scene.notes];
      })
      .toEqual(['mood: sunny', null, 'typed again']);
  });

  test(`${where}: a Look with no notes changes no notes`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await stageLook(page, { wardrobeId: 'kit-linen' });
    const chosen = { notes: 'typed on Short', shortSwitchesChosen: ['notes'] };
    await openShort(
      page,
      `${base}/day`,
      { day: { notes: OWN_NOTES }, scene: chosen },
      { query: '&from=look' }
    );
    await expect(page.getByText('Applied Look pack to the moments').first()).toBeVisible({
      timeout: 60_000,
    });
    await openDayAdvanced(page);
    await expect(page.getByTestId('day-notes').first()).toHaveValue('typed on Short');
    const { day, scene } = await storedTools(page);
    expect(day.notes).toBe(OWN_NOTES);
    expect(switchesOf(scene)).toMatchObject(chosen);
  });

  // Outfit's Keep, then its own link to Short, with a Look staged. Typed on Short, a note is in
  // Scene's settings and Short's own copy is empty: Keep used to fill that with the Look's notes,
  // so its link found nothing new to ask about.
  for (const [what, scene, kept] of [
    ['typed on Short', { notes: 'typed on Short', shortSwitchesChosen: ['notes'] }, ''],
    ['never chosen', { notes: '' }, LOOK_NOTES],
    ['chosen and left empty', { notes: '', shortSwitchesChosen: ['notes'] }, LOOK_NOTES],
  ] as const) {
    test(`${where}: Keep on Outfit, Short notes ${what}: Short asks about the Look's notes`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await stageLook(page, MOOD_LOOK);
      await openShort(
        page,
        `${base}/fitting`,
        { day: { notes: '' }, scene },
        {
          tools: {
            // Keep waits with a button instead of counting down to Short.
            filmGuide: { guideMe: false },
            fitting: {
              referenceImageUrl: sample('afternoon'),
              compareTryOns: [
                {
                  promptId: 'e2e-switches-tryon',
                  galleryEntryId: 'e2e-switches-entry',
                  wardrobeId: 'custom-garment',
                  wardrobeLabel: 'Red dress',
                  imageUrl: sample('afternoon'),
                },
              ],
            },
          },
        }
      );
      const keep = page.getByTestId('fitting-keep').first();
      await expect(keep).toBeVisible({ timeout: 60_000 });
      await keep.click();
      const banner = page.getByTestId('play-soft-advance');
      await expect(banner).toBeVisible({ timeout: 15_000 });
      // Keep saved the board (its picture's outfit is on it), with the notes it should have.
      await expect.poll(async () => (await storedTools(page)).day.notes ?? '').toBe(kept);
      const sceneAfterKeep = switchesOf(await storedScene(page));
      expect(sceneAfterKeep).toMatchObject(scene);
      await banner.getByTestId('play-soft-advance-go').click();
      await expect(page).toHaveURL(/\/day\?.*from=look/, { timeout: 15_000 });
      await dismissBlockingOverlays(page);
      const row = page.getByTestId('short-scene-switch-notes');
      await expect(row).toBeVisible({ timeout: 60_000 });
      await expect(row).toContainText('Short: “mood: overcast');
      await openDayAdvanced(page);
      await expect(page.getByTestId('day-notes').first()).toHaveValue(LOOK_NOTES);
      expect(switchesOf(await storedScene(page))).toEqual(sceneAfterKeep);
    });
  }
}
