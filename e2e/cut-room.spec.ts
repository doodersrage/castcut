import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { clickShortOptionUntilAt, openShortOptions } from './helpers/day';
import { replaceGalleryIdb, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { routeNarration } from './helpers/fake-narration';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { apiGet } from './helpers/read-retry';

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const CAST = 'e2e-cut-room';
const thumb = '/wardrobe-thumbs/outfit-cropped-sage-slip-dress.webp';

/** The timeline shows one combined Sound lane by default: open the five lanes (mute, solo). */
async function showSoundLanes(page: Page): Promise<void> {
  const toggle = page.getByTestId('cut-sound-lanes-toggle');
  await toggle.waitFor({ timeout: 30_000 });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

async function seed(
  page: import('@playwright/test').Page,
  withStory = true,
  /** A reload keeps what the test saved (the seed would put it back otherwise). */
  once = false,
  /** The Day's own fields on top (e.g. `shortLinkedFor`). */
  day: Record<string, unknown> = {}
) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reads' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'cr-m' },
          { slotId: 'afternoon', status: 'completed', imageUrl: thumb, promptId: 'cr-a' },
        ],
        ...day,
      },
      ...(withStory
        ? {
            roleplay: {
              story: [
                {
                  id: 'beat-1',
                  at: 1,
                  title: 'The knock',
                  text: 'Someone knocks at the door.',
                  stillStatus: 'completed',
                  imageUrl: thumb,
                  clipStatus: 'completed',
                  clipUrl: thumb,
                },
              ],
            },
          }
        : {}),
    },
  },
    once ? { once: true } : undefined
  );
}

test('Cut is its own step: a tab, both reels in one shot list, and a source can be left out', async ({
  page,
}) => {
  await seed(page);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-source-day')).toContainText('Short · 2 shots', { timeout: 30_000 });
  await expect(page.getByTestId('cut-source-story')).toContainText('Story · 1 shot');
  await expect(page.getByTestId('cut-shot-list')).toBeVisible();
  await expect(page.getByTestId('cut-film').first()).toContainText('3 shots');
  // Leave Story out: the cut is the Day alone (and that choice is kept).
  await page.getByTestId('cut-source-story').click();
  await expect(page.getByTestId('cut-source-story')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
  // The header has a Cut tab.
  await expect(page.getByRole('link', { name: 'Cut', exact: true }).first()).toBeVisible();
});

test('arriving from Story picks the Story; an empty source links to its page', async ({ page }) => {
  await seed(page);
  await gotoStable(page, '/cut?from=story');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-source-story')).toHaveAttribute('aria-checked', 'true', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cut-source-day')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot');
});

// A Day opened for the first time becomes a Short a moment later (useDayShortSync, firstOpen),
// and Cut then plays it as its script: the Short chip gives way to "Scripts and shots". The test
// used to click through before or after that save by chance (it failed with sign-in on, where the
// page is slower). Each of these two tests is in one state for certain.
test('Day and Story hand off to Cut', async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  // The Day is now a Short: wait for its script before leaving.
  const sync = page.getByTestId('day-short-sync').first();
  await expect(sync).toContainText('stay in step', { timeout: 30_000 });
  const scriptName = (await page.getByTestId('day-short-script-name').first().textContent())?.trim();
  expect(scriptName, 'the Short names its script').toBeTruthy();
  const open = page.getByTestId('day-cut-coach-cut');
  await expect(open).toHaveAttribute('href', '/cut?from=day', { timeout: 30_000 });
  await open.click();
  await expect(page).toHaveURL(/\/cut\?from=day/, { timeout: 30_000 });
  // Its script alone, switched on under Scripts and shots; no separate Short chip.
  await expect(page.getByTestId('cut-source-scenes')).toHaveAttribute('aria-checked', 'true', {
    timeout: 30_000,
  });
  const script = page.locator('[data-testid^="cut-script-"][role="checkbox"]').filter({ hasText: scriptName! });
  await expect(script).toHaveCount(1);
  await expect(script).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('cut-loose-shots')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('cut-source-day')).toHaveCount(0);
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
  await expect(page.getByTestId('cut-source-story')).toContainText('no shots yet');
});

test('a Day with no Short hands off to Cut as the Short chip, on', async ({ page }) => {
  // Its Cast already had a Short once (deleted on Script since): opening the Day makes none.
  await seed(page, false, false, { shortLinkedFor: [CAST] });
  await gotoStable(page, '/day');
  await dismissBlockingOverlays(page);
  await openShortOptions(page);
  await expect(page.getByTestId('day-as-short')).toHaveText('These moments as a script →', { timeout: 30_000 });
  await page.keyboard.press('Escape');
  const open = page.getByTestId('day-cut-coach-cut');
  await expect(open).toHaveAttribute('href', '/cut?from=day', { timeout: 30_000 });
  await open.click();
  await expect(page).toHaveURL(/\/cut\?from=day/, { timeout: 30_000 });
  await expect(page.getByTestId('cut-source-day')).toHaveAttribute('aria-checked', 'true', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
  await expect(page.getByTestId('cut-source-story')).toContainText('no shots yet');
  // Still no Short: the Day wasn't saved as one on the way (no script to pick in Cut).
  await expect(page.locator('[data-testid^="cut-script-"][role="checkbox"]')).toHaveCount(0);
});

test('the editor: timeline blocks, click to jump, Delete leaves a shot out, undo, drag a hold', async ({
  page,
}) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const morning = page.getByTestId('cut-timeline-shot-day:morning');
  const afternoon = page.getByTestId('cut-timeline-shot-day:afternoon');
  await expect(morning).toBeVisible({ timeout: 30_000 });
  await expect(afternoon).toBeVisible();
  // Click a block: the playhead jumps there and its card is the active one.
  await afternoon.click();
  await expect(page.getByTestId('cut-shot-day:afternoon')).toHaveAttribute('data-active', 'true');
  // Delete leaves the shot under the playhead out; undo puts it back.
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot', { timeout: 10_000 });
  await expect(page.getByTestId('cut-undo')).toBeEnabled();
  await page.getByTestId('cut-undo').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
  await expect(page.getByTestId('cut-redo')).toBeEnabled();
  // The monitor rebuilds after the undo: measure once it shows both shots again.
  await expect(page.getByTestId('cut-preview-notes')).toContainText('2 shots', { timeout: 15_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  // Drag the morning still's right edge: it holds longer (2.5 s → about 4 s).
  const edge = page.getByTestId('cut-timeline-hold-day:morning');
  // The mouse only reaches what is in the window (the options panel can push the timeline down).
  await edge.scrollIntoViewIfNeeded();
  const box = (await edge.boundingBox())!;
  const blockBox = (await morning.boundingBox())!;
  const pxPerSec = blockBox.width / 2.5;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + pxPerSec * 1.5, box.y + box.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  const hold = page.getByRole('spinbutton', { name: 'Hold for Morning' });
  await expect
    .poll(async () => Number(await hold.inputValue()), { timeout: 10_000 })
    .toBeGreaterThan(3.4);
  // Alt+→ moves the shot under the playhead later.
  await morning.click();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page.locator('[data-testid^="cut-shot-day:"][draggable]').first()).toHaveAttribute(
    'data-testid',
    'cut-shot-day:afternoon',
    { timeout: 10_000 }
  );
});

test('a transition picked on the timeline overlaps the shots (and shows on the card)', async ({
  page,
}) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  // Two 2.5 s stills, hard cut: 0:05.
  await expect(page.getByTestId('cut-preview-notes')).toContainText('2 shots · 0:05', {
    timeout: 30_000,
  });
  await page.getByTestId('cut-timeline-transition-day:afternoon').selectOption('black');
  // A 0.6 s fade through black overlaps them: 4.4 s.
  await expect(page.getByTestId('cut-preview-notes')).toContainText('2 shots · 0:04', {
    timeout: 15_000,
  });
  await expect(page.getByTestId('cut-shot-transition-day:afternoon')).toHaveValue('black');
});

test('add shots: a text card, a duplicate, remove, and split a clip at the playhead', async ({
  page,
}) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'a-m' },
          {
            slotId: 'afternoon',
            status: 'completed',
            imageUrl: thumb,
            promptId: 'a-a',
            clipStatus: 'completed',
            clipUrl: '/e2e-media/talk-2s.mp4',
            clipPromptId: 'a-a-clip',
          },
        ],
      },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const blocks = page.locator('[data-testid^="cut-timeline-shot-"]');
  await expect(blocks).toHaveCount(2, { timeout: 30_000 });
  // A text card after the shot under the playhead (the first): its words are editable.
  await page.getByTestId('cut-add-text').click();
  await expect(blocks).toHaveCount(3, { timeout: 15_000 });
  const words = page.locator('[data-testid^="cut-text-x:"]').first();
  await words.fill('Three weeks later');
  await expect(page.locator('[data-testid^="cut-shot-x:"]').first()).toContainText(
    'Three weeks later'
  );
  // Remove it again.
  await page.locator('[data-testid^="cut-remove-x:"]').first().click();
  await expect(blocks).toHaveCount(2, { timeout: 15_000 });
  // Split the clip 1 s in: two pieces, the first ends at 1 s, the second starts there.
  await expect(page.getByTestId('cut-preview-notes')).toContainText('2 shots', { timeout: 15_000 });
  await page.getByTestId('cut-preview-scrub').fill('3.5');
  await expect(page.getByTestId('cut-split')).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId('cut-split').click();
  await expect(blocks).toHaveCount(3, { timeout: 15_000 });
  await expect(page.getByTestId('cut-shot-trim-day:afternoon-end')).toHaveValue('1');
  await expect(page.getByTestId('cut-shot-trim-day:afternoon~2-start')).toHaveValue('1');
  // Duplicate the still: one more shot; undo takes it back.
  await page.getByTestId('cut-timeline-shot-day:morning').click();
  await page.getByTestId('cut-duplicate').click();
  await expect(blocks).toHaveCount(4, { timeout: 15_000 });
  await page.getByTestId('cut-undo').click();
  await expect(blocks).toHaveCount(3, { timeout: 15_000 });
});

// M4 F1: the edit and its undo outlive a reload.
test('an edit survives a reload, and Undo still takes it back', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      tools: {
        day: {
          stillsCharacterId: CAST,
          slots: [
            { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
            { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reads' },
          ],
          stills: [
            { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'f1-m' },
            { slotId: 'afternoon', status: 'completed', imageUrl: thumb, promptId: 'f1-a' },
          ],
        },
      },
    },
    { once: true }
  );
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const blocks = page.locator('[data-testid^="cut-timeline-shot-"]');
  await expect(blocks).toHaveCount(2, { timeout: 30_000 });
  await page.getByTestId('cut-add-text').click();
  await expect(blocks).toHaveCount(3, { timeout: 15_000 });
  // Saved, and stamped as an edit (the merge keeps another device's edit by these).
  await expect
    .poll(() =>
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
                const cut = get.result?.value?.tools?.cut;
                resolve([cut?.extras?.length ?? 0, typeof cut?.editedAt].join('|'));
              };
              get.onerror = () => {
                db.close();
                resolve('');
              };
            };
          })
      )
    )
    .toBe('1|number');
  await expect
    .poll(() => page.evaluate(() => Boolean(sessionStorage.getItem('castcut-cut-history-v1'))))
    .toBe(true);

  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(blocks).toHaveCount(3, { timeout: 30_000 });
  await expect(page.getByTestId('cut-undo')).toBeEnabled({ timeout: 15_000 });
  await page.getByTestId('cut-undo').click();
  await expect(blocks).toHaveCount(2, { timeout: 15_000 });
  await expect(page.getByTestId('cut-redo')).toBeEnabled();
});

test('versions: save the edit, change it, open the saved one back', async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots', { timeout: 30_000 });
  await page.getByTestId('cut-tab-versions').click();
  await page.getByTestId('cut-version-name').fill('Long');
  await page.getByTestId('cut-version-save').click();
  await expect(page.getByTestId('cut-version-Long')).toBeVisible();
  // A shorter edit: leave the afternoon out.
  await page.getByTestId('cut-shot-include-day:afternoon').uncheck();
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot');
  // Open "Long": both shots again; undo goes back to the short edit.
  await page.getByTestId('cut-version-open-Long').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
  await page.getByTestId('cut-undo').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot');
  // A still's move is set on its card (kept with the cut like every edit).
  await page.getByTestId('cut-shot-motion-day:morning').selectOption('none');
  await expect(page.getByTestId('cut-shot-motion-day:morning')).toHaveValue('none');
  await expect(page.getByTestId('cut-version-Long')).toBeVisible();
});

