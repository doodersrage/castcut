import { request, type Page } from '@playwright/test';
import { e2eApiHeaders } from './auth';

/**
 * GET on a connection of its own, for a check made after a long wait (#75).
 *
 * `page.request` keeps its connections open between requests. After a minute of polling a server
 * run, the next GET can go out on a connection the server is closing for idleness at that same
 * moment (Node closes idle ones at about 6 s), and it fails with `read ECONNRESET`. The connection
 * log caught exactly that in CI (2026-12-06: idle 6.07 s and 6.71 s, server closed it 3 ms before
 * the request). A new request context has no idle connection to reuse. It carries the page's
 * cookies, so it works with sign-in on.
 */
export async function getOnFreshConnection(page: Page, url: string): Promise<Buffer> {
  const fresh = await request.newContext({
    storageState: await page.context().storageState(),
    // The same API token the config gives every request (playwright.config.ts).
    extraHTTPHeaders: e2eApiHeaders(),
  });
  try {
    const response = await fresh.get(new URL(url, page.url()).href);
    if (!response.ok()) throw new Error(`GET ${url}: ${response.status()}`);
    return await response.body();
  } finally {
    await fresh.dispose();
  }
}
