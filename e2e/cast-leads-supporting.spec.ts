import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Leads and supporting parts (Cast brief item 5): parts made Cast from a script's Who's who are
 * supporting. The Cast grid shows the leads (records with no role are leads), with Supporting and
 * In this film filters and Make a lead; Cast pickers list the leads, then the film's supporting
 * parts. On desk and phone.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const now = Date.now();
const cast = [
  // Made before roles: no castRole at all — a lead.
  { id: 'e2e-role-nora', name: 'Nora Lead', version: 1, updatedAt: now },
  { id: 'e2e-role-sam', name: 'Sam Lead', version: 1, updatedAt: now - 1000 },
  {
    id: 'e2e-role-tommy',
    name: 'Tommy Part',
    version: 1,
    updatedAt: now - 2000,
    castRole: 'supporting',
    sourceScript: { scriptId: 'e2e-script-cafe', castId: 'e2e-role-nora', name: 'Cafe' },
  },
  {
    id: 'e2e-role-mira',
    name: 'Mira Part',
    version: 1,
    updatedAt: now - 3000,
    castRole: 'supporting',
    sourceScript: { scriptId: 'e2e-script-gym', castId: 'e2e-role-sam', name: 'Gym' },
  },
];

async function seedCast(page: Page, extra: { tools?: Record<string, unknown> } = {}) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: 'e2e-role-nora' },
      characters: { version: 1, characters: cast, removedIds: [] },
      ...extra,
    },
    // A reload keeps what the page saved (Make a lead).
    { once: true }
  );
}

const cards = (page: Page) => page.locator('[data-testid^="cast-roster-card-"]');

async function storedRole(page: Page, id: string): Promise<string | null> {
  return page.evaluate(castId => {
    const raw = window.localStorage.getItem('comfy-prompt-characters-v1');
    const list = raw
      ? (JSON.parse(raw) as { characters: Array<{ id: string; castRole?: string }> }).characters
      : [];
    return list.find(entry => entry.id === castId)?.castRole ?? null;
  }, id);
}

