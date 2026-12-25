/**
 * The engine a Story clip renders on is asked before its prompt is written (#588). Moving the
 * question must not change the answer: every case here is checked against the rule as the hook had
 * it, written out below.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAdultContentPrompt } from '../adult/adult-age-safeguard';
import { resolvePreferredVideoModel } from '../queue/tool-model';
import { stillPromptPeople } from '../still/clip-prompt';
import { clipEngineForShot, dayClipVideoModel, storyClipChoice } from '../video/ltx25-renderer';
import { storyClipEngineFor } from './clip-engine';

type Input = Parameters<typeof storyClipEngineFor>[0];

/** The rule as it stood in useRoleplayBeatQueuePart2 before #588. */
function before(input: Input): string {
  const { video, adultDuo, speaking } = input;
  const videoModel = resolvePreferredVideoModel({
    toolModel: video.model,
    sharedModel: input.sharedModel,
  });
  const storyClipModel = dayClipVideoModel(storyClipChoice(video.storyClips), videoModel);
  return input.clipMode === 'i2v'
    ? clipEngineForShot(storyClipModel, {
        adultDuo,
        speaking,
        clothedSolo: input.stillPrompts.every(
          text => stillPromptPeople(text) === 1 && !isAdultContentPrompt(text)
        ),
        keepLtxForClothedSolo: video.ltxClothedSolo !== false,
        keepLtxForAdultDuo: video.ltxAdultDuo === true,
      })
    : clipEngineForShot(videoModel, { adultDuo: true });
}

const SOLO = 'A woman in a green coat waters plants on a balcony.';
const base: Input = {
  clipMode: 'i2v',
  adultDuo: false,
  speaking: false,
  stillPrompts: [SOLO, SOLO],
  video: {},
};

describe('the engine a Story clip renders on', () => {
  it('the choices, by name', () => {
    const on = (over: Partial<Input>) => storyClipEngineFor({ ...base, ...over });
    assert.equal(on({}), 'ltx-video-2.5', 'the default');
    assert.equal(on({ video: { storyClips: 'h3' } }), 'minimax-h3');
    assert.equal(on({ video: { storyClips: 'wan' } }), 'wan-video-rapid-aio');
    assert.equal(on({ adultDuo: true }), 'wan-video-rapid-aio');
    assert.equal(on({ video: { ltxClothedSolo: false } }), 'wan-video-rapid-aio');
    assert.equal(on({ video: { storyClips: 'wan' }, speaking: true }), 'ltx-video-2.5');
    assert.equal(
      on({ clipMode: 't2v', video: { storyClips: 'h3' } }),
      'wan-video-rapid-aio',
      'no still: the Video model, whatever Story clips are on'
    );
  });

  it('the same answer as before, in every case', () => {
    let cases = 0;
    for (const clipMode of ['i2v', 't2v', 'extend'] as const)
      for (const storyClips of [undefined, 'ltx', 'wan', 'h3', 'model'])
        for (const model of [undefined, 'wan-video', 'ltx-video-2.5', 'minimax-h3', 'hunyuan-video'])
          for (const sharedModel of [undefined, 'qwen-image-edit-2511', 'ltx-video-2.5'])
            for (const adultDuo of [false, true])
              for (const speaking of [false, true])
                for (const still of [SOLO, 'Two people share a table.', undefined])
                  for (const ltxClothedSolo of [undefined, false])
                    for (const ltxAdultDuo of [undefined, true]) {
                      const input: Input = {
                        clipMode,
                        adultDuo,
                        speaking,
                        stillPrompts: [SOLO, still],
                        sharedModel,
                        video: { storyClips, model, ltxClothedSolo, ltxAdultDuo },
                      };
                      assert.equal(storyClipEngineFor(input), before(input), JSON.stringify(input));
                      cases += 1;
                    }
    assert.equal(cases, 10_800);
  });
});
