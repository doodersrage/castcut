import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { EXPLICIT_DEFINITION } from '../src/lib/adult/explicit-check';
import { e2eApiHeaders, ensureAuthenticated } from './helpers/auth';
import { e2eDataDir } from './helpers/data-dir';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * Pictures held as explicit with adult content off (src/lib/adult/explicit-check.ts): only the
 * administrator sees them — in the Gallery's "Held for you to review", with a preview, Release and
 * Delete (Delete asks first) — and nobody else gets the list, a preview or a decision. The holds
 * are seeded in the test server's own store (its own data folder, e2e/helpers/data-dir.ts): the
 * e2e server has no picture check and no LLM, so nothing is held the real way here (the unit tests
 * cover that). Plain made-up pictures (one colour), never real ones.
 *
 * Sign-in on (`PROMPT_AUTH_ENABLED=true`, as `npm run test:e2e:signin`): the admin account and a
 * second, ordinary account. Sign-in off: the local user is the administrator (the first test).
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function picture(rgb: [number, number, number]): Promise<Buffer> {
  return sharp({
    create: { width: 64, height: 80, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } },
  })
    .png()
    .toBuffer();
}

/** A picture kept on the server for whoever `request` is signed in as; its address. */
async function keep(request: APIRequestContext, bytes: Buffer): Promise<string> {
  const response = await request.post('/api/gallery/media/persist', {
    multipart: {
      kind: 'original',
      galleryEntryId: randomUUID(),
      filename: 'held.png',
      file: { name: 'held.png', mimeType: 'image/png', buffer: bytes },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { originalUrl: string }).originalUrl;
}

/** Who is signed in (null with sign-in off). */
async function signedInUser(request: APIRequestContext): Promise<{ id: string } | null> {
  const response = await request.get('/api/auth/session');
  if (!response.ok()) return null;
  const data = (await response.json()) as { authEnabled?: boolean; user?: { id: string } | null };
  return data.authEnabled && data.user ? data.user : null;
}

/** Seed held items in the test server's store (kv `adult-explicit-held`, the shared scope). */
function seedHeld(
  items: Array<{ h: string; o: string; ref: string; p: string; reason: string; age?: string }>
): void {
  const db = new DatabaseSync(join(e2eDataDir(), 'studio.sqlite'), { timeout: 5000 });
  try {
    const row = db
      .prepare("SELECT json FROM kv WHERE scope = 'global' AND key = 'adult-explicit-held'")
      .get() as { json?: string } | undefined;
    const doc = row?.json
      ? (JSON.parse(row.json) as { v: 1; items: Record<string, unknown> })
      : { v: 1 as const, items: {} as Record<string, unknown> };
    for (const item of items) doc.items[item.h] = { ...item, kind: 'still', at: Date.now() };
    db.prepare(
      "INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES ('global', 'adult-explicit-held', ?, ?)"
    ).run(JSON.stringify(doc), Date.now());
  } finally {
    db.close();
  }
}

async function openGallery(page: Page) {
  await gotoStable(page, '/gallery');
  await dismissBlockingOverlays(page);
}

test('the administrator sees held pictures with a preview, releases one and deletes another after confirming', async ({
  page,
}) => {
  const me = await signedInUser(page.request);
  const owner = me ? `user:${me.id}` : 'global';
  const tag = randomUUID().slice(0, 8);
  const first = await picture([200, 40, 40]);
  const second = await picture([40, 40, 200]);
  const firstRef = await keep(page.request, first);
  // The second names a ComfyUI output file: the test server has no ComfyUI folder on this
  // machine, so Delete can't remove it — and must say so.
  const secondRef = `/api/comfyui/view?filename=held-${tag}.png&subfolder=&type=output`;
  seedHeld([
    { h: sha256(first), o: owner, ref: firstRef, p: `job-a-${tag}`, reason: 'explicit (91%)', age: 'passed' },
    { h: sha256(second), o: owner, ref: secondRef, p: `job-b-${tag}`, reason: `explicit (88%) ${tag}`, age: 'passed' },
  ]);

  await openGallery(page);
  const section = page.getByTestId('gallery-explicit-held');
  await expect(section).toBeVisible({ timeout: 30_000 });
  await expect(section.getByRole('heading', { name: /Held for you to review/ })).toBeVisible();
  const items = section.getByTestId('gallery-explicit-item');
  const ours = items.filter({ has: page.locator(`img[src*="${sha256(first)}"]`) });
  await expect(ours).toHaveCount(1);
  await expect(ours.getByTestId('gallery-explicit-badge')).toHaveText('Explicit');
  // What was asked: the definition, word for word.
  const asked = section.getByTestId('gallery-explicit-definition');
  await asked.getByText('What was asked').click();
  for (const line of EXPLICIT_DEFINITION.split('\n')) await expect(asked).toContainText(line);
  // The preview is the held picture itself, served to the administrator only.
  await expect
    .poll(() => ours.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth))
    .toBe(64);

  // Release, from the keyboard.
  const before = await items.count();
  const release = ours.getByTestId('gallery-explicit-release');
  await release.focus();
  await page.keyboard.press('Enter');
  await expect(items).toHaveCount(before - 1, { timeout: 15_000 });
  const decisions = (await (
    await page.request.get('/api/adult-check/explicit?mine=1', { headers: e2eApiHeaders() })
  ).json()) as { decisions: Array<{ h: string; decision: string; by: string; at: number }> };
  const released = decisions.decisions.find(item => item.h === sha256(first));
  expect(released?.decision).toBe('released');
  expect(released?.by).toBe(me ? me.id : 'local');
  expect(typeof released?.at).toBe('number');

  // Delete asks first: Cancel keeps it, Delete removes it.
  const other = items.filter({ hasText: tag });
  await other.getByTestId('gallery-explicit-delete').click();
  await page.getByTestId('confirm-dialog-cancel').click();
  await expect(other).toHaveCount(1);
  await other.getByTestId('gallery-explicit-delete').click();
  await page.getByTestId('confirm-dialog-confirm').click();
  await expect(other).toHaveCount(0, { timeout: 15_000 });
  // Never silent: the file it couldn't remove is named, with why.
  await expect(section.getByRole('status')).toContainText(
    /Deleted from the Gallery; the ComfyUI file couldn't be removed: \S/,
    { timeout: 15_000 }
  );
  // A deleted picture's preview is gone for good.
  const preview = await page.request.get(`/api/adult-check/explicit/picture?id=${sha256(second)}`);
  expect(preview.status()).toBe(404);
});

test('another account never sees held pictures: no section, and the list, preview and decisions are refused', async ({
  page,
  browser,
  baseURL,
}) => {
  const me = await signedInUser(page.request);
  test.skip(!me, 'needs sign-in on (two accounts)');
  const username = `e2e-member-${randomUUID().slice(0, 8)}`;
  const password = `Member-${randomUUID()}-9x`;
  const created = await page.request.post('/api/auth/users', {
    headers: e2eApiHeaders(),
    data: { username, password, role: 'user' },
  });
  expect(created.ok(), await created.text()).toBe(true);

  // Its own requests carry the API token too when the run sets one (CI's second sign-in run).
  const context = await browser.newContext({
    baseURL,
    storageState: undefined,
    extraHTTPHeaders: e2eApiHeaders(),
  });
  try {
    const member = await context.newPage();
    await isolateServerStorage(member);
    const login = await member.request.post('/api/auth/login', {
      headers: e2eApiHeaders(),
      data: { username, password },
    });
    expect(login.ok(), await login.text()).toBe(true);
    const memberUser = await signedInUser(member.request);
    expect(memberUser).not.toBeNull();

    // A picture of the member's own, held as explicit.
    const bytes = await picture([30, 160, 60]);
    const ref = await keep(member.request, bytes);
    const h = sha256(bytes);
    seedHeld([{ h, o: `user:${memberUser!.id}`, ref, p: `job-m-${randomUUID().slice(0, 6)}`, reason: 'explicit (90%)', age: 'passed' }]);

    // The member: nothing in the Gallery, and every way in refused.
    await gotoStable(member, '/gallery');
    await dismissBlockingOverlays(member);
    await expect(member.getByRole('heading', { name: /Gallery/i }).first()).toBeVisible({ timeout: 30_000 });
    await member.waitForTimeout(1500);
    await expect(member.getByTestId('gallery-explicit-held')).toHaveCount(0);
    expect((await member.request.get('/api/adult-check/explicit')).status()).toBe(403);
    expect((await member.request.get(`/api/adult-check/explicit/picture?id=${h}`)).status()).toBe(403);
    expect(
      (await member.request.post('/api/adult-check/explicit', { data: { action: 'release', id: h } })).status()
    ).toBe(403);
    // Their own decisions list is theirs to read (nothing decided yet).
    const mine = (await (await member.request.get('/api/adult-check/explicit?mine=1')).json()) as {
      decisions: unknown[];
    };
    expect(mine.decisions).toEqual([]);

    // The administrator sees it, named by its owner.
    await openGallery(page);
    const item = page
      .getByTestId('gallery-explicit-item')
      .filter({ has: page.locator(`img[src*="${h}"]`) });
    await expect(item).toHaveCount(1, { timeout: 30_000 });
    await expect(item).toContainText(`By ${username}`);
  } finally {
    await context.close();
  }
});
