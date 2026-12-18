import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDaySlotClipPrompt, defaultDayClipDirection } from './clip-direction';
import { buildStillClipPrompt } from '../still/clip-prompt';
import { buildIntimateClipPrompt } from '../play/intimate-clip-prompt';
import type { DaySlot } from './planner';

const slot = {
  id: 'morning',
  label: 'Morning',
  location: 'kitchen',
  sceneHints: 'pours coffee by the window',
} as DaySlot;

describe('Day clip direction', () => {
  it('defaults to the beat, built exactly as Animate always did', () => {
    assert.equal(defaultDayClipDirection(slot), 'pours coffee by the window');
    assert.equal(
      buildDaySlotClipPrompt({ slot, dayMood: 'everyday', stillPrompt: '' }),
      buildStillClipPrompt('pours coffee by the window', { durationSec: 4, people: 1 })
    );
    assert.equal(
      buildDaySlotClipPrompt({ slot, dayMood: 'intimate', stillPrompt: '' }),
      buildIntimateClipPrompt('pours coffee by the window', 4, {
        twoWomen: false,
        twoMen: false,
        ageLine: '',
      })
    );
  });

  it('puts a typed direction through the same template', () => {
    const prompt = buildDaySlotClipPrompt({
      slot,
      direction: 'turns to the window and laughs',
      dayMood: 'everyday',
    });
    assert.equal(
      prompt,
      buildStillClipPrompt('turns to the window and laughs', { durationSec: 4, people: 1 })
    );
    assert.doesNotMatch(prompt, /pours coffee/);
    // Blank direction: back to the beat.
    assert.equal(
      buildDaySlotClipPrompt({ slot, direction: '  ', dayMood: 'everyday' }),
      buildDaySlotClipPrompt({ slot, dayMood: 'everyday' })
    );
  });

  it('names the picked length (Animate sheet Length)', () => {
    assert.match(buildDaySlotClipPrompt({ slot, dayMood: 'everyday' }), /^4s clip/);
    assert.match(
      buildDaySlotClipPrompt({ slot, dayMood: 'everyday', durationSec: 8 }),
      /^8s clip/
    );
    assert.match(
      buildDaySlotClipPrompt({ slot, dayMood: 'intimate', stillPrompt: '', durationSec: 10 }),
      /^10s clip/
    );
  });
});

describe('a close-up clip holds only what a close-up shows (the flagship, 2026-11-15)', () => {
  // "Oriel pours the coffee" on her face's close-up: MiniMax-H3 flew to her hands, or put a
  // second her behind her to pour.
  it('her face and small reactions; a typed direction or a wider shot keep the beat', () => {
    const slot = {
      id: 'morning',
      label: '11E',
      sceneHints: 'Morning light in a small kitchen. Oriel pours the coffee this time. Oriel reacts.',
      poseCamera: { shot: 'head' },
    } as never;
    const close = buildDaySlotClipPrompt({ slot, characterName: 'Oriel', stillPrompt: 'One woman alone.' });
    assert.match(close, /Oriel in a close shot of her face and shoulders/);
    assert.doesNotMatch(close, /pours the coffee/);
    const typed = buildDaySlotClipPrompt({ slot, direction: 'she sips her coffee', characterName: 'Oriel' });
    assert.match(typed, /sips her coffee/);
    const wide = buildDaySlotClipPrompt({
      slot: { ...(slot as object), poseCamera: { shot: 'waist' } } as never,
      characterName: 'Oriel',
    });
    assert.match(wide, /pours the coffee/);
  });
});

describe('a reaction shot reacts out loud, without words (the flagship, 2026-11-16)', () => {
  it('its reactor from the shot text; a laugh the script asks for is laughter', async () => {
    const { slotReactor, reactionSoundLine } = await import('./clip-direction');
    assert.equal(slotReactor({ sceneHints: 'Oriel and Jason sit on a bench. Jason reacts.' }), 'Jason');
    assert.equal(slotReactor({ sceneHints: 'Jason reacts.', line: 'Hi.' }), null, 'a line is not a reaction');
    assert.equal(slotReactor({ sceneHints: 'Jason waits at a table.' }), null);
    assert.match(
      reactionSoundLine({ sceneHints: 'Oriel laughs so hard she nearly drops her noodles. Oriel reacts.' }, 'Oriel', 'She'),
      /real, happy laughter — no words at all/
    );
    assert.match(reactionSoundLine({ sceneHints: 'Jason reacts.' }, 'Jason', 'He'), /he smiles and gives a short, quiet laugh/);
  });
});

