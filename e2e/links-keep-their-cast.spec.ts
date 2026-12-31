import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { apiPost, apiPut } from './helpers/read-retry';

/**
 * Issue #899: in a new browser (no pictures, no history, no saved Casts), following a link to
 * Cast B on Short (/day), Shot (/scene), Outfit (/fitting), or Cut (/cut) keeps Cast B open
 * over the start instead of switching to Cast A from the server. Reloading the old address does
 * not override Cast A on the server.
 */

const SETTINGS_KEY = 'comfy-prompt-tool-settings-v1';
const STARTUP_SYNC_KEY = 'castcut-e2e-startup-sync';

type CastRecord = Record<string, unknown> & { id: string; name: string };
type SettingsCache = { shared?: Record<string, unknown>; updatedAt?: number };
type StudioExtras = Record<string, unknown> & { characters?: CastRecord[]; updatedAt?: number };

async function readAppKv<T>(page: Page, key: string): Promise<T | null> {
  return page.evaluate(
    storeKey =>
      new Promise<unknown>((resolve, reject) => {
        const request = indexedDB.open('comfy-prompt-studio-v1');
        request.onerror = () => reject(request.error ?? new Error('idb open failed'));
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('kv')) {
            db.close();
            resolve(null);
            return;
          }
          const get = db.transaction('kv', 'readonly').objectStore('kv').get(storeKey);
          get.onsuccess = () => {
            db.close();
            resolve((get.result as { value?: unknown } | undefined)?.value ?? null);
          };
          get.onerror = () => {
            db.close();
            reject(get.error ?? new Error('idb get failed'));
          };
        };
      }),
    key
  ) as Promise<T | null>;
}

