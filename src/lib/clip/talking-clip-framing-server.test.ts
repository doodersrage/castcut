/** A talking clip's still framed on the server (talking-clip-framing-server.ts), with sharp. */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('a talking still framed on the server', () => {
  it('full body with a small face: cropped chest-up around it, put in ComfyUI’s inputs', async () => {
    const { framedTalkingStillOnServer, talkingStillFramingOnServer } = await import(
      './talking-clip-framing-server'
    );
    const png = await sharp({ create: { width: 768, height: 1344, channels: 3, background: '#888' } })
      .png()
      .toBuffer();
    const uploaded: Array<{ name: string; width?: number; height?: number }> = [];
    const steps = {
      io: {
        loadBlob: async () => new Blob([new Uint8Array(png)], { type: 'image/png' }),
        upload: async (file: File) => {
          const meta = await sharp(Buffer.from(await file.arrayBuffer())).metadata();
          uploaded.push({ name: file.name, width: meta.width, height: meta.height });
          return { filename: `in-${file.name}` };
        },
      },
      locate: async () => ({ available: true as const, face: { x: 350, y: 120, width: 70, height: 90 } }),
      comfyUrl: 'http://127.0.0.1:9',
    };
    assert.equal(await talkingStillFramingOnServer(steps as never, '/still.png'), 'wide');
    const name = await framedTalkingStillOnServer(steps as never, '/still.png');
    assert.match(name ?? '', /^in-talking-still-/);
    assert.ok(uploaded[0]!.height! < 1344, 'a crop, not the whole still');
    const faceless = { ...steps, locate: async () => ({ available: true as const, face: null }) };
    assert.equal(await framedTalkingStillOnServer(faceless as never, '/still.png'), null);
    assert.equal(await talkingStillFramingOnServer(faceless as never, '/still.png'), 'mid');
  });

  it('tells a failed face read apart from a still with no face, with its real reason', async () => {
    const mod = await import('./talking-clip-framing-server');
    assert.equal(
      typeof (mod as { talkingStillFramingCheckOnServer?: unknown })
        .talkingStillFramingCheckOnServer,
      'function'
    );
    const png = await sharp({ create: { width: 768, height: 1344, channels: 3, background: '#888' } })
      .png()
      .toBuffer();
    const base = {
      io: {
        loadBlob: async () => new Blob([new Uint8Array(png)], { type: 'image/png' }),
        upload: async () => null,
      },
      comfyUrl: 'http://127.0.0.1:9',
    };
    const check = mod.talkingStillFramingCheckOnServer;
    const faceless = { ...base, locate: async () => ({ available: true as const, face: null }) };
    assert.deepEqual(await check(faceless as never, '/still.png'), {
      checked: true,
      framing: 'mid',
    });

    const unavailable = {
      ...base,
      locate: async () => ({ available: false as const, reason: 'detector offline' }),
    };
    assert.deepEqual(await check(unavailable as never, '/still.png'), {
      checked: false,
      framing: 'mid',
      reason: 'detector offline',
    });

    const throwing = {
      ...base,
      locate: async () => {
        throw new Error('ComfyUI unreachable');
      },
    };
    assert.deepEqual(await check(throwing as never, '/still.png'), {
      checked: false,
      framing: 'mid',
      reason: 'ComfyUI unreachable',
    });
  });

  it('tells a failed pose read apart from a still with no pose, with its real reason', async () => {
    const mod = await import('./talking-clip-framing-server');
    assert.equal(
      typeof (mod as { talkingStillBodyCheckOnServer?: unknown }).talkingStillBodyCheckOnServer,
      'function'
    );
    const check = mod.talkingStillBodyCheckOnServer;
    // With an unreachable comfyUrl (port 9), detectPoseInComfyStill returns available: false
    // with a real reason (or throws). Either way it must be checked: false with a non-empty reason.
    const result = await check({ comfyUrl: 'http://127.0.0.1:9' }, '/still.png');
    assert.equal(result.checked, false);
    assert.equal(result.body, null);
    assert.equal(typeof result.reason, 'string');
    assert.ok(result.reason.length > 0);
  });
});