// R5: a shot keeps the media it was cut with; a new take is offered, never swapped in.
test('pins: an edited shot keeps its take, a new one is offered, a gone scene plays on', async ({
  page,
}) => {
  const older = '/wardrobe-thumbs/bottom-aqua-baggy-jeans.webp';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'reads' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'cr-m' },
          { slotId: 'afternoon', status: 'completed', imageUrl: thumb, promptId: 'cr-a' },
        ],
      },
      cut: {
        options: {
          shotEdits: {
            shots: {
              // Cut earlier with an older picture; the slot has been redone since.
              'day:afternoon': { framing: 'medium', pin: { url: older, kind: 'still', at: 1 } },
              // A shot from a scene that has since been deleted.
              'scenes:gone-scene': {
                pin: { url: older, kind: 'still', title: 'Rooftop', at: 1 },
              },
            },
          },
        },
      },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('3 shots', { timeout: 30_000 });

  // Untouched: it follows the slot. An edit pins it to the picture it shows.
  await expect(page.getByTestId('cut-pin-day:morning')).toHaveAttribute('data-pin', 'follows');
  await page.getByTestId('cut-shot-framing-day:morning').selectOption('medium');
  await expect(page.getByTestId('cut-pin-day:morning')).toHaveAttribute('data-pin', 'pinned');

  // The redone slot is offered, not swapped in: the shot still shows the older picture.
  const afternoon = page.getByTestId('cut-pin-day:afternoon');
  await expect(afternoon).toHaveAttribute('data-pin', 'new-take');
  await expect(page.locator('[data-testid="cut-shot-pick-day:afternoon"] img')).toHaveAttribute(
    'src',
    older
  );
  await page.getByTestId('cut-pin-day:afternoon-keep').click();
  await expect(afternoon).toHaveAttribute('data-pin', 'pinned');
  await page.getByTestId('cut-undo').click();
  await expect(afternoon).toHaveAttribute('data-pin', 'new-take');
  await page.getByTestId('cut-pin-day:afternoon-use').click();
  await expect(afternoon).toHaveAttribute('data-pin', 'pinned');
  await expect(page.locator('[data-testid="cut-shot-pick-day:afternoon"] img')).toHaveAttribute(
    'src',
    thumb
  );
  // M4 F2: the take it had is remembered — Back to the earlier take puts it (and its edits) back,
  // and the newer take isn't offered again.
  await page.getByTestId('cut-pin-day:afternoon-back').click();
  await expect(page.locator('[data-testid="cut-shot-pick-day:afternoon"] img')).toHaveAttribute(
    'src',
    older
  );
  await expect(afternoon).toHaveAttribute('data-pin', 'pinned');
  await expect(page.getByTestId('cut-pin-day:afternoon-back')).toHaveCount(0);
  await expect(page.getByTestId('cut-shot-framing-day:afternoon')).toHaveValue('medium');

  // The deleted scene's shot plays on from its pin, marked; unpinned, it leaves the cut.
  await expect(page.getByTestId('cut-pin-scenes:gone-scene')).toHaveAttribute(
    'data-pin',
    'source-gone'
  );
  await page.getByTestId('cut-pin-scenes:gone-scene-toggle').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
});

// A link to Cut for a Cast (Play's step chip) opens that Cast's film, not the active Cast's.
test('a Cut link for another Cast opens that Cast’s film', async ({ page }) => {
  const scene = (id: string, castId: string, name: string) => ({
    id,
    castId,
    name,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen' },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: thumb, at: 1 }],
    keptTakeId: `${id}-t`,
    createdAt: 1,
    updatedAt: 1,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [
        { id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() },
        { id: `${CAST}-b`, name: 'Bea', version: 1, updatedAt: Date.now() },
      ],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          scene('scene-rae', CAST, 'Rae kitchen'),
          scene('scene-bea-1', `${CAST}-b`, 'Bea kitchen'),
          scene('scene-bea-2', `${CAST}-b`, 'Bea office'),
        ],
      },
    },
  });
  await gotoStable(page, `/cut?from=scenes&character=${CAST}-b`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots', { timeout: 30_000 });
  await expect(page.getByTestId('cut-shot-pick-scenes:scene-bea-1')).toBeVisible();
  await expect(page.getByTestId('cut-shot-pick-scenes:scene-rae')).toHaveCount(0);
});

// M4 F3: a shot whose file is gone is listed before cutting, and relinked to another take.
test('missing media: a gone file is listed, and relinking to another take fixes it', async ({
  page,
}) => {
  await page.route('**/e2e-gone/**', route => route.fulfill({ status: 404, body: 'gone' }));
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          {
            id: 'scene-f3',
            castId: CAST,
            name: 'Kitchen',
            slot: { id: 'morning', label: 'Morning', location: 'kitchen' },
            takes: [
              { id: 'f3-a', promptId: 'f3-a', imageUrl: thumb, at: 1 },
              { id: 'f3-b', promptId: 'f3-b', imageUrl: '/e2e-gone/b.png', at: 2 },
            ],
            keptTakeId: 'f3-b',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    },
  });
  await gotoStable(page, '/cut?from=scenes');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-missing').click();
  const missing = page.getByTestId('cut-missing-scenes:scene-f3');
  await expect(missing).toBeVisible({ timeout: 30_000 });
  await expect(missing).toHaveAttribute('data-blocks', 'true');
  await expect(missing).toContainText('its file is gone');

  // Relink to the scene's other take: nothing missing, and the way back is offered.
  await page.getByTestId('cut-missing-take-scenes:scene-f3').first().click();
  await expect(page.getByTestId('cut-missing-section')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('cut-tab-missing')).toHaveCount(0);
  await expect(page.getByTestId('cut-pin-scenes:scene-f3-back')).toBeVisible();
  await expect(page.locator('[data-testid="cut-shot-pick-scenes:scene-f3"] img')).toHaveAttribute(
    'src',
    thumb
  );
});

// Audition takes in place: T tries a Scene shot's other takes while the monitor loops it;
// Escape changes nothing, Enter keeps one as a single Undo step.
test('audition: T tries a shot’s takes in place, Esc goes back, Enter keeps one, Undo reverts', async ({
  page,
}) => {
  const takeA = '/wardrobe-thumbs/bottom-aqua-baggy-jeans.webp';
  const takeB = '/wardrobe-thumbs/bottom-aqua-cargo-jeans.webp';
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          {
            id: 'scene-au',
            castId: CAST,
            name: 'Kitchen',
            slot: { id: 'morning', label: 'Morning', location: 'kitchen' },
            takes: [
              { id: 'au-a', promptId: 'au-a', imageUrl: takeA, at: 1 },
              { id: 'au-r', promptId: 'au-r', imageUrl: '/e2e-rejected.png', review: 'rejected', at: 2 },
              { id: 'au-b', promptId: 'au-b', imageUrl: takeB, at: 3 },
              { id: 'au-c', promptId: 'au-c', imageUrl: thumb, at: 4 },
            ],
            keptTakeId: 'au-c',
            createdAt: 1,
            updatedAt: 4,
          },
        ],
      },
    },
  });
  await gotoStable(page, '/cut?from=scenes');
  await dismissBlockingOverlays(page);
  const card = page.locator('[data-testid="cut-shot-pick-scenes:scene-au"] img');
  await expect(card).toHaveAttribute('src', thumb, { timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  await page.getByTestId('cut-shot-pick-scenes:scene-au').click();
  const tryTakes = page.getByTestId('cut-try-takes');
  await expect(tryTakes).toBeEnabled();

  // The button starts it: the newest other take, three to try (the rejected one left out).
  await tryTakes.click();
  const bar = page.getByTestId('cut-audition');
  await expect(page.getByTestId('cut-audition-count')).toHaveText('Take 2 of 3');
  await expect(page.getByTestId('cut-preview-loop')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('cut-preview-play')).toHaveText('Pause');
  // T moves on, Shift+T back, round the list.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('t');
  await expect(page.getByTestId('cut-audition-count')).toHaveText('Take 3 of 3');
  await page.keyboard.press('t');
  await expect(page.getByTestId('cut-audition-count')).toHaveText('Take 1 of 3');
  await page.keyboard.press('Shift+T');
  await expect(page.getByTestId('cut-audition-count')).toHaveText('Take 3 of 3');
  // Nothing is saved while trying: the card still shows the take it had, no pin.
  await expect(card).toHaveAttribute('src', thumb);
  await expect(page.getByTestId('cut-pin-scenes:scene-au-back')).toHaveCount(0);

  // Escape: back to the take it had, the loop off and the monitor paused as before.
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(card).toHaveAttribute('src', thumb);
  await expect(page.getByTestId('cut-preview-loop')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('cut-preview-play')).toHaveText('Play');

  // T, T, Enter: take 3 (the first one) is kept, pinned, with the way back offered.
  await page.keyboard.press('t');
  await expect(page.getByTestId('cut-audition-count')).toHaveText('Take 2 of 3');
  await page.keyboard.press('t');
  await expect(page.getByTestId('cut-audition-count')).toHaveText('Take 3 of 3');
  await page.keyboard.press('Enter');
  await expect(bar).toHaveCount(0);
  await expect(card).toHaveAttribute('src', takeA, { timeout: 15_000 });
  await expect(page.getByTestId('cut-pin-scenes:scene-au-back')).toBeVisible();
  await expect(page.getByText(/Take 3 of 3 is used here/)).toBeVisible();

  // One Undo puts the take it had back.
  await page.keyboard.press('Control+z');
  await expect(card).toHaveAttribute('src', thumb, { timeout: 15_000 });
  await expect(page.getByTestId('cut-pin-scenes:scene-au-back')).toHaveCount(0);
});

// Slip and roll: a roll moves a cut and keeps the film's length; a slip moves which part of a
// clip plays and keeps its length and place. Each is one Undo step.
test('slip and roll: a rolled cut keeps the length, a slipped clip keeps its place, undo', async ({
  page,
}) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  const clipStill = (slotId: string) => ({
    slotId,
    status: 'completed',
    imageUrl: thumb,
    promptId: `sr-${slotId}`,
    clipStatus: 'completed',
    clipUrl: '/e2e-media/talk-2s.mp4',
    clipPromptId: `sr-${slotId}-clip`,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
          { id: 'evening', label: 'Evening', location: 'porch', sceneHints: 'sits' },
        ],
        stills: [
          clipStill('morning'),
          clipStill('afternoon'),
          { slotId: 'evening', status: 'completed', imageUrl: thumb, promptId: 'sr-e' },
        ],
      },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const morning = page.getByTestId('cut-timeline-shot-day:morning');
  const afternoon = page.getByTestId('cut-timeline-shot-day:afternoon');
  await expect(afternoon).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  const total = async () =>
    ((await page.getByTestId('cut-preview-time').textContent()) ?? '').split(' / ')[1]?.trim();
  const width = async (block: typeof morning) => (await block.boundingBox())!.width;
  // A clip is 2 s: its block's width says how many px a second is.
  await expect.poll(async () => Math.round(await width(morning))).toBeGreaterThan(40);
  const pps = ((await width(morning)) + 2) / 2;
  // Drags with Alt held: no snapping, so the amount is the pointer's.
  const dragBy = async (target: import('@playwright/test').Locator, dx: number) => {
    // The mouse only reaches what is in the window.
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.keyboard.down('Alt');
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) await page.mouse.move(x + (dx * step) / 6, y);
    await page.mouse.up();
    await page.keyboard.up('Alt');
  };

  // Trim the afternoon clip's start, so the cut between them has room to roll back.
  await dragBy(page.getByTestId('cut-timeline-trim-start-day:afternoon'), 0.8 * pps);
  await expect.poll(async () => width(afternoon), { timeout: 10_000 }).toBeLessThan(pps * 1.5);
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  const length = await total();
  const morningWidth = await width(morning);
  const afternoonWidth = await width(afternoon);

  // Roll the cut 0.4 s sooner: morning ends sooner, afternoon starts sooner, the film the same.
  await page.getByTestId('cut-timeline-mode-roll').click();
  await dragBy(page.getByTestId('cut-timeline-trim-end-day:morning'), -0.4 * pps);
  await expect(page.getByText(/Rolled the cut −0\.\d\d s — the film’s length is unchanged/)).toBeVisible();
  await expect.poll(async () => width(morning)).toBeLessThan(morningWidth - 0.2 * pps);
  await expect.poll(async () => width(afternoon)).toBeGreaterThan(afternoonWidth + 0.2 * pps);
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(total).toBe(length);
  // One Undo puts both back.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Math.round(await width(morning))).toBe(Math.round(morningWidth));
  await expect.poll(async () => Math.round(await width(afternoon))).toBe(Math.round(afternoonWidth));

  // Slip the afternoon clip right (an earlier part plays): its length and place stay.
  await page.getByTestId('cut-timeline-mode-slip').click();
  const afternoonX = (await afternoon.boundingBox())!.x;
  await dragBy(afternoon, 0.5 * pps);
  await expect(page.getByText(/Slipped the clip −0\.\d\d s — an earlier part plays/)).toBeVisible();
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(total).toBe(length);
  expect(Math.abs((await width(afternoon)) - afternoonWidth)).toBeLessThan(2);
  expect(Math.abs((await afternoon.boundingBox())!.x - afternoonX)).toBeLessThan(2);
  // A still has nothing to slip: it says so, and nothing changes.
  await page.getByTestId('cut-timeline-shot-day:evening').click();
  await expect(page.getByText(/Only a clip can be slipped/)).toBeVisible();
  await expect.poll(total).toBe(length);
});

// #477: the monitor lays a cut between two clips with sound out as the export cuts it (2 frames
// off each side), and a trim saves the clip's own in / out, never those 2 frames.
test('a sound-to-sound cut plays as the export cuts it, and a trim keeps the clip’s own frames', async ({
  page,
}) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  // The server's sound read (it can't fetch the browser's stand-in clip): both have sound.
  const asked: string[] = [];
  await page.route('**/api/film/clip-sound', async route => {
    const body = route.request().postDataJSON() as { clips: Array<{ key: string; url: string }> };
    asked.push(...body.clips.map(entry => entry.url));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ sound: Object.fromEntries(body.clips.map(entry => [entry.key, true])) }),
    });
  });
  const clipStill = (slotId: string) => ({
    slotId,
    status: 'completed',
    imageUrl: thumb,
    promptId: `jp-${slotId}`,
    clipStatus: 'completed',
    clipUrl: '/e2e-media/talk-2s.mp4',
    clipPromptId: `jp-${slotId}-clip`,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
          { id: 'evening', label: 'Evening', location: 'porch', sceneHints: 'sits' },
        ],
        stills: [
          clipStill('morning'),
          clipStill('afternoon'),
          { slotId: 'evening', status: 'completed', imageUrl: thumb, promptId: 'jp-e' },
        ],
      },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const morning = page.getByTestId('cut-timeline-shot-day:morning');
  await expect(morning).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  const total = async () =>
    ((await page.getByTestId('cut-preview-time').textContent()) ?? '').split(' / ')[1]?.trim();
  // 2 s + 2 s + the still's 2.5 s, less the 4 frames the clip–clip cut loses: 6 s 8 frames.
  await expect.poll(total).toBe('00:00:06:08');
  expect(asked).toContain('/e2e-media/talk-2s.mp4');

  // Trim the morning clip's end 0.5 s sooner (Alt: no snapping). Its out point is 1.5 s, so the
  // film is 5 s 20 frames — had the trim saved the 2 frames the join cuts, it would be 5 s 18.
  const width = async () => (await morning.boundingBox())!.width;
  await expect.poll(async () => Math.round(await width())).toBeGreaterThan(40);
  const pps = ((await width()) + 2) / ((48 - 2) / 24);
  const handle = page.getByTestId('cut-timeline-trim-end-day:morning');
  await handle.scrollIntoViewIfNeeded();
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.keyboard.down('Alt');
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let step = 1; step <= 6; step++) await page.mouse.move(x - (0.5 * pps * step) / 6, y);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(total, { timeout: 10_000 }).toBe('00:00:05:20');
});