async function readServer<T>(page: Page, namespace: string): Promise<T | null> {
  const response = await apiPut(page.request, `/api/storage?namespace=${namespace}`, {
    headers: e2eApiHeaders(),
  });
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

const makeCast = (id: string, name: string, lookText: string): CastRecord => {
  const at = Date.now() - 60_000;
  return {
    id,
    name,
    characterName: name,
    version: 1,
    updatedAt: at,
    descriptor: lookText,
    hints: `${name} stands tall`,
    activeLookId: `look-${id}`,
    looks: [{ id: `look-${id}`, name: 'Everyday', createdAt: at, descriptor: lookText }],
  };
};

for (const pagePath of ['/day', '/scene', '/fitting', '/cut'] as const) {
  test(`${pagePath}: new browser following ?character=B keeps B over server active A (#899)`, async ({
    page,
  }) => {
    await ensureAuthenticated(page);
    const idA = `cast-899-a-${randomUUID().slice(0, 8)}`;
    const idB = `cast-899-b-${randomUUID().slice(0, 8)}`;
    const prevSettings = await readServer<SettingsCache>(page, 'settings-cache');
    const prevExtras = await readServer<StudioExtras>(page, 'studio-extras');

    const castA = makeCast(idA, 'Server Cast A', 'blue coat on A');
    const castB = makeCast(idB, 'Linked Cast B', 'red scarf on B');

    await writeServer(page, 'studio-extras', {
      ...(prevExtras ?? {}),
      updatedAt: Date.now(),
      characters: [castA, castB],
    });
    await writeServer(page, 'settings-cache', {
      ...(prevSettings ?? {}),
      updatedAt: Date.now(),
      shared: {
        ...(prevSettings?.shared ?? {}),
        activeCharacterId: idA,
        activeLookId: `look-${idA}`,
        activeCharacterDescriptor: castA.descriptor,
      },
    });

    try {
      await page.addInitScript(flag => {
        localStorage.setItem(flag, '1');
      }, STARTUP_SYNC_KEY);

      await gotoStable(page, `${pagePath}?character=${encodeURIComponent(idB)}`);
      await dismissBlockingOverlays(page);

      // Wait for startup pull + character bind to settle.
      await expect
        .poll(
          async () => {
            const settings = await readAppKv<SettingsCache>(page, SETTINGS_KEY);
            return settings?.shared?.activeCharacterId === idB &&
              settings?.shared?.activeLookId === `look-${idB}`
              ? `${idB}:look-${idB}`
              : null;
          },
          { timeout: 15_000 }
        )
        .toBe(`${idB}:look-${idB}`);

      const settingsAfter = await readAppKv<SettingsCache>(page, SETTINGS_KEY);
      expect(settingsAfter?.shared?.activeCharacterId).toBe(idB);
      expect(settingsAfter?.shared?.activeLookId).toBe(`look-${idB}`);
      expect(settingsAfter?.shared?.activeCharacterDescriptor).toBe(castB.descriptor);
      expect(settingsAfter?.shared?.activeCharacterDescriptor).not.toBe(castA.descriptor);

      // Nothing of A is saved in B or B in A on the server.
      const serverExtrasAfter = await readServer<StudioExtras>(page, 'studio-extras');
      const savedA = serverExtrasAfter?.characters?.find(c => c.id === idA);
      const savedB = serverExtrasAfter?.characters?.find(c => c.id === idB);
      expect(savedA?.descriptor).toBe(castA.descriptor);
      expect(savedB?.descriptor).toBe(castB.descriptor);
    } finally {
      if (prevSettings !== null) await writeServer(page, 'settings-cache', prevSettings);
      if (prevExtras !== null) await writeServer(page, 'studio-extras', prevExtras);
    }
  });

  test(`${pagePath}: reload of old ?character=B keeps server active A (#899)`, async ({ page }) => {
    await ensureAuthenticated(page);
    const idA = `cast-899-ra-${randomUUID().slice(0, 8)}`;
    const idB = `cast-899-rb-${randomUUID().slice(0, 8)}`;
    const prevSettings = await readServer<SettingsCache>(page, 'settings-cache');
    const prevExtras = await readServer<StudioExtras>(page, 'studio-extras');

    const castA = makeCast(idA, 'Server Cast A', 'blue coat on A');
    const castB = makeCast(idB, 'Linked Cast B', 'red scarf on B');

    await writeServer(page, 'studio-extras', {
      ...(prevExtras ?? {}),
      updatedAt: Date.now(),
      characters: [castA, castB],
    });
    await writeServer(page, 'settings-cache', {
      ...(prevSettings ?? {}),
      updatedAt: Date.now(),
      shared: {
        ...(prevSettings?.shared ?? {}),
        activeCharacterId: idA,
        activeLookId: `look-${idA}`,
        activeCharacterDescriptor: castA.descriptor,
      },
    });

    try {
      await page.addInitScript(flag => {
        localStorage.setItem(flag, '1');
      }, STARTUP_SYNC_KEY);
      await gotoStable(page, `${pagePath}?character=${encodeURIComponent(idB)}`);
      await dismissBlockingOverlays(page);

      // Simulate reload of the old URL: navigation entry type is 'reload', so A from server wins.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await dismissBlockingOverlays(page);

      // Reset server back to A after first visit pushed B, then reload with A newer on server.
      await writeServer(page, 'settings-cache', {
        ...(prevSettings ?? {}),
        updatedAt: Date.now() + 120_000,
        shared: {
          ...(prevSettings?.shared ?? {}),
          activeCharacterId: idA,
          activeLookId: `look-${idA}`,
          activeCharacterDescriptor: castA.descriptor,
        },
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await dismissBlockingOverlays(page);

      await expect
        .poll(
          async () => {
            const settings = await readAppKv<SettingsCache>(page, SETTINGS_KEY);
            return settings?.shared?.activeCharacterId ?? null;
          },
          { timeout: 15_000 }
        )
        .toBe(idA);
    } finally {
      if (prevSettings !== null) await writeServer(page, 'settings-cache', prevSettings);
      if (prevExtras !== null) await writeServer(page, 'studio-extras', prevExtras);
    }
  });
}

test('reload /day?character=B keeps A; then clicking B Short on Cast page opens B (#899 round 51)', async ({
  page,
}) => {
  await ensureAuthenticated(page);
  const idA = `cast-899-51a-${randomUUID().slice(0, 8)}`;
  const idB = `cast-899-51b-${randomUUID().slice(0, 8)}`;
  const prevSettings = await readServer<SettingsCache>(page, 'settings-cache');
  const prevExtras = await readServer<StudioExtras>(page, 'studio-extras');

  const castA = makeCast(idA, 'Server Cast A', 'blue coat on A');
  const castB = makeCast(idB, 'Linked Cast B', 'red scarf on B');

  await writeServer(page, 'studio-extras', {
    ...(prevExtras ?? {}),
    updatedAt: Date.now(),
    characters: [castA, castB],
  });
  await writeServer(page, 'settings-cache', {
    ...(prevSettings ?? {}),
    updatedAt: Date.now(),
    shared: {
      ...(prevSettings?.shared ?? {}),
      activeCharacterId: idA,
      activeLookId: `look-${idA}`,
      activeCharacterDescriptor: castA.descriptor,
    },
  });

  try {
    await page.addInitScript(flag => {
      localStorage.setItem(flag, '1');
    }, STARTUP_SYNC_KEY);
    // Initial load, then reset server to A and reload so reload lands on old /day?character=B.
    await gotoStable(page, `/day?character=${encodeURIComponent(idB)}`);
    await dismissBlockingOverlays(page);
    await writeServer(page, 'settings-cache', {
      ...(prevSettings ?? {}),
      updatedAt: Date.now() + 120_000,
      shared: {
        ...(prevSettings?.shared ?? {}),
        activeCharacterId: idA,
        activeLookId: `look-${idA}`,
        activeCharacterDescriptor: castA.descriptor,
      },
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await dismissBlockingOverlays(page);

    await expect
      .poll(
        async () => (await readAppKv<SettingsCache>(page, SETTINGS_KEY))?.shared?.activeCharacterId,
        { timeout: 15_000 }
      )
      .toBe(idA);

    // Navigate in-app to /characters (which does not ask isOldAddressNavigation), then open B's Short.
    await page.getByRole('link', { name: /^Cast$/i }).first().click();
    await page.waitForURL('**/characters**', { timeout: 15_000 });
    await dismissBlockingOverlays(page);

    // Open B's menu on the Cast page and click "Open Short" (exact same /day?character=B URL).
    await page.getByTestId(`cast-roster-more-${idB}`).click();
    await page.getByRole('button', { name: 'Open Short' }).click();
    await page.waitForURL(`**/day?character=${encodeURIComponent(idB)}**`, { timeout: 15_000 });
    await dismissBlockingOverlays(page);

    await expect
      .poll(
        async () => {
          const settings = await readAppKv<SettingsCache>(page, SETTINGS_KEY);
          return settings?.shared?.activeCharacterId === idB &&
            settings?.shared?.activeLookId === `look-${idB}`
            ? `${idB}:look-${idB}`
            : null;
        },
        { timeout: 15_000 }
      )
      .toBe(`${idB}:look-${idB}`);

    const serverExtrasAfter = await readServer<StudioExtras>(page, 'studio-extras');
    expect(serverExtrasAfter?.characters?.find(c => c.id === idA)?.descriptor).toBe(
      castA.descriptor
    );
    expect(serverExtrasAfter?.characters?.find(c => c.id === idB)?.descriptor).toBe(
      castB.descriptor
    );
  } finally {
    if (prevSettings !== null) await writeServer(page, 'settings-cache', prevSettings);
    if (prevExtras !== null) await writeServer(page, 'studio-extras', prevExtras);
  }
});

/** The server's Casts and its active Cast, put back afterwards. */
async function withServer(page: Page, run: () => Promise<void>) {
  await ensureAuthenticated(page);
  const settings = await readServer<SettingsCache>(page, 'settings-cache');
  const extras = await readServer<StudioExtras>(page, 'studio-extras');
  await page.addInitScript(flag => localStorage.setItem(flag, '1'), STARTUP_SYNC_KEY);
  try {
    await run();
  } finally {
    if (settings !== null) await writeServer(page, 'settings-cache', settings);
    if (extras !== null) await writeServer(page, 'studio-extras', extras);
  }
}
const setServer = async (page: Page, casts: CastRecord[], active: CastRecord, more = {}) => {
  const extras = await readServer<StudioExtras>(page, 'studio-extras');
  const settings = await readServer<SettingsCache>(page, 'settings-cache');
  const at = Date.now();
  await writeServer(page, 'studio-extras', { ...extras, updatedAt: at, characters: casts });
  await writeServer(page, 'settings-cache', {
    ...settings,
    updatedAt: at,
    shared: {
      ...settings?.shared,
      activeCharacterId: active.id,
      activeLookId: active.activeLookId,
      activeCharacterDescriptor: active.descriptor,
      ...more,
    },
  });
};
const sharedOf = async (page: Page) =>
  (await readAppKv<SettingsCache>(page, SETTINGS_KEY))?.shared ?? {};
const castPair = () =>
  ['A', 'B'].map(name =>
    makeCast(`cast-899-${name}-${randomUUID().slice(0, 8)}`, `Used ${name}`, `coat of ${name}`)
  ) as [CastRecord, CastRecord];

for (const pagePath of ['/day', '/scene', '/fitting', '/cut'] as const) {
  test(`${pagePath}: another Cast open, the linked one arrives late: nothing of the other stays (#899)`, async ({
    page,
  }) => {
    await withServer(page, async () => {
      const [a, b] = castPair();
      const face = `face-of-${a.id}.png`;
      await setServer(page, [a], a, { ipAdapterImageFilename: face });
      await gotoStable(page, pagePath);
      await expect
        .poll(async () => (await sharedOf(page)).activeCharacterId, { timeout: 15_000 })
        .toBe(a.id);
      await page.goto('/manifest.json');
      await setServer(page, [a, b], a);
      // Seen on the way: B's id beside A's look would be A's face under B.
      await page.addInitScript(() => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (row: { key?: string; value?: unknown }, ...rest) {
          if (row?.key === 'comfy-prompt-tool-settings-v1') {
            const shared = (row.value as { shared?: Record<string, unknown> })?.shared;
            const seen = JSON.parse(sessionStorage.getItem('seen-899') ?? '[]') as unknown[];
            seen.push([shared?.activeCharacterId, shared?.activeCharacterDescriptor]);
            sessionStorage.setItem('seen-899', JSON.stringify(seen));
          }
          return put.call(this, row, ...rest);
        };
      });
      await gotoStable(page, `${pagePath}?character=${encodeURIComponent(b.id)}`);
      await expect
        .poll(async () => (await sharedOf(page)).activeLookId, { timeout: 20_000 })
        .toBe(b.activeLookId);
      const shared = await sharedOf(page);
      expect(shared.activeCharacterId).toBe(b.id);
      expect(JSON.stringify(shared)).not.toContain(a.id);
      expect(shared.activeCharacterDescriptor).toBe(b.descriptor);
      const seen = await page.evaluate(
        () => JSON.parse(sessionStorage.getItem('seen-899') ?? '[]') as [string, string][]
      );
      expect(seen.filter(([id, text]) => id === b.id && text === a.descriptor)).toEqual([]);
    });
  });

  test(`${pagePath}: the linked Cast already open, no pictures yet: it stays, not the server's newer one (#899)`, async ({
    page,
  }) => {
    await withServer(page, async () => {
      const [a, b] = castPair();
      await setServer(page, [a, b], b);
      await gotoStable(page, pagePath);
      await expect
        .poll(async () => (await sharedOf(page)).activeCharacterId, { timeout: 15_000 })
        .toBe(b.id);
      await page.goto('/manifest.json');
      await setServer(page, [a, b], a);
      await gotoStable(page, `${pagePath}?character=${encodeURIComponent(b.id)}`);
      // Long enough for the start to have read the server.
      await page.waitForTimeout(6000);
      expect((await sharedOf(page)).activeCharacterId).toBe(b.id);
    });
  });
}
