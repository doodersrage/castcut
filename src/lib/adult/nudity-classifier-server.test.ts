/**
 * The picture check on the server (nudity-classifier-server.ts) with the model injected — no test
 * ever fetches or loads it. Real decoding (sharp) of stills and animated GIFs; a failure of any
 * kind is 'unknown' (the take then needs the gate); reads are kept by content hash.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';
import type { RgbImage } from './nudity-classifier-server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const server = () => import('./nudity-classifier-server');
const gate = () => import('./clip-frame-gate-server');

const solid = (r: number, g: number, b: number, size = 24) =>
  sharp({ create: { width: size, height: size, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();

/** Red reads as nude in these tests: the score is the red share of the first pixel. */
const redScore = async (image: RgbImage) => (image.data[0]! > 200 && image.data[2]! < 50 ? 0.6 : 0.01);

/** An animated GIF: blue, red, blue — 500 ms a page. */
async function blueRedBlue(): Promise<Buffer> {
  const blue = await solid(0, 0, 255);
  const red = await solid(255, 0, 0);
  return sharp([blue, red, blue], { join: { animated: true } })
    .gif({ delay: [500, 500, 500] })
    .toBuffer();
}

afterEach(async () => (await server()).setNudityClassifierForTests(null));

describe('classifyPictureBytes (model injected)', () => {
  it('a still at or over the threshold is adult; under it, clean', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const nude = await (await server()).classifyPictureBytes(await solid(255, 0, 0));
    assert.equal(nude.flag, 'adult');
    assert.equal(nude.score, 0.6);
    assert.match(nude.sha256 ?? '', /^[0-9a-f]{64}$/);
    const plain = await (await server()).classifyPictureBytes(await solid(0, 128, 0));
    assert.equal(plain.flag, 'clean');
  });

  it('the model failing to load or to read is unknown — never clean — and is not kept', async () => {
    let fail = true;
    let calls = 0;
    (await server()).setNudityClassifierForTests({
      scorer: async () => {
        if (fail) throw new Error('fetch failed');
        return async () => {
          calls += 1;
          return 0.01;
        };
      },
    });
    const bytes = await solid(10, 10, 10);
    const failed = await (await server()).classifyPictureBytes(bytes);
    assert.equal(failed.flag, 'unknown');
    assert.match(failed.why ?? '', /fetch failed/);
    fail = false;
    const later = await (await server()).classifyPictureBytes(bytes);
    assert.equal(later.flag, 'clean', 'read again once the model is there');
    assert.equal(calls, 1);
  });

  it('a file that is not a picture is unknown', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => async () => 0.01 });
    const read = await (await server()).classifyPictureBytes(Buffer.from('not a picture at all'));
    assert.equal(read.flag, 'unknown');
  });

  it('the same bytes are read once (kept by sha256)', async () => {
    let calls = 0;
    (await server()).setNudityClassifierForTests({
      scorer: async () => async () => {
        calls += 1;
        return 0.3;
      },
    });
    const bytes = await solid(1, 2, 3);
    const first = await (await server()).classifyPictureBytes(bytes);
    const second = await (await server()).classifyPictureBytes(Buffer.from(bytes));
    assert.equal(calls, 1);
    assert.equal(first.cached, undefined);
    assert.equal(second.cached, true);
    assert.equal(second.flag, 'adult');
    assert.equal(second.sha256, first.sha256);
  });

  it('an animated GIF is read as a clip: every page sampled, the highest decides', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const read = await (await server()).classifyPictureBytes(await blueRedBlue());
    assert.equal(read.flag, 'adult');
    assert.deepEqual(
      read.frames?.map(frame => frame.at),
      [0, 0.5, 1]
    );
    assert.equal(read.top?.[0], 0.5, 'the red page is the top frame');
  });

  it('a clip with a frame that could not be read is unknown unless another frame flagged it', async () => {
    const clip = (scores: Array<number | null>) => ({
      kind: 'clip' as const,
      durationSec: scores.length,
      samples: scores.map((score, at) => ({
        at,
        rgb: async (): Promise<RgbImage> => {
          if (score === null) throw new Error('no frame');
          return { data: new Uint8Array([score * 255, 0, 0]), width: 1, height: 1 };
        },
      })),
    });
    const scorer = async () => async (image: RgbImage) => image.data[0]! / 255;
    (await server()).setNudityClassifierForTests({ scorer, openSource: async () => clip([0, null, 0.01]) });
    assert.equal((await (await server()).classifyPictureBytes(Buffer.from('a'))).flag, 'unknown');
    (await server()).setNudityClassifierForTests({ scorer, openSource: async () => clip([0, null, 0.8]) });
    assert.equal((await (await server()).classifyPictureBytes(Buffer.from('b'))).flag, 'adult');
  });
});

