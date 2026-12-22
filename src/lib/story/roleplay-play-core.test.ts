import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ISOLATE_QUEUE_BLOCKED_MESSAGE } from '../edit/isolate-subject';
import {
  buildRoleplayQueueStillOptions,
  buildRoleplayRequestBody,
  resolveStoryAdultQueueModel,
} from './roleplay-play-core';
import { DEFAULT_SHARED_SETTINGS } from '../settings/cache';

describe('roleplay-play-core', () => {
  it('omits still identity options when not in photo mode', () => {
    assert.equal(
      buildRoleplayQueueStillOptions({
        photoMode: false,
        isolateSubject: false,
        referenceIsolated: false,
        filename: 'face.png',
        imageUrl: '/media/face.png',
      }),
      undefined,
    );
  });

  it('locks identity from the reference still in photo mode', () => {
    const options = buildRoleplayQueueStillOptions({
      photoMode: true,
      isolateSubject: false,
      referenceIsolated: false,
      filename: 'face.png',
      imageUrl: '/media/face.png',
      identityLockStrength: 0.7,
      identityKind: 'ipadapter',
    });
    assert.deepEqual(options, {
      inputImageFilename: 'face.png',
      inputImageUrl: '/media/face.png',
      identityLock: true,
      identityLockStrength: 0.7,
      identityKind: 'ipadapter',
      queueTool: 'image-prompt',
      turboEditStrength: 'strong',
    });
  });

  it('blocks queue until isolate-on-white finishes', () => {
    assert.throws(
      () =>
        buildRoleplayQueueStillOptions({
          photoMode: true,
          isolateSubject: true,
          referenceIsolated: false,
          filename: 'face.png',
        }),
      (err: Error) => err.message === ISOLATE_QUEUE_BLOCKED_MESSAGE,
    );
  });

  it('builds a bio request without prior story', () => {
    const body = buildRoleplayRequestBody({
      action: 'bio',
      shared: DEFAULT_SHARED_SETTINGS,
      personaId: 'raccoon-pirate',
      tone: 'silly',
      content: 'pg13',
      hasReferenceImage: true,
      isolatedSubject: true,
      bio: { name: 'Rin', look: 'raccoon pirate', personality: 'chirpy' },
      story: [{ id: 'old', at: 1, title: 'Old', blurb: 'skip', prompt: 'skip' }],
    });
    assert.equal(body.action, 'bio');
    assert.equal(body.personaId, 'raccoon-pirate');
    assert.equal(body.bio, undefined);
    assert.deepEqual(body.story, []);
    assert.equal(body.hasReferenceImage, true);
    assert.equal(body.isolatedSubject, true);
  });

  it('attaches wardrobe kit + Image 2 garment on photo stills', () => {
    const options = buildRoleplayQueueStillOptions({
      photoMode: true,
      isolateSubject: false,
      referenceIsolated: false,
      filename: 'face.png',
      imageUrl: '/media/face.png',
      customGarmentUrl: 'https://example.com/coat.png',
      customGarmentFilename: 'coat.png',
    });
    assert.equal(options?.inputImageFilename, 'face.png');
    assert.deepEqual(options?.inputImageUrls, [undefined, 'https://example.com/coat.png']);
    assert.deepEqual(options?.inputImageFilenames, ['', 'coat.png']);
  });

  it('attaches Image 3 pose guide with a sparse Image 2 slot', () => {
    const options = buildRoleplayQueueStillOptions({
      photoMode: true,
      isolateSubject: false,
      referenceIsolated: false,
      filename: 'face.png',
      imageUrl: '/media/face.png',
      poseGuideFilename: 'pose.png',
      poseGuideUrl: 'https://example.com/pose.png',
      model: 'qwen-image-edit-2511-lightning-8',
    });
    assert.deepEqual(options?.inputImageUrls, [
      undefined,
      undefined,
      'https://example.com/pose.png',
    ]);
    assert.deepEqual(options?.inputImageFilenames, ['', '', 'pose.png']);
    assert.equal(options?.controlImageFilename, undefined);
  });

  it('omits Image 2 garment packshot when intimate nude/sex beats request it', () => {
    const options = buildRoleplayQueueStillOptions({
      photoMode: true,
      isolateSubject: false,
      referenceIsolated: false,
      filename: 'face.png',
      imageUrl: '/media/face.png',
      customGarmentUrl: 'https://example.com/lingerie.png',
      customGarmentFilename: 'lingerie.png',
      poseGuideFilename: 'pose.png',
      poseGuideUrl: 'https://example.com/pose.png',
      omitGarment: true,
    });
    assert.deepEqual(options?.inputImageUrls, [
      undefined,
      undefined,
      'https://example.com/pose.png',
    ]);
    assert.deepEqual(options?.inputImageFilenames, ['', '', 'pose.png']);
  });

  it('forces Rapid AIO Edit NSFW queueModel on nude Story stills', () => {
    const options = buildRoleplayQueueStillOptions({
      photoMode: true,
      isolateSubject: false,
      referenceIsolated: false,
      filename: 'face.png',
      imageUrl: '/media/face.png',
      omitGarment: true,
      model: 'qwen-rapid-aio-sfw',
    });
    assert.equal(options?.queueModel, 'qwen-rapid-aio-edit-nsfw');
    assert.equal(options?.queueTool, 'image-prompt');
  });

  it('passes wardrobe cues on prompt requests', () => {
    const body = buildRoleplayRequestBody({
      action: 'prompt',
      shared: DEFAULT_SHARED_SETTINGS,
      personaId: 'raccoon-pirate',
      tone: 'silly',
      content: 'pg13',
      hasReferenceImage: true,
      isolatedSubject: true,
      wardrobeLabel: 'linen set',
      garmentDescription: 'cream linen shirt',
      hasGarmentReference: true,
    });
    assert.equal(body.wardrobeLabel, 'linen set');
    assert.equal(body.garmentDescription, 'cream linen shirt');
    assert.equal(body.hasGarmentReference, true);
  });

  it('puts the Klein face crop after the pose guide as the last reference', () => {
    const options = buildRoleplayQueueStillOptions({
      photoMode: true,
      isolateSubject: false,
      referenceIsolated: false,
      filename: 'plate.png',
      poseGuideFilename: 'guide.png',
      omitGarment: true,
      model: 'flux-2-klein-9b-distilled',
      faceReferenceFilename: 'face.png',
    });
    assert.deepEqual(options?.inputImageFilenames, ['', '', 'guide.png', 'face.png']);
  });

  it('hands explicit adult Story beats off to Rapid AIO NSFW for Edit 2511, Qwen 2.1, and Fibo 2.0', () => {
    // Edit 2511: nude and half-clothed penetration beats hand off; clothed non-sex stays put.
    assert.equal(
      resolveStoryAdultQueueModel('qwen-image-edit-2511-lightning-8', {
        adult: true,
        omitGarment: true,
        penetrationDuo: false,
      }),
      'qwen-rapid-aio-edit-nsfw'
    );
    assert.equal(
      resolveStoryAdultQueueModel('qwen-image-edit-2511-lightning-8', {
        adult: true,
        omitGarment: false,
        penetrationDuo: true,
      }),
      'qwen-rapid-aio-edit-nsfw'
    );
    assert.equal(
      resolveStoryAdultQueueModel('qwen-image-edit-2511-lightning-8', {
        adult: true,
        omitGarment: false,
        penetrationDuo: false,
      }),
      undefined
    );

    // Qwen 2.1 (non-Noct): penetration duos hand off so Story builds the Rapid recipe.
    assert.equal(
      resolveStoryAdultQueueModel('qwen-image-2.1-edit-turbo-8', {
        adult: true,
        omitGarment: true,
        penetrationDuo: true,
      }),
      'qwen-rapid-aio-edit-nsfw'
    );
    // Noct-Q renders penetration duos itself.
    assert.equal(
      resolveStoryAdultQueueModel('qwen-image-2.1-edit-noct', {
        adult: true,
        omitGarment: false,
        penetrationDuo: true,
      }),
      undefined
    );

    // Fibo 2.0: clothed-only hands off both nude and penetration duo beats.
    assert.equal(
      resolveStoryAdultQueueModel('fibo-2-edit-turbo', {
        adult: true,
        omitGarment: false,
        penetrationDuo: true,
      }),
      'qwen-rapid-aio-edit-nsfw'
    );
    assert.equal(
      resolveStoryAdultQueueModel('fibo-2-edit-turbo', {
        adult: false,
        omitGarment: false,
        penetrationDuo: true,
      }),
      undefined
    );

    // Non-adult off-plate custom pose on Edit 2511 hands off to Noct-Q.
    assert.equal(
      resolveStoryAdultQueueModel('qwen-image-edit-2511-lightning-8', {
        adult: false,
        omitGarment: false,
        penetrationDuo: false,
        customPoseOffPlate: true,
      }),
      'qwen-image-2.1-edit-noct'
    );
  });
});
