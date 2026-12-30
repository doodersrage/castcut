import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CharacterRecord } from '@/lib/character/os';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery';
import {
  dayLeadBodyPlate,
  dayNudeNeedsAutoFaceCrop,
  dayPlatesShareAPicture,
  dayPlateIsolatePending,
  dayPlateSourceKey,
  isClothingOnlyDayGarment,
  isCastPlateFilename,
  isDayVacationLightningIdentityVlModel,
  isQwenEdit2511PoseStickyModel,
  resolveDayGarmentReinforce,
  resolveDayPlate,
  resolveDayPlateForIsolate,
  resolveDayQueueIdentityPlate,
} from '@/lib/day/plate';

function characterWithKeepers(keeperEntryIds: string[]): CharacterRecord {
  return {
    id: 'char-1',
    name: 'Rin',
    version: 1,
    updatedAt: 1,
    activeLookId: 'look-1',
    looks: [
      {
        id: 'look-1',
        name: 'Main',
        createdAt: 1,
        keeperEntryIds,
        reference: {
          originalFilename: 'face.png',
          originalUrl: 'https://example.com/face.png',
          isolateSubject: true,
        },
      },
    ],
  };
}

function galleryStill(id: string): ComfyGalleryEntry {
  return {
    id,
    promptId: `prompt-${id}`,
    prompt: 'try-on',
    comfyUrl: 'http://127.0.0.1:8188',
    status: 'completed',
    characterId: 'char-1',
    queuedAt: 1,
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
  };
}

describe('resolveDayPlate', () => {
  // M2 C6: "Use for Day and Story" picks the keeper.
  it('uses the keeper picked for Day and Story, else the newest', () => {
    const character = characterWithKeepers(['keep-a', 'keep-b', 'keep-c']);
    character.looks![0]!.preferredKeeperId = 'keep-a';
    const gallery = [galleryStill('keep-a'), galleryStill('keep-b'), galleryStill('keep-c')];
    assert.match(resolveDayPlate({ character, gallery })?.imageUrl ?? '', /keep-a/);
    // Not finished: the newest finished one.
    const unfinished = [{ ...galleryStill('keep-a'), status: 'running' as const }, ...gallery.slice(1)];
    assert.match(resolveDayPlate({ character, gallery: unfinished })?.imageUrl ?? '', /keep-c/);
    // No longer a keeper: ignored.
    character.looks![0]!.preferredKeeperId = 'not-a-keeper';
    assert.match(resolveDayPlate({ character, gallery })?.imageUrl ?? '', /keep-c/);
  });

  it('prefers the latest Outfit keeper for display', () => {
    const character = characterWithKeepers(['keep-a', 'keep-b']);
    const plate = resolveDayPlate({
      character,
      gallery: [galleryStill('keep-a'), galleryStill('keep-b')],
    });
    assert.equal(plate?.source, 'keeper');
    assert.match(plate?.imageUrl ?? '', /keep-b/);
  });

  it("uses a posed Keep's standing picture once it landed, the posed one until then", () => {
    const character = characterWithKeepers(['keep-a']);
    character.looks![0]!.keeperStandIns = { 'keep-a': { promptId: 'prompt-stand-a', at: 2 } };
    const rendering = { ...galleryStill('stand-a'), status: 'running' as const, images: [] };
    const before = resolveDayPlate({ character, gallery: [galleryStill('keep-a'), rendering] });
    assert.match(before?.imageUrl ?? '', /keep-a/);
    const after = resolveDayPlate({
      character,
      gallery: [galleryStill('keep-a'), galleryStill('stand-a')],
    });
    assert.equal(after?.source, 'keeper');
    assert.match(after?.imageUrl ?? '', /stand-a/);
    assert.equal(after?.filename, 'stand-a.png');
  });

  it('falls back to Cast plate when keepers are missing from gallery', () => {
    const character = characterWithKeepers(['missing']);
    const plate = resolveDayPlate({ character, gallery: [] });
    assert.equal(plate?.source, 'cast');
    assert.match(plate?.imageUrl ?? '', /face/);
  });

  it('returns null without character media', () => {
    const character: CharacterRecord = {
      id: 'char-1',
      name: 'Rin',
      version: 1,
      updatedAt: 1,
      activeLookId: 'look-1',
      looks: [{ id: 'look-1', name: 'Main', createdAt: 1 }],
    };
    assert.equal(resolveDayPlate({ character, gallery: [] }), null);
  });
});

