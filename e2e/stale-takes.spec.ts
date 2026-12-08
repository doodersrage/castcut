import { test, expect, type Locator, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { editStoredTools, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { clipLineHash, sceneShotGroups } from '../src/lib/day/take-made-from';

/**
 * Stale takes (3a, 2026-12-07) — the user's decision: "record what each new take was made from;
 * mark 'Made before the line changed' (or beat, place and so on); rank such a take below matching
 * ones; a line change marks the clip, not the still. Old takes stay 'unknown' and are never
 * marked." Seeded: a take recorded from an older beat, a kept take whose clip says an older line,
 * and a take with no record. Shot (desk and phone), the Short card and Film's What next show it.
 */

const CAST = 'e2e-stale';
const SHOTS = process.env.STALE_SHOTS_DIR;
const cast = {
  version: 1,
  characters: [
    {
      id: CAST,
      name: 'Stella Marsh',
      version: 1,
      updatedAt: Date.now(),
      descriptor: 'a woman in her thirties with short dark hair',
      traits: { sex: 'woman' },
      ipAdapter: { imageFilename: 'e2e-stale.png', imageUrl: '/icon.svg' },
    },
  ],
  removedIds: [],
};

const slot = {
  id: 'morning',
  label: 'Kitchen',
  location: 'small kitchen',
  sceneHints: 'reading the paper at the table',
  line: 'Tea, then.',
};
const base = {
  id: 'e2e-stale-scene',
  castId: CAST,
  name: 'Kitchen',
  slot,
  dayMood: 'everyday',
  createdAt: 1,
  updatedAt: 1,
};
// What the takes were made from: the beat before it changed; the shot as it is, with its clip
// made while the line was another.
const olderBeat = sceneShotGroups({ ...base, slot: { ...slot, sceneHints: 'making coffee' } } as never);
const asItIs = sceneShotGroups(base as never);
const scene = {
  ...base,
  takes: [
    { id: 'take-beat', promptId: 'take-beat', imageUrl: '/icon.svg', at: 10, madeFrom: olderBeat },
    {
      id: 'take-line',
      promptId: 'take-line',
      imageUrl: '/icon.svg',
      at: 20,
      madeFrom: asItIs,
      clipUrl: '/icon.svg',
      clipLine: clipLineHash({ line: 'Coffee first.' }),
    },
    // Made before the record was kept: unknown, never marked.
    { id: 'take-old', promptId: 'take-old', imageUrl: '/icon.svg', at: 30, clipUrl: '/icon.svg' },
  ],
  keptTakeId: 'take-line',
};

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

async function shot(page: Page, name: string, part?: Locator): Promise<void> {
  if (!SHOTS) return;
  const path = `${SHOTS}/${name}.png`;
  if (!part) {
    await page.screenshot({ path, fullPage: false });
    return;
  }
  // Clear of the sticky action bar: a taller window, the part in its middle.
  const size = page.viewportSize();
  if (size) await page.setViewportSize({ width: size.width, height: 1400 });
  await part.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await part.screenshot({ path });
  if (size) await page.setViewportSize(size);
}

async function seedScene(page: Page): Promise<void> {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: cast,
      tools: {
        scene: { isolateSubject: false, scenes: [scene], activeSceneId: scene.id, slots: [slot] },
      },
    },
    { once: true }
  );
}

/** The take tile `index` of the strip. */
const tile = (list: Locator, index: number) => list.getByTestId('scene-take').nth(index);

