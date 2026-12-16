import fs from 'node:fs';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { parseScript } from '../src/lib/script/parse';

/**
 * Outfit brief item 2, slice 1 (2026-12-15): Script's Wardrobe panel — what each person wears,
 * story day by story day, worked out from the headings and the Shots, read only — and its Print;
 * the Lookbook on the desk and the phone; held pictures left out of every print; and a script's
 * stored `wardrobePlan` (a later release's) kept through every route here.
 */

const CAST = 'e2e-wardrobe-lead';
const PARTNER = 'e2e-wardrobe-tom';
const SCRIPT = 'e2e-wardrobe-script';
const SOURCE = `Title: Three Days

INT. KITCHEN - MORNING

Rae makes coffee.

TOM
Morning.

EXT. PARK - AFTERNOON

She walks.

INT. BAR - NIGHT

She drinks.

INT. KITCHEN - MORNING

Rae makes coffee again.

INT. OFFICE - DAY

She works.

INT. KITCHEN - NEXT DAY

She leaves.
`;
const scenes = parseScript(SOURCE).scenes;
const KHAKI = 'outfit-cropped-khaki-romper';
const NAVY = 'outfit-cropped-navy-romper';
const thumb = (id: string) => `/wardrobe-thumbs/${id}.webp`;

const characters = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Rae',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties with short dark hair',
      traits: { sex: 'woman' },
      ipAdapter: { imageFilename: 'e2e-wardrobe.png', imageUrl: '/icon.svg' },
    },
    {
      id: PARTNER,
      name: 'Tom',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a man in his thirties',
      traits: { sex: 'man' },
      ipAdapter: { imageFilename: 'e2e-wardrobe-tom.png', imageUrl: '/icon.svg' },
      lockedWardrobeId: 'outfit-boxy-black-boiler-suit',
    },
  ],
  removedIds: [],
};

const shot = (
  id: string,
  name: string,
  scene: number,
  createdAt: number,
  slot: Record<string, unknown>
) => ({
  id,
  castId: CAST,
  name,
  slot: {
    id: scenes[scene]!.dayPart ?? 'afternoon',
    label: name,
    location: scenes[scene]!.place,
    ...slot,
  },
  dayMood: 'everyday',
  takes: [],
  fromScript: { scriptId: SCRIPT, sceneId: scenes[scene]!.id, shotId: `${scenes[scene]!.id}~1` },
  createdAt,
  updatedAt: createdAt,
});

const shots = [
  // Two in the kitchen: each one's next take finds the other first (a lone Shot of a scene would
  // follow the oldest other Shot of its block, the park's hand-picked kit).
  shot('shot-kitchen', 'Kitchen 1A', 0, 10, { wardrobeId: KHAKI, wardrobeAuto: true }),
  shot('shot-kitchen-b', 'Kitchen 1B', 0, 12, { wardrobeId: KHAKI, wardrobeAuto: true }),
  shot('shot-park', 'Park by hand', 1, 11, { wardrobeId: NAVY, outfitByHand: true }),
  // Day 2's morning: two Shots in another kit.
  shot('shot-day2-a', 'Kitchen 4A', 3, 20, { wardrobeId: NAVY, wardrobeAuto: true }),
  shot('shot-day2-b', 'Kitchen 4B', 3, 21, { wardrobeId: NAVY, wardrobeAuto: true }),
];

/** A plan as a later release stores it: this one keeps it through, at any size, unread. */
const storedPlan = {
  v: 1,
  cells: Array.from({ length: 700 }, (_, at) => ({
    castId: at % 2 ? CAST : PARTNER,
    day: 1 + (at % 120),
    block: at % 2 ? 'day' : 'evening',
    outfit: { kitId: `outfit-kit-${at}`, words: 'her father’s long grey coat, buttoned' },
  })),
  updatedAt: 5,
};

