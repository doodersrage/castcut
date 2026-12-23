import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Cast item 1 (2026-12-15): Bible → Who they are — for the writers. Each part saves on
 * leaving it; Suggest fills empty parts only and asks before replacing what the user wrote; a
 * personality is never replaced or cleared without a question that names it.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const personality = 'Dry, loyal, always late.';

async function openBible(page: Page, extra: Record<string, unknown> = {}) {
  await seedSettingsCacheOnNextLoad(
    page,
    {
      shared: { activeCharacterId: 'e2e-character' },
      characters: {
        version: 1,
        characters: [
          {
            id: 'e2e-character',
            name: 'Wren',
            version: 1,
            updatedAt: Date.now(),
            bio: { name: 'Wren', look: 'an ink coat', personality },
            ...extra,
          },
        ],
        removedIds: [],
      },
    },
    { once: true }
  );
  await gotoStable(page, '/characters/e2e-character');
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 30_000 });
}

test('Who they are: parts save on leaving them, survive a reload, and Clear names what goes', async ({
  page,
}) => {
  await openBible(page);
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  // Typed before hydration is wiped: type until it holds after leaving the field.
  await expect(async () => {
    await page.getByTestId('cast-character-wants').fill('To be taken seriously.');
    await page.getByTestId('cast-character-line-0').click();
    await expect(page.getByTestId('cast-character-wants')).toHaveValue('To be taken seriously.', {
      timeout: 1_000,
    });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId('cast-character-line-0').fill('Not now, I am counting.');
  await page.getByTestId('cast-character-never').click();
  await page.getByTestId('cast-character-never').fill('Lie to a child.');
  await page.getByTestId('cast-character-history').click();

  await page.reload();
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('To be taken seriously.', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('cast-character-line-0')).toHaveValue('Not now, I am counting.');
  await expect(page.getByTestId('cast-character-never')).toHaveValue('Lie to a child.');

  await page.getByTestId('cast-character-clear').click();
  await expect(page.getByTestId('cast-character-clear-list')).toContainText(
    'To be taken seriously.'
  );
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('To be taken seriously.');
  await page.getByTestId('cast-character-clear').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('');
  await expect(page.getByTestId('cast-character-line-0')).toHaveValue('');
  // The personality is the bible's: it stays.
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await page.reload();
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-character-never')).toHaveValue('', { timeout: 30_000 });
});

test('Who they are: Suggest fills empty parts and asks before replacing the personality', async ({
  page,
}) => {
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== 'character') return route.continue();
    await route.fulfill({
      json: {
        provider: 'llm',
        character: {
          personality: 'Warm and loud.',
          manner: 'talks fast',
          sampleLines: ['Right, who wants tea?'],
          history: 'Raised by her aunt.',
          wants: 'A quiet year.',
          never: 'Leaves a friend behind.',
        },
      },
    });
  });
  await openBible(page);
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-replace-list')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-character-replace-list')).toContainText(personality);
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-character-status')).toContainText('yours are kept');
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await expect(page.getByTestId('cast-bible-preview')).not.toContainText('Warm and loud.');
  await expect(page.getByTestId('cast-character-history')).toHaveValue('Raised by her aunt.');
  await expect(page.getByTestId('cast-character-line-0')).toHaveValue('Right, who wants tea?');
  // The manner is How they talk's: Suggest reads it, never writes it, and has no row here.
  await expect(page.getByTestId('cast-character-manner')).toHaveCount(0);
  await expect(page.getByTestId('cast-speech-manner')).toHaveValue('');
});

// Review, 2026-12-15 (the Suggest race): typing while the writer works is never overwritten.
test('Who they are: what you type while Suggest waits is kept, and asked about', async ({
  page,
}) => {
  let release!: () => void;
  const answered = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== 'character') return route.continue();
    await answered;
    await route.fulfill({
      json: {
        provider: 'llm',
        character: { personality: 'Warm and loud.', wants: 'A quiet year.', history: 'Raised by her aunt.' },
      },
    });
  });
  await openBible(page, { bio: { name: 'Wren', look: 'an ink coat', personality: '' } });
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-suggest')).toBeDisabled({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  // Typed during the wait.
  await page.getByTestId('cast-character-wants').fill('My own wants.');
  await page.getByTestId('cast-character-history').click();
  release();
  // The wants are the user's now: Suggest asks, and Keep mine keeps them; the empty history and
  // the bible's empty personality fill.
  await expect(page.getByTestId('cast-character-replace-list')).toContainText('My own wants.');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('My own wants.');
  await expect(page.getByTestId('cast-character-history')).toHaveValue('Raised by her aunt.');
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Warm and loud.');
});

