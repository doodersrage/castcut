import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { test, expect, type Page } from '@playwright/test';
import { ensureAuthenticated } from './helpers/auth';
import { seedSettingsCacheOnNextLoad } from './helpers/idb';
import { gotoStable, waitForHydrated } from './helpers/navigation';
import { apiGet, apiPost } from './helpers/read-retry';
import { dismissBlockingOverlays } from './helpers/overlays';
import { isolateServerStorage } from './helpers/storage';
import { FAKE_COMFY_URL, isStillJob, allowOnTestServer, startFakeComfyUi } from './helpers/fake-comfyui';
import { adobeRgbProfile } from '../src/lib/media/icc-test-profiles';

/**
 * Pictures arriving (src/lib/media/arrival-server.ts), through each entry route the server has:
 * a small upload, a gallery import re-sent by a server run, a Cast transfer. Each reaches ComfyUI
 * (a stand-in at the test server's own ComfyUI address) upright and in sRGB, converted from its
 * Display P3 or Adobe RGB profile, with the original kept untouched; a picture with no profile
 * reaches it byte-identical; a converted plate says so.
 */

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  await isolateServerStorage(page);
  await ensureAuthenticated(page);
});

const RED = { r: 200, g: 60, b: 40 };
const CAST = 'e2e-arrival';
const port = Number(new URL(FAKE_COMFY_URL).port);
const profileDir = mkdtempSync(path.join(tmpdir(), 'castcut-arrival-icc-'));
const adobeFile = path.join(profileDir, 'adobe-rgb.icc');
writeFileSync(adobeFile, adobeRgbProfile());

/** The red patch, saved with this profile (its stored numbers are the profile's, not sRGB's). */
async function picture(profile: 'p3' | 'adobe' | null, format: 'png' | 'jpeg' = 'png') {
  let made = sharp({ create: { width: 64, height: 48, channels: 3, background: RED } });
  if (profile) made = made.withIccProfile(profile === 'p3' ? 'p3' : adobeFile);
  return format === 'png' ? made.png().toBuffer() : made.jpeg({ quality: 100 }).toBuffer();
}

async function srgbPixel(bytes: Buffer) {
  const meta = await sharp(bytes).metadata();
  expect(meta.icc, 'the working copy is plain sRGB').toBeUndefined();
  return [...(await sharp(bytes).raw().toBuffer()).subarray(0, 3)];
}

const closeTo = (got: number[], want: number[]) =>
  got.every((value, i) => Math.abs(value - want[i]!) <= 2);

type FakeComfy = Awaited<ReturnType<typeof startFakeComfyUi>>;

/**
 * The picture ComfyUI got for this upload, found by the name the upload route returned. Not by
 * its place in the list: background server work uploads to the same stand-in (a 1×1 picture
 * arrived first in CI, 2026-12-07).
 */
function receivedAs(comfy: FakeComfy, result: { name: string }): Buffer {
  const image = comfy.uploadedImages.find(entry => entry.savedAs === result.name);
  expect(image, `ComfyUI received ${result.name}`).toBeTruthy();
  return image!.bytes;
}

/** The first picture ComfyUI got that is this size (the test's own plate, not a stray 1×1). */
async function receivedOfSize(comfy: FakeComfy, width: number, height: number) {
  for (const image of comfy.uploadedImages) {
    const meta = await sharp(image.bytes).metadata();
    if (meta.width === width && meta.height === height) return image.bytes;
  }
  return null;
}

