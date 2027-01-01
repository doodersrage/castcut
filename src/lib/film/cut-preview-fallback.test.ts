/**
 * A Cut preview clip that won't load plays as its still for its planned length, with a notice
 * (cut-preview-fallback.ts); the hook settles clips one by one instead of Promise.all.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { FilmPlaylistShot } from '../media/kind';
import { previewTimeline } from './cut-preview';
import {
  clipFallbackShot,
  unloadedClipsNotice,
  unloadedMediaNotice,
  unloadedStillsNotice,
  unloadedVoicesNotice,
} from './cut-preview-fallback';

const clip = (key: string, extra: Partial<FilmPlaylistShot> = {}): FilmPlaylistShot => ({
  key,
  title: key,
  url: `/c/${key}.mp4`,
  kind: 'clip',
  thumbUrl: `/s/${key}.png`,
  ...extra,
});

describe('a Cut preview clip that will not load (cut-preview-fallback)', () => {
  it('one missing clip of three: its still holds its planned length, the others play', () => {
    const shots = [clip('a'), clip('b', { trimStartSec: 1, trimEndSec: 3.5 }), clip('c')];
    const played = shots.map((shot, index) => (index === 1 ? clipFallbackShot(shot) : shot));
    assert.equal(played[1]!.kind, 'still');
    assert.equal(played[1]!.url, '/s/b.png');
    assert.equal(played[1]!.holdSec, 2.5);
    assert.equal(played[1]!.key, 'b');
    const timeline = previewTimeline({
      shots: played,
      clipSecs: [2, null, 2],
      crossfadeSec: 0,
      titleCard: false,
      captions: false,
    });
    assert.deepEqual(
      timeline.items.map(item => [item.kind, item.shot, item.durSec]),
      [
        ['clip', 0, 2],
        ['still', 1, 2.5],
        ['clip', 2, 2],
      ]
    );
    assert.equal(timeline.totalSec, 6.5);
  });

  it('the clip’s own line goes with it (preview and film alike); a voice-over stays', () => {
    const still = clipFallbackShot({
      title: 'B',
      url: '/gone.mp4',
      kind: 'clip',
      thumbUrl: '/b.png',
      spoken: 'Middle line.',
      narrationUrl: '/vo.wav',
      narrationText: 'Over the top.',
    });
    assert.equal(still.spoken, undefined);
    assert.equal(still.narrationUrl, '/vo.wav');
    assert.equal(still.narrationText, 'Over the top.');
  });

  it('the planned length: trim, else hold, else 4 s; speed counts', () => {
    assert.equal(clipFallbackShot(clip('x')).holdSec, 4);
    assert.equal(clipFallbackShot(clip('x', { holdSec: 6 })).holdSec, 6);
    assert.equal(clipFallbackShot(clip('x', { trimEndSec: 3, speed: 0.5 })).holdSec, 6);
  });

  it('the notice names the first shot and counts the rest', () => {
    assert.equal(unloadedClipsNotice([]), null);
    assert.equal(
      unloadedClipsNotice([12]),
      "Shot 12 couldn't load its clip, so its still shows instead. Re-render the clip or keep the still."
    );
    assert.equal(
      unloadedClipsNotice([14, 12]),
      "Shot 12 and 1 more couldn't load their clips, so their stills show instead. Re-render the clip or keep the still."
    );
  });

  it('a still that will not load: black for its length, said in the same notice', () => {
    assert.equal(unloadedStillsNotice([]), null);
    assert.equal(
      unloadedStillsNotice([3]),
      "Shot 3 couldn't load its still, so its slot shows black instead. Relink the shot or re-render the still."
    );
    assert.equal(
      unloadedStillsNotice([5, 3]),
      "Shot 3 and 1 more couldn't load their stills, so their slots show black instead. Relink the shots or re-render the stills."
    );
    assert.equal(unloadedMediaNotice({ clips: [], stills: [] }), null);
    assert.equal(
      unloadedMediaNotice({ clips: [2], stills: [3], voices: [4] }),
      `${unloadedClipsNotice([2])} ${unloadedStillsNotice([3])} ${unloadedVoicesNotice([4])}`
    );
    assert.equal(
      unloadedVoicesNotice([5, 3]),
      "Shot 3 and 1 more couldn't load their narration lines, so they play without those voices. Record narration again if they stay silent."
    );
    // Its slot keeps the still's planned hold: the timeline doesn't change.
    const timeline = previewTimeline({
      shots: [
        { key: 'a', title: 'a', url: '/a.png', kind: 'still', holdSec: 2.5 },
        { key: 'b', title: 'b', url: '/gone.png', kind: 'still', holdSec: 2.5 },
      ],
      clipSecs: [null, null],
      crossfadeSec: 0,
      titleCard: false,
      captions: false,
    });
    assert.deepEqual(
      timeline.items.map(item => [item.kind, item.startSec, item.durSec]),
      [
        ['still', 0, 2.5],
        ['still', 2.5, 2.5],
      ]
    );
  });

  it('the preview hook keeps a still that will not load (no throw for one missing picture)', () => {
    const hook = readFileSync(new URL('../../hooks/useCutPreview.ts', import.meta.url), 'utf8');
    assert.match(hook, /const image = await cachedImage\(shot\.url\)\.catch\(\(\) => null\);/);
    assert.match(hook, /stillsUnloaded\.add\(index\)/);
    assert.doesNotMatch(hook, /images\.set\(index, await cachedImage\(shot\.url\)\)/);
  });

  it('the preview hook settles clips one by one (not Promise.all over them)', () => {
    const hook = readFileSync(
      new URL('../../hooks/useCutPreview.ts', import.meta.url),
      'utf8'
    );
    assert.match(hook, /Promise\.allSettled\(\s*framed\.shots\.map\(shot => \(shot\.kind === 'clip'/);
    assert.match(hook, /clipFallbackShot\(shot\)/);
    assert.match(hook, /clipNotice,/);
  });
});
