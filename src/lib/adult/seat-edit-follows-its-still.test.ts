/**
 * The still a seat is put into before its moves are copied: the edit's own file is held while the
 * picture it was made from is. ComfyUI is a stand-in.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { adultHeldIndexForUser } from '../sqlite/adult-held';
import {
  COMFY,
  MODES,
  TAKE,
  graphs,
  letGo,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  withholdTake,
} from './copies-of-held-harness';

setUpExits();

for (const mode of MODES) {
  describe(`made from a held picture (${mode})`, () => {
    it('the still with a seat put in is held while the still is', async () => {
      const who = userOf(mode);
      await pictureCheckAnswers();
      withholdTake(who, true);
      const standIn = globalThis.fetch;
      const { RELIGHT_SAVE_NODE } = await import('../edit/relight');
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes('/models/checkpoints')) {
          return Response.json(['Qwen-Rapid-AIO-SFW-v23.safetensors']);
        }
        const answer = await standIn(input, init);
        // The stand-in answers for one saving node; this graph's has its own number.
        if (!String(input).includes('/history/')) return answer;
        const text = await answer.text();
        return new Response(text.replace('"9":', `"${RELIGHT_SAVE_NODE}":`));
      }) as typeof fetch;
      const { seatStill } = await import('../video/motion-seat-server');
      const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
      // Made smaller on the way.
      const still = new Uint8Array(picture('the still, made smaller'));
      const seated = await runAsComfyOwner(who.userId ?? '', () =>
        seatStill({
          baseUrl: COMFY,
          still,
          seat: 'a wooden chair',
          madeFrom: { url: view(TAKE), bytes: still, readFrom: null },
          userId: who.userId,
        })
      );
      assert.equal(Boolean(seated?.bytes.length), true);
      const made = view(`made_${[...graphs.keys()].at(-1)}.png`);
      const held = () => adultHeldIndexForUser(who.userId).held({ url: made });
      assert.equal(held(), true);
      letGo(who);
      assert.equal(held(), false);
    });
  });
}
