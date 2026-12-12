import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lineHeardWrong, talkingClipHeardWrong } from './extend';
import { lineSounds, soundLineHeardRight } from './sound-line';

describe('a line that is only a sound (issue #114)', () => {
  it('finds sound-only lines, stage directions included', () => {
    const table: Array<[string, string[] | null]> = [
      ['Mmm...', ['hum']],
      ['Mm.', ['hum']],
      ['Hmm?', ['hum']],
      ['Hm.', ['hum']],
      ['Mhm.', ['hum']],
      ['Mm-hmm.', ['hum']],
      ['Uh-huh.', ['hum']],
      ['(hums)', ['hum']],
      ['*sighs*', ['sigh']],
      ['*sigh*', ['sigh']],
      ['(sighs)', ['sigh']],
      ['Haa...', ['sigh']],
      ['Ahh.', ['sigh']],
      ['(laughs)', ['laugh']],
      ['[laughter]', ['laugh']],
      ['Ha!', ['laugh']],
      ['Haha!', ['laugh']],
      ['Heh.', ['laugh']],
      ['*sighs* Mmm.', ['sigh', 'hum']],
      // A word in it: a spoken line, the word check's.
      ['Mm. The bus leaves at noon.', null],
      ['*sighs* I’m tired.', null],
      ['(laughs) You wish.', null],
      ['He did.', null],
      ['Ah, there you are.', null],
      ['Uh, no.', null],
      // "Huh?" alone is a question, not a hum: only uh-huh is.
      ['Huh?', null],
      ['Oh...', null],
      ['...', null],
      ['', null],
    ];
    for (const [line, expected] of table) {
      const sounds = lineSounds(line);
      assert.deepEqual(sounds && [...sounds], expected, line);
    }
  });

  it('a hum heard as a hum is right; real words or babble are not', () => {
    // Live, 2026-12-12: the partner line "Mmm..." hummed right on two seeds, babble on the third.
    assert.equal(soundLineHeardRight('Hmm.', 'Mmm...'), true);
    assert.equal(soundLineHeardRight('Hmm.', 'Mmm...'), true);
    assert.equal(soundLineHeardRight('Vosio-Listic. Hmm.', 'Mmm...'), false);
    for (const heard of ['Mm.', 'Mmmmm.', 'Hm.', 'Hmm, hmm.', 'Mhm.', 'Mm-hmm.', 'Uh-huh.']) {
      assert.equal(soundLineHeardRight(heard, 'Mmm...'), true, heard);
    }
    for (const heard of ['Hmm, okay.', 'Thank you.', 'You.', 'Haha.', 'Ahh.', '', '[BLANK_AUDIO]']) {
      assert.equal(soundLineHeardRight(heard, 'Mmm...'), false, heard);
    }
  });

  it('a sigh heard as a sigh is right; silence is not said', () => {
    for (const heard of ['*sigh*', '(sighs)', 'Haa.', 'Ahh...', 'Aah.']) {
      assert.equal(soundLineHeardRight(heard, '*sighs*'), true, heard);
    }
    for (const heard of ['', ' ... ', '[BLANK_AUDIO]', '(silence)', 'Oh well.', 'Hmm.', 'Haha.', '[Music]', 'Fine.']) {
      assert.equal(soundLineHeardRight(heard, '*sighs*'), false, heard);
    }
  });

  it('a laugh heard as a laugh is right; not silence, not words', () => {
    for (const heard of ['Ha!', 'Haha.', 'Hahahaha!', 'Heh.', 'Hehe.', '(laughs)', '[laughter]', 'Ha ha ha.']) {
      assert.equal(soundLineHeardRight(heard, '(laughs)'), true, heard);
      assert.equal(soundLineHeardRight(heard, 'Ha!'), true, heard);
    }
    assert.equal(soundLineHeardRight('', 'Ha!'), false);
    assert.equal(soundLineHeardRight('Ha, you wish.', 'Ha!'), false);
    for (const heard of ['', '[BLANK_AUDIO]', 'He.', 'Ha, you wish.', 'Hmm.']) {
      assert.equal(soundLineHeardRight(heard, '(laughs)'), false, heard);
    }
  });

  it('a line of two sounds takes either, and no blank', () => {
    assert.equal(soundLineHeardRight('Ahh. Mm.', '*sighs* Mmm.'), true);
    assert.equal(soundLineHeardRight('Hmm.', '*sighs* Mmm.'), true);
    assert.equal(soundLineHeardRight('', '*sighs* Mmm.'), false);
  });

  it('leaves spoken lines to the word check', () => {
    assert.equal(soundLineHeardRight('The bus leaves at noon.', 'Mm. The bus leaves at noon.'), null);
    assert.equal(soundLineHeardRight('Hmm.', 'Oh...'), null);
    assert.equal(soundLineHeardRight('Huh.', 'Huh?'), null);
    assert.equal(soundLineHeardRight('Uh, no.', 'Uh, no.'), null);
  });
});

describe('the heard check takes the matching sound (issue #114)', () => {
  it('the three live transcripts of the partner line "Mmm..."', () => {
    for (const partner of [false, true]) {
      assert.equal(lineHeardWrong('Hmm.', 'Mmm...', { partner }), false);
      assert.equal(lineHeardWrong('Hmm.', 'Mmm...', { partner }), false);
      assert.equal(lineHeardWrong('Vosio-Listic. Hmm.', 'Mmm...', { partner }), true);
    }
  });

  it('sighs and laughs as Whisper writes them', () => {
    assert.equal(lineHeardWrong('(sighs)', '*sighs*'), false);
    assert.equal(lineHeardWrong('', '*sighs*'), true);
    assert.equal(lineHeardWrong('[BLANK_AUDIO]', '*sighs*'), true);
    assert.equal(lineHeardWrong('Ha!', 'Ha!'), false);
    assert.equal(lineHeardWrong('Haha.', '(laughs)'), false);
    assert.equal(lineHeardWrong('[laughter]', 'Haha!'), false);
    assert.equal(lineHeardWrong('', 'Mmm...'), true);
    assert.equal(lineHeardWrong('Mmm, you.', 'Mmm...'), true);
  });

  it('a sound made in two bursts is not a line said twice', () => {
    assert.equal(talkingClipHeardWrong('Ha. Ha.', '(laughs)', { soundSaysTwice: true }), false);
    // A spoken line still is.
    assert.equal(
      talkingClipHeardWrong('The bus leaves at noon.', 'The bus leaves at noon.', {
        soundSaysTwice: true,
      }),
      true
    );
  });

  it('spoken lines are heard as before', () => {
    assert.equal(lineHeardWrong('Mm, the bus leaves at noon.', 'Mm. The bus leaves at noon.'), false);
    assert.equal(lineHeardWrong('Hmm.', 'Mm. The bus leaves at noon.'), true);
    assert.equal(lineHeardWrong('Oh.', 'Oh...'), false);
  });
});
