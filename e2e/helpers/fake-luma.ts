/**
 * A stand-in for Luma's Agents API on a free local port (the app's server is pointed at it with
 * LUMA_API_URL), for specs where the server queues a Luma clip: generations finish at once with a
 * small MP4 link here; Files uploads are accepted. Each request is kept, so a spec can check what
 * was sent — the start picture itself, never a link back into the app. Never the real Luma.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** Where the test server looks for Luma (playwright.config.ts gives it LUMA_API_URL). */
export const FAKE_LUMA_URL = process.env.LUMA_API_URL?.trim() || 'http://127.0.0.1:47941';

export type FakeLumaRequest = { method: string; path: string; body: string; auth: string };

export async function startFakeLuma(
  options: {
    acceptKey?: (key: string) => boolean;
    /** Answer a generation request with this error instead (status, Luma's detail). */
    refuse?: (body: Record<string, unknown>) => { status: number; detail: string } | null;
  } = {}
) {
  const requests: FakeLumaRequest[] = [];
  let next = 0;
  const accept = options.acceptKey ?? ((key: string) => key.startsWith('luma-api-'));
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  let base = '';
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const body = Buffer.concat(chunks).toString('utf8');
      const auth = String(req.headers.authorization ?? '');
      requests.push({ method: req.method ?? 'GET', path: url.pathname, body, auth });
      if (url.pathname === '/out.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4' });
        return res.end(Buffer.from('fake-luma-mp4'));
      }
      if (!accept(auth.replace(/^Bearer\s+/i, ''))) {
        return json(res, 401, { detail: 'Invalid API key' });
      }
      if (req.method === 'POST' && url.pathname === '/v1/generations') {
        const refused = options.refuse?.(JSON.parse(body || '{}') as Record<string, unknown>);
        if (refused) return json(res, refused.status, { detail: refused.detail });
        next += 1;
        return json(res, 201, {
          id: `gen_fake${String(next).padStart(4, '0')}`,
          state: 'queued',
          output: [],
        });
      }
      const generation = url.pathname.match(/^\/v1\/generations\/([A-Za-z0-9_-]+)$/);
      if (generation) {
        return generation[1]!.startsWith('gen_fake')
          ? json(res, 200, {
              id: generation[1],
              state: 'completed',
              output: [{ type: 'video', url: `${base}/out.mp4` }],
            })
          : json(res, 404, { detail: 'Generation not found' });
      }
      return json(res, 404, { detail: 'not here' });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(new URL(FAKE_LUMA_URL).port), '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;
  return {
    url: base,
    requests,
    /** The generations queued, as Luma received them. */
    generations: () =>
      requests
        .filter(request => request.method === 'POST' && request.path === '/v1/generations')
        .map(request => JSON.parse(request.body) as Record<string, unknown>),
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