const script = (extra: Record<string, unknown> = {}) => ({
  id: SCRIPT,
  castId: CAST,
  name: 'Three Days',
  source: SOURCE,
  castMap: { TOM: PARTNER },
  mood: 'everyday',
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

async function seed(page: Page, extra: Record<string, unknown> = {}) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters,
      tools: { scene: { isolateSubject: false, dayMood: 'everyday', scenes: shots } },
      kv: {
        'castcut-scene-scripts-v1': { version: 1, scripts: [script(extra)], removedAt: {} },
      },
    },
    { once: true }
  );
}

/** The server's held list says these pictures are held (the rest are clear). */
async function holdPictures(page: Page, held: (url: string) => boolean) {
  await page.route('**/api/adult-check/held', route => {
    const { urls } = route.request().postDataJSON() as { urls: string[] };
    return route.fulfill({ json: { held: urls.filter(held).map(url => ({ url })) } });
  });
}

async function storedScript(page: Page): Promise<Record<string, unknown> | null> {
  return page
    .evaluate(
      () =>
        new Promise<string>(resolve => {
          const request = indexedDB.open('comfy-prompt-studio-v1');
          request.onerror = () => resolve('');
          request.onsuccess = () => {
            const db = request.result;
            const get = db.transaction('kv', 'readonly').objectStore('kv').get('castcut-scene-scripts-v1');
            get.onsuccess = () => {
              db.close();
              resolve(JSON.stringify(get.result?.value?.scripts?.[0] ?? null));
            };
            get.onerror = () => {
              db.close();
              resolve('');
            };
          };
        })
    )
    .then(text => (text ? (JSON.parse(text) as Record<string, unknown> | null) : null))
    .catch(() => null);
}

async function openWardrobe(page: Page) {
  await page.getByTestId(`script-open-${SCRIPT}`).click({ timeout: 60_000 });
  await expect(page.getByTestId('script-reading')).toBeVisible();
  const panel = page.getByTestId('script-wardrobe');
  await expect(panel.getByTestId('script-wardrobe-summary')).toContainText(
    '2 people · 3 story days · 1 Shot keeps its own outfit'
  );
  await panel.getByTestId('script-wardrobe-summary').click();
  return panel;
}

async function phone(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    storageState: undefined,
  });
  const page = await context.newPage();
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  return page;
}

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('Script Wardrobe: story days, what each wears by today’s rule, and a Print with held pictures left out', async ({
  page,
}) => {
  await seed(page);
  await holdPictures(page, url => url.includes(NAVY));
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const panel = await openWardrobe(page);
  const grid = panel.getByTestId('script-wardrobe-grid');
  await expect(grid).toBeVisible();
  // Day 1: the lead in the khaki romper her kitchen Shot wears; Tom in his own (locked) kit.
  const day1 = grid.getByTestId('script-wardrobe-day-1');
  await expect(day1.getByTestId('script-wardrobe-row').first()).toContainText('cropped khaki romper', {
    timeout: 30_000,
  });
  await expect(day1.getByTestId('script-wardrobe-row').first()).toContainText('worn by the Shots');
  await expect(day1.getByTestId('script-wardrobe-row').first()).toContainText('the Cast’s outfit');
  await expect(day1).toContainText('boiler suit');
  // Day 2: its morning keeps its own Shots' navy romper; its office follows the block's first (the
  // rule is script-wide), so the row lists both, by scene.
  const day2Row = grid.getByTestId('script-wardrobe-day-2').getByTestId('script-wardrobe-row').first();
  await expect(day2Row).toContainText('cropped navy romper');
  await expect(day2Row).toContainText('Scene 4');
  await expect(day2Row).toContainText('cropped khaki romper');
  await expect(day2Row).toContainText('Scene 5');
  await expect(grid.getByTestId('script-wardrobe-day-3')).toBeVisible();
  // The hand-dressed Shot is listed.
  await expect(panel.getByTestId('script-wardrobe-own')).toContainText('Park by hand');
  // Pictures: the khaki packshot shows; the held navy one is a blank tile.
  await expect(
    grid.locator(`img[src="${thumb(KHAKI)}"]`).first()
  ).toBeVisible({ timeout: 30_000 });
  await expect(grid.locator(`img[src="${thumb(NAVY)}"]`)).toHaveCount(0);
  await expect(grid.getByTestId('script-wardrobe-picture-held').first()).toBeAttached();

  // Print: one table per story day; the held picture left out, a held tile in its place.
  const [sheet] = await Promise.all([
    page.context().waitForEvent('page'),
    panel.getByTestId('script-wardrobe-print').click(),
  ]);
  await expect(sheet.locator('h1')).toContainText('Three Days — wardrobe', { timeout: 30_000 });
  await expect(sheet.locator('section.day')).toHaveCount(3);
  await expect(sheet.locator('[data-held="1"]').first()).toContainText('adult check');
  expect(await sheet.content()).not.toContain(NAVY);
  await expect(sheet.locator(`img[src$="${thumb(KHAKI)}"]`).first()).toBeAttached();
  await expect(sheet.getByText('Shots that keep their own outfit')).toBeVisible();
  await sheet.close();

  // Nothing was written: the stored script has no plan.
  expect((await storedScript(page))?.wardrobePlan).toBeUndefined();
});

