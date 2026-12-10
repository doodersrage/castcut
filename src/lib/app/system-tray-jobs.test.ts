/**
 * The system tray's generations: a take the Gallery hides (held, withheld, or made from such a
 * take) keeps its row — progress and Cancel — but not its prompt or pictures.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import type { GalleryAdultCheckState } from '../gallery/adult-check';
import { activeTrayGalleryJobs } from './system-tray-jobs';

function entry(
  id: string,
  status: ComfyGalleryEntry['status'],
  state?: GalleryAdultCheckState,
  extra: Partial<ComfyGalleryEntry> = {}
): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    clientId: `c-${id}`,
    prompt: `Secret words for ${id}`,
    negativePrompt: `Secret negative for ${id}`,
    comfyUrl: 'http://127.0.0.1:27942',
    status,
    queuedAt: 1000,
    progressValue: 3,
    progressMax: 10,
    model: 'engine.safetensors',
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

describe('system tray generations and the adult check', () => {
  it('a held or withheld take in flight keeps its row without its prompt or pictures', () => {
    const gallery = [
      entry('open', 'running'),
      entry('held', 'pending', 'pending'),
      entry('gone', 'running', 'withheld'),
      entry('done', 'completed'),
    ];
    const jobs = activeTrayGalleryJobs(gallery);
    assert.deepEqual(
      jobs.map(job => job.id),
      ['open', 'gone', 'held'],
      'running first; every in-flight take keeps its place'
    );
    const open = jobs.find(job => job.id === 'open')!;
    assert.equal(open.prompt, 'Secret words for open');
    assert.equal(open.adultHidden, undefined);
    for (const id of ['held', 'gone']) {
      const job = jobs.find(row => row.id === id)!;
      assert.equal(job.prompt, '');
      assert.equal(job.adultHidden, true);
      assert.deepEqual(job.images, []);
      assert.equal(JSON.stringify(job).includes('Secret'), false, `${id}: no words of it`);
      // What Cancel and the progress bar need is still there.
      assert.equal(job.promptId, `p-${id}`);
      assert.equal(job.comfyUrl, 'http://127.0.0.1:27942');
      assert.equal(job.progressValue, 3);
    }
  });

  it('a take made from a withheld take is hidden in the tray as in the Gallery', () => {
    const gallery = [
      entry('parent', 'completed', 'withheld'),
      entry('child', 'running', undefined, { parentGalleryEntryId: 'parent' }),
    ];
    const [child] = activeTrayGalleryJobs(gallery);
    assert.equal(child?.id, 'child');
    assert.equal(child?.prompt, '');
    assert.equal(child?.adultHidden, true);
  });

  it('a new take waiting only for the picture check is shown while it renders, as in the Gallery', () => {
    const rendering = entry('new', 'running', undefined, {
      adultCheck: { state: 'pending', at: 1, classify: true },
    });
    const [job] = activeTrayGalleryJobs([rendering]);
    assert.equal(job?.prompt, 'Secret words for new');
    assert.equal(job?.adultHidden, undefined);
  });
});
