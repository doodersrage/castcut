/**
 * A stand-in for the voice (/api/film/narration), for specs that answer it. Cut reads the lines a
 * cut needs on the server (line-read-job-server.ts), whose test server is pointed here with
 * CASTCUT_NARRATION_URL, and reads on the page what the server couldn't. One answer serves both,
 * in the spec's own process, as `page.route` did when the page read them all.
 */
import http from 'node:http';
import type { Page } from '@playwright/test';

/** Where the test server's line-read job asks (playwright.config.ts). */
export const FAKE_NARRATION_URL =
  process.env.CASTCUT_NARRATION_URL?.trim() || 'http://127.0.0.1:27944';

/** What a read was asked with, and who asked: the page or the server's job. */
export type NarrationAsk = { body: Record<string, unknown>; from: 'page' | 'server' };

let open: http.Server | null = null;

/** Answer /api/film/narration for this page and for the server's job alike. Closed with the page. */
export async function routeNarration(
  page: Page,
  answer: (ask: NarrationAsk) => { status?: number; json: unknown }
): Promise<void> {
  await page.route('**/api/film/narration', route => {
    const reply = answer({
      body: (route.request().postDataJSON() ?? {}) as Record<string, unknown>,
      from: 'page',
    });
    return route.fulfill({ status: reply.status ?? 200, json: reply.json });
  });
  if (open) await new Promise<void>(resolve => open!.close(() => resolve()));
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<
          string,
          unknown
        >;
      } catch {
        body = {};
      }
      let reply: { status?: number; json: unknown };
      try {
        reply = answer({ body, from: 'server' });
      } catch (error) {
        reply = { status: 500, json: { error: error instanceof Error ? error.message : 'error' } };
      }
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.json ?? {}));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(new URL(FAKE_NARRATION_URL).port), '127.0.0.1', resolve);
  });
  open = server;
  page.once('close', () => {
    server.closeAllConnections();
    server.close();
    if (open === server) open = null;
  });
}

/** A small valid WAV (16-bit mono PCM, 8 kHz, a quarter second of a quiet tone). */
export const FAKE_WAV: Buffer = (() => {
  const rate = 8000;
  const samples = rate / 4;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 2000), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
})();

/**
 * Base voices given in a spec (film/base-voices-client.ts): each read answered with a WAV of
 * this stand-in's, the voice kept from it (/api/cast-voice, its sample named after the read), and
 * any `.wav` asked of ComfyUI's view served as that WAV — so a kept voice plays. Needs the
 * spec's service workers blocked (the gallery's answers /api/comfyui/view itself). Returns the
 * lines read, in order.
 */
export async function routeBaseVoices(page: Page): Promise<string[]> {
  const read: string[] = [];
  await routeNarration(page, ({ body }) => {
    read.push(String(body.line ?? ''));
    return {
      json: {
        url: `/api/comfyui/view?filename=e2e-read-${read.length}.wav&type=output`,
        seconds: 1,
      },
    };
  });
  let kept = 0;
  await page.route('**/api/cast-voice', route => {
    kept += 1;
    return route.fulfill({ json: { sample: `e2e-voice-${kept}.wav` } });
  });
  await page.route(
    url =>
      url.pathname === '/api/comfyui/view' &&
      /\.wav$/i.test(url.searchParams.get('filename') ?? ''),
    route => route.fulfill({ status: 200, contentType: 'audio/wav', body: FAKE_WAV })
  );
  return read;
}
