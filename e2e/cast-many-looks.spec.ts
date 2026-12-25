import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #764: a Cast kept its 24 newest looks, and only opening it wrote the shorter list back to
 * the server. Here a Cast with 26 looks, the oldest in use, is opened, loses the one look the
 * person removes, and shows the other 25 after a reload and in a second browser.
 *
 * Uses the test server's real storage (no isolateServerStorage); what it changes is put back.
 */

type StoredCast = { id: string; activeLookId?: string; looks?: Array<{ id: string }> };
type StudioExtras = Record<string, unknown> & {
  characters?: StoredCast[];
  characterRemovedIds?: string[];
  characterRemovedAt?: Record<string, number>;
};

async function readServer<T>(page: Page, namespace: string): Promise<T | null> {
  const response = await apiPut(
    page.request,
    `/api/storage?namespace=${encodeURIComponent(namespace)}`,
    { headers: e2eApiHeaders() }
  );
  expect(response.ok(), `read ${namespace}`).toBe(true);
  return ((await response.json()) as { data?: T | null }).data ?? null;
}

async function writeServer(page: Page, namespace: string, data: unknown): Promise<void> {
  const response = await apiPost(page.request, '/api/storage', {
    headers: { ...e2eApiHeaders(), 'Content-Type': 'application/json' },
    data: { namespace, data },
  });
  expect(response.ok(), `write ${namespace}`).toBe(true);
}

/** The startup sync is off in the e2e build unless a spec asks for it (AutoStorageSyncInit). */
async function withStartupSync(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('castcut-e2e-startup-sync', '1');
    } catch {
      // ignore
    }
  });
}

/** The settings pull of the next page load. */
function settingsPull(page: Page) {
  return page.waitForResponse(
    response =>
      response.request().method() === 'PUT' && response.url().includes('namespace=settings-cache'),
    { timeout: 45_000 }
  );
}

/** Opens the app and waits for its startup pull: leaving the page mid-pull is #402's case. */
async function startAndPull(page: Page): Promise<void> {
  await withStartupSync(page);
  const pulled = settingsPull(page);
  await ensureAuthenticated(page);
  await pulled;
  // Let what it pulled reach this browser's storage.
  await page.waitForTimeout(2_000);
}

test('a Cast with 26 looks loses only the one removed, after a reload and in a second browser', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const now = Date.now();
  const castId = `e2e-764-cast-${randomUUID()}`;
  const lookIds = Array.from(
    { length: 26 },
    (_, index) => `e2e-764-look-${String(index + 1).padStart(2, '0')}`
  );
  const oldest = lookIds[0]!;
  const removed = lookIds[12]!;
  const left = lookIds.filter(id => id !== removed);

  const serverLooks = async () => {
    const extras = await readServer<StudioExtras>(page, 'studio-extras');
    const cast = extras?.characters?.find(entry => entry.id === castId);
    return (cast?.looks ?? []).map(look => look.id).sort();
  };
  const tiles = (target: Page) =>
    target.getByTestId('cast-plate-tiles').locator('[data-testid^="cast-plate-tile-"]');
  const tile = (target: Page, id: string) => target.getByTestId(`cast-plate-tile-${id}`);
  const openCast = async (target: Page) => {
    await gotoStable(target, `/characters/${castId}`);
    await dismissBlockingOverlays(target);
  };

  const before = await readServer<StudioExtras>(page, 'studio-extras');
  // Choosing or removing a look also saves settings that name the made-up Cast.
  const settingsBefore = await readServer<Record<string, unknown>>(page, 'settings-cache');
  const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    await writeServer(page, 'studio-extras', {
      ...(before ?? {}),
      updatedAt: now,
      characters: [
        ...(before?.characters ?? []),
        {
          id: castId,
          name: `Many Looks ${castId.slice(-6)}`,
          version: 1,
          updatedAt: now,
          activeLookId: oldest,
          looks: lookIds.map((id, index) => ({
            id,
            name: `Outfit ${index + 1}`,
            createdAt: now - 60_000 + index,
          })),
        },
      ],
    });
    expect(await serverLooks()).toEqual(lookIds);

    // This browser pulls the Cast: every look is there and the oldest is the one in use.
    await startAndPull(page);
    await openCast(page);
    await expect(tiles(page)).toHaveCount(26, { timeout: 60_000 });
    await expect(tile(page, oldest)).toHaveAttribute('aria-checked', 'true');

    // Remove takes the look in use: pick one from the middle first.
    await expect(async () => {
      await tile(page, removed).click();
      await expect(tile(page, removed)).toHaveAttribute('aria-checked', 'true', { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await page.getByTestId('cast-look-plate-clear').click();
    await page.getByTestId('confirm-dialog-confirm').click();
    await expect(tile(page, removed)).toHaveCount(0);
    await expect(tiles(page)).toHaveCount(25);
    await expect.poll(serverLooks, { timeout: 60_000 }).toEqual(left);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);
    await expect(tiles(page)).toHaveCount(25, { timeout: 60_000 });
    await expect(tile(page, oldest)).toHaveCount(1);
    await expect(tile(page, removed)).toHaveCount(0);

    // A second browser with nothing of its own.
    const second = await other.newPage();
    await startAndPull(second);
    const pulledAgain = settingsPull(second);
    await openCast(second);
    await expect(tiles(second)).toHaveCount(25, { timeout: 60_000 });
    await expect(tile(second, oldest)).toHaveCount(1);
    await expect(tile(second, removed)).toHaveCount(0);
    // This page pushes only after its own pull; then longer than the push's quiet wait
    // (auto-storage-sync.ts, 5 s): opening it cut nothing.
    await pulledAgain;
    await second.waitForTimeout(7_000);
    expect(await serverLooks()).toEqual(left);
  } finally {
    await other.close();
    // Leave for a page that runs none of the app, so nothing is pushed after the restore.
    await page.goto('/manifest.json').catch(() => undefined);
    await writeServer(page, 'settings-cache', settingsBefore ?? { shared: {}, tools: {} });
    // Records merge by id on the server, so the made-up Cast goes by a deletion.
    await writeServer(page, 'studio-extras', {
      ...(before ?? {}),
      updatedAt: Date.now(),
      characterRemovedIds: [...(before?.characterRemovedIds ?? []), castId],
      characterRemovedAt: { ...(before?.characterRemovedAt ?? {}), [castId]: Date.now() },
    });
  }
});