// #505: with Tight lines on, a speech-span request that fails keeps nothing ("none" used to be
// kept for every talking clip, so Tight lines never tightened them again), the clips are asked
// again on the next build, and a clip whose file is gone isn't asked about at all.
test('Tight lines: a failed speech-span request keeps nothing and asks again; a gone clip isn’t asked', async ({
  page,
}) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4*', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  await page.route('**/e2e-media/gone.mp4', route => route.fulfill({ status: 404, body: '' }));
  const asked: string[][] = [];
  await page.route('**/api/film/speech-spans', async route => {
    const { shots } = route.request().postDataJSON() as { shots: Array<{ url: string }> };
    asked.push(shots.map(shot => shot.url));
    await route.fulfill({ status: 500, json: { error: 'e2e: busy' } });
  });
  const kept: Array<Record<string, string>> = [];
  await page.route('**/api/film/read-lines', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { lines?: Record<string, string> };
      kept.push(body.lines ?? {});
      await route.fulfill({ json: { ok: true } });
      return;
    }
    await route.fallback();
  });
  // Tight lines finds the lines of Scene clips (the Cut's own Scenes source).
  const scene = (id: string, name: string, clipUrl: string) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'evening', label: name, location: 'hallway', line: `${name}, hello.` },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: thumb, clipUrl, at: 1 }],
    keptTakeId: `${id}-t`,
    createdAt: id === 'tl-a' ? 1 : 2,
    updatedAt: 1,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          scene('tl-a', 'Morning', '/e2e-media/talk-2s.mp4'),
          scene('tl-b', 'Noon', '/e2e-media/gone.mp4'),
        ],
      },
      cut: { options: { tightLines: true } },
    },
  });
  await gotoStable(page, '/cut?from=scenes');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-timeline-shot-scenes:tl-a')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => asked.length, { timeout: 20_000 }).toBeGreaterThan(0);
  // Only the clip that is there is asked about.
  expect(asked.flat()).toContain('/e2e-media/talk-2s.mp4');
  expect(asked.flat()).not.toContain('/e2e-media/gone.mp4');
  // The request failed: nothing is kept, in this browser or on the server.
  await page.waitForTimeout(1_000);
  const keptSpans = kept.flatMap(lines => Object.keys(lines).filter(key => key.startsWith('line-span')));
  expect(keptSpans).toEqual([]);
  const stored = await page.evaluate(() => window.localStorage.getItem('film-read-lines') ?? '');
  expect(stored).not.toContain('line-span');
  // The next build asks again.
  const before = asked.length;
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-timeline-shot-scenes:tl-a')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => asked.length, { timeout: 20_000 }).toBeGreaterThan(before);
});

// #491: a clip whose sound couldn't be checked, where that moves the timing, is said under the
// monitor; once the check answers, the notice goes.
test('a clip whose sound couldn’t be checked is said under the monitor, and goes once it is', async ({
  page,
}) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4*', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  let answer: boolean | null = null;
  await page.route('**/api/film/clip-sound', async route => {
    const body = route.request().postDataJSON() as { clips: Array<{ key: string }> };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ sound: Object.fromEntries(body.clips.map(entry => [entry.key, answer])) }),
    });
  });
  const clipStill = (slotId: string) => ({
    slotId,
    status: 'completed',
    imageUrl: thumb,
    promptId: `us-${slotId}`,
    clipStatus: 'completed',
    clipUrl: `/e2e-media/talk-2s.mp4?${slotId}`,
    clipPromptId: `us-${slotId}-clip`,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
          { id: 'evening', label: 'Evening', location: 'porch', sceneHints: 'sits' },
        ],
        stills: [clipStill('morning'), clipStill('afternoon'), clipStill('evening')],
      },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-timeline-shot-day:morning')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  // The check answers "unknown" for all three: their straight cuts may be cut in the film.
  const notice = page.getByTestId('cut-preview-clip-notice');
  await expect(notice).toHaveText(
    "Shot 1 and 2 more couldn't have their sound checked, so the monitor keeps all their frames at their cuts. The film may be up to 4 frames shorter at each of those cuts. Reload the page to check again."
  );
  // Checked: they have sound — the monitor plans their cuts as the film does, and says nothing.
  answer = true;
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-timeline-shot-day:morning')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  const total = async () =>
    ((await page.getByTestId('cut-preview-time').textContent()) ?? '').split(' / ')[1]?.trim();
  // 3 × 2 s less 4 frames at each of the two clip–clip cuts: 5 s 16 frames.
  await expect.poll(total).toBe('00:00:05:16');
  await expect(notice).toHaveCount(0);
});

// The read-only "no speech" count (speech-recheck review, 2026-12-17): under Tighten talking
// shots, counts only, nothing written.
test('Count clips marked no speech: the clips, cuts and shots, counts only', async ({ page }) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/*.mp4*', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  // The server: counts only; a clip's value only for an address the page asks about.
  await page.route('**/api/film/read-lines/no-speech', route =>
    route.fulfill({ json: { available: true, noSpeech: 2, rows: 37, cap: 20000 } })
  );
  const asked: string[] = [];
  await page.route('**/api/film/read-lines', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const { keys } = route.request().postDataJSON() as { keys: string[] };
    asked.push(...keys);
    await route.fulfill({
      json: {
        lines: Object.fromEntries(
          keys.filter(key => key === 'line-span-v4:/e2e-media/ns-a.mp4').map(key => [key, 'none'])
        ),
      },
    });
  });
  const writes: string[] = [];
  page.on('request', request => {
    // A write: PUT (keeping lines). Its read (POST with keys) is a question, not a write.
    if (request.method() === 'PUT' && request.url().includes('/api/film/read-lines')) {
      writes.push(request.url());
    }
  });
  const scene = (id: string, name: string, clipUrl: string, createdAt: number) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'evening', label: name, location: 'hallway', line: `${name}, hello.` },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: thumb, clipUrl, at: 1 }],
    keptTakeId: `${id}-t`,
    createdAt,
    updatedAt: 1,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          scene('ns-a', 'Morning', '/e2e-media/ns-a.mp4', 1),
          scene('ns-b', 'Noon', '/e2e-media/ns-b.mp4', 2),
        ],
      },
      cut: { options: { tightLines: true } },
    },
  });
  await gotoStable(page, '/cut?from=scenes');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-timeline-shot-scenes:ns-a')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('cut-tab-options').click();
  await page.getByTestId('cut-options-sound').evaluate(el => {
    (el as HTMLDetailsElement).open = true;
  });
  const writesBefore = writes.length;
  asked.length = 0;
  await page.getByTestId('cut-no-speech-count-run').click();
  const result = page.getByTestId('cut-no-speech-count-result');
  await expect(result).toContainText('Clips marked no speech, saved on the server: 2');
  await expect(result).toContainText('More marked no speech only in this browser: 0');
  await expect(result).toContainText(
    'Cuts that use one: 1 (the current cut and saved versions, for each Cast), 1 of them with Tighten talking shots on'
  );
  await expect(result).toContainText('Different clips those cuts use: 1');
  await expect(result).toContainText('Shots that use one, counted in each cut: 1 (0 pinned, 1 not pinned)');
  await expect(result).toContainText(
    'Lines remembered: 37 of 20,000 on the server, 0 of 4,000 in this browser. Past these, the oldest are forgotten.'
  );
  await expect(result).toContainText('Counts only. Nothing was changed.');
  // It asked about its own clips' addresses only.
  expect([...new Set(asked)].sort()).toEqual([
    'line-span-v4:/e2e-media/ns-a.mp4',
    'line-span-v4:/e2e-media/ns-b.mp4',
  ]);
  // Counting wrote nothing.
  expect(writes.slice(writesBefore)).toEqual([]);
});

// J / K / L shuttle: L forward 1× → 2× → 4×, J the same in reverse, K stops (the speed picked
// before comes back).
test('shuttle: L plays faster each press, J plays in reverse, K stops', async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-timeline-shot-day:afternoon')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  const badge = page.getByTestId('cut-preview-shuttle');
  const play = page.getByTestId('cut-preview-play');
  const rate = page.getByTestId('cut-preview-rate');
  const seconds = async () => {
    const [h, m, s, f] = ((await page.getByTestId('cut-preview-time').textContent()) ?? '')
      .split(' / ')[0]!
      .trim()
      .split(':')
      .map(Number);
    return h! * 3600 + m! * 60 + s! + f! / 24;
  };
  await page.locator('body').click({ position: { x: 5, y: 5 } });

  await page.keyboard.press('l');
  await expect(badge).toHaveText('▶▶ 1×');
  await expect(play).toHaveText('Pause');
  await page.keyboard.press('l');
  await expect(badge).toHaveText('▶▶ 2×');
  await expect(rate).toHaveValue('2');
  await page.keyboard.press('l');
  await expect(badge).toHaveText('▶▶ 4×');
  await page.keyboard.press('l');
  await expect(badge).toHaveText('▶▶ 4×');
  // K: stopped, back at the speed it had.
  await page.keyboard.press('k');
  await expect(badge).toHaveCount(0);
  await expect(play).toHaveText('Play');
  await expect(rate).toHaveValue('1');

  // J from the end: the playhead runs back, 1× then 2×.
  await page.keyboard.press('End');
  const end = await seconds();
  await page.keyboard.press('j');
  await expect(badge).toHaveText('◀◀ 1×');
  await expect.poll(seconds).toBeLessThan(end - 0.3);
  await page.keyboard.press('j');
  await expect(badge).toHaveText('◀◀ 2×');
  // L the other way starts over at 1× forward.
  await page.keyboard.press('l');
  await expect(badge).toHaveText('▶▶ 1×');
  await page.keyboard.press('k');
  await expect(badge).toHaveCount(0);

  // J at the start has nowhere to go: it stops there.
  await page.keyboard.press('Home');
  await page.keyboard.press('j');
  await expect(badge).toHaveCount(0);
  await expect(play).toHaveText('Play');
  expect(await seconds()).toBe(0);
  // Back a shot is ← (J no longer does it).
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(seconds).toBeLessThan(end - 0.5);
});

// M4 F4: mute and solo per track; a muted track is saved with the cut and said.
test('tracks: mute and solo in the monitor, and a muted track is kept with the cut', async ({
  page,
}) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await showSoundLanes(page);
  const music = page.getByTestId('cut-track-music');
  await expect(music).toHaveAttribute('data-audible', 'true', { timeout: 30_000 });
  // Solo the narration: only it is heard.
  await page.getByTestId('cut-track-solo-narration').click();
  await expect(music).toHaveAttribute('data-audible', 'false');
  await expect(page.getByTestId('cut-track-narration')).toHaveAttribute('data-audible', 'true');
  await page.getByTestId('cut-track-solo-narration').click();
  await expect(music).toHaveAttribute('data-audible', 'true');
  // Mute the music: silent, said, and undoable.
  await page.getByTestId('cut-track-mute-music').click();
  await expect(music).toHaveAttribute('data-audible', 'false');
  await expect(page.getByTestId('cut-track-mute-music')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('cut-tracks-note')).toContainText('left out of the cut');
  await page.getByTestId('cut-undo').click();
  await expect(music).toHaveAttribute('data-audible', 'true');
});

// M4 F4: a film's loudness, measured on asking and said against a target.
test('a film’s loudness is measured and said against the web target', async ({ page }) => {
  await seed(page, false);
  await page.route('**/api/film/loudness', route =>
    route.fulfill({
      json: { ok: true, loudness: { integratedLufs: -21.7, rangeLu: 0, truePeakDbtp: -14.5 } },
    })
  );
  await gotoStable(page, '/cut');
  const now = Date.now();
  await replaceGalleryIdb(page, [
    {
      id: 'e2e-cut-film-1',
      promptId: 'film-e2e-cut-film-1',
      prompt: 'Assembled film · Rae',
      tool: 'day',
      derivedKind: 'film',
      characterId: CAST,
      comfyUrl: FAKE_COMFY_URL,
      status: 'completed',
      queuedAt: now,
      completedAt: now,
      images: [{ filename: 'rae-day.mp4', subfolder: '', type: 'output', format: 'video/mp4' }],
    },
  ]);
  await page.reload();
  await dismissBlockingOverlays(page);
  await page.getByTestId('film-loudness-measure').first().click({ timeout: 30_000 });
  const result = page.getByTestId('film-loudness-result').first();
  await expect(result).toContainText('−21.7 LUFS');
  await expect(result).toContainText('7.7 LU quieter than −14 LUFS');
  await page.getByLabel('Loudness target').first().selectOption('broadcast');
  await expect(result).toContainText('right for broadcast');
});

