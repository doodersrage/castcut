import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cast bible (UI round 2, item 4, 2026-12-18): each section is one line with its summary, closed
 * until opened; the jump row stays under the Cast tabs while the page scrolls, opens the section
 * it jumps to, and never sits on top of the tabs (one row on a desk, two on a phone).
 */

const now = Date.now();
const LEAD = 'e2e-bible-lead';
const FRIEND = 'e2e-bible-friend';
const FRIEND_BIBLE = {
  look: 'ink-stained coat\n\ngold-rim glasses',
  personality: 'First line.\n\nSecond paragraph.\nThird line.',
};
const FRIEND_PHRASE = 'notes first,\nthen tea';
const CHARACTERS = {
  version: 1,
  characters: [
    {
      id: LEAD,
      name: 'Bible Lead',
      version: 1,
      updatedAt: now,
      descriptor: 'a tall woman in her forties with short grey hair',
      marks: [{ id: 'm1', what: 'thin scar', where: 'face' }],
    },
    // A second Cast member, so "People in their life" is shown too.
    {
      id: FRIEND,
      name: 'Bible Friend',
      version: 1,
      updatedAt: now - 1000,
      bio: { name: 'Bible Friend', ...FRIEND_BIBLE, catchphrase: FRIEND_PHRASE },
    },
  ],
  removedIds: [],
};

const SECTIONS = [
  'cast-bible-appearance',
  'cast-bible-marks',
  'cast-bible-places',
  'cast-bible-props',
  'cast-bible-voice',
  'cast-bible-speech',
  'cast-bible-relationships',
  'cast-bible-persona',
  'cast-bible-bible',
] as const;

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
  // Once: a reload keeps the open/closed state the page saved.
  await seedSettingsCacheOnNextLoad(
    page,
    { shared: { activeCharacterId: LEAD }, characters: CHARACTERS },
    { once: true }
  );
});

async function openBible(page: Page): Promise<void> {
  await dismissBlockingOverlays(page);
  const tab = page.getByRole('tab', { name: 'Character bible' });
  await expect(tab).toBeVisible({ timeout: 30_000 });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('cast-bible-jump')).toBeVisible();
}

const section = (page: Page, id: (typeof SECTIONS)[number]) => page.getByTestId(`${id}-collapsible`);

/** The Cast tabs' and the jump row's boxes, as the page shows them now. */
async function stickyBoxes(page: Page) {
  return page.evaluate(() => {
    // `stickTop`: where the element sticks (its computed `top`); at that top, it is stuck.
    const box = (el: Element | null) => {
      const rect = el?.getBoundingClientRect();
      if (!el || !rect) return null;
      const stickTop = Number.parseFloat(getComputedStyle(el).top);
      return { top: rect.top, bottom: rect.bottom, height: rect.height, stickTop };
    };
    return {
      tabs: box(document.querySelector('.cast-tabs')),
      jump: box(document.querySelector('[data-testid="cast-bible-jump-bar"]')),
      scrollY: window.scrollY,
    };
  });
}

test('every section starts closed, showing its one-line summary', async ({ page }) => {
  await gotoStable(page, `/characters/${LEAD}`);
  await openBible(page);
  for (const id of SECTIONS) {
    await expect(section(page, id)).toBeVisible();
    await expect(section(page, id)).not.toHaveAttribute('open', /.*/);
  }
  await expect(section(page, 'cast-bible-appearance')).toContainText(
    'a tall woman in her forties with short grey hair'
  );
  await expect(section(page, 'cast-bible-marks')).toContainText('1 mark · thin scar');
  await expect(section(page, 'cast-bible-places')).toContainText(/Home: .+ · Work: .+/);
  // An empty section says "None yet", the same everywhere.
  for (const id of ['cast-bible-props', 'cast-bible-voice', 'cast-bible-persona'] as const) {
    await expect(section(page, id)).toContainText('None yet');
  }
  // The section's own body is not shown while closed.
  await expect(page.getByTestId('cast-voice-section')).toBeHidden();
});

test('a jump link opens its section and brings it into view, below the jump row', async ({
  page,
}) => {
  await gotoStable(page, `/characters/${LEAD}`);
  await openBible(page);
  await page.getByTestId('cast-bible-jump-persona').click();
  await expect(section(page, 'cast-bible-persona')).toHaveAttribute('open', '');
  await expect(section(page, 'cast-bible-persona')).toBeInViewport();
  // Only the one jumped to opens.
  await expect(section(page, 'cast-bible-voice')).not.toHaveAttribute('open', /.*/);
  // Its heading is not under the jump row (or the tabs above it).
  await expect
    .poll(async () => {
      const { jump } = await stickyBoxes(page);
      const heading = await section(page, 'cast-bible-persona').locator('summary').boundingBox();
      return jump && heading ? heading.y >= jump.bottom - 1 : false;
    })
    .toBe(true);
  // Each heading shows once: the section's own title is not repeated inside it.
  await expect(section(page, 'cast-bible-persona').getByText('Part', { exact: true })).toHaveCount(1);
});

