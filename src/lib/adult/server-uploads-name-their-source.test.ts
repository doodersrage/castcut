/**
 * What a run on the server puts in ComfyUI's input folder names the picture it was read from, as an
 * upload from the page does: the server's own picture steps (media/picture-io-server.ts) tie the
 * upload to it. ComfyUI and the picture check are stand-ins, and the pictures are made up.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { ensureDayDressPlate } from '@/lib/day/dress-plate-client';
import { renderDayPartnerStandIn, uploadDayPartnerVlFace } from '@/lib/day/partner-stand-in';
import { renderEmptyPlace } from '@/lib/location/picture-client';
import type { PictureIo } from '@/lib/media/picture-io';
import {
  COMFY,
  MODES,
  TAKE,
  comfyFiles,
  letGo,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  withholdTake,
  type Who,
} from './copies-of-held-harness';

setUpExits();
before(() => import('@/lib/media/off-page-canvas-server'));

let reads = 0;
const take = () => `${view(TAKE)}&v=${(reads += 1)}`;
/** A finished job whose picture is the take. */
const job = {
  sendComfyUi: async () => 'a-job',
  waitForPromptIds: async () => [{ id: 'a', promptId: 'a-job', status: 'completed' }] as never,
  resultUrl: () => take(),
};

async function dressPlate(io: PictureIo, shoes: boolean): Promise<string> {
  const plate = await ensureDayDressPlate(
    {
      key: '',
      plate: { filename: 'a-plate.png' },
      model: 'qwen-image-edit-2511',
      clothingLabel: `a coat ${(reads += 1)}`,
      ...(shoes ? { footwear: 'black heels' } : { footwear: 'barefoot' }),
    } as never,
    {
      ...job,
      io,
      comfyUrl: COMFY,
      installed: () => true,
      store: { all: () => [], find: () => null, save: () => undefined },
      visionShared: {} as never,
      checkFootwear: (async () => ({ ok: false, note: 'bare feet' })) as never,
    } as never
  );
  return plate.entry.filename;
}

/** Each step of a run that uploads a picture itself, with the take as that picture. */
const STEPS: Record<string, (io: PictureIo) => Promise<string | null | undefined>> = {
  'a dress plate': io => dressPlate(io, false),
  'a dress plate with its shoe pass': io => dressPlate(io, true),
  "a partner's stand-in": async io =>
    (
      await renderDayPartnerStandIn({
        noun: 'man',
        leadFaceFilename: 'face.png',
        sendComfyUi: job.sendComfyUi as never,
        steps: { io, waitForPromptIds: job.waitForPromptIds, resultUrl: job.resultUrl },
      })
    )?.filename,
  "a partner's face": io => uploadDayPartnerVlFace({ imageUrl: take(), io }),
  'a made place': io =>
    renderEmptyPlace({ name: 'a room', look: '', setting: '' } as never, 'place.png', {
      queue: async () => ({ ok: true, promptId: 'p' }) as never,
      waitForPromptIds: job.waitForPromptIds,
      resultUrl: job.resultUrl,
      io,
    }),
  'a talking still, cropped': async io => {
    const { framedTalkingStillOnServer } = await import('@/lib/clip/talking-clip-framing-server');
    return framedTalkingStillOnServer(
      {
        io,
        locate: async () => ({
          available: true as const,
          face: { x: 118, y: 30, width: 12, height: 16 },
        }),
        comfyUrl: COMFY,
      } as never,
      take()
    );
  },
  "a job's own picture, a clip's first frame": async io => {
    const { copyToInputs } = await import('@/lib/media/picture-io');
    return (await copyToInputs(io, take(), 'first-frame.png'))?.filename;
  },
};

const inputs = () => [...comfyFiles.keys()].filter(name => name !== TAKE);
async function heldAs(who: Who, filename: string): Promise<string | null> {
  const held = await import('@/lib/sqlite/adult-held');
  held.resetAdultHeldRegisterCache();
  const url = `/api/comfyui/view?${new URLSearchParams({ filename, type: 'input' })}`;
  return held.adultHeldIndexForUser(who.userId).heldBy({ url })?.state ?? null;
}

for (const mode of MODES) {
  for (const [step, run] of Object.entries(STEPS)) {
    describe(`on the server: ${step} (${mode})`, () => {
      const start = async () => {
        const who = userOf(mode);
        await pictureCheckAnswers();
        const { serverPictureIo } = await import('@/lib/media/picture-io-server');
        return { who, io: serverPictureIo({ comfyUrl: COMFY, userId: who.userId }) };
      };

      for (const [record, hash] of [
        ['another hash', 'b'.repeat(64)],
        ['no hash', false],
      ] as const) {
        it(`its picture is withheld, its record with ${record}: held with it`, async () => {
          const { who, io } = await start();
          assert.ok(await run(io));
          const made = inputs();
          withholdTake(who, hash);
          for (const name of made) assert.equal(await heldAs(who, name), 'withheld', name);
        });
      }

      it('its picture waits: the upload waits with it, and goes when it does', async () => {
        const { who, io } = await start();
        withholdTake(who, true, [TAKE], 'pending');
        assert.ok(await run(io));
        const made = inputs();
        assert.ok(made.length > 0);
        for (const name of made) assert.equal(await heldAs(who, name), 'pending', name);
        letGo(who);
        for (const name of made) assert.equal(await heldAs(who, name), null, name);
      });

      it('its picture is withheld after the upload: the upload is too', async () => {
        const { who, io } = await start();
        assert.ok(await run(io));
        const made = inputs();
        for (const name of made) assert.equal(await heldAs(who, name), null, name);
        withholdTake(who, true);
        for (const name of made) assert.equal(await heldAs(who, name), 'withheld', name);
      });

      it('its picture is withheld: nothing is uploaded', async () => {
        const { who, io } = await start();
        withholdTake(who, true);
        assert.ok(!(await run(io).catch(() => null)));
        assert.deepEqual(inputs(), []);
      });
    });
  }

  describe(`on the server: a longer clip (${mode})`, () => {
    for (const when of ['before', 'after'] as const) {
      for (const [what, clip, reference] of [
        ['a picture its parts were given', 'another-clip.mp4', TAKE],
        ['its first clip', TAKE, 'another.png'],
      ] as const) {
        it(`${what} held ${when} it is made: it is held too, and goes with it`, async () => {
          const { gatherH3References } = await import('@/lib/clip/extend-references');
          const { keepExtendedClip } = await import('@/lib/clip/extend-server');
          const who = userOf(mode);
          await pictureCheckAnswers();
          if (when === 'before') withholdTake(who, true, [TAKE], 'pending');
          const gathered = await gatherH3References(
            { references: [{ url: view(reference), shows: 'the coat' }] },
            {
              modelState: async () => 'ready',
              fetchBytes: async () => ({
                buffer: new Uint8Array([2]),
                contentType: 'image/png',
                readFrom: null,
              }),
              upload: async () => ({ name: 'a-reference.png' }),
            }
          );
          const kept = await keepExtendedClip({
            baseUrl: COMFY,
            userId: who.userId,
            bytes: new TextEncoder().encode(`a longer clip of ${clip}`),
            clip: { url: view(clip), bytes: new Uint8Array([1]), readFrom: null },
            gathered,
          });
          assert.equal(await heldAs(who, kept.name), when === 'before' ? 'pending' : null);
          withholdTake(who, true);
          assert.equal(await heldAs(who, kept.name), 'withheld');
          letGo(who);
          assert.equal(await heldAs(who, kept.name), null);
        });
      }
    }
  });
}
