/**
 * Auto-review on the server (run-review-server.ts): the review's input built from a take's
 * report as the page builds it, and the identity pair drawn with sharp in the page's layout.
 */
import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const load = () => import('./run-review-server');

const report = (over: Record<string, unknown> = {}) =>
  ({
    prompt: 'a woman stirring a pot',
    slot: {
      id: 'evening',
      label: 'Evening',
      location: 'small kitchen',
      sceneHints: 'stirring a pot of risotto',
      locationId: 'loc-1',
    },
    toolSettings: { dayMood: 'everyday', customGarmentDescription: 'a green apron' },
    leadNoun: 'woman',
    plate: { filename: 'plate.png', imageUrl: '/gallery/plate.png' },
    wardrobeLabel: () => '',
    ...over,
  }) as never;

describe('Auto-review on a server run', () => {
  it('builds the review as the page does: the outfit, the place record, the plate as ComfyUI reads it', async () => {
    const { serverReviewInput } = await load();
    const built = serverReviewInput({
      imageUrl: '/api/comfyui/view?filename=t.png',
      report: report(),
      shared: {},
      locations: [{ id: 'loc-1', name: 'Her flat', look: 'green tiles' } as never],
      rerollsUsed: 1,
      realismRedone: true,
    });
    assert.equal(built.outfit, 'a green apron');
    assert.match(built.place ?? '', /Her flat/);
    assert.equal(built.referenceUrl, '/gallery/plate.png');
    assert.match(built.faceReferenceUrl ?? '', /plate\.png/);
    assert.equal(built.companionsPossible, false);
    assert.equal(built.rerollsUsed, 1);
    assert.equal(built.realismRedone, true);
    const adult = serverReviewInput({
      imageUrl: '/x.png',
      report: report({ toolSettings: { dayMood: 'intimate', intimateMix: 'duo' } }),
      shared: {},
      locations: [],
      rerollsUsed: 0,
      realismRedone: false,
    });
    assert.equal(adult.companionsPossible, true);
    assert.equal(adult.referenceUrl, '', 'no face pair with a companion possible');
    assert.equal(adult.outfit, undefined, 'a heat mood’s kit is not the Keep outfit');
  });

  it('the identity pair: two square tiles side by side, as the page draws it', async () => {
    const { faceComparePairOnServer } = await load();
    const tall = await sharp({ create: { width: 300, height: 600, channels: 3, background: '#f00' } })
      .png()
      .toBuffer();
    const wide = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#00f' } })
      .png()
      .toBuffer();
    const io = {
      loadBlob: async ([url]: string[]) =>
        new Blob([new Uint8Array(url === 'ref' ? tall : wide)], { type: 'image/png' }),
    };
    const pair = await faceComparePairOnServer({ io, referenceUrl: 'ref', stillUrl: 'still' });
    assert.ok(pair?.startsWith('data:image/jpeg;base64,'));
    const bytes = Buffer.from(pair!.split(',')[1]!, 'base64');
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.width, 1024);
    assert.equal(meta.height, 512);
    const { data } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number) => [...data.subarray((256 * 1024 + x) * 3, (256 * 1024 + x) * 3 + 3)];
    assert.ok(at(100)[0]! > 200 && at(100)[2]! < 60, 'the plate on the left');
    assert.ok(at(900)[2]! > 200 && at(900)[0]! < 60, 'the still on the right');
    assert.equal(
      await faceComparePairOnServer({
        io: { loadBlob: async () => Promise.reject(new Error('gone')) },
        referenceUrl: 'ref',
        stillUrl: 'still',
      }),
      null,
      'an unreadable picture: the review looks at the still alone'
    );
  });

  it('an empty place is not reviewed', async () => {
    const { reviewServerTake } = await load();
    const reviewed = await reviewServerTake({
      imageUrl: '/x.png',
      report: report({ slot: { id: 'e', label: 'E', placeOnly: true } }),
      shared: {} as never,
      comfyUrl: 'http://127.0.0.1:9',
      io: { loadBlob: async () => new Blob([]) },
      locations: [],
      rerollsUsed: 0,
      realismRedone: false,
    });
    assert.equal(reviewed, null);
  });
});