describe('resolveDayPlateForIsolate', () => {
  it('applies a matching isolate override', () => {
    const base = {
      source: 'keeper' as const,
      imageUrl: 'https://example.com/keep.png',
      filename: 'keep.png',
      isolated: false,
    };
    const resolved = resolveDayPlateForIsolate({
      basePlate: base,
      isolateSubject: true,
      cache: {
        referenceIsolated: true,
        plateIsolateSourceKey: dayPlateSourceKey(base),
        plateImageUrl: 'https://example.com/cutout.png',
        plateImageFilename: 'cutout.png',
      },
    });
    assert.equal(resolved?.imageUrl, 'https://example.com/cutout.png');
    assert.equal(resolved?.isolated, true);
  });

  it('falls back to original when isolate is off', () => {
    const base = {
      source: 'cast' as const,
      imageUrl: 'https://example.com/iso.png',
      originalUrl: 'https://example.com/orig.png',
      filename: 'iso.png',
      originalFilename: 'orig.png',
      isolated: true,
    };
    const resolved = resolveDayPlateForIsolate({
      basePlate: base,
      isolateSubject: false,
      cache: {},
    });
    assert.equal(resolved?.imageUrl, 'https://example.com/orig.png');
    assert.equal(resolved?.isolated, false);
  });

  it('dayPlateIsolatePending is false for already-isolated cast plates', () => {
    assert.equal(
      dayPlateIsolatePending({
        basePlate: {
          source: 'cast',
          imageUrl: 'https://example.com/iso.png',
          isolated: true,
        },
        isolateSubject: true,
        cache: {},
      }),
      false
    );
    assert.equal(
      dayPlateIsolatePending({
        basePlate: {
          source: 'keeper',
          imageUrl: 'https://example.com/keep.png',
          isolated: false,
        },
        isolateSubject: true,
        cache: {},
      }),
      true
    );
  });
});

describe('a "cut-out" that is the original picture (#264)', () => {
  // Isolate off saves the original picture as the plate and keeps the cut-out key; with Isolate
  // back on, the key matched and the photo went out with its background, marked as cut out.
  const basePlate = {
    source: 'cast' as const,
    imageUrl: '/view?filename=lead.png&type=input',
    filename: 'lead.png',
    isolated: false,
  };
  const key = dayPlateSourceKey(basePlate);

  it('is pending, never sent as cut out (by filename)', () => {
    const cache = {
      referenceIsolated: true,
      plateIsolateSourceKey: key,
      plateImageUrl: '/view?filename=lead.png&type=input',
      plateImageFilename: 'lead.png',
    };
    assert.equal(dayPlateIsolatePending({ basePlate, isolateSubject: true, cache }), true);
    const queued = resolveDayPlateForIsolate({ basePlate, isolateSubject: true, cache });
    assert.equal(queued?.isolated, false);
  });

  it('is pending when only the URL names the original picture', () => {
    const cache = {
      referenceIsolated: true,
      plateIsolateSourceKey: key,
      plateImageUrl: '/api/comfyui/view?filename=lead.png&subfolder=&type=input',
    };
    assert.equal(dayPlateIsolatePending({ basePlate, isolateSubject: true, cache }), true);
    assert.equal(resolveDayPlateForIsolate({ basePlate, isolateSubject: true, cache })?.isolated, false);
  });

  it('is pending when its own original is the picture it shows', () => {
    const cache = {
      referenceIsolated: true,
      plateIsolateSourceKey: key,
      plateImageFilename: 'lead-copy.png',
      plateOriginalFilename: 'lead-copy.png',
    };
    assert.equal(dayPlateIsolatePending({ basePlate, isolateSubject: true, cache }), true);
  });

  it('a real cut-out is still ready', () => {
    const cache = {
      referenceIsolated: true,
      plateIsolateSourceKey: key,
      plateImageUrl: '/view?filename=lead-cutout-1a2b.png&type=input',
      plateImageFilename: 'lead-cutout-1a2b.png',
      plateOriginalFilename: 'lead.png',
    };
    assert.equal(dayPlateIsolatePending({ basePlate, isolateSubject: true, cache }), false);
    const queued = resolveDayPlateForIsolate({ basePlate, isolateSubject: true, cache });
    assert.equal(queued?.isolated, true);
    assert.equal(queued?.filename, 'lead-cutout-1a2b.png');
  });
});