// M4 F4: the real measurement (ffmpeg ebur128) on a fixture clip; skipped where the server has
// no ffmpeg.
test('the loudness route measures a real clip', async ({ page }) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  const response = await page.request.post('/api/film/loudness', {
    data: { url: `data:video/mp4;base64,${clip.toString('base64')}` },
  });
  test.skip(response.status() === 503, 'ffmpeg is not available on this server');
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    loudness: { integratedLufs: number; truePeakDbtp?: number };
  };
  expect(body.loudness.integratedLufs).toBeLessThan(-10);
  expect(body.loudness.integratedLufs).toBeGreaterThan(-40);
  expect(typeof body.loudness.truePeakDbtp).toBe('number');
});

// M4 F5: subtitles typed per shot, set to none, read in from an .srt, and written out.
test('subtitles: typed, set to none, imported from an .srt and exported', async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-subtitles').click();
  const summary = page.getByTestId('cut-subtitles-summary');
  await expect(summary).toContainText('No subtitles yet', { timeout: 30_000 });

  await page.getByTestId('cut-subtitle-text-day:morning').fill('Coffee first.');
  await page.getByTestId('cut-subtitle-text-day:morning').blur();
  await expect(summary).toContainText('1 subtitle on 1 shot');
  await page.getByTestId('cut-subtitle-none-day:morning').click();
  await expect(summary).toContainText('No subtitles yet');
  await page.getByTestId('cut-undo').click();
  await expect(summary).toContainText('1 subtitle on 1 shot');

  // An .srt: its cue in the second shot's time goes on that shot, shown before it applies.
  const morningSec = Number(
    await page.getByTestId('cut-subtitle-day:morning').getByText(/s of /).textContent().then(
      text => text?.match(/of ([\d.]+)/)?.[1] ?? '0'
    )
  );
  const at = (sec: number) => `00:00:${sec.toFixed(3).padStart(6, '0').replace('.', ',')}`;
  await page.getByTestId('cut-subtitles-import').setInputFiles({
    name: 'film.srt',
    mimeType: 'application/x-subrip',
    buffer: Buffer.from(
      `1\n${at(morningSec + 0.5)} --> ${at(morningSec + 1.5)}\nA walk in the park.\n`
    ),
  });
  await expect(page.getByTestId('cut-subtitles-incoming')).toContainText('A walk in the park.');
  await page.getByTestId('cut-subtitles-apply').click();
  await expect(page.getByTestId('cut-subtitle-text-day:afternoon')).toHaveValue(
    'A walk in the park.'
  );
  await expect(summary).toContainText('2 subtitles on 2 shots');

  const download = page.waitForEvent('download');
  await page.getByTestId('cut-subtitles-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.srt$/);
  const text = readFileSync((await file.path())!, 'utf8');
  expect(text).toContain('Coffee first.');
  expect(text).toContain('A walk in the park.');
});

// M10 T3: a shot's subtitle split into timed cues — edited, on the monitor at their times, out in
// the .srt — and back to one.
test('subtitles: split into timed cues, shown on the monitor, exported, and back to one', async ({
  page,
}) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-subtitles').click();
  const summary = page.getByTestId('cut-subtitles-summary');
  await expect(summary).toContainText('No subtitles yet', { timeout: 30_000 });
  const text = page.getByTestId('cut-subtitle-text-day:morning');
  await text.fill('Coffee first. You always say that.');
  await text.blur();
  await page.getByTestId('cut-subtitle-split-day:morning').click();
  const second = page.getByTestId('cut-subtitle-cue-day:morning-1');
  await expect(page.getByTestId('cut-subtitle-cue-day:morning-0')).toBeVisible();
  await expect(page.getByTestId('cut-subtitle-cue-text-day:morning-1')).toHaveValue(
    'You always say that.'
  );
  await expect(summary).toContainText('2 subtitles on 1 shot');

  // The first cue's times, set by hand.
  await page.getByTestId('cut-subtitle-cue-from-day:morning-0').fill('0.5');
  await page.getByTestId('cut-subtitle-cue-from-day:morning-0').blur();
  await page.getByTestId('cut-subtitle-cue-to-day:morning-0').fill('1.5');
  await page.getByTestId('cut-subtitle-cue-to-day:morning-0').blur();
  await expect(page.getByTestId('cut-subtitle-cue-from-day:morning-0')).toHaveValue('0.5');

  // On the monitor at its time; CC hides it.
  await page.getByTestId('cut-preview-scrub').fill('1');
  await expect(page.getByTestId('cut-preview-subtitle')).toHaveText('Coffee first.');
  await page.getByTestId('cut-preview-cc').click();
  await expect(page.getByTestId('cut-preview-subtitle')).toHaveCount(0);
  await page.getByTestId('cut-preview-cc').click();

  const download = page.waitForEvent('download');
  await page.getByTestId('cut-subtitles-export').click();
  const srt = readFileSync((await (await download).path())!, 'utf8');
  expect(srt).toContain('00:00:00,500 --> 00:00:01,500\nCoffee first.');
  expect(srt).toContain('You always say that.');

  // Split again, then join; One subtitle goes back to one over the shot.
  await page.getByTestId('cut-subtitle-cue-split-day:morning-1').click();
  await expect(page.getByTestId('cut-subtitle-cue-day:morning-2')).toBeVisible();
  await page.getByTestId('cut-subtitle-cue-join-day:morning-1').click();
  await expect(page.getByTestId('cut-subtitle-cue-day:morning-2')).toHaveCount(0);
  await expect(second).toBeVisible();
  await page.getByTestId('cut-subtitle-cues-one-day:morning').click();
  await expect(text).toHaveValue('Coffee first. You always say that.');
  await expect(page.getByTestId('cut-subtitle-cue-day:morning-0')).toHaveCount(0);
});

/** A short silent WAV (mono, 8 kHz) to place as a sound. */
function silentWav(seconds: number): Buffer {
  const rate = 8000;
  const samples = Math.round(rate * seconds);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

// M10 T4: a sound placed on the effects track at the playhead, moved, muted, removed and undone.
test('effects: a sound placed at the playhead, moved, muted, removed and back with undo', async ({
  page,
}) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const effects = page.getByTestId('cut-effects');
  await expect(effects).toContainText('placed where the playhead is', { timeout: 30_000 });
  await showSoundLanes(page);
  await expect(page.getByTestId('cut-track-effects')).toBeVisible();
  await page.getByTestId('cut-preview-scrub').fill('1');
  await expect(page.getByTestId('cut-effect-add')).toContainText('0:01');
  await page.getByTestId('cut-effect-file').setInputFiles({
    name: 'door.wav',
    mimeType: 'audio/wav',
    buffer: silentWav(0.5),
  });
  const row = effects.locator('li');
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText('door.wav');
  const at = row.locator('[data-testid^="cut-effect-at-"]');
  await expect(at).toHaveValue('1');
  await at.fill('1.5');
  await at.blur();
  await expect(row.locator('[data-testid^="cut-effect-at-"]')).toHaveValue('1.5');
  await row.locator('[data-testid^="cut-effect-mute-"]').click();
  await expect(row.locator('[data-testid^="cut-effect-mute-"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await row.locator('[data-testid^="cut-effect-remove-"]').click();
  await expect(row).toHaveCount(0);
  await page.getByTestId('cut-undo').click();
  await expect(row).toHaveCount(1);
  await expect(row.locator('[data-testid^="cut-effect-at-"]')).toHaveValue('1.5');
});

// Parity (2026-11-04): Make a sound — words in, a sound placed at the playhead.
test('effects: Make a sound from words places it at the playhead', async ({ page }) => {
  const posts: Array<Record<string, unknown>> = [];
  await page.route('**/api/clip/sound-effect', route => {
    posts.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      json: {
        job: {
          id: 'e2e-sound',
          tool: 'sound-effect',
          status: 'running',
          done: 0,
          total: 2,
          note: 'Making the sound on ComfyUI',
          startedAt: Date.now(),
        },
      },
    });
  });
  await page.route('**/api/clip/jobs**', route =>
    route.fulfill({
      json: {
        job: {
          id: 'e2e-sound',
          tool: 'sound-effect',
          status: 'completed',
          done: 2,
          total: 2,
          note: 'Done',
          startedAt: Date.now(),
          url: '/e2e-sound.m4a',
        },
      },
    })
  );
  await page.route('**/e2e-sound.m4a', route =>
    route.fulfill({ contentType: 'audio/wav', body: silentWav(0.5) })
  );
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const effects = page.getByTestId('cut-effects');
  await expect(effects).toContainText('placed where the playhead is', { timeout: 30_000 });
  await page.getByTestId('cut-preview-scrub').fill('1');
  await expect(page.getByTestId('cut-effect-make-go')).toBeDisabled();
  await page.getByTestId('cut-effect-make-words').fill('a door slams shut');
  await page.getByTestId('cut-effect-make-seconds').selectOption('4');
  await page.getByTestId('cut-effect-make-go').click();
  const row = effects.locator('li');
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row).toContainText('a door slams shut');
  await expect(row.locator('[data-testid^="cut-effect-at-"]')).toHaveValue('1');
  expect(posts[0]).toMatchObject({ words: 'a door slams shut', seconds: 4 });
});

// M4 F6: a profile sets the film up for where it goes; the preflight says what's checked now.
test('export: a profile sets the shape, and the preflight flags too little disk space', async ({
  page,
}) => {
  let encodes = 0;
  await page.route('**/api/film/assemble', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        json: { ok: true, available: true, encoder: 'ffmpeg', freeBytes: 10e6 },
      });
    }
    encodes += 1;
    return route.fulfill({ status: 503, json: { error: 'e2e: no encode' } });
  });
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-options').click();
  await expect(page.getByTestId('cut-preflight-shots')).toHaveAttribute('data-status', 'ok', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cut-preflight-space')).toHaveAttribute('data-status', 'fail');
  await expect(page.getByTestId('cut-preflight-space')).toContainText('10 MB free');
  // Two stills, no music: nothing to hear.
  await expect(page.getByTestId('cut-preflight-sound')).toHaveAttribute('data-status', 'warn');

  // M6 D1: with a ✗, Cut film asks first, naming it; "Fix them first" encodes nothing.
  await page.getByTestId('cut-film').first().click();
  await expect(page.getByTestId('cut-blocked-ask')).toContainText('Disk space');
  await expect(page.getByTestId('cut-blocked-ask')).toContainText('10 MB free');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cut-blocked-dialog')).toHaveCount(0);
  expect(encodes).toBe(0);
  // "Cut anyway" goes on to the encode.
  await page.getByTestId('cut-film').first().click();
  await page.getByTestId('confirm-dialog-confirm').click();
  // Then the shot checks, as before: where they flag the two stills as alike (it depends on the
  // machine's picture checks — CI's don't), their dialog is answered too. Either way, it encodes.
  await expect
    .poll(
      async () => {
        const anyway = page.getByTestId('cut-problems-cut-anyway');
        if (await anyway.isVisible().catch(() => false)) await anyway.click();
        return encodes;
      },
      { timeout: 30_000 }
    )
    .toBeGreaterThan(0);

  // No profile picked, and the defaults are none of them: it says the settings it is made with.
  await expect(page.getByTestId('cut-profile-own')).toContainText(
    'its own settings (720p widescreen, subtitles on)'
  );
  await page.getByTestId('cut-profile-vertical').click();
  await expect(page.getByTestId('cut-profile-vertical')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('cut-profile-own')).toHaveCount(0);
  await expect(page.getByTestId('cut-preflight-size')).toContainText('1080×1920');
  // Subtitles are on now, and no shot has any.
  await expect(page.getByTestId('cut-preflight-subtitles')).toHaveAttribute('data-status', 'warn');
  await page.getByTestId('cut-undo').click();
  await expect(page.getByTestId('cut-profile-vertical')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('cut-profile-own')).toBeVisible();
});

// M4 F6: a real server encode reads its own output back (skipped without ffmpeg).
test('the server encode reports what the finished film is', async ({ page }) => {
  const info = await apiGet(page.request, '/api/film/assemble');
  const server = (await info.json()) as { available?: boolean; freeBytes?: number | null };
  test.skip(!server.available, 'ffmpeg is not available on this server');
  expect(typeof server.freeBytes).toBe('number');
  const start = await page.request.post('/api/film/assemble', {
    data: {
      shots: [{ url: thumb, title: 'One', kind: 'still', holdSec: 1.5 }],
      resolution: '720p',
    },
  });
  expect(start.status()).toBe(202);
  const { job } = (await start.json()) as { job: { id: string } };
  let probe: Record<string, unknown> | undefined;
  await expect
    .poll(
      async () => {
        const status = (await (await page.request.get(`/api/film/assemble?jobId=${job.id}`)).json()) as {
          job?: { status?: string; error?: string; outputProbe?: Record<string, unknown> };
        };
        probe = status.job?.outputProbe;
        return status.job?.status === 'error' ? `error: ${status.job.error}` : status.job?.status;
      },
      { timeout: 120_000, intervals: [1000] }
    )
    .toBe('completed');
  expect(probe).toMatchObject({ width: 1280, height: 720 });
  expect(Number(probe!.durationSec)).toBeGreaterThan(1);
});

