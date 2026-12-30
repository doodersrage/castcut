import { randomUUID } from 'node:crypto';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #644: one Cast open in two browsers. Each keeps its own store, and both save to the
 * server: a save in one put its older copy of everything over the other's newer text.
 *
 * Two browser contexts on the test server's real storage (no isolateServerStorage), with the
 * startup sync on. The Cast is this test's own and is deleted again at the end.
 */

type Bio = { name: string; look: string; personality: string; catchphrase?: string };
type Cast = { id: string; name: string; updatedAt: number; bio?: Bio; speech?: { manner?: string } };

const BIO: Bio = {
  name: 'Wren Test',
  look: 'ink-stained coat',
  personality: 'dry and careful',
  catchphrase: 'notes first',
};
const FIELD = {
  look: 'How they look',
  personality: 'Personality',
  catchphrase: 'Catchphrase (optional)',
} as const;
/** The quiet wait before a push (auto-storage-sync.ts, 5 s), and the push. */
const SAVED = { timeout: 30_000 };

async function writeExtras(page: Page, data: Record<string, unknown>): Promise<void> {
  const response = await apiPost(page.request, '/api/storage', {
    headers: { ...e2eApiHeaders(), 'Content-Type': 'application/json' },
    data: { namespace: 'studio-extras', data: { updatedAt: Date.now(), ...data } },
  });
  expect(response.ok(), 'write the Cast').toBe(true);
}

async function serverCast(page: Page, id: string): Promise<Cast | undefined> {
  const response = await apiPut(page.request, '/api/storage?namespace=studio-extras', {
    headers: e2eApiHeaders(),
  });
  expect(response.ok(), 'read the Cast').toBe(true);
  const { data } = (await response.json()) as { data?: { characters?: Cast[] } | null };
  expect(JSON.stringify(data ?? {})).not.toMatch(/castBases|syncBases/);
  return data?.characters?.find(entry => entry.id === id);
}

const serverBio = async (page: Page, id: string): Promise<Partial<Bio>> =>
  (await serverCast(page, id))?.bio ?? {};

const preview = (page: Page) => page.getByTestId('cast-bible-preview');
const notice = (page: Page) => page.getByTestId('cast-two-browsers');

async function openBible(page: Page, id: string): Promise<void> {
  await gotoStable(page, `/characters/${id}`);
  await dismissBlockingOverlays(page);
  await page.getByRole('tab', { name: 'Character bible' }).click();
  await page.getByTestId('cast-bible-jump-bible').click();
}

/** A browser of its own: a fresh profile that has taken the server's Cast. */
async function openBrowser(browser: Browser, id: string, width?: number): Promise<Page> {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    ...(width ? { viewport: { width, height: 800 } } : {}),
  });
  const page = await context.newPage();
  await ensureAuthenticated(page);
  await page.evaluate(() => window.localStorage.setItem('castcut-e2e-startup-sync', '1'));
  await openBible(page, id);
  await expect(preview(page)).toContainText(BIO.personality, SAVED);
  return page;
}

async function edit(page: Page, change: Partial<Record<keyof typeof FIELD, string>>) {
  await page.getByTestId('cast-bible-edit').click();
  const bible = page.getByTestId('cast-bible-section');
  for (const [field, text] of Object.entries(change)) {
    await bible.getByLabel(FIELD[field as keyof typeof FIELD], { exact: true }).fill(text);
  }
  await bible.getByRole('button', { name: 'Update bible' }).click();
  await expect(preview(page)).toBeVisible();
}

const onServer = (page: Page, id: string, bio: Partial<Bio>) =>
  expect.poll(() => serverBio(page, id), SAVED).toMatchObject(bio);