describe('a plate whose cut-out failed (2026-12-03)', () => {
  it('is no longer pending: takes go with the photo as it is; another plate is tried again', () => {
    const basePlate = { source: 'keeper' as const, imageUrl: 'https://example.com/keep.png', isolated: false };
    const key = dayPlateSourceKey(basePlate);
    assert.equal(
      dayPlateIsolatePending({ basePlate, isolateSubject: true, cache: { plateIsolateFailedKey: key } }),
      false
    );
    // Its cut-out failed for another plate: this one is still waited for.
    assert.equal(
      dayPlateIsolatePending({ basePlate, isolateSubject: true, cache: { plateIsolateFailedKey: 'another' } }),
      true
    );
    // The photo it queues is the original, not a cut-out.
    const queued = resolveDayPlateForIsolate({
      basePlate,
      isolateSubject: true,
      cache: { plateIsolateFailedKey: key, plateIsolateSourceKey: key, referenceIsolated: false },
    });
    assert.equal(queued?.imageUrl, 'https://example.com/keep.png');
  });
});

describe('a saved Shot whose cut-out belongs to its photo (#1036)', () => {
  it('uses the saved cut-out even when the page-only referenceIsolated switch is absent', () => {
    const basePlate = {
      source: 'keeper' as const,
      imageUrl: '/view?filename=lead.png&type=input',
      filename: 'lead.png',
      isolated: false,
    };
    const cache = {
      // referenceIsolated omitted (undefined), as on a saved Shot.
      plateIsolateSourceKey: dayPlateSourceKey(basePlate),
      plateImageUrl: '/view?filename=lead-cutout-1a2b.png&type=input',
      plateImageFilename: 'lead-cutout-1a2b.png',
      plateOriginalFilename: 'lead.png',
    };
    assert.equal(dayPlateIsolatePending({ basePlate, isolateSubject: true, cache }), false);
    const queued = resolveDayPlateForIsolate({ basePlate, isolateSubject: true, cache });
    assert.equal(queued?.isolated, true);
    assert.equal(queued?.filename, 'lead-cutout-1a2b.png');
  });

  it('uses a matching saved cut-out even when referenceIsolated is false, never one from another photo', () => {
    const basePlate = {
      source: 'keeper' as const,
      imageUrl: '/view?filename=lead.png&type=input',
      filename: 'lead.png',
      isolated: false,
    };
    const key = dayPlateSourceKey(basePlate);
    const matching = {
      referenceIsolated: false,
      plateIsolateSourceKey: key,
      plateImageUrl: '/view?filename=lead-cutout-1a2b.png&type=input',
      plateImageFilename: 'lead-cutout-1a2b.png',
      plateOriginalFilename: 'lead.png',
    };
    assert.equal(dayPlateIsolatePending({ basePlate, isolateSubject: true, cache: matching }), false);
    const queued = resolveDayPlateForIsolate({ basePlate, isolateSubject: true, cache: matching });
    assert.equal(queued?.isolated, true);
    assert.equal(queued?.filename, 'lead-cutout-1a2b.png');

    // A cut-out for a different photo must NEVER be used.
    const otherPhoto = { ...matching, plateIsolateSourceKey: 'other-photo-key' };
    assert.equal(dayPlateIsolatePending({ basePlate, isolateSubject: true, cache: otherPhoto }), true);
    const notUsed = resolveDayPlateForIsolate({ basePlate, isolateSubject: true, cache: otherPhoto });
    assert.equal(notUsed?.isolated, false);
    assert.equal(notUsed?.filename, 'lead.png');
  });
});