/** The stored open/closed map (IndexedDB `kv`, key comfy-collapsible-open-v1), read-only. */
async function storedFolds(page: Page): Promise<Record<string, boolean>> {
  return page.evaluate(
    () =>
      new Promise<Record<string, boolean>>(resolve => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => resolve({});
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve({});
            return;
          }
          const read = db.transaction('kv', 'readonly').objectStore('kv').get('comfy-collapsible-open-v1');
          read.onsuccess = () => {
            db.close();
            resolve((read.result?.value as Record<string, boolean>) ?? {});
          };
          read.onerror = () => {
            db.close();
            resolve({});
          };
        };
      })
  );
}

test('open and closed sections stay that way after a reload', async ({ page }) => {
  await gotoStable(page, `/characters/${LEAD}`);
  await openBible(page);
  await page.getByTestId('cast-bible-jump-voice').click();
  await expect(section(page, 'cast-bible-voice')).toHaveAttribute('open', '');
  await section(page, 'cast-bible-marks').locator('summary').click();
  await expect(section(page, 'cast-bible-marks')).toHaveAttribute('open', '');
  await section(page, 'cast-bible-marks').locator('summary').click();
  await expect(section(page, 'cast-bible-marks')).not.toHaveAttribute('open', /.*/);
  // Saves are written a moment later (browser-storage's short debounce): reload once they are.
  await expect
    .poll(async () => {
      const folds = await storedFolds(page);
      return [folds['cast-bible-voice'], folds['cast-bible-marks']];
    })
    .toEqual([true, false]);

  await page.reload();
  await openBible(page);
  await expect(section(page, 'cast-bible-voice')).toHaveAttribute('open', '', { timeout: 10_000 });
  await expect(section(page, 'cast-bible-marks')).not.toHaveAttribute('open', /.*/);
  await expect(section(page, 'cast-bible-appearance')).not.toHaveAttribute('open', /.*/);
});

test('a section toggled just before a reload stays as it was left (#561)', async ({ page }) => {
  await gotoStable(page, `/characters/${LEAD}`);
  await openBible(page);
  const marks = section(page, 'cast-bible-marks');
  await marks.locator('summary').click();
  // The earlier state is saved for good, so losing the last toggle would bring it back.
  await expect.poll(async () => (await storedFolds(page))['cast-bible-marks']).toBe(true);
  await marks.locator('summary').click();
  await expect(marks).not.toHaveAttribute('open', /.*/);
  await page.reload();
  await openBible(page);
  // The page's own save, read back: the closed state is what is stored.
  await expect.poll(async () => (await storedFolds(page))['cast-bible-marks']).toBe(false);
  await expect(marks).not.toHaveAttribute('open', /.*/);
});

for (const size of [
  { name: 'desk', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
  // Narrow enough that the Cast tabs take two rows.
  { name: 'small phone', width: 360, height: 800 },
]) {
  test(`${size.name} (${size.width} px): the stuck jump row stays below the Cast tabs`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await gotoStable(page, `/characters/${LEAD}`);
    await openBible(page);
    // Open a few sections so the page is long enough to scroll well past the tabs.
    for (const id of ['appearance', 'marks', 'places', 'voice', 'bible'] as const) {
      await page.getByTestId(`cast-bible-jump-${id}`).click();
      await expect(section(page, `cast-bible-${id}`)).toHaveAttribute('open', '');
    }
    // Scroll past where the tabs sit on the page (below the profile header), so both stick.
    const { tabsAt, maxScroll } = await page.evaluate(() => ({
      tabsAt: document.querySelector('.cast-tabs')!.getBoundingClientRect().top + window.scrollY,
      maxScroll: document.documentElement.scrollHeight - window.innerHeight,
    }));
    expect(maxScroll).toBeGreaterThan(tabsAt + 300);
    for (const by of [tabsAt + 300, Math.min(tabsAt + 1200, maxScroll)].map(Math.round)) {
      await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), by);
      await expect
        .poll(async () => {
          const { tabs, jump, scrollY } = await stickyBoxes(page);
          if (!tabs || !jump || scrollY < by - 1) return 'not scrolled yet';
          // Both are stuck: each sits at its own sticky top, not where the page put it.
          if (Math.abs(tabs.top - tabs.stickTop) > 1) return `tabs not stuck (${tabs.top})`;
          if (Math.abs(jump.top - jump.stickTop) > 1) return `jump row not stuck (${jump.top})`;
          if (jump.top < tabs.bottom - 0.5) {
            return `overlap: tabs end at ${tabs.bottom}, jump row starts at ${jump.top}`;
          }
          return 'ok';
        })
        .toBe('ok');
    }
    // A jump lands its section just below the stuck jump row, not under either bar.
    await page.getByTestId('cast-bible-jump-persona').click();
    await expect(section(page, 'cast-bible-persona')).toHaveAttribute('open', '');
    await expect
      .poll(async () => {
        const { jump } = await stickyBoxes(page);
        const top = await section(page, 'cast-bible-persona').evaluate(
          el => el.getBoundingClientRect().top
        );
        if (!jump) return 'no jump row';
        return top >= jump.bottom - 0.5 ? 'ok' : `section at ${top}, jump row ends at ${jump.bottom}`;
      })
      .toBe('ok');
  });
}

