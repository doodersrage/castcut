/**
 * A stand-in for the episode writer's steps (/api/script-episode), for specs that answer them.
 * The page asks some steps itself (the outline, the bible, the read) and the server's writer job
 * asks the rest (each scene and its note, writer-job-server.ts): the test server is pointed here
 * with CASTCUT_WRITER_STEPS_URL. One answer serves both, in the spec's own process, so a spec
 * answers every step in one place, as `page.route` did when the page asked them all.
 */
import http from 'node:http';
import type { Page } from '@playwright/test';

/** Where the test server's writer job asks its steps (playwright.config.ts). */
export const FAKE_WRITER_URL =
  process.env.CASTCUT_WRITER_STEPS_URL?.trim() || 'http://127.0.0.1:47943';

/** The part of a Playwright route a spec's answer uses. */
export type WriterStepRoute = {
  request: () => { postDataJSON: () => unknown };
  fulfill: (answer: { status?: number; json?: unknown }) => Promise<void>;
};

let open: http.Server | null = null;

/**
 * Answer /api/script-episode for this page and for the server's writer job alike. Closed with
 * the page.
 */
export async function routeScriptEpisode(
  page: Page,
  answer: (route: WriterStepRoute) => Promise<unknown> | unknown
): Promise<void> {
  await page.route('**/api/script-episode', route => answer(route));
  if (open) await new Promise<void>(resolve => open!.close(() => resolve()));
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      let body: unknown = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        body = {};
      }
      let done = false;
      const fulfill = async ({ status = 200, json }: { status?: number; json?: unknown }) => {
        if (done) return;
        done = true;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json ?? {}));
      };
      Promise.resolve(answer({ request: () => ({ postDataJSON: () => body }), fulfill }))
        .then(() => fulfill({ status: 500, json: { error: 'The spec did not answer.' } }))
        .catch(error =>
          fulfill({
            status: 500,
            json: { error: error instanceof Error ? error.message : 'error' },
          })
        );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(new URL(FAKE_WRITER_URL).port), '127.0.0.1', resolve);
  });
  open = server;
  page.once('close', () => {
    server.closeAllConnections();
    server.close();
    if (open === server) open = null;
  });
}
