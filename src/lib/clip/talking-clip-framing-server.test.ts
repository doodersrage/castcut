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
});
