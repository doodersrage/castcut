import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import { ownSavePromptId } from '../gallery/own-saves';
import { keptCopyRenderJob } from './render-job';

const entry = (id: string, extra: Partial<ComfyGalleryEntry>): ComfyGalleryEntry =>
  ({
    id,
    promptId: `job-${id}`,
    prompt: '',
    comfyUrl: '',
    status: 'completed',
    queuedAt: 1,
    images: [{ filename: `${id}.mp4`, subfolder: '', type: 'output' }],
    ...extra,
  }) as ComfyGalleryEntry;
const copy = (id: string, kind: 'voice' | 'extend' | 'realism', parent?: string) =>
  entry(id, {
    promptId: ownSavePromptId(kind, id),
    derivedKind: kind,
    ...(parent ? { parentGalleryEntryId: parent } : {}),
  });
const still = entry('still', { images: [{ filename: 'still.png', subfolder: '', type: 'output' }] });
// WAN's clip: an animated WebP, a clip by its kind.
const clip = entry('clip', {
  derivedKind: 'i2v',
  parentGalleryEntryId: 'still',
  images: [{ filename: 'clip.webp', subfolder: '', type: 'output' }],
});

describe('the job that rendered a kept copy, from the Gallery (#383)', () => {
  it('goes back through the copies to the clip an engine rendered, never on to its still', () => {
    const gallery = [
      still,
      clip,
      copy('v', 'voice', 'clip'),
      copy('r', 'realism', 'v'),
      copy('x', 'extend', 'r'),
    ];
    assert.equal(keptCopyRenderJob('voice-v', gallery), 'job-clip');
    assert.equal(keptCopyRenderJob('extend-x', gallery), 'job-clip');
  });

  it('nothing for a rendered clip, an id not in the Gallery, or none', () => {
    const gallery = [still, clip];
    assert.equal(keptCopyRenderJob('job-clip', gallery), undefined);
    assert.equal(keptCopyRenderJob('voice-gone', gallery), undefined);
    assert.equal(keptCopyRenderJob(undefined, gallery), undefined);
  });

  it('nothing when its clip is gone, it was made from a still or an upload, or the links loop', () => {
    const upload = entry('up', { promptId: ownSavePromptId('upload', 'up') });
    const gallery = [
      still,
      upload,
      copy('a', 'voice', 'clip'),
      copy('b', 'voice'),
      copy('c', 'voice', 'still'),
      copy('d', 'voice', 'up'),
      copy('e', 'voice', 'f'),
      copy('f', 'extend', 'e'),
    ];
    for (const id of ['voice-a', 'voice-b', 'voice-c', 'voice-d', 'voice-e']) {
      assert.equal(keptCopyRenderJob(id, gallery), undefined, id);
    }
  });
});
