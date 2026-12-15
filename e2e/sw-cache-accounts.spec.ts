import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { e2eApiHeaders } from './helpers/auth';
import { allowOnTestServer } from './helpers/fake-comfyui';
import { gotoStable } from './helpers/navigation';
import { apiPost } from './helpers/read-retry';

/**
 * One browser, two accounts (2026-12-09). public/sw-gallery.js kept /api/comfyui/view answers by
 * address alone and served them without asking the server, so the next account signed in on the
 * browser was shown the first one's pictures, though the server would have refused it. The
 * worker now keeps and serves a copy only when the server says it is shared (sign-in off).
 *
 * CI runs this file with sign-in off (the full run: the copy still works) and on
 * (`npm run test:e2e:signin`: B never gets A's copy).
 */

/**
 * A ComfyUI stand-in whose /view answers what the test says, on a port of its own. Its
 * /upload/image keeps nothing and answers `uploadAs` (input), so the app records the uploader as
 * that file's owner (the owner rule, #143).
 */
async function startViewStandIn() {
  const files = new Map<string, Buffer>();
  const state = { uploadAs: '' };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stand-in');
    if (req.method === 'POST' && url.pathname === '/upload/image') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ name: state.uploadAs, subfolder: '', type: 'input' }));
      });
      return;
    }
    if (url.pathname === '/view') {
      const bytes = files.get(url.searchParams.get('filename') ?? '');
      if (!bytes) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('not found');
      }
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(bytes);
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    files,
    state,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

/** A small PNG of its own: told apart from any other by its bytes. */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
const pictureOf = (tag: string) => Buffer.concat([TINY_PNG, Buffer.from(`castcut-e2e:${tag}`)]);

/** The gallery worker controls the page (as GalleryPwaRegister registers it). */
async function underGalleryWorker(page: Page): Promise<void> {
  await gotoStable(page, '/queue');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw-gallery.js');
    await navigator.serviceWorker.ready;
  });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? ''), {
      timeout: 30_000,
    })
    .toContain('/sw-gallery.js');
}

/** The picture as the page gets it: status and bytes (base64). */
async function pageGet(page: Page, url: string): Promise<{ status: number; body: string }> {
  return page.evaluate(async target => {
    const response = await fetch(target);
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { status: response.status, body: btoa(binary) };
  }, url);
}

async function signInEnabled(page: Page): Promise<boolean> {
  const response = await page.request.get('/api/auth/session', { headers: e2eApiHeaders() });
  const body = (await response.json()) as { authEnabled?: boolean };
  return body.authEnabled === true;
}

test.describe('the gallery worker’s picture copy', () => {
  let standIn: Awaited<ReturnType<typeof startViewStandIn>>;

  test.beforeEach(async ({ page }) => {
    standIn = await startViewStandIn();
    await allowOnTestServer(page, standIn.url);
  });

  test.afterEach(async () => {
    await standIn.close();
  });

  test('sign-in on: account B on the same browser is never served account A’s kept picture', async ({
    page,
  }) => {
    test.skip(!(await signInEnabled(page)), 'Sign-in is off for this run.');

    // Account B, made by the admin (account A, the run's signed-in user).
    const userB = `e2e-swcache-${Date.now().toString(36)}`;
    const passwordB = randomBytes(12).toString('hex');
    const origin = new URL(process.env.PROMPT_API_URL ?? 'http://127.0.0.1:47832').origin;
    const made = await apiPost(page.request, '/api/auth/users', {
      headers: { ...e2eApiHeaders(), Origin: origin },
      data: { username: userB, password: passwordB, role: 'user' },
    });
    expect(made.ok(), await made.text()).toBe(true);

    const name = `swcache-a-${Date.now().toString(36)}.png`;
    const control = `swcache-b-${Date.now().toString(36)}.png`;
    const pictureA = pictureOf(name);
    standIn.files.set(name, pictureA);
    standIn.files.set(control, pictureOf(control));
    const viewOf = (filename: string, type = 'output') =>
      `/api/comfyui/view?filename=${filename}&subfolder=&type=${type}&comfyUrl=${encodeURIComponent(standIn.url)}`;

    // A sees their picture, through the worker.
    await underGalleryWorker(page);
    const asA = await pageGet(page, viewOf(name));
    expect(asA.status).toBe(200);
    expect(Buffer.from(asA.body, 'base64').equals(pictureA)).toBe(true);

    // The server now refuses that picture (as it does to anyone but its owner, #143).
    standIn.files.delete(name);

    // A signs out; B signs in on the same browser.
    await page.evaluate(async () => {
      await fetch('/api/auth/logout', { method: 'POST' });
    });
    const login = await apiPost(page.request, '/api/auth/login', {
      headers: e2eApiHeaders(),
      data: { username: userB, password: passwordB },
    });
    expect(login.ok(), await login.text()).toBe(true);
    await underGalleryWorker(page);

    // B can see pictures (the control: one B sent, so B's under the owner rule, #143), so the
    // worker and the route work for B...
    standIn.state.uploadAs = control;
    const sent = await apiPost(page.request, '/api/comfyui/upload', {
      headers: { ...e2eApiHeaders(), Origin: origin },
      data: {
        image: pictureOf(control).toString('base64'),
        filename: control,
        mimeType: 'image/png',
        comfyUrl: standIn.url,
        keepName: true,
      },
    });
    expect(sent.ok(), await sent.text()).toBe(true);
    const controlAsB = await pageGet(page, viewOf(control, 'input'));
    expect(controlAsB.status).toBe(200);
    // ...but A's picture is never served from a copy kept for A.
    const asB = await pageGet(page, viewOf(name));
    expect(asB.status).not.toBe(200);
    expect(Buffer.from(asB.body, 'base64').includes(pictureA)).toBe(false);

    // And nothing of A's stays in the browser's Cache Storage.
    const kept = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const key of await caches.keys()) {
        const cache = await caches.open(key);
        for (const request of await cache.keys()) urls.push(request.url);
      }
      return urls;
    });
    expect(kept.filter(u => u.includes('/api/comfyui/view'))).toEqual([]);
  });

  test('sign-in off: the worker still keeps a picture and serves it again', async ({ page }) => {
    test.skip(await signInEnabled(page), 'Sign-in is on for this run.');

    const name = `swcache-off-${Date.now().toString(36)}.png`;
    const picture = pictureOf(name);
    standIn.files.set(name, picture);
    const view = `/api/comfyui/view?filename=${name}&subfolder=&type=output&comfyUrl=${encodeURIComponent(standIn.url)}`;

    await underGalleryWorker(page);
    expect((await pageGet(page, view)).status).toBe(200);
    // Kept by the worker (Cache Storage), not only by the browser's HTTP cache.
    await expect
      .poll(() =>
        page.evaluate(async target => {
          const hit = await caches.match(new URL(target, location.origin).toString());
          return hit?.status ?? 0;
        }, view)
      )
      .toBe(200);
    // Gone from ComfyUI: the kept copy still shows.
    standIn.files.delete(name);
    const again = await pageGet(page, view);
    expect(again.status).toBe(200);
    expect(Buffer.from(again.body, 'base64').equals(picture)).toBe(true);
  });
});