test('Update bible keeps every line of the fields that were not edited (#646)', async ({ page }) => {
  await gotoStable(page, `/characters/${FRIEND}`);
  await openBible(page);
  await page.getByTestId('cast-bible-jump-bible').click();
  await page.getByTestId('cast-bible-edit').click();
  const bible = page.getByTestId('cast-bible-section');
  await bible.getByRole('textbox', { name: 'How they look', exact: true }).fill('a red coat\n\na hat');
  await bible.getByRole('button', { name: 'Update bible' }).click();
  const expected = `Bible Friend\na red coat\n\na hat\n${FRIEND_BIBLE.personality}\nCatchphrase: ${FRIEND_PHRASE}`;
  const text = () => page.getByTestId('cast-bible-preview').evaluate(el => el.textContent);
  await expect.poll(text).toBe(expected);
  // And still after a reload: it is what was saved, not only what the page shows.
  await page.reload();
  await openBible(page);
  await page.getByTestId('cast-bible-jump-bible').click();
  await expect.poll(text).toBe(expected);
});

test('a pasted bible says which lines it left out, until the next save (#650)', async ({ page }) => {
  await gotoStable(page, `/characters/${FRIEND}`);
  await openBible(page);
  await page.getByTestId('cast-bible-jump-bible').click();
  await page.getByTestId('cast-bible-edit').click();
  const bible = page.getByTestId('cast-bible-section');
  await bible.getByText('Or paste a whole bible…').click();
  await bible
    .getByRole('textbox', { name: 'Paste a bible' })
    .fill(
      'Here is the bible:\n\n- **Name:** Bible Friend\n- Age: 32\n- **Look:** a red coat\n- **Personality:** dry'
    );
  await bible.getByRole('button', { name: 'Use pasted bible' }).click();
  const text = () => page.getByTestId('cast-bible-preview').evaluate(el => el.textContent);
  await expect.poll(text).toBe('Bible Friend\na red coat\ndry\n- Age: 32');
  const leftOut = page.getByTestId('cast-bible-left-out');
  await expect(leftOut).toContainText('Left out of the bible.');
  await expect(leftOut.getByRole('listitem')).toHaveText(['Here is the bible:']);
  // The catchphrase box takes more than one line, and the next save clears the note.
  await page.getByTestId('cast-bible-edit').click();
  await bible
    .getByRole('textbox', { name: 'Catchphrase (optional)' })
    .fill('notes first,\nthen tea');
  await bible.getByRole('button', { name: 'Update bible' }).click();
  await expect.poll(text).toContain('Catchphrase: notes first,\nthen tea');
  await expect(leftOut).toHaveCount(0);
});

test('a paste that changes the name says so, and puts the old one back (#730)', async ({ page }) => {
  await gotoStable(page, `/characters/${FRIEND}`);
  await openBible(page);
  await page.getByTestId('cast-bible-jump-bible').click();
  await page.getByTestId('cast-bible-edit').click();
  const bible = page.getByTestId('cast-bible-section');
  await bible.getByText('Or paste a whole bible…').click();
  await bible
    .getByRole('textbox', { name: 'Paste a bible' })
    .fill('The Night Keeper\n\nLook: a red coat\nPersonality: dry');
  await bible.getByRole('button', { name: 'Use pasted bible' }).click();
  const status = page.getByTestId('cast-bible-status');
  await expect(status).toContainText(
    'The name changed from “Bible Friend” to “The Night Keeper”.'
  );
  await bible.getByRole('button', { name: 'Put back “Bible Friend”' }).click();
  await expect(status).toHaveText('The name is “Bible Friend” again. The rest of the bible is kept.');
  await expect(status).toBeFocused();
  const text = () => page.getByTestId('cast-bible-preview').evaluate(el => el.textContent);
  await expect.poll(text).toBe('Bible Friend\na red coat\ndry');
  await expect(page.getByTestId('cast-bible-name-back')).toHaveCount(0);
});

test('a rewrite that changes the name says so, and puts the old one back (#743)', async ({
  page,
}) => {
  await page.route('**/api/roleplay', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        provider: 'llm',
        bio: {
          name: 'Another Name',
          look: 'a blue scarf',
          personality: 'Warm.',
        },
      }),
    })
  );
  await gotoStable(page, `/characters/${FRIEND}`);
  await openBible(page);
  await page.getByTestId('cast-bible-jump-bible').click();
  const bible = page.getByTestId('cast-bible-section');
  await bible.getByTestId('cast-bible-rewrite').click();
  const status = page.getByTestId('cast-bible-status');
  await expect(status).toContainText('The name changed from “Bible Friend” to “Another Name”.');
  await bible.getByRole('button', { name: 'Put back “Bible Friend”' }).click();
  await expect(status).toHaveText('The name is “Bible Friend” again. The rest of the bible is kept.');
  await expect(status).toBeFocused();
  await expect(page.getByTestId('cast-bible-name-back')).toHaveCount(0);
});
