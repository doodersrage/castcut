import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { lineHeardWrong, voiceClipWordsHeard } from './extend';

// extend-server.ts reaches a module marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

// 2026-12-11 two-person Make it 30 s check (made-up Cast, MiniMax-H3): the partner says LINE; the
// part is sent both people's voice clips, the lead's saying "I honestly", the partner's
// "Hi, I'm Ocean." (as Whisper heard them).
const LINE = 'You never told me you were leaving.';
const CLIPS = ['I honestly', 'Hi, I’m Ocean.'];
const voice = { voiceClipWords: CLIPS };

describe('a voice clip’s own words heard outside the line (#275)', () => {
  it('the two 12-11 leaks are wrong (they passed: two words over the line)', () => {
    for (const heard of [
      'I honestly... You never told me you were leaving.',
      'I honestly? You never told me you were leaving.',
    ]) {
      assert.equal(lineHeardWrong(heard, LINE), false, 'the check without the clip words');
      assert.equal(lineHeardWrong(heard, LINE, voice), true, heard);
    }
  });

  it('the two 12-11 clean renders stay right', () => {
    for (const heard of ['You never told me you were leaving.', 'You never told me you were leaving']) {
      assert.equal(lineHeardWrong(heard, LINE, voice), false, heard);
    }
  });

  it('a line and its reply: each taken out as one span, so a shared "I" stays with the clip', () => {
    const lines = ['Why didn’t you call?', 'I didn’t think you’d answer.'];
    const line = lines.join(' ');
    const leaked = 'Why didn’t you call? I honestly, I didn’t think you’d answer.';
    assert.equal(voiceClipWordsHeard(leaked, lines, CLIPS), true);
    assert.equal(lineHeardWrong(leaked, line, { ...voice, lines }), true);
    // Word by word, the clip's "I" went with the reply and "honestly" was left alone.
    const clean = 'Why didn’t you call? I didn’t think you’d answer.';
    assert.equal(voiceClipWordsHeard(clean, lines, CLIPS), false);
    assert.equal(lineHeardWrong(clean, line, { ...voice, lines }), false);
  });

  it('between a line and its reply, and after the line, too', () => {
    const lines = ['Why didn’t you call?', 'Then I was wrong.'];
    assert.equal(
      voiceClipWordsHeard('Why didn’t you call? Hi, I’m. Then I was wrong.', lines, CLIPS),
      true
    );
    assert.equal(
      voiceClipWordsHeard(`${LINE} I honestly.`, [LINE], CLIPS),
      true,
      'after the line'
    );
  });

  it('words either side of a line are not in a row', () => {
    // "i" ends the line's left piece, "honestly" starts the right one: not the clip's two in a row.
    assert.equal(
      voiceClipWordsHeard('Fine, I. Tell me everything. Honestly.', ['Tell me everything.'], CLIPS),
      false
    );
  });

  it('the clip’s words inside the line are the line’s', () => {
    const line = 'I honestly don’t know.';
    assert.equal(lineHeardWrong('I honestly don’t know.', line, voice), false);
  });

  it('a one-person part opening with its own clip’s words (#240 run, 2026-12-15)', () => {
    const own = { voiceClipWords: ['I honestly didn’t think you’d come.'] };
    assert.equal(
      lineHeardWrong('I honestly didn’t think you’d tell me everything.', 'Tell me everything.', own),
      true
    );
    assert.equal(lineHeardWrong('Tell me everything.', 'Tell me everything.', own), false);
  });

  it('no clip words, or one word: as before', () => {
    const heard = 'I honestly... You never told me you were leaving.';
    assert.equal(lineHeardWrong(heard, LINE, { voiceClipWords: [] }), false);
    assert.equal(lineHeardWrong(heard, LINE, { voiceClipWords: [undefined, 'Honestly'] }), false);
  });
});

describe('a Make it 30 s part hears the clip words it was sent (#275)', () => {
  it('partHeardWrong passes them to the line check', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const hear = (said: string) => async () => ({ heard: said });
    const heard = 'I honestly... You never told me you were leaving.';
    assert.deepEqual(
      await partHeardWrong('ffmpeg', 'x', '/f.mp4', LINE, undefined, hear(heard)),
      { wrong: false },
      'without the clip words (as on main)'
    );
    assert.deepEqual(
      await partHeardWrong('ffmpeg', 'x', '/f.mp4', LINE, undefined, hear(heard), undefined, {
        voiceClipWords: CLIPS,
        lines: [LINE],
      }),
      { wrong: true }
    );
  });
});
