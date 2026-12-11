import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { putAppKv, seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Outfit brief item 6: before a run of two-person shots, both people's dressed plates side by
 * side, with advice when the outfits nearly match or one person is one colour head to toe. Seeded
 * data and stand-in pictures from the app's own files only — nothing is rendered, and no ComfyUI
 * is asked. The notes never block: Start the run stays as it was.
 */

const LEAD = 'e2e-two-ann';
const PARTNER = 'e2e-two-bo';
const LEAD_KIT = 'outfit-slim-fit-black-jumpsuit';
const PARTNER_KIT = 'outfit-relaxed-fit-charcoal-jumpsuit';
const LEAD_PLATE = 'e2e-two-ann-plate.png';
const LEAD_DRESS_KEY = `dress|${LEAD_PLATE}|kit:${LEAD_KIT}|black leather ankle boots#`;

const person = (
  id: string,
  name: string,
  plate: string,
  kept: Record<string, string>
): Record<string, unknown> => ({
  id,
  name,
  version: 1,
  updatedAt: Date.now(),
  descriptor: `a ${id === LEAD ? 'woman' : 'man'} in their thirties`,
  traits: { sex: id === LEAD ? 'woman' : 'man' },
  activeLookId: `${id}-look`,
  reference: { originalFilename: plate, originalUrl: '/icon.svg' },
  looks: [
    {
      id: `${id}-look`,
      name: 'Main',
      createdAt: 1,
      reference: { originalFilename: plate, originalUrl: '/icon.svg' },
      lockedWardrobeId: kept.wardrobeId,
      keptOutfit: kept,
    },
  ],
});

const characters = {
  version: 1,
  characters: [
    // Black jumpsuit, black boots: one colour head to toe. Her kept try-on is in the store.
    person(LEAD, 'Ann', LEAD_PLATE, {
      wardrobeId: LEAD_KIT,
      footwear: 'black leather ankle boots',
      dressPlateKey: LEAD_DRESS_KEY,
    }),
    // A charcoal jumpsuit (charcoal reads as black): nearly Ann's outfit. No dressed plate kept.
    person(PARTNER, 'Bo', 'e2e-two-bo-plate.png', {
      wardrobeId: PARTNER_KIT,
      footwear: 'white low-top sneakers',
    }),
  ],
  removedIds: [],
};

const dressPlates = [
  {
    key: LEAD_DRESS_KEY,
    filename: 'e2e-two-ann-dressed.png',
    // A stand-in picture the app already serves.
    imageUrl: '/brand-mark.svg',
    at: Date.now(),
    engine: 'qwen-image-edit-2511',
  },
];

const shot = (id: string, name: string, duo: boolean, at: number) => ({
  id,
  castId: LEAD,
  name,
  slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
  dayMood: 'everyday',
  ...(duo ? { partnerCharacterId: PARTNER, allowCompanions: true } : {}),
  takes: [],
  createdAt: at,
  updatedAt: at,
});

/** Settings, the Cast and the dressed-plate store, written before the app's first load. */
async function seed(page: Page) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: LEAD, lockedWardrobeId: LEAD_KIT },
      characters,
      tools: {
        day: { partnerCharacterId: PARTNER, allowCompanions: true, dayMood: 'everyday' },
        scene: {
          isolateSubject: false,
          scenes: [shot('two-duo', 'Coffee for two', true, 3), shot('two-solo', 'Alone', false, 4)],
          activeSceneId: 'two-solo',
          stillsCharacterId: LEAD,
          dayMood: 'everyday',
          run: {
            id: 'run-two',
            castId: LEAD,
            label: 'Two people',
            items: [
              { sceneId: 'two-duo', include: true },
              { sceneId: 'two-solo', include: true },
            ],
            maxTakes: 4,
            maxMinutes: 30,
            skipKept: true,
            onServer: true,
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
  // The dressed-plate store is its own browser key: written from a static page, before the app.
  await page.goto('/manifest.json');
  await putAppKv(page, { 'dress-plates': dressPlates });
  await page.evaluate(entries => {
    window.localStorage.setItem('dress-plates', JSON.stringify(entries));
  }, dressPlates);
}

/** The pair's plates, words and notes, as the seed has them. */
async function expectPair(page: Page, testId: string) {
  const panel = page.getByTestId(testId);
  const lead = page.getByTestId(`${testId}-lead`);
  const partner = page.getByTestId(`${testId}-partner`);
  // Ann's kept try-on, beside Bo with none: said, not faked.
  await expect(lead).toHaveAttribute('data-plate', 'yes');
  await expect(page.getByTestId(`${testId}-lead-plate`)).toHaveAttribute('src', '/brand-mark.svg');
  await expect(partner).toHaveAttribute('data-plate', 'no');
  await expect(page.getByTestId(`${testId}-partner-plate`)).toHaveCount(0);
  await expect(page.getByTestId(`${testId}-partner-no-plate`)).toHaveText('No dressed plate yet');
  await expect(page.getByTestId(`${testId}-lead-words`)).toContainText(/black jumpsuit/i);
  await expect(page.getByTestId(`${testId}-partner-words`)).toContainText(/charcoal jumpsuit/i);
  // The two notes: near-identical outfits, and Ann in black head to toe.
  const notes = page.getByTestId(`${testId}-note`);
  await expect(notes).toHaveCount(2);
  await expect(notes.nth(0)).toHaveAttribute('data-kind', 'near-identical');
  await expect(notes.nth(0)).toContainText('Ann and Bo are both in black jumpsuits');
  await expect(notes.nth(1)).toHaveAttribute('data-kind', 'one-colour');
  await expect(notes.nth(1)).toContainText('Ann is black from head to toe');
  await expect(panel).toContainText('Advice only');
}

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

test('desk: Script’s run and Short show both dressed plates and the outfit notes', async ({
  page,
}) => {
  await seed(page);
  await gotoStable(page, `/script?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('scene-run-state')).toContainText('Ready · 0 of 2 done', {
    timeout: 60_000,
  });
  const panel = page.getByTestId('two-people-outfits');
  // Open on the desk; one pair, for the run's one two-person shot.
  await expect(panel).toHaveAttribute('open', '');
  await expect(page.getByTestId('two-people-outfits-summary')).toContainText(
    'Who wears what: Ann and Bo · 1 two-person shot · 2 notes'
  );
  await expectPair(page, 'two-people-outfits');
  // Advice only: the run can start as before.
  await expect(page.getByTestId('scene-run-start')).toBeEnabled();

  // Short, before Render the short: the same pair from the Day's partner.
  await gotoStable(page, `/day?character=${LEAD}`);
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('day-short-panel')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('short-two-people')).toHaveAttribute('open', '');
  await expectPair(page, 'short-two-people');
  await expect(page.getByTestId('day-make-short')).toBeEnabled();
});

test('phone: the pair starts folded on Shot’s run and on Short, and opens', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  try {
    await isolateServerStorage(page);
    await ensureAuthenticated(page);
    await seed(page);
    await gotoStable(page, `/m/scene?character=${LEAD}`);
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('scene-run-state')).toContainText('Ready · 0 of 2 done', {
      timeout: 60_000,
    });
    const panel = page.getByTestId('two-people-outfits');
    // Folded: the heading says there is advice in it.
    await expect(panel).not.toHaveAttribute('open', '');
    await expect(page.getByTestId('two-people-outfits-summary')).toContainText('2 notes');
    await expect(page.getByTestId('two-people-outfits-note').first()).toBeHidden();
    await page.getByTestId('two-people-outfits-summary').click();
    await expect(panel).toHaveAttribute('open', '');
    await expectPair(page, 'two-people-outfits');
    // The two plates side by side fit the phone.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
    ).toBe(true);

    await gotoStable(page, `/m/day?character=${LEAD}`);
    await dismissBlockingOverlays(page);
    const short = page.getByTestId('short-two-people');
    await expect(short).toBeAttached({ timeout: 60_000 });
    await expect(short).not.toHaveAttribute('open', '');
    await page.getByTestId('short-two-people-summary').click();
    await expect(short).toHaveAttribute('open', '');
    await expectPair(page, 'short-two-people');
  } finally {
    await context.close();
  }
});