test('Shot marks a take made before the beat changed and a clip made before the line changed; an old take is not marked', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedScene(page);
  await gotoStable(page, `/scene?character=${CAST}&scene=${scene.id}`);
  await dismissBlockingOverlays(page);
  const list = page.getByTestId('scene-take-list');
  await expect(list.getByTestId('scene-take')).toHaveCount(3, { timeout: 60_000 });

  // The still made from the older beat: marked; its accessible name says it too.
  await expect(list.getByTestId('scene-take-stale-0')).toHaveText('Made before the beat changed');
  await expect(list.getByTestId('scene-take-show-0')).toHaveAccessibleName(/made before the beat changed/);
  await expect(list.getByTestId('scene-take-clip-stale-0')).toHaveCount(0);
  // The kept take: its still matches (the line is not the still's), its clip is marked.
  await expect(list.getByTestId('scene-take-stale-1')).toHaveCount(0);
  await expect(list.getByTestId('scene-take-clip-stale-1')).toHaveText('Clip: made before the line changed');
  await expect(tile(list, 1)).toHaveAttribute('data-kept', 'true');
  // No record: never marked.
  await expect(list.getByTestId('scene-take-stale-2')).toHaveCount(0);
  await expect(list.getByTestId('scene-take-clip-stale-2')).toHaveCount(0);
  await tile(list, 0).scrollIntoViewIfNeeded();
  await shot(page, 'stale-shot-desk', list);

  // Make it move: the kept take's clip says so.
  const keptClip = page.getByTestId('scene-kept-clip-stale');
  await expect(keptClip).toContainText('made before the line changed');
  await expect(page.getByTestId('scene-kept-stale')).toHaveCount(0);
  await keptClip.scrollIntoViewIfNeeded();
  await shot(page, 'stale-kept-desk', page.getByTestId('scene-kept'));

  // The phone's strip shows the same marks.
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoStable(page, `/m/scene?character=${CAST}&scene=${scene.id}`);
  await dismissBlockingOverlays(page);
  const strip = page.getByTestId('scene-take-list');
  await expect(strip.getByTestId('scene-take-stale-0')).toHaveText('Made before the beat changed', {
    timeout: 60_000,
  });
  await expect(strip.getByTestId('scene-take-clip-stale-1')).toHaveText('Clip: made before the line changed');
  await expect(strip.getByTestId('scene-take-stale-2')).toHaveCount(0);
  await strip.scrollIntoViewIfNeeded();
  await shot(page, 'stale-shot-phone', strip);
});

test('Film’s What next lists a kept take whose clip was made before the line changed, linked to the shot', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedScene(page);
  await gotoStable(page, `/production?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const entry = page.getByTestId('director-next-stale-take');
  await expect(entry).toBeVisible({ timeout: 60_000 });
  await expect(entry).toContainText('Kitchen: kept take’s clip made before the line changed');
  await expect(entry.getByRole('link', { name: 'Open the shot' })).toHaveAttribute(
    'href',
    new RegExp(`scene=${scene.id}`)
  );
  await entry.scrollIntoViewIfNeeded();
  await shot(page, 'stale-film-what-next');
});

test('a Short card says its moment’s kept take was made before the beat changed', async ({ page }) => {
  test.setTimeout(240_000);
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
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: CAST }, characters: cast, tools: { day: board } },
    { once: true }
  );
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  // Day as a Short: its script and a Scene per moment (as scene-versions.spec.ts).
  const toShort = page.getByTestId('day-as-short').first();
  await expect(async () => {
    if (/\/script\?.*script=/.test(page.url())) return;
    await toShort.click({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/script\?.*script=/, { timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  await expect(page.getByTestId('script-reading')).toBeVisible({ timeout: 60_000 });
  // The morning's Scene: a kept take recorded from another beat (a hash its beat no longer has).
  await expect
    .poll(
      async () =>
        page.evaluate(
          () =>
            new Promise<boolean>(resolve => {
              const request = indexedDB.open('comfy-prompt-studio-v1');
              request.onerror = () => resolve(false);
              request.onsuccess = () => {
                const db = request.result;
                const get = db
                  .transaction('kv', 'readonly')
                  .objectStore('kv')
                  .get('comfy-prompt-tool-settings-tools-v1');
                get.onsuccess = () => {
                  db.close();
                  const scenes = get.result?.value?.tools?.scene?.scenes ?? [];
                  resolve(scenes.some((entry: { fromDaySlot?: string }) => entry.fromDaySlot === 'morning'));
                };
                get.onerror = () => resolve(false);
              };
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(true);
  await editStoredTools(page, tools => {
    const scenes = tools.scene!.scenes as Array<Record<string, unknown>>;
    const morning = scenes.find(entry => entry.fromDaySlot === 'morning')!;
    morning.takes = [
      { id: 'short-old', promptId: 'short-old', imageUrl: '/icon.svg', at: 5, madeFrom: { v: 1, beat: 'zzzz' } },
    ];
    morning.keptTakeId = 'short-old';
    morning.updatedAt = Date.now();
  });
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  const badge = page.getByTestId('short-stale-take-morning');
  await expect(badge).toBeVisible({ timeout: 60_000 });
  await expect(badge).toContainText('Kept take made before the beat changed');
  await expect(badge).toHaveAttribute('href', /\/scene\?.*scene=/);
  await badge.scrollIntoViewIfNeeded();
  await shot(page, 'stale-short-card');
});