test('Who they are: Suggest with no writer changes nothing and says so', async ({ page }) => {
  await openBible(page, { characterProfile: { wants: 'A quiet year.' } });
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('A quiet year.');
  await expect(async () => {
    await page.getByTestId('cast-character-suggest').click();
    await expect(page.getByTestId('cast-character-error')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId('cast-character-wants')).toHaveValue('A quiet year.');
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
});

test('Clear bible asks first, quoting the personality it would delete', async ({ page }) => {
  await openBible(page);
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await expect(async () => {
    await page.getByTestId('cast-bible-clear').click();
    await expect(page.getByTestId('cast-bible-clear-personality')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-bible-clear-personality')).toContainText(personality);
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(page.getByTestId('cast-bible-preview')).toContainText(personality);
  await page.getByTestId('cast-bible-clear').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(page.getByTestId('cast-bible-status')).toContainText('Character bible cleared');
  await expect(page.getByTestId('cast-bible-preview')).toHaveCount(0);
  // Who they are stays in the card with no bible.
  await expect(
    page.getByTestId('cast-bible-section').getByTestId('cast-character-section')
  ).toBeVisible();
});

// The jump lands on the part itself, not on the top of the Character bible section it opens:
// on a desk and on a phone.
for (const [device, viewport] of [
  ['desk', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`Who they are: the jump lands on the part (${device})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    // Guards behaviour that already works, not a fail-first test: the jump is a link to
    // #cast-bible-character, and Chromium opens the folded section's <details> on the fragment
    // jump and lands on the part (measured 2026-12-20). A long bible text above the part keeps
    // the top of the section from passing for it. openBible's own check is toBeVisible, which
    // never scrolls: nothing here moves the page but the jump.
    const look = Array.from(
      { length: 40 },
      (_, line) => `Line ${line + 1} of the look: an ink coat, a grey scarf and worn boots.`
    ).join(' ');
    await openBible(page, { bio: { name: 'Wren', look, personality } });
    await expect(page.locator('#cast-bible-character')).toBeInViewport();
  });
}

// Owner, 2026-12-15: the personality has one home (the Character bible's bio.personality) and the
// manner one (How they talk's speech.manner). Layout A (owner, 2026-12-15): Who they are sits in
// the Character bible card, under the bible text; the personality shows once, in that text, and
// changes with Edit bible.
test('Who they are: in the bible card, under its text; the personality shows once', async ({
  page,
}) => {
  await openBible(page);
  const bible = page.getByTestId('cast-bible-section');
  const section = bible.getByTestId('cast-character-section');
  await expect(section.getByRole('heading', { name: 'Who they are' })).toBeVisible();
  // One card: no Who they are card of its own, and no personality or manner field in it.
  await expect(page.getByTestId('cast-character-section')).toHaveCount(1);
  await expect(page.getByTestId('cast-character-personality')).toHaveCount(0);
  await expect(page.getByTestId('cast-character-manner')).toHaveCount(0);
  // Under the bible text, and its Suggest row above the bible's own buttons.
  const top = async (id: string) => (await page.getByTestId(id).first().boundingBox())!.y;
  expect(await top('cast-bible-preview')).toBeLessThan(await top('cast-character-section'));
  expect(await top('cast-character-suggest')).toBeLessThan(await top('cast-bible-actions'));
  await expect(page.getByTestId('cast-bible-actions').getByTestId('cast-bible-edit')).toBeVisible();
  // The chip still finds it.
  await expect(page.locator('#cast-bible-character')).toHaveCount(1);
  // Changed with Edit bible: the bible text shows it, once.
  await expect(async () => {
    await page.getByTestId('cast-bible-edit').click();
    await expect(bible.getByRole('button', { name: 'Update bible' })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  const field = bible.locator('label', { hasText: 'Personality' }).locator('textarea');
  await expect(field).toHaveValue(personality);
  await field.fill('Edited in the bible.');
  await bible.getByRole('button', { name: 'Update bible' }).click();
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Edited in the bible.');
  // Once in the card (the folded section's one-line summary above it quotes it too).
  await expect(bible.getByText('Edited in the bible.')).toHaveCount(1);
  await page.reload();
  await page.getByRole('tab', { name: 'Character bible' }).click();
  // The Character bible section opens folded (UI2 item 4): Who they are's jump opens it.
  await expect(async () => {
    await page.getByTestId('cast-bible-jump-character').click();
    await expect(page.getByTestId('cast-character-section')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('cast-bible-preview')).toContainText('Edited in the bible.', {
    timeout: 30_000,
  });
});

/** The Cast store as saved in the browser. */
async function storedCast(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
            .transaction('kv', 'readonly')
            .objectStore('kv')
            .get('comfy-prompt-characters-v1');
          get.onsuccess = () => {
            const raw = (get.result as { value?: unknown } | undefined)?.value;
            const store = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
              characters?: unknown;
            };
            db.close();
            resolve(JSON.stringify(store?.characters ?? null));
          };
          get.onerror = () => reject(get.error);
        };
      })
  );
}

/** Typed before hydration is wiped: a first save that holds says the page is live. */
async function pageIsLive(page: Page) {
  await expect(async () => {
    await page.getByTestId('cast-character-wants').fill('Live.');
    await page.getByTestId('cast-character-never').click();
    await expect.poll(() => storedCast(page), { timeout: 2_000 }).toContain('"wants":"Live."');
  }).toPass({ timeout: 30_000 });
}

// Real typing (2026-12-22): fill() sets a field in one go and hides a caret or a space that is lost.
for (const [device, viewport] of [
  ['desk', { width: 1440, height: 900 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`Who they are: every field takes real typing, key by key (${device})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openBible(page);
    await pageIsLive(page);
    for (const id of ['line-0', 'line-1', 'line-2', 'history', 'wants', 'never']) {
      const field = page.getByTestId(`cast-character-${id}`);
      await field.fill('');
      await field.click();
      await page.keyboard.type(`${id} went `);
      await expect(field).toHaveValue(`${id} went `);
      await page.keyboard.type('home');
      for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowLeft');
      await page.keyboard.type('back ');
      await expect(field).toHaveValue(`${id} went back home`);
      await page.keyboard.press('Tab');
      await expect(field).toHaveValue(`${id} went back home`);
    }
    await expect
      .poll(() => storedCast(page))
      .toContain('"sampleLines":["line-0 went back home","line-1 went back home","line-2 went back home"]');
  });
}

test('Who they are: a sample line stays in the field it was typed in', async ({ page }) => {
  await openBible(page);
  await pageIsLive(page);
  const line = (index: number) => page.getByTestId(`cast-character-line-${index}`);
  await line(1).click();
  await page.keyboard.type('Second first.');
  // Back to the empty line above: it is still empty, and keeps the focus and what is typed.
  await line(0).click();
  await expect(line(0)).toHaveValue('');
  await expect(line(1)).toHaveValue('Second first.');
  await page.keyboard.type('Then the first.');
  await expect(line(0)).toHaveValue('Then the first.');
  await line(2).click();
  await expect(line(0)).toHaveValue('Then the first.');
  await expect(line(1)).toHaveValue('Second first.');
  await expect
    .poll(() => storedCast(page))
    .toContain('"sampleLines":["Then the first.","Second first."]');
});

test('Who they are: text still being typed when Suggest answers is kept, and asked about', async ({
  page,
}) => {
  let release!: () => void;
  const answered = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== 'character') return route.continue();
    await answered;
    await route.fulfill({
      json: {
        provider: 'llm',
        character: { history: 'Raised by her aunt.', never: 'Leaves a friend behind.' },
      },
    });
  });
  await openBible(page);
  await pageIsLive(page);
  await page.getByTestId('cast-character-suggest').click();
  await expect(page.getByTestId('cast-character-suggest')).toBeDisabled();
  const history = page.getByTestId('cast-character-history');
  await history.click();
  await page.keyboard.type('Ran away to sea');
  release();
  await expect(page.getByTestId('cast-character-replace-list')).toContainText('Ran away to sea');
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(history).toHaveValue('Ran away to sea');
  await expect(page.getByTestId('cast-character-never')).toHaveValue('Leaves a friend behind.');
  await expect.poll(() => storedCast(page)).toContain('"history":"Ran away to sea"');
});

test('Who they are: Replace takes Suggest’s words over text still being typed, for good', async ({
  page,
}) => {
  let release!: () => void;
  const answered = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== 'character') return route.continue();
    await answered;
    await route.fulfill({
      json: {
        provider: 'llm',
        character: { history: 'Raised by her aunt.', never: 'Leaves a friend behind.' },
      },
    });
  });
  await openBible(page);
  await pageIsLive(page);
  await page.getByTestId('cast-character-suggest').click();
  await expect(page.getByTestId('cast-character-suggest')).toBeDisabled();
  const history = page.getByTestId('cast-character-history');
  await history.click();
  await page.keyboard.type('Ran away to sea');
  release();
  await expect(page.getByTestId('cast-character-replace-list')).toContainText('Ran away to sea');
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(history).toHaveValue('Raised by her aunt.');
  // Leaving the field again doesn't bring the typed text back.
  await history.click();
  await page.getByTestId('cast-character-never').click();
  await expect(history).toHaveValue('Raised by her aunt.');
  await expect.poll(() => storedCast(page)).toContain('"history":"Raised by her aunt."');
});

