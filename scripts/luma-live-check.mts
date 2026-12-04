/**
 * Checks Castcut's Luma assumptions against the live Agents API, with the user's keys. Keys come
 * from a file (KEY=value lines: LUMA_NEW_KEY, optional LUMA_OLD_KEY) and are never printed.
 *
 *   node --import tsx scripts/luma-live-check.mts <keys-file> [--render]
 *
 * Free checks (synchronous errors are not charged by Luma):
 *   1. the new key on the Agents API; 2. the old key on the Agents API; 3. the old key on the
 *   legacy Dream Machine API; 4. a start frame with duration 10s (expected 400).
 * With --render (charged, smallest settings, 360p/540p): text-to-video 5s, image-to-video 5s,
 *   then extend of the first (5s), and extend asked at 10s (expected 400, free).
 */
import { readFileSync } from 'node:fs';
import sharp from 'sharp';

const [file, ...flags] = process.argv.slice(2);
if (!file) {
  console.error('usage: luma-live-check.mts <keys-file> [--render]');
  process.exit(2);
}
const keys = Object.fromEntries(
  readFileSync(file, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#') && line.includes('='))
    .map(line => [
      line.slice(0, line.indexOf('=')).trim(),
      line.slice(line.indexOf('=') + 1).trim(),
    ])
);
const NEW = keys.LUMA_NEW_KEY ?? '';
const OLD = keys.LUMA_OLD_KEY ?? '';
const AGENTS = 'https://agents.lumalabs.ai/v1';
const LEGACY = 'https://api.lumalabs.ai/dream-machine/v1';

async function call(url: string, key: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text);
  } catch {
    body = { text: text.slice(0, 200) };
  }
  return { status: response.status, body };
}
const say = (label: string, result: { status: number; body: Record<string, unknown> }) =>
  console.log(
    `${label}: HTTP ${result.status}${result.body.detail ? ` — ${String(result.body.detail)}` : ''}${
      result.body.state ? ` (state ${String(result.body.state)})` : ''
    }`
  );

const picture = await sharp({
  create: { width: 640, height: 360, channels: 3, background: { r: 90, g: 120, b: 160 } },
})
  .png()
  .toBuffer();
const startFrame = { data: picture.toString('base64'), media_type: 'image/png' };
const video = (extra: Record<string, unknown>) =>
  JSON.stringify({
    model: 'ray-3.2',
    type: 'video',
    prompt: 'a calm lake at dawn, gentle ripples',
    aspect_ratio: '16:9',
    video: { resolution: '360p', ...extra },
  });

if (NEW) {
  say('1. new key, Agents API', await call(`${AGENTS}/generations/castcut-key-check`, NEW));
} else console.log('1. (no LUMA_NEW_KEY)');
if (OLD) {
  say('2. old key, Agents API', await call(`${AGENTS}/generations/castcut-key-check`, OLD));
  say('3. old key, legacy API', await call(`${LEGACY}/generations?limit=1`, OLD));
} else console.log('2–3. (no LUMA_OLD_KEY)');
if (NEW) {
  say(
    '4. start frame + 10s',
    await call(`${AGENTS}/generations`, NEW, {
      method: 'POST',
      body: video({ duration: '10s', start_frame: startFrame }),
    })
  );
}

async function render(label: string, body: string): Promise<string | null> {
  const created = await call(`${AGENTS}/generations`, NEW, { method: 'POST', body });
  say(`${label}: queued`, created);
  const id = typeof created.body.id === 'string' ? created.body.id : '';
  if (!id) return null;
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5000));
    const now = await call(`${AGENTS}/generations/${id}`, NEW);
    const state = String(now.body.state ?? '');
    if (state === 'completed' || state === 'failed') {
      const output = Array.isArray(now.body.output) ? now.body.output : [];
      console.log(
        `${label}: ${state}${now.body.failure_code ? ` (${String(now.body.failure_code)})` : ''}, ${output.length} output(s)`
      );
      return state === 'completed' ? id : null;
    }
  }
  console.log(`${label}: still not done after 10 minutes`);
  return null;
}

if (NEW && flags.includes('--render')) {
  const t2v = await render('5. text-to-video 5s 360p', video({ duration: '5s' }));
  await render('6. image-to-video 5s 360p', video({ duration: '5s', start_frame: startFrame }));
  if (t2v) {
    const extend = (duration: string) =>
      JSON.stringify({
        model: 'ray-3.2',
        type: 'video',
        prompt: 'the ripples settle',
        video: { resolution: '540p', duration, start_frame: { generation_id: t2v } },
      });
    say(
      '7. extend asked at 10s',
      await call(`${AGENTS}/generations`, NEW, { method: 'POST', body: extend('10s') })
    );
    await render('8. extend 5s 540p', extend('5s'));
  }
}
