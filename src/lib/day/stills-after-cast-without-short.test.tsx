/**
 * #876: a running still on Cast A finishes in the Gallery while a Cast with no Short of their own
 * (`lead-0`) is open. Returning to Cast A must sync the finished still to `completed` without a
 * reload.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { act } from 'react';
import { setGalleryCache } from '../gallery/db-store';
import { loadSceneScriptStore } from './scene-script-store-client';
import * as H from './__tests__/cast-pick-test-helper';

const entry = (status: string) =>
  [
    {
      id: 'e',
      promptId: 'bea-late',
      prompt: 'x',
      status,
      createdAt: Date.now(),
      images:
        status === 'completed'
          ? [{ filename: 'late.png', subfolder: '', type: 'output' }]
          : [],
      imageUrls: status === 'completed' ? ['/late.png'] : [],
    },
  ] as never;

describe('still finished while a Cast without a Short is open (#876)', () => {
  H.withTheApp();

  it('syncs the finished still to completed when returning to Bea', async () => {
    await H.writtenShort(H.bea);
    await H.onShort();
    const running = { slotId: 'morning', promptId: 'bea-late', status: 'running' as const };
    await act(async () => {
      setGalleryCache(entry('running'));
      H.short!.updateToolSettings({
        stills: [...(H.short!.toolSettings.stills ?? []), running],
        stillsCharacterId: H.bea,
      } as never);
    });
    await H.goneQuiet();
    await H.pickOnShort('lead-0');
    await H.wait(1000);
    await act(async () => {
      setGalleryCache(entry('completed'));
      window.dispatchEvent(new Event('comfyui-gallery-updated'));
    });
    await H.wait(1500);
    await H.pickOnShort(H.bea);
    await H.wait(300);
    const status = H.short!.stills.find(s => s.promptId === 'bea-late')?.status;
    const scriptId = H.board().shortLink?.scriptId;
    const shotHasLate = scriptId
      ? JSON.stringify(loadSceneScriptStore().scripts.find(s => s.id === scriptId) ?? '').includes(
          'late.png'
        )
      : false;
    console.log('LINKED_SHOT_HAS_LATE:', shotHasLate);
    assert.equal(status, 'completed', 'still must read completed after returning to Bea');
  });
});
