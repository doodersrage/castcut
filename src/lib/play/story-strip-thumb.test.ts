import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { storyStripThumb } from './story-strip-thumb';

describe('storyStripThumb', () => {
  it('a .webp still is drawn as a picture (it showed "…")', () => {
    assert.deepEqual(storyStripThumb('/samples/day-morning.webp', null), {
      kind: 'image',
      url: '/samples/day-morning.webp',
    });
    const view = '/api/comfyui/view?filename=story_00012_.webp&type=output';
    assert.deepEqual(storyStripThumb(view, null), { kind: 'image', url: view });
  });

  it('png, jpg and gif stills are pictures too', () => {
    for (const url of ['/a.png', '/a.jpg', '/a.gif']) {
      assert.equal(storyStripThumb(url, null)?.kind, 'image');
    }
  });

  it('the still wins over the clip', () => {
    assert.equal(storyStripThumb('/a.webp', '/clip.mp4')?.url, '/a.webp');
  });

  it('no still: the clip, as a video when it is one', () => {
    assert.deepEqual(storyStripThumb(null, '/clip.mp4'), { kind: 'video', url: '/clip.mp4' });
    const view = '/api/comfyui/view?filename=clip_0001.webm&type=output';
    assert.equal(storyStripThumb('', view)?.kind, 'video');
    assert.deepEqual(storyStripThumb(undefined, '/clip.webp'), { kind: 'image', url: '/clip.webp' });
  });

  it('nothing to draw', () => {
    assert.equal(storyStripThumb(null, null), null);
    assert.equal(storyStripThumb('  ', ' '), null);
  });
});