for (const device of ['desk', 'phone'] as const) {
  test(`${device}: the Cast grid shows leads, filters Supporting and In this film, and Make a lead`, async ({
    page,
  }) => {
    if (device === 'phone') await page.setViewportSize({ width: 390, height: 844 });
    await seedCast(page);
    await gotoStable(page, '/characters');
    await dismissBlockingOverlays(page);

    // Leads by default: the two with no role; the supporting parts are a filter away.
    await expect(page.getByTestId('cast-roster-card-e2e-role-nora')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('cast-roster-card-e2e-role-sam')).toBeVisible();
    await expect(cards(page)).toHaveCount(2);
    await expect(page.getByTestId('cast-roster-view-leads')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(page.getByTestId('cast-roster-view-leads')).toHaveText('Leads · 2');
    await expect(page.getByTestId('cast-roster-view-supporting')).toHaveText('Supporting · 2');
    await expect(page.getByTestId('cast-roster-view-supporting')).toHaveAttribute(
      'aria-selected',
      'false'
    );

    // Supporting: the parts made from scripts, each saying which.
    await expect(async () => {
      await page.getByTestId('cast-roster-view-supporting').click();
      await expect(page.getByTestId('cast-roster-card-e2e-role-tommy')).toBeVisible({
        timeout: 2_000,
      });
    }).toPass({ timeout: 30_000 });
    await expect(cards(page)).toHaveCount(2);
    await expect(page.getByTestId('cast-roster-view-supporting')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(page.getByTestId('cast-roster-supporting-e2e-role-tommy')).toHaveText(
      'Supporting · from Cafe'
    );

    // In this film (Nora's, on Film): Nora and the part made from her script, not Sam's.
    await expect(page.getByTestId('cast-roster-view-film')).not.toHaveAttribute(
      'aria-disabled',
      'true'
    );
    await page.getByTestId('cast-roster-view-film').click();
    await expect(page.getByTestId('cast-roster-view-film')).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(page.getByTestId('cast-roster-card-e2e-role-nora')).toBeVisible();
    await expect(page.getByTestId('cast-roster-card-e2e-role-tommy')).toBeVisible();
    await expect(cards(page)).toHaveCount(2);
    await expect(page.getByTestId('cast-roster-search')).toHaveAttribute(
      'placeholder',
      'Search 2 people in this film'
    );

    // Make a lead: Tommy leaves Supporting and joins the leads, and it is stored.
    await page.getByTestId('cast-roster-view-supporting').click();
    await page.getByTestId('cast-roster-more-e2e-role-tommy-trigger').click();
    await page.getByTestId('cast-roster-make-lead-e2e-role-tommy').click();
    await expect(page.getByTestId('cast-roster-card-e2e-role-tommy')).toHaveCount(0);
    await expect(cards(page)).toHaveCount(1);
    await page.getByTestId('cast-roster-view-leads').click();
    await expect(page.getByTestId('cast-roster-card-e2e-role-tommy')).toBeVisible();
    await expect(cards(page)).toHaveCount(3);
    await expect.poll(() => storedRole(page, 'e2e-role-tommy'), { timeout: 15_000 }).toBe('lead');
    // Still a lead after a reload.
    await page.reload();
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('cast-roster-card-e2e-role-tommy')).toBeVisible({
      timeout: 30_000,
    });
  });

  test(`${device}: the Cast picker lists the leads, then this film's supporting parts`, async ({
    page,
  }) => {
    if (device === 'phone') await page.setViewportSize({ width: 390, height: 844 });
    await seedCast(page);
    await gotoStable(page, device === 'phone' ? '/m/fitting' : '/fitting?character=e2e-role-nora');
    await dismissBlockingOverlays(page);
    const strip = page.getByRole('radiogroup', { name: 'Active character' });
    await expect(async () => {
      await page.getByTestId('fitting-change-cast').click();
      await expect(strip.getByTestId('cast-picker-character-e2e-role-nora')).toBeVisible({
        timeout: 2_000,
      });
    }).toPass({ timeout: 30_000 });
    const order = await strip
      .locator('[data-testid^="cast-picker-character-"]')
      .evaluateAll(tiles => tiles.map(tile => tile.getAttribute('data-testid')));
    // None, the leads, then Nora's film's supporting part; Sam's film's (Mira) isn't offered.
    expect(order).toEqual([
      'cast-picker-character-none',
      'cast-picker-character-e2e-role-nora',
      'cast-picker-character-e2e-role-sam',
      'cast-picker-character-e2e-role-tommy',
    ]);
  });
}

test("Who's who lists the leads, then the open script's supporting parts", async ({ page }) => {
  const source = [
    'INT. CAFE - MORNING',
    '',
    'TOMMY',
    'You’re late.',
    '',
    'INT. CAFE - NIGHT',
    '',
    'TOMMY',
    'Closing time.',
    '',
  ].join('\n');
  await seedCast(page, {
    tools: {
      scene: {
        scripts: [
          {
            id: 'e2e-script-cafe',
            castId: 'e2e-role-nora',
            name: 'Cafe',
            source,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    },
  });
  await gotoStable(page, '/script?character=e2e-role-nora&script=e2e-script-cafe');
  await dismissBlockingOverlays(page);
  const pick = page.getByRole('combobox', { name: 'Who plays TOMMY' });
  await expect(pick).toBeVisible({ timeout: 60_000 });
  const options = await pick
    .locator('option')
    .evaluateAll(list => list.map(option => (option as HTMLOptionElement).value));
  expect(options).toEqual(['', 'e2e-role-nora', 'e2e-role-sam', 'e2e-role-tommy', 'none']);
  await expect(pick.locator('option[value="e2e-role-tommy"]')).toHaveText('Tommy Part (supporting)');
});

test('with no film open on Film, In this film is greyed and says why', async ({ page }) => {
  // Five people, so the search shows; none picked on Film.
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: '' },
      characters: {
        version: 1,
        characters: [
          ...cast,
          { id: 'e2e-role-ivy', name: 'Ivy Lead', version: 1, updatedAt: now - 4000 },
        ],
        removedIds: [],
      },
    },
    { once: true }
  );
  await gotoStable(page, '/characters');
  await dismissBlockingOverlays(page);
  await expect(page.getByTestId('cast-roster-card-e2e-role-nora')).toBeVisible({
    timeout: 30_000,
  });
  const film = page.getByTestId('cast-roster-view-film');
  await expect(film).toHaveAttribute('aria-disabled', 'true');
  await expect(film).toHaveAccessibleDescription('Open a film on the Film page first.');
  // The search says how many the tab holds.
  await expect(page.getByTestId('cast-roster-search')).toHaveAttribute(
    'placeholder',
    'Search 3 leads'
  );
  // A greyed tab is never picked (forced: Playwright won't click an aria-disabled control).
  await film.click({ force: true });
  await expect(film).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByTestId('cast-roster-view-leads')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('cast-roster-view-supporting').click();
  await expect(page.getByTestId('cast-roster-search')).toHaveAttribute(
    'placeholder',
    'Search 2 supporting parts'
  );
});