async function upload(page: Page, bytes: Buffer, name: string, mimeType: string) {
  const response = await apiPost(page.request, '/api/comfyui/upload', {
    multipart: { image: { name, mimeType, buffer: bytes } },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { name: string; arrival?: Record<string, unknown> };
}

test('a small upload: P3 and Adobe RGB arrive in sRGB, each orientation tag upright, no profile untouched', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const comfy = await startFakeComfyUi({ port });
  await allowOnTestServer(page, comfy.url);
  try {
    for (const [profile, format, name] of [
      ['p3', 'png', 'Display P3'],
      ['p3', 'jpeg', 'Display P3'],
      ['adobe', 'jpeg', 'Adobe RGB (1998)'],
    ] as const) {
      const bytes = await picture(profile, format);
      const result = await upload(page, bytes, `plate.${format === 'png' ? 'png' : 'jpg'}`, `image/${format}`);
      expect(result.arrival?.colourFrom).toBe(name);
      const sent = receivedAs(comfy, result);
      const got = await srgbPixel(sent);
      expect(closeTo(got, [200, 60, 40]), `${name} ${format}: ${got}`).toBe(true);
    }
    for (let orientation = 2; orientation <= 8; orientation += 1) {
      const photo = await sharp({ create: { width: 60, height: 20, channels: 3, background: RED } })
        .withMetadata({ orientation })
        .jpeg()
        .toBuffer();
      const result = await upload(page, photo, `phone-${orientation}.jpg`, 'image/jpeg');
      expect(result.arrival?.turnedUpright).toBe(orientation);
      const meta = await sharp(receivedAs(comfy, result)).metadata();
      // Tags 5–8 turn it a quarter: 60×20 stands as 20×60.
      expect([meta.width, meta.height]).toEqual(orientation >= 5 ? [20, 60] : [60, 20]);
      expect([undefined, 1]).toContain(meta.orientation);
    }
    const plain = await picture(null);
    const result = await upload(page, plain, 'plain.png', 'image/png');
    expect(result.arrival).toBeUndefined();
    expect(receivedAs(comfy, result).equals(plain)).toBe(true);
  } finally {
    await comfy.close();
  }
});

test('a gallery import re-sent by a server run: the stored original untouched, ComfyUI gets sRGB', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const comfy = await startFakeComfyUi({ port, renderMs: 300 });
  await allowOnTestServer(page, comfy.url);
  try {
    const p3 = await picture('p3');
    const imported = await apiPost(page.request, '/api/gallery/media/persist', {
      multipart: {
        kind: 'original',
        galleryEntryId: randomUUID(),
        filename: 'phone-plate.png',
        file: { name: 'phone-plate.png', mimeType: 'image/png', buffer: p3 },
      },
    });
    expect(imported.ok(), await imported.text()).toBe(true);
    const plateUrl = ((await imported.json()) as { originalUrl: string }).originalUrl;
    // The gallery keeps the original, byte for byte.
    expect((await (await apiGet(page.request, plateUrl)).body()).equals(p3)).toBe(true);
    const scene = (id: string, at: number) => ({
      id,
      castId: CAST,
      name: id,
      slot: { id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' },
      dayMood: 'everyday',
      takes: [],
      createdAt: at,
      updatedAt: at,
    });
    const sceneId = `arrival-${Date.now().toString(36)}`;
    await seedSettingsCacheOnNextLoad(
      page,
      {
        shared: { activeCharacterId: CAST },
        characters: {
          version: 1,
          characters: [
            {
              id: CAST,
              name: 'Arrival Cast',
              version: 1,
              updatedAt: Date.now(),
              descriptor: 'a woman in her thirties with short dark hair',
              traits: { sex: 'woman' },
              ipAdapter: { imageFilename: 'arrival.png', imageUrl: plateUrl },
            },
          ],
          removedIds: [],
        },
        comfyUi: { apiUrl: comfy.url },
        tools: {
          scene: {
            isolateSubject: false,
            scenes: [scene(sceneId, 3)],
            activeSceneId: sceneId,
            stillsCharacterId: CAST,
            dayMood: 'everyday',
            run: {
              id: `run-${sceneId}`,
              castId: CAST,
              label: 'Arrival run',
              items: [{ sceneId, include: true }],
              maxTakes: 4,
              maxMinutes: 30,
              skipKept: true,
              onServer: true,
              state: 'prepared',
              position: 0,
              log: [],
              createdAt: 1,
              updatedAt: 1,
            },
          },
        },
      },
      { once: true }
    );
    await gotoStable(page, `/script?character=${CAST}`);
    await dismissBlockingOverlays(page);
    const state = page.getByTestId('scene-run-state');
    await expect(state).toBeVisible({ timeout: 60_000 });
    const before = await state.getAttribute('data-state');
    await expect
      .poll(
        async () => {
          const now = await state.getAttribute('data-state');
          // The run can start between the read and the click, and Start is gone then: a click that
          // waits for it would use up the whole poll. The next read decides.
          if (now === before)
            await page
              .getByTestId('scene-run-start')
              .click({ timeout: 4000 })
              .catch(() => undefined);
          return now;
        },
        { timeout: 150_000, intervals: [5000] }
      )
      .not.toBe(before);
    await expect.poll(() => comfy.jobs.filter(isStillJob).length, { timeout: 150_000 }).toBeGreaterThan(0);
    // The plate as ComfyUI got it: converted, not the P3 numbers.
    const plate = await receivedOfSize(comfy, 64, 48);
    expect(plate, 'the plate reached ComfyUI').toBeTruthy();
    expect(closeTo(await srgbPixel(plate!), [200, 60, 40])).toBe(true);
    // Still the original in the gallery. A read after minutes of waiting on the run: the server
    // can close the pooled connection just as it is reused, so it is sent again once on a reset (#75).
    const original = await apiGet(page.request, plateUrl);
    expect(original.ok(), `GET ${plateUrl}: ${original.status()}`).toBe(true);
    expect((await original.body()).equals(p3)).toBe(true);
  } finally {
    await comfy.close();
  }
});

test('a Cast transfer: its P3 picture arrives in sRGB, and the plate says it was colour corrected', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const comfy = await startFakeComfyUi({ port });
  await allowOnTestServer(page, comfy.url);
  try {
    const p3 = await picture('p3');
    const castFile = {
      kind: 'castcut-cast',
      version: 1,
      exportedAt: Date.now(),
      character: { id: 'transfer-arrival', name: 'Transfer Arrival', version: 1, updatedAt: Date.now() },
      picture: { name: 'plate.png', dataUrl: `data:image/png;base64,${p3.toString('base64')}` },
      stories: [],
    };
    await gotoStable(page, '/characters');
    await dismissBlockingOverlays(page);
    // Set once, when the page reacts to it: a second import gets another id, by design (#745).
    const input = page.getByTestId('cast-import-input');
    await waitForHydrated(input, 60_000);
    await input.setInputFiles({
      name: 'transfer-arrival.castcut-cast.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(castFile)),
    });
    await page.waitForURL(/\/characters\/transfer-arrival(?:$|[?#])/, {
      timeout: 60_000,
      waitUntil: 'commit',
    });
    // The Cast's own 64×48 plate, not whatever else reached the stand-in first.
    await expect.poll(() => receivedOfSize(comfy, 64, 48), { timeout: 60_000 }).toBeTruthy();
    const plate = (await receivedOfSize(comfy, 64, 48))!;
    expect(closeTo(await srgbPixel(plate), [200, 60, 40])).toBe(true);
    // The plate, on the Cast page, says what was done and when.
    await expect(page.getByTestId('cast-look-plate-arrival')).toContainText(
      /Colour corrected from its Display P3 profile on .+; new stills may look slightly more saturated than earlier takes\./,
      { timeout: 60_000 }
    );
  } finally {
    await comfy.close();
  }
});
