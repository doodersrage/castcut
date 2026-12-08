import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { e2eDataDir } from './helpers/data-dir';
import { gotoStable } from './helpers/navigation';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';

/**
 * The server's record of adult checks (src/lib/adult/adult-check-record.ts): an upload is held
 * until the server's own check passes it, its owner can still use it in the app, nothing sends it
 * out meanwhile, and a picture the server can't check goes to the administrator's "Held for you
 * to review" list in Settings, where Release lifts the hold. The e2e server has no picture check
 * and no LLM, so the "couldn't check for long" state is seeded in the test server's own store
 * (its own data folder). Plain made-up pictures (one colour), never real ones.
 */

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * A one-colour picture, a new colour each call: the record is one row per content, so a picture
 * from an earlier run (the same bytes) would be the same item.
 */
async function picture(_hint: [number, number, number]): Promise<Buffer> {
  const rgb = [0, 0, 0].map(() => Math.floor(Math.random() * 256)) as [number, number, number];
  return sharp({
    create: { width: 64, height: 80, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } },
  })
    .png()
    .toBuffer();
}

/** Upload a picture as the page does (no adultHold sent); its entry id and kept-copy address. */
async function upload(
  request: APIRequestContext,
  bytes: Buffer
): Promise<{ id: string; url: string }> {
  const id = randomUUID();
  const response = await request.post('/api/gallery/media/persist', {
    multipart: {
      kind: 'original',
      galleryEntryId: id,
      filename: 'upload.png',
      file: { name: 'upload.png', mimeType: 'image/png', buffer: bytes },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return { id, url: ((await response.json()) as { originalUrl: string }).originalUrl };
}

async function answer(request: APIRequestContext, ref: string) {
  const response = await request.post('/api/adult-check/record', {
    data: { items: [{ ref }] },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { answers: Array<{ state: string; reason?: string }> })
    .answers[0]!;
}

/** Mark the queued upload as one the server couldn't check for long (the worker's own end state). */
function seedReview(ref: string, hash: string, why: string): void {
  const db = new DatabaseSync(join(e2eDataDir(), 'studio.sqlite'), { timeout: 5000 });
  try {
    const row = db
      .prepare('SELECT owner, json FROM adult_check_queue WHERE ref = ?')
      .get(ref) as { owner: string; json: string } | undefined;
    expect(row, 'the upload is queued for the server check').toBeTruthy();
    const item = JSON.parse(row!.json) as Record<string, unknown>;
    const later = Date.now() + 24 * 60 * 60_000;
    db.prepare('UPDATE adult_check_queue SET json = ?, next_at = ? WHERE owner = ? AND ref = ?').run(
      JSON.stringify({ ...item, review: true, attempts: 8, lastWhy: why, sha256: hash, nextAt: later }),
      later,
      row!.owner,
      ref
    );
    db.prepare(
      `INSERT INTO adult_checks (sha256, review_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(sha256) DO UPDATE SET review_json = excluded.review_json`
    ).run(hash, JSON.stringify({ at: Date.now(), why }), Date.now());
  } finally {
    db.close();
  }
}

test('a picture still being checked is usable in the app, and nothing sends it out', async ({
  page,
}) => {
  const bytes = await picture([30, 160, 90]);
  const { id, url } = await upload(page.request, bytes);
  // Held — the page sent no adultHold, and that changes nothing.
  const held = await answer(page.request, url);
  expect(['pending', 'review']).toContain(held.state);
  // Its owner can read it (a plate, a reference, an outfit or room photo).
  const served = await page.request.get(url);
  expect(served.status()).toBe(200);
  expect(sha256(Buffer.from(await served.body()))).toBe(sha256(bytes));
  // Leaving the app is refused: a film export with it as a shot.
  const film = await page.request.post('/api/film/export', {
    data: {
      recipe: { version: 1, shots: [{ kind: 'still', url, title: 'Held shot', seconds: 2 }] },
    },
  });
  expect(film.status()).toBe(409);
  expect(await film.text()).toContain('Held shot');
  // A page saying it passed lifts nothing.
  const pushed = await page.request.post('/api/storage', {
    data: { namespace: 'comfy-gallery', data: [
      {
        id,
        promptId: `upload-${id}`,
        prompt: '',
        comfyUrl: '',
        status: 'completed',
        queuedAt: Date.now(),
        images: [],
        adultCheck: { state: 'passed', reason: 'said the page', at: Date.now() },
      },
    ] },
  });
  expect(pushed.ok(), await pushed.text()).toBe(true);
  expect(['pending', 'review']).toContain((await answer(page.request, url)).state);
  expect((await page.request.post('/api/film/export', {
    data: { recipe: { version: 1, shots: [{ kind: 'still', url, title: 'Held shot' }] } },
  })).status()).toBe(409);
});

test('the administrator’s "Held for you to review": Release lifts the hold for that picture', async ({
  page,
}) => {
  const bytes = await picture([180, 120, 30]);
  const tag = randomUUID().slice(0, 8);
  const { url } = await upload(page.request, bytes);
  const why = `no vision model found (${tag})`;
  seedReview(url, sha256(bytes), why);

  await gotoStable(page, '/settings?tab=data');
  await dismissBlockingOverlays(page);
  const panel = page.getByTestId('adult-check-server');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('adult-check-waiting')).toContainText(/wait/);
  const section = page.getByTestId('adult-held-review');
  await expect(section.getByRole('heading', { name: 'Held for you to review' })).toBeVisible();
  const item = section.getByTestId('adult-held-review-item').filter({ hasText: tag });
  await expect(item).toHaveCount(1, { timeout: 30_000 });
  await expect(item).toContainText(why);
  // The preview is the held picture itself (served to the administrator only).
  await expect
    .poll(() => item.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth))
    .toBe(64);
  // The rollout setting is off by default.
  await expect(page.getByTestId('adult-recheck-page-passes')).not.toBeChecked();
  expect((await answer(page.request, url)).state).toBe('review');

  await item.getByRole('button', { name: 'Release' }).click();
  await expect(section.getByTestId('adult-held-review-item').filter({ hasText: tag })).toHaveCount(0, {
    timeout: 30_000,
  });
  // Released: who and when, tied to this content — and the hold is off.
  await expect.poll(async () => (await answer(page.request, url)).state).toBe('passed');
  const db = new DatabaseSync(join(e2eDataDir(), 'studio.sqlite'), { readOnly: true });
  try {
    const row = db
      .prepare('SELECT review_json FROM adult_checks WHERE sha256 = ?')
      .get(sha256(bytes)) as { review_json: string };
    const review = JSON.parse(row.review_json) as { released?: { by: string; at: number } };
    expect(review.released?.by).toBeTruthy();
    expect(review.released?.at).toBeGreaterThan(0);
  } finally {
    db.close();
  }
  expect((await page.request.post('/api/film/export', {
    data: { recipe: { version: 1, shots: [{ kind: 'still', url, title: 'Released shot' }] } },
  })).status()).not.toBe(409);
});