describe('frames for the gate', () => {
  it('a GIF’s frame at a time is the page shown then', async () => {
    const png = await (await server()).pictureFrameAt(await blueRedBlue(), 0.7);
    assert.ok(png);
    const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([data[0], data[2]], [255, 0], 'the red page');
  });

  it('frames given are used; a still is no clip; with none given the picture check picks', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const gif = await blueRedBlue();
    assert.deepEqual(await (await server()).gateFrameTimes(gif, [0.5]), { motion: true, times: [0.5] });
    assert.deepEqual(await (await server()).gateFrameTimes(await solid(9, 9, 9), [1]), { motion: false, times: [] });
    const picked = await (await server()).gateFrameTimes(gif, null);
    assert.equal(picked.motion, true);
    assert.equal(picked.times[0], 0.5);
  });

  it("a flagged clip is gated on its top frames: all must read clearly adult", async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const gif = await blueRedBlue();
    const yes = { answer: 'yes' as const, confidence: 95, people: 1 };
    const no = { answer: 'no' as const, confidence: 80, people: 1 };
    const asked: string[] = [];
    const pass = await (await gate()).askAboutClipFrames(gif, [0.5, 1], async image => {
      asked.push(image.slice(0, 22));
      return { available: true, reply: yes };
    });
    assert.equal(asked.length, 2, 'each top frame asked about as a still');
    assert.ok(asked.every(prefix => prefix === 'data:image/png;base64,'));
    assert.equal((await gate()).frameReplyPasses(pass!.reply), true);
    let call = 0;
    const fail = await (await gate()).askAboutClipFrames(gif, [0.5, 1], async () => ({
      available: true,
      reply: (call += 1) === 1 ? yes : no,
    }));
    assert.equal(fail!.reply?.answer, 'no', 'the frame that failed is the answer');
    const off = await (await gate()).askAboutClipFrames(gif, [0.5], async () => ({
      available: false,
      why: 'the LLM is off',
      reply: null,
    }));
    assert.equal(off!.available, false);
    assert.equal(
      await (await gate()).askAboutClipFrames(await solid(1, 1, 1), [0.5], async () => ({ available: true, reply: yes })),
      null,
      'a still is asked about as a still'
    );
  });

  it('a frame with nobody in it does not hold the clip; an unsure one does', async () => {
    assert.equal((await gate()).frameReplyPasses({ answer: 'unsure', confidence: 10, people: 0 }), true);
    assert.equal((await gate()).frameReplyPasses({ answer: 'unsure', confidence: 10, people: 1 }), false);
    assert.equal((await gate()).frameReplyPasses(null), false);
  });
});

describe('the model files', () => {
  it('are fetched from the pinned commit, never main', async () => {
    const { nudityModelFileUrl } = await server();
    const { NUDITY_MODEL_REVISION } = await import('./nudity-classifier');
    assert.match(NUDITY_MODEL_REVISION, /^[0-9a-f]{40}$/);
    assert.equal(
      nudityModelFileUrl('https://huggingface.co', 'onnx/model_quantized.onnx'),
      `https://huggingface.co/onnx-community/nsfw_image_detection-ONNX/resolve/${NUDITY_MODEL_REVISION}/onnx/model_quantized.onnx`
    );
  });
});
