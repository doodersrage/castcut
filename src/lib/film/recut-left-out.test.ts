import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutRecipeFrom } from '../video/cut-recipe';
import { recutLeftOut, recutQuestion } from './recut-left-out';

const still = { title: 'A', url: '/a.png', kind: 'still' as const };
const clip = { title: 'B', url: '/b.mp4', kind: 'clip' as const };

describe('what a Re-cut leaves out, said first (#780)', () => {
  it('a film of stills: nothing about clips', () => {
    const recipe = cutRecipeFrom({ shots: [still] });
    assert.deepEqual(recutLeftOut(recipe), {
      sure: [],
      maybe: ['subtitles', 'narration', 'overlays', 'shot colours', 'end credits', 'other edits'],
    });
    assert.deepEqual(recutQuestion(recipe), {
      title: 'Re-cut without some of the edits?',
      body:
        'This film may have had subtitles, narration, overlays, shot colours, end credits or other edits: Re-cut leaves them out.\n' +
        'To keep them, open Cut and cut the film again.',
    });
  });

  it('clips: their speed and level points; kept voices only where a clip has no sound', () => {
    const loud = recutLeftOut(cutRecipeFrom({ shots: [clip] })).maybe;
    assert.ok(loud.includes('clip speed') && loud.includes('level points'));
    assert.ok(!loud.includes('kept voices'));
    const silent = recutLeftOut(cutRecipeFrom({ shots: [{ ...clip, volume: 0 }] })).maybe;
    assert.ok(silent.includes('kept voices'));
  });

  it('what the recipe knows is said for certain', () => {
    const recipe = cutRecipeFrom({
      shots: [
        {
          ...still,
          motion: 'custom',
          moveFrom: 'whole',
          moveTo: 'top',
        },
        { ...still, url: 'data:image/png;base64,AAAA' },
      ],
    });
    const { body } = recutQuestion(recipe, { inCut: true });
    assert.match(
      body,
      /^Re-cut leaves out 1 shot kept only in the browser and the from… to… move on 1 still\.\nThis film may also have had .*: Re-cut leaves them out too\.\n/
    );
    assert.match(body, /To keep them, use Cut film here instead\.$/);
  });
});