describe('resolveDayQueueIdentityPlate', () => {
  it('keeps Outfit Keep as Image 1 when present (outfit fidelity)', () => {
    const character = characterWithKeepers(['keep-b']);
    const display = resolveDayPlate({
      character,
      gallery: [galleryStill('keep-b')],
    });
    const queue = resolveDayQueueIdentityPlate({ character, displayPlate: display });
    assert.equal(queue?.source, 'keeper');
    assert.match(queue?.imageUrl ?? '', /keep-b/);
  });

  it('falls back to Cast when there is no Keep', () => {
    const character = characterWithKeepers([]);
    const display = resolveDayPlate({ character, gallery: [] });
    const queue = resolveDayQueueIdentityPlate({ character, displayPlate: display });
    assert.equal(queue?.source, 'cast');
    assert.equal(queue?.imageUrl, 'https://example.com/face.png');
  });

  it('preferCastPlate skips Outfit Keep so Sport can dress athletic kit', () => {
    const character = characterWithKeepers(['keep-floral']);
    const display = resolveDayPlate({
      character,
      gallery: [galleryStill('keep-floral')],
    });
    assert.equal(display?.source, 'keeper');
    const queue = resolveDayQueueIdentityPlate({
      character,
      displayPlate: display,
      preferCastPlate: true,
    });
    assert.equal(queue?.source, 'cast');
    assert.equal(queue?.imageUrl, 'https://example.com/face.png');
  });

  it('preferFaceOnlyPlate prefers Cast face/IP over full-body Cast underwear plate', () => {
    const character: CharacterRecord = {
      id: 'char-1',
      name: 'Rin',
      version: 1,
      updatedAt: 1,
      activeLookId: 'look-1',
      looks: [
        {
          id: 'look-1',
          name: 'Main',
          createdAt: 1,
          reference: {
            originalFilename: 'underwear-body.png',
            originalUrl: 'https://example.com/underwear-body.png',
            isolateSubject: true,
          },
          ipAdapter: {
            imageFilename: 'face-crop.png',
            imageUrl: 'https://example.com/face-crop.png',
          },
        },
      ],
    };
    const display = resolveDayPlate({ character, gallery: [] });
    assert.match(display?.imageUrl ?? '', /underwear-body/);
    const queue = resolveDayQueueIdentityPlate({
      character,
      displayPlate: display,
      preferFaceOnlyPlate: true,
    });
    assert.equal(queue?.source, 'cast');
    assert.match(queue?.imageUrl ?? '', /face-crop/);
    assert.doesNotMatch(queue?.imageUrl ?? '', /underwear/);
  });

  it('preferFaceOnlyPlate falls back to Cast body sync (queue may auto-crop)', () => {
    const character: CharacterRecord = {
      id: 'char-1',
      name: 'Rin',
      version: 1,
      updatedAt: 1,
      activeLookId: 'look-1',
      looks: [
        {
          id: 'look-1',
          name: 'Main',
          createdAt: 1,
          reference: {
            originalFilename: 'underwear-body.png',
            originalUrl: 'https://example.com/underwear-body.png',
            isolateSubject: true,
          },
        },
      ],
    };
    const display = resolveDayPlate({ character, gallery: [] });
    assert.match(display?.imageUrl ?? '', /underwear-body/);
    const queue = resolveDayQueueIdentityPlate({
      character,
      displayPlate: display,
      preferFaceOnlyPlate: true,
    });
    // Sync fallback keeps Cast body; Day queue replaces with a geometric face crop.
    assert.match(queue?.imageUrl ?? '', /underwear-body/);
  });

  it('preferFaceOnlyPlate keeps Cast body sync when face lock is the same lingerie plate', async () => {
    const { castFaceDuplicatesBodyPlate } = await import('./plate');
    const character: CharacterRecord = {
      id: 'char-1',
      name: 'Rin',
      version: 1,
      updatedAt: 1,
      activeLookId: 'look-1',
      ipAdapter: {
        imageFilename: 'beige-lingerie-plate.png',
        imageUrl: 'https://example.com/beige-lingerie-plate.png',
      },
      looks: [
        {
          id: 'look-1',
          name: 'Main',
          createdAt: 1,
          reference: {
            originalFilename: 'beige-lingerie-plate.png',
            originalUrl: 'https://example.com/beige-lingerie-plate.png',
            isolateSubject: true,
          },
          ipAdapter: {
            imageFilename: 'beige-lingerie-plate.png',
            imageUrl: 'https://example.com/beige-lingerie-plate.png',
          },
        },
      ],
    };
    assert.equal(castFaceDuplicatesBodyPlate(character), true);
    assert.equal(dayNudeNeedsAutoFaceCrop(character), true);
    const queue = resolveDayQueueIdentityPlate({
      character,
      displayPlate: resolveDayPlate({ character, gallery: [] }),
      preferFaceOnlyPlate: true,
    });
    assert.match(queue?.imageUrl ?? '', /beige-lingerie-plate/);
    assert.equal(queue?.source, 'cast');
  });

  it('dayNudeNeedsAutoFaceCrop is false when a distinct face crop exists', () => {
    const character: CharacterRecord = {
      id: 'char-1',
      name: 'Rin',
      version: 1,
      updatedAt: 1,
      activeLookId: 'look-1',
      looks: [
        {
          id: 'look-1',
          name: 'Main',
          createdAt: 1,
          reference: {
            originalFilename: 'underwear-body.png',
            originalUrl: 'https://example.com/underwear-body.png',
            isolateSubject: true,
          },
          ipAdapter: {
            imageFilename: 'face-crop.png',
            imageUrl: 'https://example.com/face-crop.png',
          },
        },
      ],
    };
    assert.equal(dayNudeNeedsAutoFaceCrop(character), false);
  });

  it('a face lock that is an old Cast plate is not a face: nude stills crop the body plate', () => {
    // User's install 2026-10-05: the look's plate changed (a Day still) but its lock kept the
    // base-layer plate, and sex scenes took that underwear plate whole as Image 1.
    const character: CharacterRecord = {
      id: 'char-1',
      name: 'Rin',
      version: 1,
      updatedAt: 1,
      activeLookId: 'look-1',
      looks: [
        {
          id: 'look-1',
          name: 'Main',
          createdAt: 1,
          reference: { originalFilename: 'Castcut_02241_.png' },
          ipAdapter: { imageFilename: 'cast-plate-base-1790591703449.png' },
        },
      ],
    };
    assert.equal(isCastPlateFilename('cast-plate-base-1790591703449.png'), true);
    assert.equal(
      isCastPlateFilename('/api/comfyui/view?filename=cast-plate-prepared-1.png&type=input'),
      true
    );
    assert.equal(isCastPlateFilename('day-nude-face-1.png'), false);
    assert.equal(dayNudeNeedsAutoFaceCrop(character), true);
    const queue = resolveDayQueueIdentityPlate({
      character,
      displayPlate: null,
      preferFaceOnlyPlate: true,
    });
    assert.notEqual(queue?.filename, 'cast-plate-base-1790591703449.png');
  });
});

