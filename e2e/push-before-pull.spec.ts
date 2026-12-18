import { randomUUID } from 'node:crypto';
import { test, expect, type Page, type Route } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { FAKE_COMFY_URL } from './helpers/fake-comfyui';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { putAppKv } from './helpers/idb';
import { apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #402: a page that leaves before its startup pull finishes, and the next page pushed an
 * empty Film campaign (`playCampaignState: null`) over the server's.
 *
 * A browser with some work of its own (a prompt template) and no renders or history starts: its
 * startup sync pulls the server's history and Gallery into it, and the page leaves before the
 * studio-extras and settings pulls come back. The next page then found history and a Gallery
 * here, took the "this browser has its own work" path, and pushed its studio-extras — with no
 * Film campaign — over the server's.
 *
 * Uses the test server's real storage (no isolateServerStorage); what it changes is put back.
 */

type StudioExtras = Record<string, unknown>;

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

function pulled(page: Page, namespace: string) {
  return page.waitForResponse(
    response =>
      response.request().method() === 'PUT' &&
      response.url().includes('/api/storage?') &&
      response.url().includes(`namespace=${namespace}`),
    { timeout: 45_000 }
  );
}

test('a page that leaves before its startup pull finishes: the server keeps its Film campaign', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const now = Date.now();
  const castId = `e2e-402-cast-${randomUUID()}`;
  const historyId = `e2e-402-history-${randomUUID()}`;
  const entryId = randomUUID();

  const before = {
    settings: await readServer<Record<string, unknown>>(page, 'settings-cache'),
    extras: await readServer<StudioExtras>(page, 'studio-extras'),
    history: await readServer<Array<{ id: string }>>(page, 'prompt-history'),
    deleted: await readServer<string[]>(page, 'gallery-deleted-ids'),
  };
  const held: Route[] = [];

  try {
    // The server's saved work, as another device left it.
    await writeServer(page, 'comfy-gallery', [
      {
        id: entryId,
        promptId: `e2e-402-job-${entryId}`,
        prompt: 'e2e 402 kept take',
        model: 'qwen-image-2512',
        tool: 'day',
        comfyUrl: FAKE_COMFY_URL,
        status: 'completed',
        queuedAt: now,
        completedAt: now,
        images: [{ filename: 'e2e-402.png', subfolder: '', type: 'output' }],
      },
    ]);
    await writeServer(page, 'prompt-history', [
      { id: historyId, tool: 'day', prompt: 'e2e 402 history', model: 'qwen', timestamp: now },
      ...(before.history ?? []),
    ]);
    await writeServer(page, 'studio-extras', {
      ...(before.extras ?? {}),
      updatedAt: now,
      playCampaignState: { version: 1, characterId: castId, stepIndex: 3, updatedAt: now },
    });

    // This browser: some work of its own, no renders or history yet. (The startup sync is off
    // until the flag below is set: AutoStorageSyncInit.)
    await ensureAuthenticated(page);
    await putAppKv(page, {
      'comfy-prompt-user-templates-v1': [
        { id: `e2e-402-template-${now}`, name: 'Mine', template: 'a {subject}', createdAt: now },
      ],
    });
    await page.evaluate(() => window.localStorage.setItem('castcut-e2e-startup-sync', '1'));

    // Page A: the studio-extras and settings pulls don't come back before the page leaves.
    await page.route(/\/api\/storage\?.*namespace=(studio-extras|settings-cache)/, route => {
      if (route.request().method() !== 'PUT') return route.fallback();
      held.push(route);
    });
    const galleryPulled = pulled(page, 'comfy-gallery');
    const historyPulled = pulled(page, 'prompt-history');
    await gotoStable(page, '/dashboard');
    await Promise.all([galleryPulled, historyPulled]);
    await expect.poll(() => held.length, { timeout: 30_000 }).toBeGreaterThan(0);
    // Let the pulled history and Gallery reach this browser's storage.
    await page.waitForTimeout(2_000);
    // Leave for a page that runs none of the app.
    await page.goto('/manifest.json');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    for (const route of held.splice(0)) await route.abort().catch(() => undefined);

    // Page B, the server reachable.
    const settingsPulled = pulled(page, 'settings-cache');
    await gotoStable(page, '/dashboard');
    await dismissBlockingOverlays(page);
    await settingsPulled;
    // Longer than the push's quiet wait (auto-storage-sync.ts, 5 s).
    await page.waitForTimeout(7_000);

    const extras = (await readServer<StudioExtras>(page, 'studio-extras')) ?? {};
    expect(
      (extras.playCampaignState as { characterId?: string } | null)?.characterId ?? null,
      'the server keeps its Film campaign'
    ).toBe(castId);
    // And this browser took it.
    await expect
      .poll(() =>
        page.evaluate(() => window.localStorage.getItem('castcut-local-reset-pull-first-v1'))
      )
      .toBeNull();
  } finally {
    for (const route of held.splice(0)) await route.abort().catch(() => undefined);
    await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
    // Put the shared test server back: the other specs pull from it.
    await writeServer(page, 'settings-cache', before.settings ?? { shared: {}, tools: {} });
    await writeServer(page, 'studio-extras', before.extras ?? { updatedAt: Date.now() });
    await writeServer(page, 'prompt-history', before.history ?? []);
    await writeServer(page, 'gallery-deleted-ids', [...(before.deleted ?? []), entryId]);
  }
});
