/**
 * One decision for every path: the picture decides whether a take needs the adult check —
 * never a mood setting that says Everyday (2026-12-06).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  adultCheckNeeded,
  adultCheckSignals,
  adultGraphText,
  adultWordsAsk,
  isAdultMoodSignal,
} from './adult-check-needed';

const ADULT = 'a woman lying naked on the bed, sultry light';
const PLAIN = 'a woman stirring a pot of risotto at the stove';

describe('adultCheckNeeded — the shared decision', () => {
  it('Everyday never skips an adult picture: the words sent decide', () => {
    assert.equal(adultCheckNeeded({ mood: 'everyday', prompt: ADULT }), true);
    assert.deepEqual(adultCheckSignals({ mood: 'everyday', prompt: ADULT }), ['prompt']);
    assert.equal(adultCheckNeeded({ mood: 'everyday', prompt: PLAIN }), false);
  });

  it('Suggestive counts as an adult signal (with Intimate off it still plays as Suggestive)', () => {
    assert.equal(isAdultMoodSignal('suggestive'), true);
    assert.equal(isAdultMoodSignal('Suggestive '), true);
    assert.deepEqual(adultCheckSignals({ mood: 'suggestive', prompt: PLAIN }), ['mood']);
    for (const mood of ['intimate', 'raunchy', 'sultry', 'explicit']) {
      assert.equal(adultCheckNeeded({ mood, prompt: PLAIN }), true, mood);
    }
    for (const mood of ['everyday', 'sport', 'vacation', 'romantic', '', null]) {
      assert.equal(adultCheckNeeded({ mood, prompt: PLAIN }), false, String(mood));
    }
  });

  it('the Adult generator, as the tool or as a batch target', () => {
    assert.deepEqual(adultCheckSignals({ tool: 'nsfw-generator', prompt: PLAIN }), ['generator']);
    assert.deepEqual(adultCheckSignals({ tool: 'scheduled-batch', adultTarget: true, prompt: PLAIN }), [
      'generator',
    ]);
    assert.equal(adultCheckNeeded({ tool: 'scheduled-batch', prompt: PLAIN }), false);
  });

  it('an adult parent — any adult mark, a passed one too', () => {
    for (const state of ['passed', 'pending', 'withheld', 'unchecked']) {
      assert.deepEqual(adultCheckSignals({ prompt: PLAIN, parent: { adultCheck: { state } } }), ['parent']);
    }
    assert.equal(adultCheckNeeded({ prompt: PLAIN, parent: {} }), false);
  });

  it("the graph's text inputs are read, not its numbers or file names", () => {
    const graph = JSON.stringify({
      '3': { class_type: 'KSampler', inputs: { seed: 69, cfg: 0.69 } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: ADULT } },
      '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'nude_set' } },
    });
    assert.match(adultGraphText(graph), /naked/);
    assert.doesNotMatch(adultGraphText(graph), /nude_set|69/);
    assert.deepEqual(adultCheckSignals({ prompt: '', graph }), ['graph']);
    const clean = JSON.stringify({ '3': { inputs: { seed: 69, text: PLAIN } } });
    assert.equal(adultCheckNeeded({ prompt: PLAIN, graph: clean }), false);
    assert.equal(adultGraphText('not json'), '');
  });

  it('from outside with no words (or a placeholder): unknown, so checked', () => {
    for (const prompt of [undefined, '', '  ', 'Host job 1a2b3c4d', 'Imported from ComfyUI history']) {
      assert.deepEqual(adultCheckSignals({ external: true, prompt }), ['unknown-source'], String(prompt));
    }
    // Known, plain words from outside: shown not to be adult.
    assert.equal(adultCheckNeeded({ external: true, prompt: PLAIN }), false);
    // A render of this app with an empty prompt is not "unknown".
    assert.equal(adultCheckNeeded({ prompt: '' }), false);
  });

  it('a future picture classifier plugs in: adult or unknown asks for the check, clean adds nothing', () => {
    assert.deepEqual(adultCheckSignals({ prompt: PLAIN, pictureFlag: 'adult' }), ['picture']);
    assert.deepEqual(adultCheckSignals({ prompt: PLAIN, pictureFlag: 'unknown' }), ['picture']);
    assert.equal(adultCheckNeeded({ prompt: PLAIN, pictureFlag: 'clean' }), false);
    // 'clean' never overrides another signal.
    assert.equal(adultCheckNeeded({ prompt: ADULT, pictureFlag: 'clean' }), true);
  });
});

describe('adultWordsAsk — the explicit check reads the words too (adult content off)', () => {
  it('adult words in the prompt, the graph or its joined text ask; plain words and placeholders do not', () => {
    assert.equal(adultWordsAsk({ prompt: ADULT }), true);
    assert.equal(adultWordsAsk({ prompt: PLAIN }), false);
    assert.equal(adultWordsAsk({}), false);
    assert.equal(adultWordsAsk({ prompt: 'Imported naked' }), false, 'a placeholder says nothing');
    assert.equal(adultWordsAsk({ graph: { '6': { inputs: { text: ADULT } } } }), true);
    assert.equal(adultWordsAsk({ graph: JSON.stringify({ '6': { inputs: { text: ADULT } } }) }), true);
    assert.equal(adultWordsAsk({ graph: { '3': { inputs: { seed: 4, text: PLAIN } } } }), false);
    assert.equal(adultWordsAsk({ prompt: PLAIN, graphText: ADULT }), true);
    assert.equal(adultWordsAsk({ graphText: '   ' }), false);
  });
});