test('Script Wardrobe Print fails closed: no answer from the held list holds every picture', async ({ page }) => {
  await seed(page);
  await page.route('**/api/adult-check/held', route => route.fulfill({ status: 503, json: {} }));
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const panel = await openWardrobe(page);
  await expect(panel.getByTestId('script-wardrobe-grid')).toContainText('cropped khaki romper', {
    timeout: 30_000,
  });
  await expect(panel.locator('img[src^="/wardrobe-thumbs/"]')).toHaveCount(0);
  const [sheet] = await Promise.all([
    page.context().waitForEvent('page'),
    panel.getByTestId('script-wardrobe-print').click(),
  ]);
  await expect(sheet.locator('h1')).toContainText('wardrobe', { timeout: 30_000 });
  await expect(sheet.locator('img')).toHaveCount(0);
  expect(await sheet.locator('[data-held="1"]').count()).toBeGreaterThan(0);
  await sheet.close();
});

test('a stored wardrobe plan is kept through: an edit, a reload, archive and restore, file and import', async ({
  page,
}) => {
  const sent: unknown[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/scene-scripts$/.test(request.url())) {
      sent.push((request.postDataJSON() as { script?: { wardrobePlan?: unknown } }).script?.wardrobePlan);
    }
  });
  const planText = JSON.stringify(storedPlan);
  expect(planText.length).toBeGreaterThan(48 * 1024);
  await seed(page, { wardrobePlan: storedPlan });
  await gotoStable(page, `/script?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await page.getByTestId(`script-open-${SCRIPT}`).click({ timeout: 60_000 });
  // An edit here (a rename) is stored and sent to the server with the plan as it was.
  const name = page.getByTestId('script-name');
  await name.fill('Three Days, again');
  await name.blur();
  await expect.poll(async () => (await storedScript(page))?.name, { timeout: 30_000 }).toBe('Three Days, again');
  expect(JSON.stringify((await storedScript(page))?.wardrobePlan)).toBe(planText);
  await expect.poll(() => sent.length, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(sent.every(plan => JSON.stringify(plan) === planText)).toBe(true);
  // A reload reads it back unchanged.
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId(`script-open-${SCRIPT}`)).toBeVisible({ timeout: 60_000 });
  expect(JSON.stringify((await storedScript(page))?.wardrobePlan)).toBe(planText);

  // Save as a file: the file has it.
  await page.getByTestId(`script-open-${SCRIPT}`).click();
  const download = page.waitForEvent('download');
  await page.getByTestId('script-save-file').click();
  const file = await (await download).path();
  const archive = JSON.parse(fs.readFileSync(file, 'utf8')) as { script: { wardrobePlan?: unknown } };
  expect(JSON.stringify(archive.script.wardrobePlan)).toBe(planText);

  // Archive in the app, then Restore: back with it.
  await page.getByTestId('script-archive').click();
  await expect(page.getByTestId('script-shelf-note')).toContainText('is archived');
  await expect.poll(async () => await storedScript(page)).toBeNull();
  await page.getByTestId('script-archived').locator('summary').click({ timeout: 60_000 });
  await page.getByTestId(`script-restore-${SCRIPT}`).click();
  await expect(page.getByTestId('script-shelf-note')).toContainText('is back');
  await expect
    .poll(async () => JSON.stringify((await storedScript(page))?.wardrobePlan), { timeout: 30_000 })
    .toBe(planText);

  // Import a script with the file: the same script, still with it.
  await page.getByTestId('script-import').click();
  await page.getByTestId('script-import-file').setInputFiles(file);
  await expect(page.getByTestId('script-shelf-note')).toContainText('is back');
  await expect
    .poll(async () => JSON.stringify((await storedScript(page))?.wardrobePlan), { timeout: 30_000 })
    .toBe(planText);
});

const GARMENT_URL = '/footwear/black-pumps.webp';
const BOOTS_URL = '/footwear/black-ankle-boots.webp';
const lookbookKv = {
  'fitting-saved-garments': [
    {
      id: 'garment-held',
      label: 'Held coat',
      imageFilename: 'held-coat.png',
      imageUrl: GARMENT_URL,
      description: 'a long grey coat',
      savedAt: 1,
    },
  ],
  'footwear-saved': [
    {
      id: 'boots',
      label: 'Black ankle boots',
      imageFilename: 'boots.png',
      imageUrl: BOOTS_URL,
      words: 'black ankle boots',
      savedAt: 1,
    },
  ],
};

async function lookbookSheet(page: Page) {
  const [sheet] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByTestId('outfit-lookbook').click({ timeout: 60_000 }),
  ]);
  await expect(sheet.locator('h1')).toContainText('Lookbook', { timeout: 30_000 });
  return sheet;
}

test('Lookbook on the desk: a held picture is left out, a held tile in its place', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: '' },
    characters: { version: 1, characters: [], removedIds: [] },
    kv: lookbookKv,
  });
  await holdPictures(page, url => url === GARMENT_URL);
  await gotoStable(page, '/fitting');
  await dismissBlockingOverlays(page);
  const sheet = await lookbookSheet(page);
  await expect(sheet.getByText('Held coat')).toBeVisible();
  await expect(sheet.locator('[data-held="1"]')).toHaveCount(1);
  expect(await sheet.content()).not.toContain(GARMENT_URL);
  await expect(sheet.locator(`img[src$="${BOOTS_URL}"]`)).toHaveCount(1);
  await sheet.close();
});

test('phone: Outfit has the Lookbook, held pictures left out', async ({ browser }) => {
  const page = await phone(browser);
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: '' },
    characters: { version: 1, characters: [], removedIds: [] },
    kv: lookbookKv,
  });
  await holdPictures(page, url => url === GARMENT_URL);
  await gotoStable(page, '/m/fitting');
  await dismissBlockingOverlays(page);
  const sheet = await lookbookSheet(page);
  await expect(sheet.getByText('black ankle boots').first()).toBeVisible();
  await expect(sheet.locator('[data-held="1"]')).toHaveCount(1);
  expect(await sheet.content()).not.toContain(GARMENT_URL);
  await sheet.close();
  await page.context().close();
});

test('phone: Script’s Wardrobe as day cards, no sideways scroll, and Print', async ({ browser }) => {
  const page = await phone(browser);
  await seed(page);
  await holdPictures(page, url => url.includes(NAVY));
  await gotoStable(page, `/m/scene?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-scripts')).toBeVisible({ timeout: 60_000 });
  const panel = await openWardrobe(page);
  const cards = panel.getByTestId('script-wardrobe-cards');
  await expect(cards).toBeVisible();
  await expect(panel.getByTestId('script-wardrobe-grid')).toBeHidden();
  await expect(cards.getByTestId('script-wardrobe-card-2')).toContainText('cropped navy romper', {
    timeout: 30_000,
  });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const [sheet] = await Promise.all([
    page.context().waitForEvent('page'),
    panel.getByTestId('script-wardrobe-print').click(),
  ]);
  await expect(sheet.locator('section.day')).toHaveCount(3, { timeout: 30_000 });
  expect(await sheet.content()).not.toContain(NAVY);
  await sheet.close();
  await page.context().close();
});