// M4 F7: a cut packaged with its media restores on a machine where its files aren't.
test('a packaged cut restores elsewhere: its media stored there, opened as a version', async ({
  page,
  browser,
}) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          {
            id: 'scene-f7',
            castId: CAST,
            name: 'Rooftop',
            slot: { id: 'night', label: 'Night', location: 'rooftop' },
            takes: [{ id: 'f7-a', promptId: 'f7-a', imageUrl: thumb, at: 1 }],
            keptTakeId: 'f7-a',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, '/cut?from=scenes');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot', { timeout: 30_000 });
  const download = page.waitForEvent('download');
  await page.getByTestId('cut-tab-package').click();
  await page.getByTestId('cut-package-full').click();
  const packaged = await download;
  expect(packaged.suggestedFilename()).toMatch(/\.castcut\.zip$/);
  const zipPath = (await packaged.path())!;
  await expect(page.getByTestId('cut-status')).toContainText('with 1 media file');

  // Another machine: empty, and the original file isn't there.
  const other = await browser.newContext();
  const elsewhere = await other.newPage();
  await isolateServerStorage(elsewhere);
  await ensureAuthenticated(elsewhere);
  await elsewhere.route(`**${thumb}`, route => route.fulfill({ status: 404, body: 'gone' }));
  await seedSettingsCacheOnNextLoad(elsewhere, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {},
  });
  await gotoStable(elsewhere, '/cut?from=scenes');
  await dismissBlockingOverlays(elsewhere);
  await elsewhere.getByTestId('cut-tab-package').click();
  await elsewhere.getByTestId('cut-package-import').setInputFiles(zipPath);
  await expect(elsewhere.getByTestId('cut-status')).toContainText('Imported', { timeout: 30_000 });
  // Stored in this Gallery — or, on a server without file storage (CI), kept in the cut.
  await expect(elsewhere.getByTestId('cut-status')).toContainText(
    /stored here|already here|kept in the cut itself/
  );
  await elsewhere.getByTestId('cut-tab-versions').click();
  const version = elsewhere.locator('[data-testid^="cut-version-open-Imported"]');
  await expect(version).toBeVisible();
  await version.click();
  // The shot plays the packaged picture, now from this machine's Gallery.
  const picture = elsewhere.locator('[data-testid="cut-shot-pick-scenes:scene-f7"] img');
  await expect(picture).toHaveAttribute('src', /\/api\/gallery\/media\/pkg-[0-9a-f]+|^data:image\//, {
    timeout: 30_000,
  });
  // Nothing is missing to play it; the Scene it came from just isn't on this machine (said).
  await elsewhere.getByTestId('cut-tab-missing').click();
  const note = elsewhere.getByTestId('cut-missing-scenes:scene-f7');
  await expect(note).toHaveAttribute('data-blocks', 'false');
  await expect(note).toContainText('its source is gone');
  await expect(note).not.toContainText('file is gone');
  await other.close();
});

/** Rae's short, made as a user makes it (Short → These moments as a script), packaged from Cut with
 * its media: the zip's path and the script's id. */
