import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { singleLineSaidTwice } from '../audio/line-fit';
import {
  HEARD_FILLER_WORDS,
  lineHeardWrong,
  saysLine,
  saysMoreThanLine,
  saysPartAgain,
  talkingClipHeardWrong,
} from './extend';

// The heard check before 2026-12-08 (fix A), rebuilt from its parts: what it let through must
// still go through.
const GREETING = /^\W*(?:hi|hello|hey)\b/i;
const strictWrong = (transcript: string, line: string) =>
  !saysLine(transcript, line) ||
  saysMoreThanLine(transcript, line) ||
  saysPartAgain(transcript, line) ||
  (GREETING.test(transcript) && !GREETING.test(line));

const partner = { partner: true };

describe('the heard check, a bit more lenient (fix A)', () => {
  it('lets through everything the strict check let through, own line or partner', () => {
    // Made-up lines: clean, a word misheard, one or two words over, punctuation, short lines.
    const table: Array<[string, string]> = [
      ['The garden gate was open.', 'The garden gate was open.'],
      ['The garden gate was open', 'The garden gate was open.'],
      ['The garden gates were open.', 'The garden gate was open.'],
      ['Oh, the garden gate was open.', 'The garden gate was open.'],
      ['The garden gate was open, really.', 'The garden gate was open.'],
      ['Yes, the garden gate was open, really.', 'The garden gate was open.'],
      ['The bus leaves at noon.', 'The bus leaves at noon!'],
      ['Mm, the bus leaves at noon.', 'Mm. The bus leaves at noon.'],
      ['Mmmm, the bus leaves at noon.', 'Mm. The bus leaves at noon.'],
      ['Hello there, neighbour.', 'Hello there, neighbour.'],
      ['Hi there.', 'Hi there.'],
      ['Yes. That is my answer. Yes.', 'Yes. That is my answer. Yes.'],
      ['Then I lose, every time.', 'Then I lose. Every time.'],
      ['', ''],
      ['Fine.', 'Fine.'],
      ['Well, fine.', 'Fine.'],
      ['The lamp is on the table by the window.', 'The lamp is on the table by the window.'],
      ['The lamp is on a table near the window.', 'The lamp is on the table by the window.'],
    ];
    for (const [transcript, line] of table) {
      assert.equal(strictWrong(transcript, line), false, `strict passes: ${transcript}`);
      assert.equal(lineHeardWrong(transcript, line), false, `own: ${transcript}`);
      assert.equal(lineHeardWrong(transcript, line, partner), false, `partner: ${transcript}`);
    }
  });

  it('only widens: wherever the new check rejects, the strict one did too', () => {
    const lines = ['The bus leaves at noon.', 'Mm.', 'Fine.', 'Keep going. Not yet.'];
    const transcripts = [
      'The bus leaves at noon.',
      'Um, uh, well, the bus leaves at noon.',
      'Right, sure thing. The bus leaves at noon.',
      'The bus leaves at noon. Bring your red coat.',
      'Mmmmm.',
      'Hmmm, mmmm.',
      'Hey, the bus leaves at noon.',
      'Keep going. Not yet. Not yet.',
      'Fine. Fine. Fine.',
      'A cat sat on the mat.',
      '',
    ];
    for (const line of lines) {
      for (const transcript of transcripts) {
        for (const options of [{}, partner]) {
          if (lineHeardWrong(transcript, line, options)) {
            assert.equal(strictWrong(transcript, line), true, `${transcript} / ${line}`);
          }
        }
      }
    }
  });

  it('keeps the filler list to hesitation sounds', () => {
    assert.deepEqual(
      [...HEARD_FILLER_WORDS].sort(),
      ['ah', 'hmm', 'mm', 'mmhmm', 'oh', 'uh', 'um', 'umm', 'well'].sort()
    );
  });

  it('V1: hesitation sounds over the line are not counted as made-up words', () => {
    const line = 'The bus leaves at noon.';
    const heard = 'Um, uh, well, the bus leaves at noon.';
    assert.equal(strictWrong(heard, line), true);
    assert.equal(lineHeardWrong(heard, line), false);
    assert.equal(lineHeardWrong('Oh. The bus leaves at noon, hmm, umm.', line), false);
  });

  it('V2: a long hum is the hum ("Mmmmm" = "Mm")', () => {
    assert.equal(strictWrong('Mmmmm.', 'Mm.'), true);
    assert.equal(lineHeardWrong('Mmmmm.', 'Mm.'), false);
    assert.equal(lineHeardWrong('Hmmmm, mmm.', 'Hmm, mm.'), false);
    // Squashed, stretched hums over the line are hesitation sounds.
    assert.equal(lineHeardWrong('Ummmm, hmmmm, mmmmm, the bus leaves at noon.', 'The bus leaves at noon.'), false);
  });

  it('V3: a partner line may have a lead-in of three words or fewer before it', () => {
    const line = 'The bus leaves at noon.';
    const heard = 'Right, sure thing. The bus leaves at noon.';
    assert.equal(strictWrong(heard, line), true);
    assert.equal(lineHeardWrong(heard, line, partner), false);
    // Not for the lead's own line.
    assert.equal(lineHeardWrong(heard, line), true);
    assert.equal(lineHeardWrong(heard, line, { partner: false }), true);
  });
});

