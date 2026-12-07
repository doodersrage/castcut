/**
 * A stand-in for the episode writer's steps (/api/script-episode) and the shot drafts
 * (/api/script-shots), for specs that answer them. The page asks some steps itself and the
 * server's jobs ask the rest (the writer's scenes, writer-job-server.ts; the autopilot's notes pass
 * and shot drafts, autopilot-job-server.ts): the test server is pointed here with
 * CASTCUT_WRITER_STEPS_URL. One answer serves both, in the spec's own process, so a spec answers
 * every step in one place, as `page.route` did when the page asked them all.
 */
import http from 'node:http';
import type { Page } from '@playwright/test';

/** Where the test server's jobs ask their steps (playwright.config.ts). */
export const FAKE_WRITER_URL =
  process.env.CASTCUT_WRITER_STEPS_URL?.trim() || 'http://127.0.0.1:27943';

/** The part of a Playwright route a spec's answer uses. */
export type WriterStepRoute = {
  request: () => { postDataJSON: () => unknown };
  fulfill: (answer: { status?: number; json?: unknown }) => Promise<void>;
};

type Answer = (route: WriterStepRoute) => Promise<unknown> | unknown;

type StepPath = '/api/script-episode' | '/api/script-shots';

let open: { server: http.Server; page: Page; answers: Map<StepPath, Answer> } | null = null;

async function standIn(page: Page): Promise<Map<StepPath, Answer>> {
  if (open?.page === page) return open.answers;
  if (open) {
    const was = open.server;
    open = null;
    was.closeAllConnections();
    await new Promise<void>(resolve => was.close(() => resolve()));
  }
  const answers = new Map<StepPath, Answer>();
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
      const answer = answers.get((req.url ?? '').split('?')[0] as StepPath);
      if (!answer) {
        void fulfill({ status: 502, json: { error: 'The spec does not answer this step.' } });
        return;
      }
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
  open = { server, page, answers };
  page.once('close', () => {
    server.closeAllConnections();
    server.close();
    if (open?.server === server) open = null;
  });
  return answers;
}

/**
 * Answer /api/script-episode for this page and for the server's jobs alike. Closed with the page.
 */
export async function routeScriptEpisode(page: Page, answer: Answer): Promise<void> {
  await page.route('**/api/script-episode', route => answer(route));
  (await standIn(page)).set('/api/script-episode', answer);
}

/** Answer /api/script-shots (a scene's shot draft) for this page and the server's autopilot. */
export async function routeScriptShots(page: Page, answer: Answer): Promise<void> {
  await page.route('**/api/script-shots', route => answer(route));
  (await standIn(page)).set('/api/script-shots', answer);
}
