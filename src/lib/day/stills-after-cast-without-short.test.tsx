/**
 * #876: a running still on Cast A finishes in the Gallery while a Cast with no Short of their own
 * is open. Switching back to Cast A must sync the finished still onto Cast A's Short without a
 * reload.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { act } from 'react';
import { loadComfyGallery, saveComfyGallery } from '../gallery/comfyui-gallery';
import {
  ada,
  bea,
  board,
  openOnBea,
  pickOnShort,
  short,
  wait,
  withTheApp,
} from './__tests__/cast-pick-test-helper';
import { saveToolSettings } from '../settings/cache';

describe('stills finished while a Cast without a Short is open (#876)', () => {
  withTheApp();

  it('shows the finished still as completed when returning to Cast A', async () => {
    await openOnBea({ [bea]: true, [ada]: false });
    // Bea has a running still on morning.
    const promptId = 'job-bea-running-876';
    await act(async () => {
      saveToolSettings('day', {
        ...board(),
        stillsCharacterId: bea,
        stills: [{ slotId: 'morning', promptId, status: 'running' }],
      });
    });
    await wait(100);
    // Switch to Ada, who has NO Short of her own (her board is blank / no stillsOwner).
    await pickOnShort(ada);
    await wait(100);
    // While Ada is open, Bea's Gallery entry finishes (no storage event needed).
    const doneEntry = {
      id: 'gal-bea-876',
      promptId,
      status: 'completed',
      prompt: 'Bea morning',
      createdAt: Date.now(),
      images: [{ filename: 'bea-876.png', type: 'output', subfolder: '' }],
      videos: [],
      audio: [],
    };
    await act(async () => {
      saveComfyGallery([...loadComfyGallery(), doneEntry] as never, { notify: false } as never);
    });
    await wait(100);
    // Return to Bea: her still must read completed right away without a reload.
    await pickOnShort(bea);
    await wait(150);
    const beaStill = short!.stills.find(s => s.slotId === 'morning' && s.promptId === promptId);
    assert.ok(beaStill, 'Bea still must be present after returning');
    assert.equal(beaStill.status, 'completed', 'Bea still must read completed without a reload');
  });
});
