import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { lineHeardWrong, promptWordsHeard } from './extend';

// extend-server.ts reaches a module marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

// A made-up part prompt in the shape Make longer sends MiniMax-H3 (#554): picture labels, a look
// sentence, a clothes sentence and a heading, then the beat and the line.
const PROMPT = [
  '<Picture 1>: first frame reference. <Picture 2>: look reference.',
  'She has short dark hair and a narrow face.',
  'Her clothes are exactly as in the first frame.',
  'Dialogue: she says "Sit down." in her own voice.',
].join(' ');
const at = (line: string) => ({ promptText: PROMPT, lines: [line] });

describe('a part saying words from its own prompt (#554)', () => {
  it('a picture label before the line is wrong (it passed: two words over)', () => {
    const line = 'Sit down.';
    assert.equal(lineHeardWrong('Look reference. Sit down.', line), false, 'without the prompt');
    assert.equal(lineHeardWrong('Look reference. Sit down.', line, at(line)), true);
  });

  it('a picture label before a long line is wrong', () => {
    const line = 'I kept the note in the drawer the whole time.';
    const heard = 'Look reference. I kept the note in the drawer the whole time.';
    assert.equal(lineHeardWrong(heard, line), false, 'without the prompt');
    assert.equal(lineHeardWrong(heard, line, at(line)), true);
  });

  it('a label and made-up words before the line stay wrong', () => {
    const line = 'Sit down.';
    // Five words over the line: wrong before the prompt was read, too.
    assert.equal(lineHeardWrong('Look reference, I kept it. Sit down.', line), true);
    assert.equal(lineHeardWrong('Look reference, I kept it. Sit down.', line, at(line)), true);
    // The label in front of a line that holds the rest.
    const longer = 'I kept it. Sit down.';
    assert.equal(lineHeardWrong('Look reference, I kept it. Sit down.', longer), false);
    assert.equal(lineHeardWrong('Look reference, I kept it. Sit down.', longer, at(longer)), true);
  });

  it('a piece of the clothes sentence before the line is wrong', () => {
    const line = 'Sit down.';
    for (const heard of ['Exactly as. Sit down.', 'Her clothes, sit down.']) {
      assert.equal(lineHeardWrong(heard, line), false, `${heard} without the prompt`);
      assert.equal(lineHeardWrong(heard, line, at(line)), true, heard);
    }
  });

  it('a partner’s lead-in from the prompt is wrong (it passed as a lead-in)', () => {
    const line = 'Over here.';
    const heard = 'First frame reference. Over here.';
    assert.equal(lineHeardWrong(heard, line, { partner: true }), false, 'without the prompt');
    assert.equal(lineHeardWrong(heard, line, { partner: true, ...at(line) }), true);
  });

  it('a label between a line and its reply is wrong', () => {
    const lines = ['Where were you?', 'Out by the water.'];
    const heard = 'Where were you? Look reference. Out by the water.';
    assert.equal(lineHeardWrong(heard, lines.join(' '), { promptText: PROMPT, lines }), true);
    const clean = 'Where were you? Out by the water.';
    assert.equal(lineHeardWrong(clean, lines.join(' '), { promptText: PROMPT, lines }), false);
  });

  it('a two-person conversation part: both lines said is right, a label before them is wrong', () => {
    const lines = ['Did you bring the map?', 'It never left my pocket.'];
    const line = lines.join(' ');
    // The conversation prompt quotes both lines, as H3's two-speaker dialogue writes them.
    const prompt = [
      '<Picture 1>: first frame reference. <Picture 2>: face reference. <Picture 3>: look reference.',
      'The camera never cuts or moves to either speaker: one fixed camera on a tripod, both people',
      'in frame the whole time, framed exactly as in the first frame.',
      '(S1), the woman, on-screen, says <d>[English] Did you bring the map?</d>',
      'Then (S2), the man, on-screen, replies <d>[English] It never left my pocket.</d>',
      'Each says their line once; after it they silently keep looking, lips closed.',
    ].join(' ');
    const both = { promptText: prompt, lines };
    assert.equal(lineHeardWrong('Did you bring the map? It never left my pocket.', line, both), false);
    assert.equal(lineHeardWrong('Did you bring the map? It never left my pocket', line, both), false);
    const label = 'Look reference. Did you bring the map? It never left my pocket.';
    assert.equal(lineHeardWrong(label, line, { lines }), false, 'without the prompt');
    assert.equal(lineHeardWrong(label, line, both), true);
  });

  it('a clean line passes', () => {
    for (const heard of ['Sit down.', 'Sit down', 'Oh, sit down.']) {
      assert.equal(lineHeardWrong(heard, 'Sit down.', at('Sit down.')), false, heard);
    }
  });

  it('a line with the prompt’s own words in it passes', () => {
    for (const line of ['Look at me.', 'Look, the reference is right here.', 'Exactly as I said.']) {
      assert.equal(lineHeardWrong(line, line, at(line)), false, line);
    }
    // A word of the line heard again next to a prompt word is not the prompt's run.
    assert.equal(promptWordsHeard('Look. Look at me.', ['Look at me.'], PROMPT), false);
  });

  it('two common short words in a row from the prompt are not counted', () => {
    // "in the", "as in": in the prompt, and in everyday speech.
    assert.equal(promptWordsHeard('In the. Sit down.', ['Sit down.'], PROMPT), false);
    assert.equal(promptWordsHeard('As in, sit down.', ['Sit down.'], PROMPT), false);
    assert.equal(promptWordsHeard('Look reference. Sit down.', ['Sit down.'], PROMPT), true);
  });

  it('question words and helping verbs from the prompt are not counted', () => {
    const prompt = `${PROMPT} Nobody says what is in the box; she would have kept it.`;
    for (const heard of ['What is it? Sit down.', 'Would have, sit down.', 'She would have.']) {
      assert.equal(promptWordsHeard(heard, ['Sit down.'], prompt), false, heard);
    }
    // Two words over the line, both everyday: right, as without the prompt.
    assert.equal(lineHeardWrong('Would have, sit down.', 'Sit down.', { promptText: prompt }), false);
    assert.equal(lineHeardWrong('What is, sit down.', 'Sit down.', { promptText: prompt }), false);
  });

  it('words either side of the line are not in a row', () => {
    // "look" ends the left piece, "reference" starts the right one.
    assert.equal(promptWordsHeard('Look. Sit down. Reference.', ['Sit down.'], PROMPT), false);
  });

  it('a whole-word match: "first framed" is not "first frame"', () => {
    assert.equal(promptWordsHeard('First framed. Sit down.', ['Sit down.'], PROMPT), false);
  });

  it('no prompt text: as before', () => {
    assert.equal(lineHeardWrong('Look reference. Sit down.', 'Sit down.', { lines: ['Sit down.'] }), false);
    assert.equal(lineHeardWrong('Look reference. Sit down.', 'Sit down.', { promptText: '' }), false);
  });

  it('the voice clip’s words are still heard', () => {
    const line = 'Sit down.';
    const voice = { ...at(line), voiceClipWords: ['This is what I sound like.'] };
    assert.equal(lineHeardWrong('What I. Sit down.', line, voice), true);
    assert.equal(lineHeardWrong('Sit down.', line, voice), false);
  });

  it('a sound-only line is judged by its sound, as before', () => {
    assert.equal(lineHeardWrong('Mmm.', 'Mmm...', at('Mmm...')), false);
  });

  it('partHeardWrong passes the prompt to the line check', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const hear = (heard: string) => async () => ({ heard });
    const line = 'Sit down.';
    const verdict = (heard: string, voice = {}) =>
      partHeardWrong('ffmpeg', 'x', '/f.mp4', line, undefined, hear(heard), undefined, voice);
    assert.deepEqual(await verdict('Look reference. Sit down.'), { wrong: false });
    assert.deepEqual(await verdict('Look reference. Sit down.', at(line)), { wrong: true });
    assert.deepEqual(await verdict('Sit down.', at(line)), { wrong: false });
  });
});

describe('the prompt a part sends (#554)', () => {
  it('the reference node’s prompt, else the plain one’s', async () => {
    const { h3PromptText } = await import('./extend-server');
    const plain = { class_type: 'MiniMaxH3ImageToVideo', inputs: { prompt: 'plain' } };
    const ref = { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: PROMPT } };
    assert.equal(h3PromptText({ 1: plain, 2: ref }), PROMPT);
    assert.equal(h3PromptText({ 1: plain }), 'plain');
    assert.equal(h3PromptText({ 1: { class_type: 'SaveVideo', inputs: {} } }), '');
  });
});