test('Who they are: Suggest leaves what is typed in the bible editor alone', async ({ page }) => {
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== 'character') return route.continue();
    await route.fulfill({
      json: { provider: 'llm', character: { personality: 'Warm and loud.', history: 'By the sea.' } },
    });
  });
  await openBible(page, { bio: { name: 'Wren', look: 'an ink coat', personality: '' } });
  await pageIsLive(page);
  await page.getByTestId('cast-bible-edit').click();
  const bible = page.getByTestId('cast-bible-section');
  const look = bible.locator('label', { hasText: /^Look|look/i }).locator('textarea').first();
  await look.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type('a red coat');
  await page.getByTestId('cast-character-suggest').click();
  await expect(page.getByTestId('cast-character-history')).toHaveValue('By the sea.');
  await expect(look).toHaveValue('a red coat');
  // The field nobody touched shows what Suggest filled.
  await expect(
    bible.locator('label', { hasText: 'Personality' }).locator('textarea')
  ).toHaveValue('Warm and loud.');
});

// A guard, not a fail-first test: it holds without the 2026-12-22 fixes too.
test('Who they are: text being typed while the bible is rewritten is kept', async ({ page }) => {
  let release!: () => void;
  const answered = new Promise<void>(resolve => (release = resolve));
  await page.route('**/api/roleplay', async route => {
    await answered;
    await route.fulfill({
      json: { provider: 'llm', bio: { name: 'Wren', look: 'a green coat', personality } },
    });
  });
  await openBible(page);
  await pageIsLive(page);
  await page.getByTestId('cast-bible-edit').click();
  await page.getByTestId('cast-bible-rewrite').click();
  const history = page.getByTestId('cast-character-history');
  await history.click();
  await page.keyboard.type('Ran away');
  release();
  await expect(page.getByTestId('cast-bible-preview')).toContainText('a green coat');
  await page.keyboard.type(' to sea');
  await expect(history).toHaveValue('Ran away to sea');
  await page.getByTestId('cast-character-never').click();
  await expect.poll(() => storedCast(page)).toContain('"history":"Ran away to sea"');
});

