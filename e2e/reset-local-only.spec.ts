import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiPost, apiPut } from './helpers/read-retry';

/**
 * Settings → Data → "Reset local data" clears this browser only (2026-12-15). Before, it recorded
 * every local Gallery id as deleted and sent the list to the server, which deleted those entries
 * and their media; and the cleared copies were pushed as the page closed, putting the server's
 * Film progress, Play metrics and settings back to defaults.
 *
 * This spec uses the test server's real storage (no isolateServerStorage): it seeds Gallery rows
 * (one with a kept media folder), prompt history, the Film campaign, Play metrics, a blocklist and
 * a shared setting; resets in a browser that pulled them; reloads; and checks the server still has
 * every one. What it changed on the shared server is put back afterwards.
 */

const signIn = process.env.PROMPT_AUTH_ENABLED === 'true';

type StudioExtras = Record<string, unknown>;
type SettingsCache = { shared?: Record<string, unknown>; tools?: unknown } & Record<string, unknown>;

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

/** The page's startup pull of the settings (it then pushes its edits: AutoStorageSyncInit). */
function settingsPulled(page: Page) {
  return page.waitForResponse(
    response =>
      response.request().method() === 'PUT' &&
      response.url().includes('/api/storage?') &&
      response.url().includes('namespace=settings-cache'),
    { timeout: 45_000 }
  );
}

function mediaFolder(id: string): string | null {
  const dir = process.env.PROMPT_E2E_DATA_DIR?.trim();
  return dir && !signIn ? path.join(dir, 'gallery-media', '_global', id) : null;
}

test('Reset local data leaves the server’s Gallery, Film progress and settings alone', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const now = Date.now();
  const castId = `e2e-reset-cast-${randomUUID()}`;
  const place = `e2e reset kept place ${now}`;
  const historyId = `e2e-reset-history-${randomUUID()}`;
  const entries = [randomUUID(), randomUUID()].map((id, index) => ({
    id,
    promptId: `e2e-reset-job-${id}`,
    prompt: `e2e reset kept take ${index + 1}`,
    model: 'qwen-image-2512',
    tool: 'day',
    comfyUrl: FAKE_COMFY_URL,
    status: 'completed',
    queuedAt: now - index * 1_000,
    completedAt: now - index * 1_000,
    images: [{ filename: `e2e-reset-${index + 1}.png`, subfolder: '', type: 'output' }],
  }));
  const ids = entries.map(entry => entry.id);
  const media = mediaFolder(ids[0]!);

  const before = {
    settings: await readServer<SettingsCache>(page, 'settings-cache'),
    extras: await readServer<StudioExtras>(page, 'studio-extras'),
    history: await readServer<Array<{ id: string }>>(page, 'prompt-history'),
    deleted: await readServer<string[]>(page, 'gallery-deleted-ids'),
  };

  try {
    // The server's saved work, as another device left it.
    await writeServer(page, 'comfy-gallery', entries);
    if (media) {
      fs.mkdirSync(media, { recursive: true });
      fs.writeFileSync(path.join(media, 'original'), Buffer.alloc(1024));
    }
    await writeServer(page, 'prompt-history', [
      { id: historyId, tool: 'day', prompt: 'e2e reset history', model: 'qwen', timestamp: now },
      ...(before.history ?? []),
    ]);
    await writeServer(page, 'studio-extras', {
      ...(before.extras ?? {}),
      updatedAt: now,
      locationBlocklist: [place],
      playCampaignState: { version: 1, characterId: castId, stepIndex: 3 },
      playMetrics: { version: 1, firstPlayCampaignAt: now - 60_000, firstFilmCutAt: now },
    });
    await writeServer(page, 'settings-cache', {
      ...(before.settings ?? { tools: {} }),
      updatedAt: now,
      shared: { ...(before.settings?.shared ?? {}), galleryBackupCopies: false },
    });

    // A browser that pulled it, so it pushes what it changes from here on. (The startup sync is
    // off in the e2e build unless a spec asks for it: AutoStorageSyncInit.)
    await page.addInitScript(() => {
      try {
        window.localStorage.setItem('castcut-e2e-startup-sync', '1');
      } catch {
        // ignore
      }
    });
    // The first page's sync finishes before the next page loads (a pull cut short by leaving the
    // page is another matter).
    const startupPull = settingsPulled(page);
    await ensureAuthenticated(page);
    await startupPull;
    await page.waitForTimeout(5_000);
    const firstPull = settingsPulled(page);
    await gotoStable(page, '/settings?tab=data');
    await dismissBlockingOverlays(page);
    await firstPull;
    await page.waitForTimeout(2_000);
    // Still the seeded copy before the reset.
    const seeded = (await readServer<StudioExtras>(page, 'studio-extras')) ?? {};
    expect((seeded.playCampaignState as { characterId?: string } | null)?.characterId).toBe(castId);

    await page.getByRole('button', { name: 'Reset local data' }).click();
    await page.getByRole('button', { name: 'Clear local data' }).click();
    await expect(page.getByText('Local data cleared. Reload the page.')).toBeVisible();

    // Leaving the page runs the page-exit push; the next start pulls the server's copy again.
    const nextPull = settingsPulled(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);
    await nextPull;
    // Longer than the push's quiet wait (auto-storage-sync.ts, 5 s).
    await page.waitForTimeout(7_000);

    const gallery = (await readServer<Array<{ id: string }>>(page, 'comfy-gallery')) ?? [];
    expect(
      ids.filter(id => gallery.some(entry => entry.id === id)),
      'the server keeps its Gallery entries'
    ).toEqual(ids);
    const deleted = (await readServer<string[]>(page, 'gallery-deleted-ids')) ?? [];
    expect(
      ids.filter(id => deleted.includes(id)),
      'no deletion is recorded'
    ).toEqual([]);
    if (media) expect(fs.existsSync(media), 'the kept media stays').toBe(true);

    const history = (await readServer<Array<{ id: string }>>(page, 'prompt-history')) ?? [];
    expect(history.some(entry => entry.id === historyId), 'prompt history kept').toBe(true);

    const extras = (await readServer<StudioExtras>(page, 'studio-extras')) ?? {};
    expect((extras.playCampaignState as { characterId?: string } | null)?.characterId).toBe(
      castId
    );
    expect((extras.playMetrics as { firstFilmCutAt?: number } | null)?.firstFilmCutAt).toBe(now);
    expect(extras.locationBlocklist).toEqual([place]);

    const settings = await readServer<SettingsCache>(page, 'settings-cache');
    expect(settings?.shared?.galleryBackupCopies, 'shared settings kept').toBe(false);

    // The pull-first mark is gone once the next start has pulled.
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('castcut-local-reset-pull-first-v1'))
      )
      .toBeNull();
  } finally {
    // Put the shared test server back: the other specs pull from it.
    await writeServer(page, 'settings-cache', before.settings ?? { shared: {}, tools: {} });
    await writeServer(page, 'studio-extras', before.extras ?? { updatedAt: Date.now() });
    await writeServer(page, 'prompt-history', before.history ?? []);
    // Removes this spec's rows and their media folder.
    await writeServer(page, 'gallery-deleted-ids', [...(before.deleted ?? []), ...ids]);
  }
});