async function packageRaesShort(page: Page): Promise<{ zipPath: string; SCRIPT: string }> {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      tools: {
        day: {
          stillsCharacterId: CAST,
          dayMood: 'everyday',
          slots: [
            { id: 'morning', label: 'Morning', location: 'small kitchen', sceneHints: 'making coffee', line: 'Coffee first.' },
            { id: 'evening', label: 'Evening', location: 'rooftop bar', sceneHints: 'laughing at the rail' },
          ],
          stills: [{ slotId: 'evening', promptId: 'day-evening', imageUrl: thumb, status: 'completed' }],
        },
      },
    },
    { once: true }
  );
  // The short made as a user makes it: Short → These moments as a script.
  await gotoStable(page, `/day?character=${CAST}`);
  await dismissBlockingOverlays(page);
  await clickShortOptionUntilAt(page, 'day-as-short', /\/script\?.*script=/);
  const SCRIPT = new URL(page.url()).searchParams.get('script')!;
  await expect(page.getByTestId('script-reading')).toContainText('ROOFTOP BAR', { timeout: 60_000 });
  await gotoStable(page, `/cut?from=scenes&character=${CAST}&script=${SCRIPT}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-scenes-script')).toContainText('Rae’s short', { timeout: 60_000 });
  // Its kept shot and a card for the moment not rendered yet (an unfinished script plays whole).
  await expect(page.getByTestId('cut-source-scenes')).toContainText('2 shots');
  const download = page.waitForEvent('download');
  await page.getByTestId('cut-tab-package').click();
  await page.getByTestId('cut-package-full').click();
  const zipPath = (await (await download).path())!;
  await expect(page.getByTestId('cut-status')).toContainText('and its short, “Rae’s short” (2 shots, 1 Cast)');
  return { zipPath, SCRIPT };
}

// FINISHING_PLAN Phase 2 (format 2): a short packaged from Cut carries its script, Scenes with
// their takes, its Short board and its Cast; on an empty machine it is restored beside what's
// there — Cut plays it, Script has it, and its board is the lead's Short.
test('a short packaged with its media restores on an empty machine: script, Scenes, board, Cast', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const { zipPath, SCRIPT } = await packageRaesShort(page);

  // Another machine: no Cast, no script, no Scenes, no board, and the original files aren't there.
  const other = await browser.newContext();
  const elsewhere = await other.newPage();
  await isolateServerStorage(elsewhere);
  await ensureAuthenticated(elsewhere);
  await elsewhere.route(`**${thumb}*`, route => route.fulfill({ status: 404, body: 'gone' }));
  await seedSettingsCacheOnNextLoad(
    elsewhere,
    { shared: {}, characters: { version: 1, characters: [], removedIds: [] }, tools: {} },
    { once: true }
  );
  await gotoStable(elsewhere, '/cut?from=scenes');
  await dismissBlockingOverlays(elsewhere);
  await elsewhere.getByTestId('cut-tab-package').click();
  await elsewhere.getByTestId('cut-package-import').setInputFiles(zipPath);
  const status = elsewhere.getByTestId('cut-status');
  await expect(status).toContainText('Imported the short “Rae’s short” (2 shots; Cast added: Rae)', {
    timeout: 60_000,
  });
  await expect(status).toContainText(/stored here|already here|kept in the cut itself/);
  await expect(status).toContainText('opens when Rae is picked on Short');
  // No Cast was picked here: its lead is now (Cut has no Cast menu to pick her from — V5).
  await expect(status).toContainText('Rae is the Cast here now');
  await expect(status).not.toContainText('as the Cast to see it');
  // A server with file storage keeps the takes' pictures; one without (CI: no data folder) keeps
  // them in the imported cut version only — Scenes don't hold inline pictures — and says so.
  const stored = !/couldn’t be stored on this server/.test((await status.textContent()) ?? '');
  if (stored) {
    // Already on this page, without a reload: the short is what the cut plays.
    await expect(elsewhere.getByTestId('cut-scenes-script')).toContainText('Rae’s short', {
      timeout: 30_000,
    });
    // Its lead picked: Cut plays the short's kept shot from this machine's copy of the take.
    await gotoStable(elsewhere, `/cut?from=scenes&character=${CAST}&script=${SCRIPT}`);
    await dismissBlockingOverlays(elsewhere);
    await expect(elsewhere.getByTestId('cut-scenes-script')).toContainText('Rae’s short', {
      timeout: 60_000,
    });
    await expect(elsewhere.getByTestId('cut-source-scenes')).toContainText('2 shots');
    await expect(
      elsewhere.locator('[data-testid^="cut-shot-pick-scenes:"] img').first()
    ).toHaveAttribute('src', /\/api\/gallery\/media\/pkg-[0-9a-f]+/, { timeout: 30_000 });
  } else {
    await expect(status).toContainText('1 take couldn’t be stored on this server');
    // The imported version plays the take from the package.
    await gotoStable(elsewhere, `/cut?from=scenes&character=${CAST}`);
    await dismissBlockingOverlays(elsewhere);
    await elsewhere.getByTestId('cut-tab-versions').click();
    const version = elsewhere.locator('[data-testid^="cut-version-open-Imported"]');
    await expect(version).toBeVisible({ timeout: 30_000 });
    await version.click();
    await expect(
      elsewhere.locator('[data-testid^="cut-shot-pick-scenes:"] img').first()
    ).toHaveAttribute('src', /^data:image\//, { timeout: 30_000 });
  }
  // Script has the script.
  await gotoStable(elsewhere, `/script?character=${CAST}&script=${SCRIPT}`);
  await dismissBlockingOverlays(elsewhere);
  await expect(elsewhere.getByTestId('script-reading')).toContainText('ROOFTOP BAR', { timeout: 60_000 });
  // And Short is her board, linked to it: its script, not a second one.
  await gotoStable(elsewhere, `/day?character=${CAST}`);
  await dismissBlockingOverlays(elsewhere);
  await expect(elsewhere.getByTestId('day-progress-scene-evening').first()).toContainText('laughing', {
    timeout: 60_000,
  });
  await openShortOptions(elsewhere);
  await expect(elsewhere.getByTestId('day-as-short').first()).toHaveText('Its script →');
  await expect(elsewhere.getByTestId('day-cut-short').first()).toHaveAttribute(
    'href',
    new RegExp(`script=${SCRIPT}$`)
  );
  await other.close();
});

/** The cut stored in this browser: its body (less its versions and edit stamps: what it plays)
 * and how many saved versions it has. */
async function storedCut(page: Page): Promise<{ body: string; versions: number }> {
  return page.evaluate(
    () =>
      new Promise<{ body: string; versions: number }>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve({ body: '', versions: 0 });
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-tool-settings-tools-v1');
          get.onsuccess = () => {
            db.close();
            const {
              versions,
              removedVersionAt: _removed,
              editedAt: _edited,
              editBase: _base,
              ...body
            } = get.result?.value?.tools?.cut ?? {};
            resolve({
              body: JSON.stringify(body),
              versions: Array.isArray(versions) ? versions.length : 0,
            });
          };
          get.onerror = () => {
            db.close();
            resolve({ body: '', versions: 0 });
          };
        };
      })
  );
}

// The reviewer's case (2026-12-16): a machine with a cut of its own and no Cast picked. The lead
// is picked, and the cut stays as it was, byte for byte: the short is under Versions.
test('a short restored where a cut is already made: its lead is picked, the cut is left as it was', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const { zipPath } = await packageRaesShort(page);

  const other = await browser.newContext();
  const elsewhere = await other.newPage();
  await isolateServerStorage(elsewhere);
  await ensureAuthenticated(elsewhere);
  await seedSettingsCacheOnNextLoad(
    elsewhere,
    {
      shared: {},
      characters: { version: 1, characters: [], removedIds: [] },
      // Stamped, as a cut saved here is.
      tools: {
        cut: {
          schemaVersion: 1,
          extras: [{ key: 'text-e2e', kind: 'text', text: 'Opening card' }],
        },
      },
    },
    { once: true }
  );
  await gotoStable(elsewhere, '/cut');
  await dismissBlockingOverlays(elsewhere);
  await expect
    .poll(async () => (await storedCut(elsewhere)).body, { timeout: 30_000 })
    .toContain('Opening card');
  const before = await storedCut(elsewhere);
  await elsewhere.getByTestId('cut-tab-package').click();
  await elsewhere.getByTestId('cut-package-import').setInputFiles(zipPath);
  const status = elsewhere.getByTestId('cut-status');
  await expect(status).toContainText('Rae is the Cast here now', { timeout: 60_000 });
  await expect(status).toContainText('open it under Versions');
  await elsewhere.getByTestId('cut-tab-versions').click();
  await expect(elsewhere.locator('[data-testid^="cut-version-open-Imported"]')).toBeVisible({
    timeout: 30_000,
  });
  // Once the import's version is saved, the cut itself is what it was.
  await expect
    .poll(async () => (await storedCut(elsewhere)).versions, { timeout: 30_000 })
    .toBe(before.versions + 1);
  expect((await storedCut(elsewhere)).body).toBe(before.body);
  await other.close();
});

// M2 C3: each shot's card says who is in it, where and when.
test("shot state: a Day shot's card says who, where and when", async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const morning = page.getByTestId('cut-shot-state-day:morning');
  await expect(morning).toBeVisible({ timeout: 30_000 });
  await expect(morning).toContainText('Rae');
  await expect(morning).toContainText('kitchen');
  await expect(morning).toContainText('Morning');
  await expect(page.getByTestId('cut-shot-state-day:afternoon')).toContainText('park · Afternoon');
});

// M2 C4: two shots in a row at the same place and time, in another outfit nobody picked.
test('continuity rules: an unstated outfit change between two kitchen mornings is flagged', async ({
  page,
}) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST, lockedWardrobeId: 'kit-linen-sundress' },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' }],
        stills: [{ slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'cr-m' }],
      },
      scene: {
        scenes: [
          {
            id: 'scene-kitchen',
            castId: CAST,
            name: 'Kitchen again',
            slot: { id: 'morning', label: 'Morning', location: 'kitchen', wardrobeId: 'kit-red-robe' },
            takes: [{ id: 'k1', promptId: 'k1', imageUrl: thumb, at: 1 }],
            keptTakeId: 'k1',
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-continuity').click();
  const jump = page.getByTestId('cut-finding-scenes:scene-kitchen:outfit-jump');
  await expect(jump).toBeVisible({ timeout: 30_000 });
  await expect(jump).toContainText('Same place and time');
  await expect(page.getByTestId('cut-finding-day:morning:outfit-jump')).toHaveCount(0);
});

// M2 C2: what the checks found on the film's shots, and your decision about it, kept.
test('continuity: a flagged shot is listed, marked fine, and stays marked after a reload', async ({
  page,
}) => {
  await seed(page, false);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'comfyui-gallery-v1',
      JSON.stringify([
        {
          id: 'e2e-cr-m-entry',
          promptId: 'cr-m',
          comfyUrl: 'http://127.0.0.1:27942' /* the stand-in ComfyUI (FAKE_COMFY_URL) */,
          tool: 'image-prompt',
          prompt: 'Edit instruction for a Day still: pours coffee',
          status: 'completed',
          queuedAt: Date.now() - 60_000,
          completedAt: Date.now() - 30_000,
          images: [{ filename: 'cr-m.png', subfolder: '', type: 'output' }],
          playChecks: { face: 0.41, faceMiss: true, at: Date.now() - 20_000 },
        },
      ])
    );
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-continuity').click();
  const finding = page.getByTestId('cut-finding-cr-m:face-miss');
  await expect(finding).toBeVisible({ timeout: 30_000 });
  await expect(finding).toContainText('Face match 41%');
  await expect(finding).toHaveAttribute('data-decision', 'open');

  await page.getByTestId('cut-finding-dismiss-cr-m:face-miss').click();
  await expect(page.getByTestId('cut-finding-cr-m:face-miss')).toHaveCount(0);
  await page.getByTestId('cut-continuity-dismissed-toggle').click();
  await expect(page.getByTestId('cut-finding-cr-m:face-miss')).toHaveAttribute(
    'data-decision',
    'dismissed'
  );

  // A reload keeps the decision (the seed only sets the Gallery and settings again).
  await page.reload();
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-continuity').click();
  await expect(page.getByTestId('cut-continuity-dismissed-toggle')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-finding-cr-m:face-miss')).toHaveCount(0);
  await page.getByTestId('cut-continuity-dismissed-toggle').click();
  await page.getByTestId('cut-finding-undo-cr-m:face-miss').click();
  await expect(page.getByTestId('cut-finding-cr-m:face-miss')).toHaveAttribute(
    'data-decision',
    'open'
  );
});

test('look and speed: the monitor shows the grade, a 2× clip halves its block, S splits', async ({
  page,
}) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/talk-2s.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [
          { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
          { id: 'afternoon', label: 'Afternoon', location: 'park', sceneHints: 'waves' },
        ],
        stills: [
          { slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'l-m' },
          {
            slotId: 'afternoon',
            status: 'completed',
            imageUrl: thumb,
            promptId: 'l-a',
            clipStatus: 'completed',
            clipUrl: '/e2e-media/talk-2s.mp4',
            clipPromptId: 'l-a-clip',
          },
        ],
      },
    },
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const blocks = page.locator('[data-testid^="cut-timeline-shot-"]');
  await expect(blocks).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  // The monitor's colour: how far apart the channels are in the middle of the frame.
  const spread = () =>
    page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="cut-preview-canvas"]');
      const context = canvas?.getContext('2d');
      if (!canvas || !context) return -1;
      const { data } = context.getImageData(
        Math.floor(canvas.width * 0.3),
        Math.floor(canvas.height * 0.3),
        Math.floor(canvas.width * 0.4),
        Math.floor(canvas.height * 0.4)
      );
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum += Math.abs(data[i]! - data[i + 1]!) + Math.abs(data[i + 1]! - data[i + 2]!);
      }
      return sum / (data.length / 4);
    });
  await page.getByTestId('cut-preview-scrub').fill('1');
  const before = await spread();
  expect(before).toBeGreaterThan(4);
  await page.getByTestId('cut-tab-options').click();
  await page.getByTestId('cut-options-picture').evaluate(el => {
    (el as HTMLDetailsElement).open = true;
  });
  // Cut's colour setting is Colour (docs/glossary.md; it said Look).
  await expect(
    page.getByTestId('cut-options-picture').getByLabel('Colour', { exact: true })
  ).toHaveAttribute('data-testid', 'cut-look');
  await page.getByTestId('cut-look').selectOption('mono');
  await expect.poll(spread, { timeout: 10_000 }).toBeLessThan(1.5);
  // A 2× clip: its block on the timeline is about half as wide.
  await page.getByTestId('cut-tab-shots').click();
  const clipBlock = page.getByTestId('cut-timeline-shot-day:afternoon');
  const wide = (await clipBlock.boundingBox())!.width;
  await page.getByTestId('cut-shot-speed-day:afternoon').selectOption('2');
  await expect
    .poll(async () => (await clipBlock.boundingBox())!.width, { timeout: 15_000 })
    .toBeLessThan(wide * 0.7);
  await page.getByTestId('cut-shot-speed-day:afternoon').selectOption('1');
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  // Sound: the ambience track and a clip's J / L pickers are offered.
  await page.getByTestId('cut-tab-options').click();
  await expect(page.getByTestId('cut-ambience-upload')).toBeVisible();
  await page.getByTestId('cut-tab-shots').click();
  await page.getByTestId('cut-shot-sound-lead-day:afternoon').selectOption('1');
  await expect(page.getByTestId('cut-shot-sound-lead-day:afternoon')).toHaveValue('1');
  // Overlays: a shot's lower third, set in its overlay editor.
  await page.getByTestId('cut-shot-menu-day:morning-trigger').click();
  await page.getByTestId('cut-shot-overlay-day:morning').click();
  await page.getByTestId('cut-shot-overlay-editor-day:morning-lower').fill('Nora');
  // The menu closed on the pick; the editor stays open on the card (its menu item says so).
  await expect(page.getByTestId('cut-shot-overlay-editor-day:morning-lower')).toHaveValue('Nora');
  await page.getByTestId('cut-shot-menu-day:morning-trigger').click();
  await expect(page.getByTestId('cut-shot-overlay-day:morning')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  // A still's hand-set move: from… to… shows its two framings.
  await page.getByTestId('cut-shot-motion-day:morning').selectOption('custom');
  await expect(page.getByTestId('cut-shot-move-to-day:morning')).toHaveValue('centre');
  await expect(page.getByTestId('cut-new-take')).toBeVisible();
  await page.getByTestId('cut-tab-options').click();
  await expect(page.getByTestId('cut-export-project')).toBeVisible();
  await expect(page.getByTestId('cut-smooth-motion')).not.toBeChecked();
  // Follow faces is offered for a vertical cut only (on by default).
  await expect(page.getByTestId('cut-follow-faces')).toHaveCount(0);
  await page.getByTestId('cut-shape-vertical').click();
  await expect(page.getByTestId('cut-follow-faces')).toBeChecked();
  await page.getByTestId('cut-shape-wide').click();
  // Make longer is offered (for the clip under the playhead).
  await page.getByTestId('cut-tab-shots').click();
  await expect(page.getByTestId('cut-extend')).toBeVisible();
  // Generate a shot: the form opens with the shot it goes after, and closes again.
  await page.getByTestId('cut-generate').click();
  await expect(page.getByTestId('cut-generate-form')).toContainText('it goes');
  await expect(page.getByTestId('cut-generate-go')).toBeDisabled();
  await page.getByTestId('cut-generate-prompt').fill('rain on a café window');
  await expect(page.getByTestId('cut-generate-go')).toBeEnabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('cut-generate-form')).toHaveCount(0);
  // S splits the clip under the playhead, as the button does.
  await page.getByTestId('cut-preview-scrub').fill('3.5');
  await expect(page.getByTestId('cut-split')).toBeEnabled({ timeout: 10_000 });
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('s');
  await expect(blocks).toHaveCount(3, { timeout: 15_000 });
});

test('make a reel: a vertical short cut, the full cut kept as a version', async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots', { timeout: 30_000 });
  await page.getByTestId('cut-tab-options').click();
  await page.getByTestId('cut-reel').selectOption('15');
  await expect(page.getByTestId('cut-shape-vertical')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('cut-follow-faces')).toBeChecked();
  await page.getByTestId('cut-tab-versions').click();
  await expect(page.getByTestId('cut-version-Full cut')).toBeVisible();
  await expect(page.getByTestId('cut-version-Reel · 15 s')).toBeVisible();
  // The full cut opens back as it was (wide).
  await page.getByTestId('cut-version-open-Full cut').click();
  await expect(page.getByTestId('cut-shape-wide')).toHaveAttribute('aria-checked', 'true');
});

test('Generate a shot with the Cast (Phantom): her pictures sent, the clip joins the film', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [
        {
          id: CAST,
          name: 'Rae',
          version: 1,
          updatedAt: Date.now(),
          ipAdapter: { imageFilename: 'rae-face.png', imageUrl: '/icon.svg' },
        },
      ],
      removedIds: [],
    },
    tools: {
      day: {
        stillsCharacterId: CAST,
        slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' }],
        stills: [{ slotId: 'morning', status: 'completed', imageUrl: thumb, promptId: 'ph-m' }],
      },
    },
  });
  const sent: Array<Record<string, unknown>> = [];
  await page.route('**/api/cut/phantom**', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      sent.push(request.postDataJSON() as Record<string, unknown>);
      await route.fulfill({ json: { promptId: 'ph-1' } });
      return;
    }
    const url = new URL(request.url());
    if (url.searchParams.get('ready')) {
      await route.fulfill({ json: { available: true, fast: true } });
      return;
    }
    await route.fulfill({ json: { status: 'ready', url: thumb } });
  });
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot', { timeout: 30_000 });
  await page.getByTestId('cut-generate').click();
  const withCast = page.getByTestId('cut-generate-with-cast');
  await expect(withCast).toBeChecked();
  await expect(page.getByTestId('cut-generate-form')).toContainText('With Rae');
  await expect(page.getByTestId('cut-generate-kind')).toBeDisabled();
  await page.getByTestId('cut-generate-prompt').fill('she waves from the doorway');
  await page.getByTestId('cut-generate-go').click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ words: 'she waves from the doorway', shape: 'wide', castName: 'Rae' });
  expect(sent[0]!.references).toEqual(['/icon.svg']);
  // Ready: the clip is in the film.
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots', { timeout: 30_000 });
});

// 2026-11-05: the cut read as text — a line jumps there, Cut leaves its shot out.
test('transcript: each shot’s words in order, and Cut leaves a shot out', async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-subtitles').click();
  await page.getByTestId('cut-subtitle-text-day:morning').fill('Coffee first.');
  await page.getByTestId('cut-subtitle-text-day:morning').blur();
  await page.getByTestId('cut-tab-transcript').click();
  const transcript = page.getByTestId('cut-transcript');
  await expect(transcript).toContainText('1 of 2 shots have words', { timeout: 30_000 });
  await expect(page.getByTestId('cut-transcript-line-day:morning')).toContainText('Coffee first.');
  await expect(page.getByTestId('cut-transcript-line-day:afternoon')).toContainText('no words');
  await page.getByTestId('cut-transcript-cut-day:afternoon').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('1 shot', { timeout: 10_000 });
  await expect(page.getByTestId('cut-transcript-line-day:afternoon')).toHaveCount(0);
  await page.getByTestId('cut-undo').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
});

// 2026-11-05: the subtitle look, shown on the monitor the way the film will draw it.
test('subtitle look: picked in the options and shown on the monitor', async ({ page }) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-subtitles').click();
  await page.getByTestId('cut-subtitle-text-day:morning').fill('I never said that to anyone');
  await page.getByTestId('cut-subtitle-text-day:morning').blur();
  await page.getByTestId('cut-tab-options').click();
  // The look is in "Text & logo" (folded by default).
  await page.locator('details.cut-opt-group summary').filter({ hasText: 'Text & logo' }).click();
  // Subtitles on, whatever an earlier test left stored (it sets them to none).
  const subtitlesOn = page.locator('[data-testid$="-subtitles"][role="switch"]').first();
  if ((await subtitlesOn.getAttribute('aria-checked')) !== 'true') await subtitlesOn.click();
  const look = page.locator('[data-testid$="-subtitle-style"]').first();
  await look.scrollIntoViewIfNeeded();
  await look.selectOption('words');
  // Into the middle of the morning shot, where its subtitle shows.
  const block = (await page.getByTestId('cut-timeline-shot-day:morning').boundingBox())!;
  const ruler = (await page.getByTestId('cut-timeline-ruler').boundingBox())!;
  // Through the ruler element (it scrolls into view first; a page-coordinate click below the
  // fold hit nothing when the options above had grown).
  await page.getByTestId('cut-timeline-ruler').click({
    position: { x: block.x - ruler.x + block.width * 0.45, y: ruler.height / 2 },
  });
  const cc = page.getByTestId('cut-preview-cc');
  if ((await cc.getAttribute('aria-pressed')) !== 'true') await cc.click();
  const subtitle = page.getByTestId('cut-preview-subtitle');
  await expect(subtitle).toHaveAttribute('data-style', 'words', { timeout: 15_000 });
  // Word by word: a few words at a time, never the whole line.
  await expect(subtitle).not.toHaveText('I never said that to anyone');
});

// 2026-11-05: a review link's comments in the Cut — on the timeline, a jump, ticked off.
test('notes: review comments on this cut’s film, a jump to the moment, ticked off', async ({
  page,
}) => {
  const patched: Array<Record<string, unknown>> = [];
  await page.route('**/api/film/review**', route => {
    if (route.request().method() === 'PATCH') {
      patched.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({
      json: {
        reviews: [
          {
            token: 'e2e-review-token-0000000000000000000',
            entryId: 'e2e-cut-film-notes',
            ownerId: null,
            title: 'Rae — a film',
            createdAt: 1,
            expiresAt: Date.now() + 86_400_000,
            comments: [
              { id: 'c1', at: 2, name: 'Ana', text: 'The park looks too dark', timeSec: 3 },
              { id: 'c2', at: 3, name: 'Ben', text: 'Love it overall' },
            ],
          },
        ],
      },
    });
  });
  await seed(page, false);
  await gotoStable(page, '/cut');
  const now = Date.now();
  await replaceGalleryIdb(page, [
    {
      id: 'e2e-cut-film-notes',
      promptId: 'film-e2e-cut-film-notes',
      prompt: 'Assembled film · Rae',
      tool: 'day',
      derivedKind: 'film',
      characterId: CAST,
      comfyUrl: FAKE_COMFY_URL,
      status: 'completed',
      queuedAt: now,
      completedAt: now,
      images: [{ filename: 'rae-notes.mp4', subfolder: '', type: 'output', format: 'video/mp4' }],
      cutRecipe: {
        version: 1,
        shots: [
          { title: 'Morning', url: thumb, kind: 'still' },
          { title: 'Afternoon', url: thumb, kind: 'still' },
        ],
      },
    },
  ]);
  await page.reload();
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-tab-notes')).toContainText('Notes · 2', { timeout: 30_000 });
  await expect(page.getByTestId('cut-timeline-review-marker')).toHaveCount(1);
  await page.getByTestId('cut-tab-notes').click();
  const notes = page.getByTestId('cut-review-note');
  await expect(notes.first()).toContainText('The park looks too dark');
  await expect(notes.nth(1)).toContainText('Love it overall');
  await page.getByTestId('cut-review-note-jump').click();
  await page.getByTestId('cut-review-note-resolve').first().check();
  await expect(page.getByTestId('cut-tab-notes')).toContainText('Notes · 1');
  expect(patched[0]).toMatchObject({ commentId: 'c1', resolved: true });
  // The jump put the playhead at the comment's moment (3 s).
  await expect(page.getByTestId('cut-preview-time')).toContainText(/^00:00:03/);
});

// 2026-11-05: your own markers — M at the playhead, a note, on the ruler, kept after a reload.
test('markers: M drops one at the playhead, a note, kept after a reload', async ({ page }) => {
  await seed(page, false, true);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-timeline-shot-day:afternoon').click();
  await page.keyboard.press('m');
  await expect(page.getByTestId('cut-timeline-marker')).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId('cut-tab-notes')).toContainText('Notes · 1');
  await page.getByTestId('cut-tab-notes').click();
  await page.getByTestId('cut-marker-note').fill('music hits here');
  await page.getByTestId('cut-marker-note').blur();
  await page.waitForTimeout(800);
  await page.reload();
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-notes').click();
  await expect(page.getByTestId('cut-marker-note')).toHaveValue('music hits here', {
    timeout: 30_000,
  });
  await page.getByTestId('cut-marker-remove').click();
  await expect(page.getByTestId('cut-timeline-marker')).toHaveCount(0);
});

// 2026-11-05: a picture dropped on the timeline from the computer — into the Gallery and the cut.
test('a picture dropped on the timeline is added to the end of the cut', async ({ page }) => {
  // No ComfyUI in CI: the import's ComfyUI upload (its fallback when the app can't keep the
  // original itself) answers as ComfyUI would.
  await page.route('**/api/comfyui/upload', route =>
    route.fulfill({ json: { name: 'dropped.webp', subfolder: '', type: 'input' } })
  );
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots', { timeout: 30_000 });
  await page.getByTestId('cut-timeline-drop').evaluate(async (zone, url) => {
    const bytes = await (await fetch(url)).blob();
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'dropped.webp', { type: 'image/webp' }));
    zone.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, thumb);
  await expect(page.getByTestId('cut-drop-note')).toContainText('Added 1', { timeout: 30_000 });
  await expect(page.getByTestId('cut-film').first()).toContainText('3 shots');
});

// 2026-11-05: editor keys, monitor tools, picking several shots, skimming.
test('editor round: keys, safe areas, loop, speed, several shots picked, skimming', async ({
  page,
}) => {
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const morning = page.getByTestId('cut-timeline-shot-day:morning');
  const afternoon = page.getByTestId('cut-timeline-shot-day:afternoon');
  await expect(morning).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  const time = page.getByTestId('cut-preview-time');
  // Home / End and Shift+→ (a second).
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('End');
  await expect(time).not.toHaveText(/^00:00:00:00 \//);
  await page.keyboard.press('Home');
  await expect(time).toHaveText(/^00:00:00:00 \//);
  await page.keyboard.press('Shift+ArrowRight');
  await expect(time).toHaveText(/^00:00:01:00 \//);
  // + zooms the timeline in (the block gets wider), \ fits it again.
  const before = (await morning.boundingBox())!.width;
  await page.keyboard.press('+');
  await expect.poll(async () => (await morning.boundingBox())!.width).toBeGreaterThan(before * 1.3);
  await page.keyboard.press('\\');
  await expect.poll(async () => Math.round((await morning.boundingBox())!.width)).toBe(Math.round(before));
  // Monitor: safe areas, loop, speed.
  await page.getByTestId('cut-preview-safe').click();
  await expect(page.getByTestId('cut-preview-safe-guides')).toBeVisible();
  await page.getByTestId('cut-preview-loop').click();
  await expect(page.getByTestId('cut-preview-loop')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('cut-preview-rate').selectOption('2');
  await expect(page.getByTestId('cut-preview-rate')).toHaveValue('2');
  // Skimming shows a moment without moving the playhead.
  const at = await time.textContent();
  const box = (await afternoon.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.move(box.x + box.width / 2 + 5, box.y + box.height / 2);
  await expect(time).toHaveText(at!);
  // Two shots picked with Shift-click, left out together.
  await morning.click();
  await afternoon.click({ modifiers: ['Shift'] });
  await expect(page.getByTestId('cut-selection')).toContainText('2 shots picked');
  await page.getByTestId('cut-selection-leave-out').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('0 shots', { timeout: 10_000 });
  await page.getByTestId('cut-undo').click();
  await expect(page.getByTestId('cut-film').first()).toContainText('2 shots');
});

// The episode autopilot's cut: a finished run opens Cut with autocut=1, and Cut lays the episode
// out, makes its music by scene and cuts it — once (the URL forgets autocut).
test('autocut: Cut makes the music and cuts the episode by itself', async ({ page }) => {
  test.setTimeout(300_000);
  const scene = (id: string, name: string, sceneHints: string) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints },
    takes: [{ id: `${id}-t`, promptId: `${id}-t`, imageUrl: thumb, at: 1 }],
    keptTakeId: `${id}-t`,
    createdAt: 1,
    updatedAt: 1,
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    // Two feelings, three shots each: nine seconds apiece, past the 8 s a cue needs.
    tools: {
      scene: {
        scenes: [
          scene('ep-1', 'Kitchen', 'a tender kiss'),
          scene('ep-2', 'Beach', 'love'),
          scene('ep-5', 'Garden', 'romantic'),
          scene('ep-3', 'Cafe', 'a tense secret'),
          scene('ep-4', 'Pier', 'nervous'),
          scene('ep-6', 'Alley', 'suspicious'),
        ],
      },
    },
  });
  let scores = 0;
  await page.route('**/api/film/score', route => {
    scores += 1;
    return route.fulfill({
      json: { url: '/api/comfyui/view?filename=e2e-cue.mp3&type=output', label: 'Score', seconds: 8 },
    });
  });
  let cut: { shots?: unknown[]; effects?: Array<{ name?: string }> } | null = null;
  await page.route('**/api/film/assemble', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { ok: true, available: true, encoder: 'ffmpeg' } });
      return;
    }
    cut = route.request().postDataJSON() as typeof cut;
    await route.fulfill({ status: 503, json: { error: 'e2e: no encode' } });
  });
  await gotoStable(page, `/cut?from=scenes&character=${CAST}&autocut=1`);
  await dismissBlockingOverlays(page);
  await expect(page).not.toHaveURL(/autocut/, { timeout: 60_000 });
  await expect.poll(() => cut?.shots?.length ?? 0, { timeout: 90_000 }).toBe(6);
  expect(scores).toBeGreaterThan(0);
  expect(JSON.stringify(cut)).toContain('Music ·');
  // The server won't encode here: Cut records it in the browser instead, in real time.
  await expect(page.getByTestId('cut-autopilot')).toContainText(
    /the episode is cut|the cut stopped/,
    { timeout: 180_000 }
  );
  // Reloaded, it doesn't cut again.
  const posted = cut;
  await page.reload();
  await expect(page.getByTestId('cut-film').first()).toContainText('6 shots', { timeout: 60_000 });
  await expect(page.getByTestId('cut-autopilot')).toHaveCount(0);
  expect(cut).toBe(posted);
});

// 2026-11-15: a Final rendered on the server with the page closed, then Cut opened straight away
// — its takes reach this browser on the Scene page, so Cut cut the Scenes as they were before.
test('a server run whose takes are not here yet: Cut says so and links to Scene', async ({ page }) => {
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        run: {
          id: 'run-e2e-server',
          castId: CAST,
          label: 'Rae’s short',
          items: [{ sceneId: 'scene-a' }],
          onServer: true,
          state: 'done',
        },
      },
    },
  });
  let pending = true;
  await page.route(/\/api\/scene-runs\/server\?/, route =>
    route.fulfill({
      json: {
        active: false,
        patches: pending
          ? [{ seq: 1, at: 1, patch: { run: { id: 'run-e2e-server' }, scene: { id: 'scene-a' } } }]
          : [],
      },
    })
  );
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  const notice = page.getByTestId('cut-server-run-pending');
  await expect(notice).toContainText('Open Shot', { timeout: 30_000 });
  await expect(notice.getByRole('link', { name: 'Open Shot' })).toHaveAttribute('href', /\/scene/);
  // All taken in: no notice.
  pending = false;
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cut-sources')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-server-run-pending')).toHaveCount(0);
});

// A continuous take's join stays frame-exact in Trim mode too: neither edge of it is dragged.
test('trim: a continuous take’s join edges stay put, and the status says why', async ({ page }) => {
  const clip = readFileSync(join(__dirname, 'fixtures', 'talk-2s.mp4'));
  await page.route('**/e2e-media/*.mp4', route =>
    route.fulfill({ status: 200, contentType: 'video/mp4', body: clip })
  );
  const scene = (id: string, name: string, clipUrl: string, extra: Record<string, unknown> = {}) => ({
    id,
    castId: CAST,
    name,
    slot: { id: `slot-${id}`, label: name, location: 'hallway' },
    takes: [
      {
        id: `${id}-t`,
        promptId: `${id}-t`,
        imageUrl: thumb,
        clipUrl,
        at: 1,
        ...(extra.chainFrom ? { chainFrom: extra.chainFrom } : {}),
      },
    ],
    keptTakeId: `${id}-t`,
    createdAt: id === 'ct-a' ? 1 : 2,
    updatedAt: 1,
    ...(extra.continuousTake ? { continuousTake: true } : {}),
  });
  await seedSettingsCacheOnNextLoad(page, {
    shared: { activeCharacterId: CAST },
    characters: {
      version: 1,
      characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
      removedIds: [],
    },
    tools: {
      scene: {
        scenes: [
          scene('ct-a', 'Walks in', '/e2e-media/ct-a.mp4'),
          scene('ct-b', 'Walks on', '/e2e-media/ct-b.mp4', {
            continuousTake: true,
            chainFrom: { sceneId: 'ct-a', clipUrl: '/e2e-media/ct-a.mp4', atSec: 1.2 },
          }),
        ],
      },
    },
  });
  await gotoStable(page, '/cut?from=scenes');
  await dismissBlockingOverlays(page);
  const first = page.getByTestId('cut-timeline-shot-scenes:ct-a');
  const second = page.getByTestId('cut-timeline-shot-scenes:ct-b');
  await expect(second).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cut-preview-building')).toHaveCount(0, { timeout: 15_000 });
  const width = async (block: typeof first) => (await block.boundingBox())!.width;
  await expect.poll(async () => Math.round(await width(second))).toBeGreaterThan(40);
  const before = [await width(first), await width(second)];
  // `at`: where on the handle to grab (the two handles at a join sit side by side).
  const dragBy = async (target: import('@playwright/test').Locator, dx: number, at = 0.5) => {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    const x = box.x + box.width * at;
    const y = box.y + box.height / 2;
    await page.keyboard.down('Alt');
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) await page.mouse.move(x + (dx * step) / 6, y);
    await page.mouse.up();
    await page.keyboard.up('Alt');
  };

  // The first clip's end is the join: not trimmed, and the status line says why.
  await dragBy(page.getByTestId('cut-timeline-trim-end-scenes:ct-a'), -30, 0.25);
  await expect(page.getByTestId('cut-status')).toContainText('continuous take');
  // The next clip's start is the same join.
  // Pressed on the start handle itself: the two handles at a join sit side by side, and a
  // pointer aimed between them hit the other one on CI's layout.
  const startHandle = page.getByTestId('cut-timeline-trim-start-scenes:ct-b');
  await startHandle.scrollIntoViewIfNeeded();
  const startBox = (await startHandle.boundingBox())!;
  await startHandle.dispatchEvent('pointerdown', {
    button: 0,
    buttons: 1,
    isPrimary: true,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: startBox.x + startBox.width / 2,
    clientY: startBox.y + startBox.height / 2,
  });
  await expect(page.getByTestId('cut-status')).toContainText('its start stays where it is');
  expect(Math.round(await width(first))).toBe(Math.round(before[0]!));
  expect(Math.round(await width(second))).toBe(Math.round(before[1]!));
  await expect(page.getByTestId('cut-undo')).toBeDisabled();

  // Their other edges trim as before: the second clip's end.
  await dragBy(page.getByTestId('cut-timeline-trim-end-scenes:ct-b'), -30);
  await expect.poll(async () => width(second), { timeout: 10_000 }).toBeLessThan(before[1]! - 3);
  await expect(page.getByTestId('cut-undo')).toBeEnabled();
});

// The render queue runs on the server: a version lined up renders with the page closed, and a
// page opened later shows it ready to download (skipped without ffmpeg).
test('render queue: a version renders on the server with the page closed', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const info = await apiGet(page.request, '/api/film/assemble');
  test.skip(!((await info.json()) as { available?: boolean }).available, 'no ffmpeg on this server');
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-options').click();
  // The queue folds away while it's empty.
  await page.getByTestId('cut-render-queue').locator('summary').click();
  await expect(page.getByTestId('cut-queue-review')).toBeEnabled({ timeout: 30_000 });
  await page.getByTestId('cut-queue-review').click();
  await expect(page.getByTestId('cut-status')).toContainText('page can be closed', {
    timeout: 60_000,
  });
  const queued = (await (await apiGet(page.request, '/api/cut/renders')).json()) as {
    renders: Array<{ id: string; label: string; status: string; filename: string }>;
  };
  const mine = queued.renders.find(entry => entry.label === 'Review copy');
  expect(mine).toBeTruthy();
  expect(mine!.filename).toMatch(/^rae-film-/);
  await page.close();

  // Nobody watching: the server renders it.
  const later = await browser.newPage();
  await isolateServerStorage(later);
  await ensureAuthenticated(later);
  await expect
    .poll(
      async () => {
        const list = (await (await later.request.get('/api/cut/renders')).json()) as {
          renders: Array<{ id: string; status: string; error?: string }>;
        };
        const entry = list.renders.find(item => item.id === mine!.id);
        return entry?.status === 'error' ? `error: ${entry.error}` : entry?.status;
      },
      { timeout: 180_000, intervals: [1000] }
    )
    .toBe('done');

  // Cut opened again: ready, with how long it is kept and a download.
  await seed(later, false);
  await gotoStable(later, '/cut');
  await dismissBlockingOverlays(later);
  await later.getByTestId('cut-tab-options').click();
  const item = later.getByTestId('cut-queue-item').filter({ hasText: 'Review copy' });
  await expect(item).toHaveAttribute('data-status', 'done', { timeout: 30_000 });
  await expect(item.getByTestId('cut-queue-progress')).toContainText('kept until');
  const file = await apiGet(
    later.request,
    (await item.getByTestId('cut-queue-download').getAttribute('href'))!
  );
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toBe('video/mp4');
  expect(file.headers()['content-disposition']).toContain(`${mine!.filename}.mp4`);
  expect((await file.body()).byteLength).toBeGreaterThan(1000);

  // Remove asks first (the file can't be put back); Escape and Cancel keep it, file and all.
  const question = later.getByTestId('cut-queue-remove-question');
  await item.getByTestId('cut-queue-remove').click();
  await expect(question).toContainText(`delete its file (${mine!.filename}.mp4`);
  await later.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await item.getByTestId('cut-queue-remove').click();
  await later.getByTestId('confirm-dialog-cancel').click();
  await expect(question).toHaveCount(0);
  await expect(item).toHaveCount(1);
  expect(
    (await apiGet(later.request, `/api/cut/renders?id=${mine!.id}&download=film`)).status()
  ).toBe(200);

  // Confirmed: the file goes with it.
  await item.getByTestId('cut-queue-remove').click();
  await later.getByTestId('confirm-dialog-confirm').click();
  await expect(item).toHaveCount(0);
  expect(
    (await apiGet(later.request, `/api/cut/renders?id=${mine!.id}&download=film`)).status()
  ).toBe(404);
  await later.close();
});

// Stage 1, item 5: a finished film keeps the job that made it, beside it on the server, and can be
// made again from it (lined up in the render queue). Skipped without ffmpeg.
test('a film kept on the Cast keeps the job that made it, and is rebuilt from it', async ({ page }) => {
  test.setTimeout(240_000);
  const info = await page.request.get('/api/film/assemble');
  test.skip(!((await info.json()) as { available?: boolean }).available, 'no ffmpeg on this server');
  const entryId = crypto.randomUUID();
  const start = await page.request.post('/api/film/assemble', {
    data: {
      shots: [{ url: thumb, title: 'One', kind: 'still', holdSec: 1.5 }],
      resolution: '720p',
      keepAs: { entryId, filename: 'e2e-film.mp4', prompt: 'Assembled film · e2e', tool: 'cut' },
    },
  });
  expect(start.status()).toBe(202);
  const { job } = (await start.json()) as { job: { id: string } };
  let kept: { entryId?: string; cutJobPath?: string } | undefined;
  await expect
    .poll(
      async () => {
        const status = (await (await page.request.get(`/api/film/assemble?jobId=${job.id}`)).json()) as {
          job?: { status?: string; error?: string; kept?: typeof kept };
        };
        kept = status.job?.kept;
        return status.job?.status === 'error' ? `error: ${status.job.error}` : status.job?.status;
      },
      { timeout: 120_000, intervals: [1000] }
    )
    .toBe('completed');
  expect(kept?.entryId).toBe(entryId);
  expect(kept?.cutJobPath).toMatch(new RegExp(`^gallery-media/[^/]+/${entryId}/cut-job\\.json$`));

  // Rebuilt from the kept job: lined up in the render queue, and it renders.
  const again = await page.request.post('/api/cut/renders', {
    data: { rebuild: { entryId }, filename: 'e2e-film-rebuilt' },
  });
  expect(again.status()).toBe(202);
  const { render } = (await again.json()) as { render: { id: string; label: string } };
  expect(render.label).toBe('Film, rebuilt');
  await expect
    .poll(
      async () => {
        const list = (await (await page.request.get('/api/cut/renders')).json()) as {
          renders: Array<{ id: string; status: string; error?: string; hasJob?: boolean }>;
        };
        const entry = list.renders.find(item => item.id === render.id);
        return entry?.status === 'error' ? `error: ${entry.error}` : `${entry?.status}:${entry?.hasJob}`;
      },
      { timeout: 180_000, intervals: [1000] }
    )
    .toBe('done:true');
  // A film without a kept job can't be rebuilt.
  const none = await page.request.post('/api/cut/renders', {
    data: { rebuild: { entryId: crypto.randomUUID() } },
  });
  expect(none.status()).toBe(404);
  expect((await page.request.delete(`/api/cut/renders?id=${render.id}`)).status()).toBe(200);
});

// The delete rule (owner, 2026-12-11): a finished render's files can't be put back, so Remove and
// Clear finished ask first, naming the file, its size and the stems, in the danger tone with
// Cancel focused. Escape and Cancel delete nothing. A waiting or failed render has no file and
// leaves at once. The queue is the server's, stood in for here (no ffmpeg needed).
test('render queue: Remove and Clear finished ask before deleting files, in the danger style', async ({
  page,
}) => {
  const now = Date.now();
  const entry = (id: string, over: Record<string, unknown>) => ({
    id,
    label: 'Review copy',
    filename: 'rae-film-2026-12-11',
    status: 'done',
    ratio: 1,
    progress: '',
    createdAt: now - 60_000,
    finishedAt: now - 30_000,
    extension: 'mp4',
    ...over,
  });
  let renders = [
    entry('rdone00001', { byteLength: 412e6, hasStems: true }),
    entry('rdone00002', {
      label: 'ProRes master',
      extension: 'mov',
      byteLength: 0.8e9,
      // What the encode's sound-only raise did (#313), as an in-page render says it.
      progress: 'raised 1 sound-only line to sit just under the spoken lines (−14.0 LUFS); 1 not raised: 1 too quiet',
    }),
    entry('rfail00001', { label: 'Vertical social', status: 'error', error: 'The encode failed.' }),
    entry('rwait00001', { label: 'Audio-described', status: 'waiting', ratio: 0 }),
  ];
  const deleted: string[] = [];
  await page.route('**/api/cut/renders**', async route => {
    const request = route.request();
    const id = new URL(request.url()).searchParams.get('id');
    if (request.method() === 'DELETE' && id) {
      deleted.push(id);
      renders = renders.filter(item => item.id !== id);
      return route.fulfill({ json: { ok: true } });
    }
    if (request.method() === 'GET' && !id) {
      return route.fulfill({ json: { renders, keepMs: 7 * 864e5 } });
    }
    return route.fallback();
  });
  await seed(page, false);
  await gotoStable(page, '/cut');
  await dismissBlockingOverlays(page);
  await page.getByTestId('cut-tab-options').click();
  const queue = page.getByTestId('cut-render-queue');
  const row = (label: string) => queue.getByTestId('cut-queue-item').filter({ hasText: label });
  await expect(row('Review copy')).toHaveAttribute('data-status', 'done', { timeout: 30_000 });
  // A finished render shows what the sound-only raise did; one with nothing to say shows nothing.
  await expect(row('ProRes master').getByTestId('cut-queue-sound-note')).toContainText(
    '1 not raised: 1 too quiet'
  );
  await expect(row('Review copy').getByTestId('cut-queue-sound-note')).toHaveCount(0);

  // Styles: the deleting buttons are danger-styled, apart from the routine links and add buttons.
  const remove = row('Review copy').getByTestId('cut-queue-remove');
  await expect(remove).toHaveClass(/ui-btn-danger-text/);
  await expect(remove).toHaveText('Remove…');
  await expect(queue.getByTestId('cut-queue-clear')).toHaveClass(/ui-btn-danger-text/);
  await expect(queue.getByTestId('cut-queue-clear')).toHaveText('Clear finished…');
  await expect(row('Review copy').getByTestId('cut-queue-download')).not.toHaveClass(/danger/);
  await expect(queue.getByTestId('cut-queue-review')).not.toHaveClass(/danger/);

  // Remove: the question names the file, its size and the stems; Cancel is focused.
  const question = page.getByTestId('cut-queue-remove-question');
  await remove.click();
  await expect(question).toContainText(
    'Remove this render and delete its file (rae-film-2026-12-11.mp4, 412 MB) and its stems?'
  );
  await expect(question).toContainText('Your cut stays; you can render it again as it is now.');
  await expect(question).not.toContainText(/are you sure/i);
  await expect(page.getByTestId('confirm-dialog-cancel')).toBeFocused();
  // The last button of the step is danger, never primary or secondary.
  await expect(page.getByTestId('confirm-dialog-confirm')).toHaveClass(/ui-btn-danger/);
  await expect(page.getByTestId('confirm-dialog-confirm')).toHaveText('Delete');
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await remove.click();
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(question).toHaveCount(0);
  expect(deleted).toEqual([]);
  await expect(row('Review copy')).toHaveCount(1);
  await remove.click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(row('Review copy')).toHaveCount(0);
  expect(deleted).toEqual(['rdone00001']);

  // A failed or waiting render has no file: it leaves at once, unasked.
  await row('Vertical social').getByTestId('cut-queue-remove').click();
  await expect(row('Vertical social')).toHaveCount(0);
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  expect(deleted).toEqual(['rdone00001', 'rfail00001']);
  renders.push(entry('rfail00002', { label: 'Vertical social', status: 'error' }));

  // Clear finished: counted, with the size; Escape deletes nothing, confirm deletes the counted ones.
  // (The waiting render keeps the page reading the queue every 2 s.)
  await expect(row('Vertical social')).toHaveCount(1, { timeout: 30_000 });
  const clearQuestion = page.getByTestId('cut-queue-clear-question');
  await queue.getByTestId('cut-queue-clear').click();
  await expect(clearQuestion).toContainText('Delete 1 finished render and its file (800 MB)?');
  await expect(clearQuestion).toContainText(
    'Your cut stays; you can render it again as it is now. The failed render goes too; it has no file.'
  );
  await page.keyboard.press('Escape');
  await expect(clearQuestion).toHaveCount(0);
  expect(deleted).toEqual(['rdone00001', 'rfail00001']);
  await queue.getByTestId('cut-queue-clear').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(row('ProRes master')).toHaveCount(0);
  await expect(row('Vertical social')).toHaveCount(0);
  expect([...deleted].sort()).toEqual(['rdone00001', 'rdone00002', 'rfail00001', 'rfail00002']);
  await expect(row('Audio-described')).toHaveCount(1);
});

// Stage 1, narration lines: a line Cut needs is read by the server's job and kept there under the
// same key as this browser's cache, and asked there first — so another browser (nothing in its cache) cuts the
// film with the same read, without reading the line again.
test('a line read for a cut is kept on the server: another browser cuts with the same read', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  // Unique per run: the e2e server's data folder is shared by every spec.
  const line = `The sea was calm that night (${Date.now()}).`;
  const key = `narration:woman:${line}`;
  const cutIn = async (tab: import('@playwright/test').Page, reads: string) => {
    await seedSettingsCacheOnNextLoad(tab, {
      shared: { activeCharacterId: CAST },
      characters: {
        version: 1,
        characters: [{ id: CAST, name: 'Rae', version: 1, updatedAt: Date.now() }],
        removedIds: [],
      },
      tools: {
        roleplay: {
          story: [
            {
              id: 'beat-calm',
              at: 1,
              title: 'The calm',
              text: 'Rae looks out to sea.',
              narration: line,
              stillStatus: 'completed',
              imageUrl: thumb,
            },
          ],
        },
      },
    });
    const asked: string[] = [];
    await routeNarration(tab, ({ body, from }) => {
      if (body.line === line) asked.push(from);
      return { json: { url: reads, seconds: 2 } };
    });
    let cut: unknown = null;
    await tab.route('**/api/film/assemble', route => {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { ok: true, available: true, encoder: 'ffmpeg' } });
      }
      cut = route.request().postDataJSON();
      return route.fulfill({ status: 503, json: { error: 'e2e: no encode' } });
    });
    await gotoStable(tab, '/cut');
    await dismissBlockingOverlays(tab);
    await expect(tab.getByTestId('cut-source-story')).toContainText('Story · 1 shot', {
      timeout: 30_000,
    });
    await tab.getByTestId('cut-film').first().click();
    await expect
      .poll(
        async () => {
          for (const id of ['confirm-dialog-confirm', 'cut-problems-cut-anyway']) {
            const anyway = tab.getByTestId(id);
            if (await anyway.isVisible().catch(() => false)) await anyway.click();
          }
          return cut !== null;
        },
        { timeout: 120_000 }
      )
      .toBe(true);
    return { asked, cut: JSON.stringify(cut) };
  };

  const first = await cutIn(page, '/e2e-read-first.wav');
  // Read once, by the server's job (the page could close while it reads).
  expect(first.asked).toEqual(['server']);
  expect(first.cut).toContain('/e2e-read-first.wav');
  // Kept on the server under the browser cache's key.
  await expect
    .poll(async () => {
      const answer = await page.request.post('/api/film/read-lines', { data: { keys: [key] } });
      return ((await answer.json()) as { lines?: Record<string, string> }).lines?.[key];
    })
    .toBe('/e2e-read-first.wav');

  // Another browser: its cache is empty, the server's read is used — the film plays the same line.
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    await isolateServerStorage(other);
    await ensureAuthenticated(other);
    const second = await cutIn(other, '/e2e-read-again.wav');
    expect(second.asked).toHaveLength(0);
    expect(second.cut).toContain('/e2e-read-first.wav');
    expect(second.cut).not.toContain('/e2e-read-again.wav');
  } finally {
    await context.close();
  }
});