describe('Day plate pose / garment reinforce', () => {
  it('flags Qwen Edit 2511 as pose-sticky when Keep is Image 1', () => {
    assert.equal(isQwenEdit2511PoseStickyModel('qwen-image-edit-2511-lightning-8'), true);
    assert.equal(isQwenEdit2511PoseStickyModel('qwen-image-edit-2511'), true);
    assert.equal(isQwenEdit2511PoseStickyModel('boogu-image-edit-turbo'), false);
  });

  it('uses Keep Image 1 + ReferenceLatent and skips pose-guide image on Lightning 2511 Vacation', () => {
    assert.equal(
      isDayVacationLightningIdentityVlModel('qwen-image-edit-2511-lightning-8'),
      true
    );
    assert.equal(isDayVacationLightningIdentityVlModel('qwen-image-edit-2511'), false);
    assert.equal(isDayVacationLightningIdentityVlModel('qwen-image-2512-lightning-8'), false);
  });

  it('resolveDayGarmentReinforce only attaches packshot for Keep plates', () => {
    assert.deepEqual(
      resolveDayGarmentReinforce({
        plateSource: 'keeper',
        packshotUrl: 'https://example.com/pack.webp',
      }),
      { imageUrl: 'https://example.com/pack.webp', source: 'packshot' }
    );
    assert.equal(
      resolveDayGarmentReinforce({
        plateSource: 'cast',
        packshotUrl: 'https://example.com/pack.webp',
      }),
      null
    );
    assert.equal(
      resolveDayGarmentReinforce({
        plateSource: 'keeper',
        packshotUrl: null,
      }),
      null
    );
  });

  it('isClothingOnlyDayGarment accepts Keep and Fitting Room packshots, not BYO photos', () => {
    assert.equal(isClothingOnlyDayGarment({ imageUrl: 'https://x/pack.webp', source: 'packshot' }), true);
    assert.equal(
      isClothingOnlyDayGarment({
        imageFilename: 'fitting-garment-packshot-1790531449729.png',
        source: 'custom',
      }),
      true
    );
    assert.equal(
      isClothingOnlyDayGarment({
        imageUrl: '/api/comfy/view?filename=fitting-garment-packshot-1790531449729.png&type=input',
        source: 'custom',
      }),
      true
    );
    assert.equal(isClothingOnlyDayGarment({ imageFilename: 'byo.png', source: 'custom' }), false);
    assert.equal(isClothingOnlyDayGarment(null), false);
  });

  it('resolveDayGarmentReinforce prefers custom BYO for Keep and Cast', () => {
    assert.deepEqual(
      resolveDayGarmentReinforce({
        plateSource: 'keeper',
        packshotUrl: 'https://example.com/pack.webp',
        customGarmentUrl: 'https://example.com/byo.png',
        customGarmentFilename: 'byo.png',
      }),
      {
        imageUrl: 'https://example.com/byo.png',
        imageFilename: 'byo.png',
        source: 'custom',
      }
    );
    assert.deepEqual(
      resolveDayGarmentReinforce({
        plateSource: 'cast',
        customGarmentUrl: 'https://example.com/byo.png',
      }),
      { imageUrl: 'https://example.com/byo.png', source: 'custom' }
    );
  });
});

