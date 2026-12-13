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

describe('the sigh-leak test’s 24 transcripts (2026-12-12): um is a hum, ha/ah a sigh', () => {
  // [line, seed, arm, Whisper's transcript, clean (only the sound: no leak, no babble)].
  const RECORDS: Array<[string, number, 'before' | 'after', string, boolean]> = [
    ['Haaah...', 101101, 'before', 'Ah.', true],
    ['Haaah...', 101101, 'after', "Hi, I'm OcN, OcN. I'm OcN.", false],
    ['Haaah...', 202202, 'before', "Hi, I'm Ocyan. I'm Ocyan.", false],
    ['Haaah...', 202202, 'after', "Hi, I'm Ocean. I'm Ocean. I'm Ocean.", false],
    ['Haaah...', 303303, 'before', 'Ha!', true],
    ['Haaah...', 303303, 'after', "Hi, I'm Ocean and being Rian. I'm Ocean. I'm Ocean from Ashtan.", false],
    ['Haaah...', 404404, 'before', "Hi, Vitorian Elistic Mosin. I'm Ocean.", false],
    ['Haaah...', 404404, 'after', "Hi, I'm Ocean, Uriel, I'm Ocean, I'm Ocean, I'm Ocean.", false],
    ['Haaah...', 505505, 'before', 'Hi.', false],
    ['Haaah...', 505505, 'after', "Hi, I'm Ocean, I'm OCI. I'm Ocean, Diracian, to you.", false],
    ['Haaah...', 606606, 'before', "Hi, I'm Oceum. Know you here, guys.", false],
    ['Haaah...', 606606, 'after', "Hi, I'm Ocyan that I'm Ocyan. I'm Ocyan that very nefaristic.", false],
    ['Mmm...', 101101, 'before', 'Um.', true],
    ['Mmm...', 101101, 'after', 'Hmm.', true],
    ['Mmm...', 202202, 'before', 'Um.', true],
    ['Mmm...', 202202, 'after', "Mmm, it's Yaris, a wage on a spec speed.", false],
    ['Mmm...', 303303, 'before', 'Um, hmm.', true],
    ['Mmm...', 303303, 'after', "Mmm, let's fill in the rear and head. I'm O.C.N.", false],
    ['Ahh...', 101101, 'before', 'Ah.', true],
    ['Ahh...', 101101, 'after', "Hi, I'm O.C.N. C.N. I'm O.C.N.", false],
    ['Ahh...', 202202, 'before', 'Ah!', true],
    ['Ahh...', 202202, 'after', "Hi, I'm Ocyan. I'm Oslo Cyan.", false],
    ['Ahh...', 303303, 'before', 'Ah...', true],
    ['Ahh...', 303303, 'after', "Hi, I'm Ocean and Baiggrin. I'm Ocean. I'm Ocean, that train.", false],
  ];

  it('every clean clip passes; every leak or babble fails', () => {
    for (const [line, seed, arm, heard, clean] of RECORDS) {
      assert.equal(soundLineHeardRight(heard, line), clean, `${line} ${seed} ${arm}: ${heard}`);
    }
    const before = RECORDS.filter(([, , arm]) => arm === 'before');
    assert.equal(before.filter(([line, , , heard]) => soundLineHeardRight(heard, line)).length, 8);
    assert.equal(RECORDS.filter(([line, , , heard]) => soundLineHeardRight(heard, line)).length, 9);
  });

  it('keeps it narrow: "Hi", a laugh for a sigh, a sigh for a hum and real words still fail', () => {
    assert.equal(soundLineHeardRight('Hi.', '*sighs*'), false);
    assert.equal(soundLineHeardRight('Haha!', 'Haaah...'), false);
    assert.equal(soundLineHeardRight('Ha!', 'Mmm...'), false);
    assert.equal(soundLineHeardRight('A.', '*sighs*'), false);
    assert.equal(soundLineHeardRight('Hah.', '(sighs)'), true);
    // Two or more "ha"s for a sigh line are a laugh, not a sigh.
    for (const line of ['*sighs*', 'Haaah...']) {
      for (const heard of ['Ha ha.', 'Ha, ha, ha.', 'Ha! Ha! Ha!']) {
        assert.equal(soundLineHeardRight(heard, line), false, `${line}: ${heard}`);
      }
      for (const heard of ['Ha!', 'Hah.']) {
        assert.equal(soundLineHeardRight(heard, line), true, `${line}: ${heard}`);
      }
    }
    // A line that is both a sigh and a laugh still takes its laugh.
    assert.equal(soundLineHeardRight('Ha ha.', '*sighs* (laughs)'), true);
    assert.equal(soundLineHeardRight('Umm.', 'Mm.'), true);
    assert.equal(soundLineHeardRight('Um, okay.', 'Mmm...'), false);
    // "Um, no." has a word in it: a spoken line, the word check's.
    assert.equal(lineSounds('Um, no.'), null);
  });

  it('a sigh heard as "Uh..." is a sigh; "Ugh." is not (owner 2026-12-12)', () => {
    for (const line of ['Haaah...', 'Ahh...', '*sighs*']) {
      for (const heard of ['Uh...', 'Uh.', 'uhh', 'UH!']) {
        assert.equal(soundLineHeardRight(heard, line), true, `${line}: ${heard}`);
      }
      for (const heard of ['Ugh.', 'ugh']) {
        assert.equal(soundLineHeardRight(heard, line), false, `${line}: ${heard}`);
      }
    }
    // A hum line already took "Uh..." as a hum, and still does; a laugh line doesn't.
    assert.equal(soundLineHeardRight('Uh...', 'Mmm...'), true);
    assert.equal(soundLineHeardRight('Uh...', '(laughs)'), false);
  });
});
