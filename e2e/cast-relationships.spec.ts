import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cast brief item 2: a one-line note on a relationship, kept on both Casts, and a Cast's delete
 * that says first how many relationships go with them, then takes them off the rest of the Cast.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const VIEWPORTS = [
  { name: 'desk', size: { width: 1280, height: 900 } },
  { name: 'phone', size: { width: 390, height: 844 } },
] as const;

type StoredCast = {
  id: string;
  name: string;
  relationships?: Array<{ castId: string; kind: string; note?: string }>;
};

async function storedCast(page: Page): Promise<StoredCast[]> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem('comfy-prompt-characters-v1');
    return raw ? (JSON.parse(raw).characters as StoredCast[]) : [];
  });
}

function relationsOf(cast: StoredCast[], id: string) {
  return cast.find(member => member.id === id)?.relationships;
}

async function openBible(page: Page, id: string): Promise<void> {
  await gotoStable(page, `/characters/${id}`);
  await dismissBlockingOverlays(page);
  const tab = page.getByRole('tab', { name: 'Bible' });
  await expect(tab).toBeVisible({ timeout: 30_000 });
  // Buttons exist before hydration: click until the tab is chosen.
  await expect(async () => {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  // The bible's sections open folded (UI2 item 4): the jump row opens People in their life.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-relationships').click();
    await expect(page.getByTestId('cast-relationships-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

for (const viewport of VIEWPORTS) {
  test(`relationships (${viewport.name}): a note on one Cast's page shows on the other's`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport.size);
    const now = Date.now();
    // Saved before the note existed: kind only.
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: 'e2e-rel-ana' },
        characters: {
          version: 1,
          characters: [
            {
              id: 'e2e-rel-ana',
              name: 'Ana',
              version: 1,
              updatedAt: now,
              relationships: [{ castId: 'e2e-rel-bea', kind: 'parent' }],
            },
            {
              id: 'e2e-rel-bea',
              name: 'Bea',
              version: 1,
              updatedAt: now - 1000,
              relationships: [{ castId: 'e2e-rel-ana', kind: 'child' }],
            },
          ],
          removedIds: [],
        },
      },
      { once: true }
    );
    await openBible(page, 'e2e-rel-ana');
    const row = page.getByTestId('cast-relationship-e2e-rel-bea');
    await expect(row.getByRole('combobox')).toHaveValue('parent');
    const note = page.getByTestId('cast-relationship-note-e2e-rel-bea');
    await expect(note).toHaveValue('');
    // Typed text before hydration is wiped: fill and save until it is stored.
    await expect(async () => {
      await note.fill('Raised her alone after the move');
      await note.press('Enter');
      const cast = await storedCast(page);
      expect(relationsOf(cast, 'e2e-rel-ana')).toEqual([
        { castId: 'e2e-rel-bea', kind: 'parent', note: 'Raised her alone after the move' },
      ]);
    }).toPass({ timeout: 30_000 });
    // The mirror: Bea's record has the same note, with the other side's kind.
    expect(relationsOf(await storedCast(page), 'e2e-rel-bea')).toEqual([
      { castId: 'e2e-rel-ana', kind: 'child', note: 'Raised her alone after the move' },
    ]);

    // Bea's page shows it, and a change there reaches Ana.
    await openBible(page, 'e2e-rel-bea');
    const back = page.getByTestId('cast-relationship-note-e2e-rel-ana');
    await expect(back).toHaveValue('Raised her alone after the move');
    await back.fill('Not speaking since the wedding');
    await back.blur();
    await expect
      .poll(async () => relationsOf(await storedCast(page), 'e2e-rel-ana')?.[0]?.note)
      .toBe('Not speaking since the wedding');

    // A full 140-character note wraps and shows whole: no sideways or hidden scroll.
    const long = 'Grew up two doors apart, fell out over the bakery, and only talk at weddings now; she still keeps every letter he sent home from the coast.'.slice(0, 140);
    await back.fill(long);
    await expect(back).toHaveValue(long);
    const overflow = await back.evaluate(node => ({
      sideways: node.scrollWidth - node.clientWidth,
      hidden: node.scrollHeight - node.clientHeight,
    }));
    expect(overflow.sideways).toBeLessThanOrEqual(0);
    expect(overflow.hidden).toBeLessThanOrEqual(1);
  });

  test(`relationships (${viewport.name}): removing a Cast member says how many links go, then removes them`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport.size);
    const now = Date.now();
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: 'e2e-del-bea' },
        characters: {
          version: 1,
          characters: [
            {
              id: 'e2e-del-ana',
              name: 'Ana',
              version: 1,
              updatedAt: now,
              relationships: [
                { castId: 'e2e-del-bea', kind: 'sibling', note: 'Twins' },
                { castId: 'e2e-del-cleo', kind: 'rival' },
              ],
            },
            {
              id: 'e2e-del-bea',
              name: 'Bea',
              version: 1,
              updatedAt: now - 1000,
              relationships: [
                { castId: 'e2e-del-ana', kind: 'sibling', note: 'Twins' },
                { castId: 'e2e-del-cleo', kind: 'coworker' },
              ],
            },
            {
              id: 'e2e-del-cleo',
              name: 'Cleo',
              version: 1,
              updatedAt: now - 2000,
              relationships: [
                { castId: 'e2e-del-ana', kind: 'rival' },
                { castId: 'e2e-del-bea', kind: 'coworker' },
              ],
            },
          ],
          removedIds: [],
        },
      },
      { once: true }
    );
    await gotoStable(page, '/characters');
    await dismissBlockingOverlays(page);
    await expect(page.getByTestId('cast-roster-card-e2e-del-ana')).toBeVisible({ timeout: 30_000 });
    const remove = page.getByRole('button', { name: 'Remove from cast…' });
    await expect(async () => {
      await page.getByTestId('cast-roster-more-e2e-del-ana-trigger').click();
      await expect(remove).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await remove.click();
    // The counted Cast remove question (UI2 item 2): the links are among what goes.
    const dialog = page.getByTestId('cast-remove-question');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('2 relationships with the rest of the cast');
    // Asked first: nothing has changed yet.
    expect(relationsOf(await storedCast(page), 'e2e-del-bea')).toHaveLength(2);
    await dialog.getByTestId('confirm-dialog-confirm').click();
    await expect(page.getByTestId('cast-roster-card-e2e-del-ana')).toHaveCount(0);
    const cast = await storedCast(page);
    expect(cast.map(member => member.id).sort()).toEqual(['e2e-del-bea', 'e2e-del-cleo']);
    expect(relationsOf(cast, 'e2e-del-bea')).toEqual([{ castId: 'e2e-del-cleo', kind: 'coworker' }]);
    expect(relationsOf(cast, 'e2e-del-cleo')).toEqual([{ castId: 'e2e-del-bea', kind: 'coworker' }]);

    // From the Cast page too: Bea now has one link left, and Cancel changes nothing.
    await gotoStable(page, '/characters/e2e-del-bea');
    await dismissBlockingOverlays(page);
    const removeHere = page.getByRole('button', { name: 'Remove from cast…', exact: true });
    await expect(async () => {
      if (!(await removeHere.isVisible())) {
        await page.getByTestId('character-home-actions').locator('details > summary').click();
      }
      await removeHere.click({ timeout: 2_000 });
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(dialog).toContainText('1 relationship with the rest of the cast');
    await dialog.getByTestId('confirm-dialog-cancel').click();
    await expect(dialog).toBeHidden();
    expect(relationsOf(await storedCast(page), 'e2e-del-cleo')).toHaveLength(1);
  });
}