describe('what the lenient heard check still rejects', () => {
  const line = 'The bus leaves at noon.';
  const both = (transcript: string, said = line) => {
    assert.equal(lineHeardWrong(transcript, said), true, `own: ${transcript}`);
    assert.equal(lineHeardWrong(transcript, said, partner), true, `partner: ${transcript}`);
  };

  it('different words, or silence', () => {
    both('A cat sat on the mat by the door.');
    both('The train comes in tonight.');
    both('');
    both('Mmmmm.', 'The bus leaves at noon.');
  });

  it('three or more made-up words, hesitation sounds or not', () => {
    both('The bus leaves at noon. Bring your red coat.');
    both('Um, the bus leaves at noon. Bring your coat, uh, now.');
    both('I really need to get back to reading my book. Okay, okay, okay then.', 'I really need to get back to reading my book.');
    both('We could stay until the sun goes down. So, like what’s it?', 'We could stay until the sun goes down.');
  });

  it('part of the line said again, or all of it', () => {
    both('Not enough. Keep going. Keep going.', 'Not enough. Keep going.');
    both('Well, the bus leaves at noon. The bus leaves at noon.');
    both('Um, the bus leaves at noon, um, the bus leaves at noon.');
  });

  it('a greeting in front of a line without one (the voice sample)', () => {
    both('Hi, the bus leaves at noon.');
    both('Hey, um, the bus leaves at noon.');
    both("Hi, I'm Sam. The bus leaves at noon.");
    both('Hello. The bus leaves at noon.');
  });

  it('a partner line: words after it, or a lead-in of four words or more', () => {
    both('The bus leaves at noon, right on time.');
    both('Sure. The bus leaves at noon, right on time.');
    both('Right, so, sure thing then. The bus leaves at noon.');
    both('Look, I told you already. The bus leaves at noon.');
  });

  it('the burst check (a one-sentence line said twice, by its sound) is kept as is', () => {
    const bursts = [
      { startSec: 0.3, endSec: 1.7 },
      { startSec: 3.2, endSec: 4.5 },
    ];
    const soundSaysTwice = singleLineSaidTwice(bursts, line);
    assert.equal(soundSaysTwice, true);
    // The words alone pass (Whisper heard it once), the sound still rejects it.
    const heard = 'Right, sure thing. The bus leaves at noon.';
    assert.equal(lineHeardWrong(heard, line, partner), false);
    assert.equal(talkingClipHeardWrong(heard, line, { soundSaysTwice, partner: true }), true);
    assert.equal(talkingClipHeardWrong(line, line, { soundSaysTwice }), true);
    assert.equal(talkingClipHeardWrong(line, line, { soundSaysTwice: false }), false);
    assert.equal(
      talkingClipHeardWrong(heard, line, { soundSaysTwice: false, partner: true }),
      false
    );
  });
});