test('Who they are: leaving the page with the caret in a field keeps what was typed', async ({
  page,
}) => {
  await openBible(page);
  await pageIsLive(page);
  await page.getByTestId('cast-character-history').click();
  await page.keyboard.type('Ran away to sea');
  // In-app, with nothing clicked: the field never loses focus first.
  await page.evaluate(() => {
    const link = Array.from(document.querySelectorAll('a')).find(
      a => new URL(a.href).pathname === '/gallery'
    );
    link!.click();
  });
  await page.waitForURL(/\/gallery/);
  await expect.poll(() => storedCast(page)).toContain('"history":"Ran away to sea"');
});

test('Who they are: opening pages writes nothing to the Cast', async ({ page }) => {
  await openBible(page);
  // The seed as the app normalises it at the first load.
  const profile = async () => {
    const [cast] = JSON.parse(await storedCast(page)) as Array<{
      characterProfile?: unknown;
      bio?: unknown;
    }>;
    return { has: 'characterProfile' in cast!, bio: cast!.bio };
  };
  const seeded = { has: false, bio: { name: 'Wren', look: 'an ink coat', personality } };
  expect(await profile()).toEqual(seeded);
  for (const path of ['/characters/e2e-character', '/story', '/script', '/day', '/scene']) {
    await gotoStable(page, path);
    // Longer than Story's 900 ms session save.
    await page.waitForTimeout(2_000);
    expect(await profile(), path).toEqual(seeded);
  }
});

test('Who they are: Suggest on a Cast with no bible makes none', async ({ page }) => {
  let asked: { askPersonality?: boolean } | null = null;
  await page.route('**/api/roleplay', async route => {
    const body = route.request().postDataJSON() as { action?: string; askPersonality?: boolean };
    if (body.action !== 'character') return route.continue();
    asked = body;
    await route.fulfill({
      json: { provider: 'llm', character: { personality: 'Warm and loud.', history: 'By the sea.' } },
    });
  });
  await openBible(page, { bio: undefined });
  await pageIsLive(page);
  await page.getByTestId('cast-character-suggest').click();
  await expect(page.getByTestId('cast-character-history')).toHaveValue('By the sea.');
  await expect(page.getByTestId('cast-character-status')).toHaveText(
    'Suggested — the empty parts are filled in.'
  );
  expect(asked!.askPersonality).toBe(false);
  await expect.poll(() => storedCast(page)).toContain('"history":"By the sea."');
  expect(await storedCast(page)).not.toContain('"bio"');
  await expect(page.getByTestId('cast-bible-preview')).toHaveCount(0);
  // The checklist's Bible row stays open (its "written" is the row's done mark).
  await page.reload();
  const checklist = page.getByTestId('cast-checklist-bible');
  await expect(checklist).toHaveAttribute('data-done', 'false', { timeout: 30_000 });
  await expect(checklist).toContainText('look and personality');
});