async function withCast(
  browser: Browser,
  run: (id: string, a: Page, b: Page) => Promise<void>,
  width?: number
): Promise<void> {
  test.setTimeout(180_000);
  const id = `e2e-644-${randomUUID()}`;
  const setup = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const admin = await setup.newPage();
  await ensureAuthenticated(admin);
  const pages: Page[] = [];
  try {
    await writeExtras(admin, {
      characters: [{ id, name: BIO.name, version: 1, updatedAt: Date.now() - 60_000, bio: BIO }],
      characterRemovedIds: [],
    });
    for (const size of [width, undefined]) pages.push(await openBrowser(browser, id, size));
    await run(id, pages[0]!, pages[1]!);
  } finally {
    for (const page of pages) await page.context().close();
    await writeExtras(admin, {
      characters: [],
      characterRemovedIds: [id],
      characterRemovedAt: { [id]: Date.now() + 60_000 },
    });
    await setup.close();
  }
}

/** Both change the personality; browser A saves last and is asked. */
async function bothChange(id: string, a: Page, b: Page): Promise<void> {
  await edit(b, { personality: 'warm now' });
  await onServer(b, id, { personality: 'warm now' });
  await edit(a, { personality: 'shy now' });
  await expect(notice(a)).toBeVisible(SAVED);
  await expect(notice(a)).toContainText('Changed in two browsers');
  await expect(notice(a)).toContainText('This browser: "shy now"');
  await expect(notice(a)).toContainText('The other browser: "warm now"');
  await expect(preview(a)).toContainText('shy now');
  await onServer(a, id, { personality: 'warm now' });
}

test('a page left open: a save there keeps the other browser’s newer text', async ({
  browser,
}) => {
  await withCast(browser, async (id, a, b) => {
    await edit(b, { personality: 'warm now' });
    await onServer(b, id, { personality: 'warm now' });
    await edit(a, { catchphrase: 'tea first' });
    await onServer(a, id, { ...BIO, personality: 'warm now', catchphrase: 'tea first' });
    await expect(notice(a)).toHaveCount(0);
    // The open page isn't changed under the user's hands; it says there is more.
    await expect(preview(a)).toContainText(BIO.personality);
    await a.getByTestId('cast-newer-elsewhere').getByRole('button').click();
    await a.getByRole('tab', { name: 'Character bible' }).click();
    await a.getByTestId('cast-bible-jump-bible').click();
    await expect(preview(a)).toContainText('warm now', SAVED);
    await expect(preview(a)).toContainText('tea first');
  });
});

test('edits made offline are kept, and so is what the other browser saved meanwhile', async ({
  browser,
}) => {
  await withCast(browser, async (id, a, b) => {
    await a.context().setOffline(true);
    await edit(a, { look: 'a red coat' });
    await a.waitForTimeout(7_000);
    await edit(b, { personality: 'warm now' });
    await onServer(b, id, { personality: 'warm now' });
    await a.context().setOffline(false);
    await openBible(a, id);
    await onServer(a, id, { ...BIO, look: 'a red coat', personality: 'warm now' });
    await expect(preview(a)).toContainText('warm now', SAVED);
    await expect(preview(a)).toContainText('a red coat');
  });
});

test('a page closed straight after the edit loses neither browser’s text', async ({ browser }) => {
  await withCast(browser, async (id, a, b) => {
    await edit(b, { personality: 'warm now' });
    await onServer(b, id, { personality: 'warm now' });
    await edit(a, { catchphrase: 'tea first' });
    const context = a.context();
    await a.close({ runBeforeUnload: true });
    const again = await context.newPage();
    await openBible(again, id);
    await onServer(again, id, { personality: 'warm now', catchphrase: 'tea first' });
    await expect(preview(again)).toContainText('warm now', SAVED);
  });
});

test('the same field changed in both: keep this browser’s', async ({ browser }) => {
  await withCast(browser, async (id, a, b) => {
    await bothChange(id, a, b);
    await notice(a).getByRole('button', { name: "Keep this browser's" }).click();
    await expect(notice(a)).toHaveCount(0);
    await expect(a.getByTestId('cast-two-browsers-answered')).toHaveText(
      "Kept this browser's personality."
    );
    await onServer(a, id, { ...BIO, personality: 'shy now' });
  });
});

