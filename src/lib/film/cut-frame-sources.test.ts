import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutFrameSources } from './cut-frame-sources';

describe('cutFrameSources (a Cut frame is asked about what it shows)', () => {
  it('a still framed in the page is asked about by its address from before, never its crop', () => {
    const before = '/api/comfyui/view?filename=a.png&subfolder=&type=output';
    assert.deepEqual(cutFrameSources([{ url: before }], [{ url: 'blob:http://x/1' }]), [[before]]);
    assert.deepEqual(
      cutFrameSources([{ url: before }], [{ url: 'data:image/png;base64,AAAA' }]),
      [[before]]
    );
  });

  it('a clip that would not load is asked about with the still it shows', () => {
    const clip = '/api/gallery/media/c1?variant=original';
    const still = '/api/gallery/media/c1?variant=thumb';
    assert.deepEqual(cutFrameSources([{ url: clip, thumbUrl: still }], [{ url: still, thumbUrl: still }]), [
      [clip, still, still],
    ]);
  });

  it('nothing it could be asked about: nothing (the frame is then refused)', () => {
    assert.deepEqual(cutFrameSources([{ url: 'blob:http://x/2' }], [{ url: 'blob:http://x/2' }]), [[]]);
  });
});