describe('a shot framed "head" whose still came out wide is no close-up (the flagship, 2026-11-16)', () => {
  // 10D: her on the floor with noodles, told "a close shot of her face" — H3 zoomed in on it.
  it('keeps its beat when the still is wider', () => {
    const slot = {
      id: 'night',
      label: '10D',
      sceneHints: 'Lamplight. Oriel sits on the floor among boxes, eating noodles. Oriel reacts.',
      poseCamera: { shot: 'head' },
    } as never;
    const wide = buildDaySlotClipPrompt({ slot, characterName: 'Oriel', stillPrompt: 'One woman alone.', stillNotCloseUp: true });
    assert.doesNotMatch(wide, /close shot of her face/);
    assert.match(wide, /eating noodles/);
    assert.match(
      buildDaySlotClipPrompt({ slot, characterName: 'Oriel', stillPrompt: 'One woman alone.' }),
      /close shot of her face/
    );
  });
});

describe('a shot with no line of its own sends nobody’s line (issue #114)', () => {
  // A run's wordless redos said the very line their beat quoted, or a voice heard off screen,
  // while H3's tail said nobody speaks.
  const said = (sceneHints: string) => ({ id: 'night', label: '1B', sceneHints }) as DaySlot;

  it('drops the quoted line and its "heard, not seen", keeps what they do', async () => {
    const { withoutQuotedLines } = await import('./clip-direction');
    const cases: Array<[string, string]> = [
      [
        'She smiles at the window. The lamp flickers. Voice says: “Hey, it’s me, I’ll be late.” Voice is heard, not seen.',
        'She smiles at the window. The lamp flickers.',
      ],
      [
        'Oriel and Oriel, the two of them together. Oriel combs her hair. Steam rises. Oriel says: “That went well.” Oriel, smirking.',
        'Oriel and Oriel, the two of them together. Oriel combs her hair. Steam rises. Oriel, smirking.',
      ],
      // Someone not in the Cast, his line closed with a second full stop.
      [
        'Oriel and Harry, the two of them together. Harry pours a coffee. Harry says: “Busy morning.”.',
        'Oriel and Harry, the two of them together. Harry pours a coffee.',
      ],
      ['On the towel, one knee raised V.o. says: “Guess what.”', 'On the towel, one knee raised'],
      ['Her phone rings. V.o. Young Woman says: “We can’t come tonight...”', 'Her phone rings.'],
      // Names as the Cast or the script writes them: accents, several words, a particle.
      [
        'Nora sits. Matéo Ruiz says: “Still at the station.” Matéo Ruiz is heard, not seen.',
        'Nora sits.',
      ],
      ['Nora sits. Élodie says: “Hi.”', 'Nora sits.'],
      ['Nora sits. Zoë says: “Hi.”', 'Nora sits.'],
      ['Nora sits. Mary Anne Van Dyke says: “Hi.”', 'Nora sits.'],
      ['Nora sits. Anna de Wit says: “Hi.”', 'Nora sits.'],
      // A straight quote inside the line doesn't end it early.
      ['Nora sits. Jason says: “He said "no" to me.”', 'Nora sits.'],
      ['Nora sits. Jason says: “My shirt says “Do not disturb”!”', 'Nora sits.'],
      // The sentence before the name stays whole.
      ['She looks at Ted. Ted says: “Late again.”', 'She looks at Ted.'],
      ['pours coffee by the window', 'pours coffee by the window'],
    ];
    for (const [text, expected] of cases) assert.equal(withoutQuotedLines(text), expected, text);
  });

  it('a wordless clip’s prompt, either template, and the Animate sheet’s direction', () => {
    const slot = said(
      'Oriel kneels beside the tub, a towel in her hands. Oriel says: “There you are,” Oriel, smiling.'
    );
    const everyday = buildDaySlotClipPrompt({ slot, dayMood: 'everyday', stillPrompt: '' });
    assert.doesNotMatch(everyday, /says|There you are/);
    assert.match(everyday, /kneels beside the tub/);
    const intimate = buildDaySlotClipPrompt({ slot, dayMood: 'intimate', stillPrompt: '' });
    assert.doesNotMatch(intimate, /says|There you are/);
    assert.equal(
      defaultDayClipDirection(slot),
      'Oriel kneels beside the tub, a towel in her hands. Oriel, smiling.'
    );
    // Nothing left but the line: the moment from the slot, as with no beat.
    assert.equal(
      defaultDayClipDirection(said('Voice says: “Hello?” Voice is heard, not seen.')),
      defaultDayClipDirection({ ...said(''), sceneHints: undefined } as DaySlot)
    );
    // A direction the player typed is theirs, as typed.
    assert.match(
      buildDaySlotClipPrompt({ slot, direction: 'Oriel says: “Hi.” and waves', dayMood: 'everyday' }),
      /Oriel says: “Hi\.”/
    );
  });
});
