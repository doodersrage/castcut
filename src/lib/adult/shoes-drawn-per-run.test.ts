/**
 * The shoes drawn under the clothes are kept for the run that drew them. ComfyUI is a stand-in.
 */

import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
  COMFY,
  TAKE,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
} from './copies-of-held-harness';

setUpExits();
before(() => import('@/lib/media/off-page-canvas-server'));

describe('the shoes drawn under the clothes', () => {
  const footwear = { imageUrl: view(TAKE) };
  const draw = async (userId: string) => {
    const { serverPictureIo } = await import('../media/picture-io-server');
    const { buildFootwearReferenceImage } = await import('../wardrobe/footwear-image');
    return buildFootwearReferenceImage({
      footwear,
      model: 'qwen-image-edit-2511',
      io: serverPictureIo({ userId, comfyUrl: COMFY }),
      comfyUrl: COMFY,
    });
  };

  it('are kept for the run that drew them', async () => {
    const who = userOf('sign-in on');
    await pictureCheckAnswers();
    const drawn = await draw(who.userId!);
    assert.equal(Boolean(drawn?.filename), true);
    const other = await draw('bob').then(
      result => result?.filename ?? null,
      () => 'refused'
    );
    assert.equal(other, 'refused');
  });
});