describe('dayLeadBodyPlate (duo stills carried her whole body twice, 2026-10-22)', () => {
  const keep = {
    filename: 'Castcut_05727_.png',
    imageUrl: '/api/comfy/view?filename=Castcut_05727_.png&type=output',
    isolated: false,
    isolateSubject: true,
    source: 'keeper' as const,
  };

  it('drops the plate when Image 1 is already that full plate (2.1 starts from the plate)', () => {
    assert.equal(dayLeadBodyPlate({ candidate: keep, imageOne: keep, imageOneIsFaceCrop: false }), null);
  });

  it('drops any second full-body picture of her when Image 1 is not a face crop', () => {
    const castPlate = { filename: 'cast-plate-prepared-8f95.png', source: 'cast' as const };
    assert.equal(
      dayLeadBodyPlate({ candidate: keep, imageOne: castPlate, imageOneIsFaceCrop: false }),
      null
    );
  });

  it('keeps the plate next to a face crop', () => {
    const face = { filename: 'day-vacation-face-day-acspik-cutout-8b8bc07438d5fbf5.png' };
    assert.equal(dayLeadBodyPlate({ candidate: keep, imageOne: face, imageOneIsFaceCrop: true }), keep);
  });

  it('drops the plate when the "face crop" is the same picture (a face crop that failed)', () => {
    assert.equal(
      dayLeadBodyPlate({
        candidate: { filename: 'cast-plate-abc.png' },
        imageOne: { filename: 'cast-plate-abc.png' },
        imageOneIsFaceCrop: true,
      }),
      null
    );
  });

  it('returns null without a plate', () => {
    assert.equal(dayLeadBodyPlate({ candidate: null, imageOne: keep, imageOneIsFaceCrop: true }), null);
    assert.equal(
      dayLeadBodyPlate({ candidate: { filename: ' ' }, imageOne: keep, imageOneIsFaceCrop: true }),
      null
    );
  });
});

describe('dayPlatesShareAPicture', () => {
  it('matches a filename against a view URL of the same file', () => {
    assert.equal(
      dayPlatesShareAPicture(
        { filename: 'Castcut_05727_.png' },
        { imageUrl: 'http://127.0.0.1:8188/view?filename=Castcut_05727_.png&type=output' }
      ),
      true
    );
  });

  it('matches an isolated copy through its original', () => {
    assert.equal(
      dayPlatesShareAPicture(
        { imageUrl: '/api/files/keep-cutout.png', originalFilename: 'Castcut_05727_.png' },
        { filename: 'outputs/Castcut_05727_.png' }
      ),
      true
    );
  });

  it('tells different pictures apart', () => {
    assert.equal(
      dayPlatesShareAPicture({ filename: 'Castcut_05727_.png' }, { filename: 'Castcut_05728_.png' }),
      false
    );
    assert.equal(dayPlatesShareAPicture(null, { filename: 'a.png' }), false);
  });
});