test('the same field changed in both: use the other one', async ({ browser }) => {
  await withCast(browser, async (id, a, b) => {
    await bothChange(id, a, b);
    // The editor is open with another field half typed: that stays, the untouched one follows.
    await a.getByTestId('cast-bible-edit').click();
    const field = (name: keyof typeof FIELD) =>
      a.getByTestId('cast-bible-section').getByLabel(FIELD[name], { exact: true });
    await field('catchphrase').fill('tea first');
    await notice(a).getByRole('button', { name: 'Use the other one' }).click();
    await expect(notice(a)).toHaveCount(0);
    await expect(a.getByTestId('cast-two-browsers-answered')).toHaveText(
      "Now using the other browser's personality."
    );
    await expect(field('personality')).toHaveValue('warm now');
    await expect(field('catchphrase')).toHaveValue('tea first');
    await a.getByRole('button', { name: 'Update bible' }).click();
    await onServer(a, id, { ...BIO, personality: 'warm now', catchphrase: 'tea first' });
    await expect(notice(a)).toHaveCount(0);
  });
});

test('How they talk: clicking in and out doesn’t put older text back', async ({ browser }) => {
  await withCast(browser, async (id, a, b) => {
    const manner = (page: Page) => page.getByTestId('cast-speech-manner');
    const serverManner = async () => (await serverCast(a, id))?.speech?.manner;
    for (const [page, text] of [
      [b, 'talks fast'],
      [a, 'says little'],
    ] as const) {
      await page.getByTestId('cast-bible-jump-speech').click();
      await manner(page).fill(text);
      await manner(page).press('Enter');
      if (page === b) await expect.poll(serverManner, SAVED).toBe('talks fast');
    }
    await expect(notice(a)).toContainText('The other browser: "talks fast"', SAVED);
    await notice(a).getByRole('button', { name: 'Use the other one' }).click();
    await expect(manner(a)).toHaveValue('talks fast');
    await manner(a).click();
    await manner(a).blur();
    await a.waitForTimeout(7_000);
    await expect(manner(a)).toHaveValue('talks fast');
    expect(await serverManner()).toBe('talks fast');
  });
});

test('closed before answering: both texts are still there, and it asks again', async ({
  browser,
}) => {
  await withCast(browser, async (id, a, b) => {
    await bothChange(id, a, b);
    const context = a.context();
    await a.close();
    const again = await context.newPage();
    await openBible(again, id);
    await expect(notice(again)).toContainText('This browser: "shy now"', SAVED);
    await expect(notice(again)).toContainText('The other browser: "warm now"');
    await expect(preview(again)).toContainText('shy now');
    await onServer(again, id, { personality: 'warm now' });
  });
});

test('a field cleared in one browser stays cleared, and nothing else goes with it', async ({
  browser,
}) => {
  await withCast(browser, async (id, a, b) => {
    await edit(b, { personality: 'warm now' });
    await onServer(b, id, { personality: 'warm now' });
    await edit(a, { catchphrase: '' });
    await expect.poll(async () => (await serverBio(a, id)).catchphrase ?? '', SAVED).toBe('');
    expect(await serverBio(a, id)).toMatchObject({ look: BIO.look, personality: 'warm now' });
    await expect(notice(a)).toHaveCount(0);
  });
});

test('the question fits a phone', async ({ browser }) => {
  await withCast(
    browser,
    async (id, a, b) => {
      await bothChange(id, a, b);
      const fits = await a.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth
      );
      expect(fits, 'no sideways scroll').toBe(true);
      for (const name of ["Keep this browser's", 'Use the other one']) {
        await notice(a).getByRole('button', { name }).scrollIntoViewIfNeeded();
        await expect(notice(a).getByRole('button', { name })).toBeInViewport({ ratio: 1 });
      }
    },
    390
  );
});
