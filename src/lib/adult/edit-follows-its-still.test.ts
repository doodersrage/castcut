/**
 * An edit follows the still it was made from.
 * Made-up pictures and answers.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODES, SENDERS, TAKE, comfyFiles, picture, pictureCheckAnswers, setUpExits, shown, upload, userOf, view, withholdTake } from './copies-of-held-harness';
setUpExits();
for (const mode of MODES)
  for (const twice of [false, true])
    for (const resized of [false, true])
      for (const sealed of [true, false])
        test(`an edit follows its still (${mode}, ${twice}, ${resized}, ${sealed})`, async () => {
          const who = userOf(mode);
          await pictureCheckAnswers();
          const bytes = resized ? picture('smaller') : comfyFiles.get(TAKE)!;
          const copy = await upload(who, 'cast-plate-before-prepare-1766600000000.png', bytes, view(TAKE));
          if (twice) await upload(who, copy, bytes, view(copy, 'input'));
          const made = await SENDERS['the queue'](who, copy);
          withholdTake(who, sealed);
          assert.equal((await shown(who, made!.url)).status, 404);
        });
