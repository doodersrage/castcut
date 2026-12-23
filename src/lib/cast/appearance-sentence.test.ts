import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  CHARACTER_TRAIT_KEYS,
  physicalDescriptionFromTraits,
  sanitizeCharacterAppearanceDescriptor,
  type CharacterTraits,
} from '@/lib/character/appearance';
import {
  appearanceSentence,
  changeableTraits,
  descriptionAfterSave,
  HAIR_COLOUR_BUTTONS,
  pickTrait,
  TRAIT_FIELDS,
  TRAIT_SWATCHES,
  traitsThatCannotApply,
  traitValueLabel,
  unsetTraits,
  unusedTraits,
  type TraitKey,
} from './appearance-sentence';

const open = { identityLocked: false, intimate: true };
const read = (traits: CharacterTraits, intimate = true) =>
  appearanceSentence(traits, intimate)
    .map(part => part.text)
    .join('');
const shown = (traits: CharacterTraits, intimate = true) =>
  appearanceSentence(traits, intimate).flatMap(part => (part.key ? [part.key] : []));

const SETS = (
  JSON.parse(
    readFileSync(
      new URL('../character/appearance-words-snapshot.json', import.meta.url),
      'utf8'
    )
  ) as Array<{ traits: CharacterTraits }>
).map(entry => entry.traits);

describe('the appearance sentence', () => {
  it('reads as one sentence, only the set traits', () => {
    assert.equal(
      read({
        sex: 'woman',
        ethnicity: 'east-asian',
        ageBand: '30s',
        height: 'tall',
        bodyBuild: 'athletic',
        eyeColor: 'green',
        hairColor: 'auburn',
        hairLength: 'long',
        hairStyle: 'wavy',
      }),
      'An East Asian woman in her 30s, tall, athletic build, with green eyes and long wavy auburn hair.'
    );
    assert.equal(read({ sex: 'man', hairStyle: 'braids' }), 'A man with hair in braids.');
    assert.equal(read({ eyeColor: 'blue' }), 'A person with blue eyes.');
    assert.equal(
      read({ sex: 'man', ethnicity: 'latina-latino', facialHair: 'short-beard', faceShape: 'oval' }),
      'A Latino man with an oval face and a short beard.'
    );
    // Smooth means none: not "smooth body hair".
    assert.equal(read({ bodyHair: 'smooth' }), 'A person with a hairless body.');
    assert.deepEqual(appearanceSentence({}, true), []);
  });

  it('says a custom hair colour in its own words, and stands in until there are some', () => {
    assert.equal(
      read({ hairColor: 'custom', hairColorCustom: 'Rose gold', hairLength: 'short' }),
      'A person with short rose gold hair.'
    );
    assert.equal(
      read({ hairColor: 'custom', hairColorCustom: 'copper with blonde streaks' }),
      'A person with hair coloured copper with blonde streaks.'
    );
    assert.equal(read({ hairColor: 'custom' }), 'A person with custom-coloured hair.');
  });

  it('shows every set trait once, as a word, a chip or in the Not used line: only the Intimate one can be hidden', () => {
    assert.deepEqual(Object.keys(TRAIT_FIELDS).sort(), [...CHARACTER_TRAIT_KEYS].sort());
    const misfits: CharacterTraits[] = [
      { sex: 'woman', facialHair: 'full-beard', bust: 'full' },
      { sex: 'man', facialHair: 'goatee', bust: 'full' },
      { hairColor: 'bald', hairLength: 'long', hairStyle: 'curly' },
      { hairColor: 'bald', hairLength: 'bald' },
      { hairLength: 'bald', hairColor: 'red', hairStyle: 'curly', pubicHair: 'natural' },
    ];
    for (const traits of [...SETS, ...misfits]) {
      const rest = [
        ...unusedTraits(traits),
        ...traitsThatCannotApply(traits).flatMap(({ keys }) => keys),
      ];
      for (const intimate of [true, false]) {
        const set = (Object.keys(TRAIT_FIELDS) as TraitKey[]).filter(
          key => traits[key] && (intimate || key !== 'pubicHair')
        );
        // The first plate's lock is no input to either: a locked trait stays in view.
        assert.deepEqual(
          [...shown(traits, intimate), ...rest].sort(),
          set.sort(),
          JSON.stringify(traits)
        );
      }
      for (const key of unsetTraits(traits, open)) assert.ok(!traits[key]);
    }
  });

  it('says why a set trait cannot apply, and that a save removes it only when one does', () => {
    const line = (traits: CharacterTraits) =>
      traitsThatCannotApply(traits).map(({ words, reason }) => `${words} (${reason})`);
    const cases: Array<[CharacterTraits, string[]]> = [
      [
        { sex: 'woman', facialHair: 'full-beard' },
        ['full beard (not for a woman; removed at the next save)'],
      ],
      [{ sex: 'man', bust: 'full' }, ['full bust (not for a man; removed at the next save)']],
      [{ hairColor: 'bald', hairLength: 'long', hairStyle: 'wavy' }, ['long wavy hair (bald)']],
      [
        { hairColor: 'bald', hairLength: 'bald', hairStyle: 'braids' },
        ['shaved head (bald)', 'hair in braids (bald)'],
      ],
      [{ sex: 'man', facialHair: 'full-beard', hairLength: 'bald', hairColor: 'red' }, []],
    ];
    for (const [traits, expected] of cases) {
      assert.deepEqual(line(traits), expected);
      for (const hasPicture of [true, false]) {
        const kept = physicalDescriptionFromTraits(traits, { hasPicture }).traits ?? {};
        for (const { keys, reason } of traitsThatCannotApply(traits)) {
          for (const key of keys) assert.equal(reason.includes('removed'), !(key in kept), key);
        }
      }
    }
  });

  it('a shaved head is all it says about the hair, as the prompt; colour and style stay in reach', () => {
    const shaved: CharacterTraits = { hairLength: 'bald', hairColor: 'red', hairStyle: 'curly' };
    assert.equal(read(shaved), 'A person with a shaved head.');
    assert.match(
      physicalDescriptionFromTraits(shaved, { hasPicture: true }).descriptor!,
      /^a person with a shaved head$/
    );
    assert.deepEqual(unusedTraits(shaved), ['hairColor', 'hairStyle']);
    assert.equal(traitValueLabel(shaved, 'hairColor'), 'Red');
    assert.deepEqual(unusedTraits({ hairLength: 'bald' }), []);
    assert.deepEqual(unusedTraits({ hairLength: 'long', hairColor: 'red' }), []);
  });

  it('does not say or offer what does not apply: bald hair, a beard, a bust, the Intimate-only trait', () => {
    const bald: CharacterTraits = { hairColor: 'bald', hairLength: 'long', hairStyle: 'curly' };
    assert.equal(read(bald), 'A person with a bald head.');
    assert.ok(!changeableTraits(bald, open).includes('hairLength'));
    assert.ok(!unsetTraits({ sex: 'woman' }, open).includes('facialHair'));
    assert.ok(!unsetTraits({ sex: 'man' }, open).includes('bust'));
    assert.deepEqual(shown({ sex: 'woman', facialHair: 'full-beard' }), ['sex']);
    assert.deepEqual(shown({ pubicHair: 'natural' }, false), []);
    assert.ok(!unsetTraits({}, { ...open, intimate: false }).includes('pubicHair'));
    assert.ok(unsetTraits({}, open).includes('pubicHair'));
  });

  it('offers only what can still change once the first plate set who they are', () => {
    assert.deepEqual(changeableTraits({}, { identityLocked: true, intimate: false }), [
      'hairColor',
      'hairLength',
      'hairStyle',
      'facialHair',
      'makeup',
      'muscleTone',
      'bodyHair',
    ]);
  });
});

describe('a pick', () => {
  it('sets or clears one trait and leaves the rest as they were', () => {
    const draft: CharacterTraits = { sex: 'man', facialHair: 'goatee', hairLength: 'long' };
    // Changing sex keeps the beard in the draft, as the form did; saving drops it.
    assert.deepEqual(pickTrait(draft, 'sex', 'woman'), { ...draft, sex: 'woman' });
    assert.deepEqual(pickTrait(draft, 'sex', ''), { facialHair: 'goatee', hairLength: 'long' });
    assert.deepEqual(draft, { sex: 'man', facialHair: 'goatee', hairLength: 'long' });
  });

  it('Bald drops the hair length and style', () => {
    assert.deepEqual(
      pickTrait({ sex: 'man', hairLength: 'long', hairStyle: 'bun' }, 'hairColor', 'bald'),
      { sex: 'man', hairColor: 'bald' }
    );
  });
});

describe('the words after a save', () => {
  const noRolls = <T>(run: () => T): T => {
    const original = Math.random;
    Math.random = () => {
      throw new Error('rolled a trait');
    };
    try {
      return run();
    } finally {
      Math.random = original;
    }
  };

  it('are never a random roll, with or without a picture', () => {
    let certainWithoutPicture = 0;
    for (const traits of SETS) {
      const withPicture = noRolls(() => descriptionAfterSave(traits, { hasPicture: true }));
      assert.equal(withPicture.certain, true);
      const without = noRolls(() => descriptionAfterSave(traits, { hasPicture: false }));
      if (without.certain) certainWithoutPicture += 1;
    }
    assert.ok(certainWithoutPicture > 5, `${certainWithoutPicture}`);
  });

  it('are known without a picture only when nothing is left to roll', () => {
    const all: CharacterTraits = {
      sex: 'woman',
      ethnicity: 'nordic',
      ageBand: '40s',
      height: 'tall',
      bodyBuild: 'slender',
      hairColor: 'grey',
      eyeColor: 'blue',
    };
    assert.equal(descriptionAfterSave(all, { hasPicture: false }).certain, true);
    for (const key of Object.keys(all) as TraitKey[]) {
      const without = pickTrait(all, key, '');
      assert.deepEqual(descriptionAfterSave(without, { hasPicture: false }), { certain: false }, key);
    }
  });

  it('are the stored words: the engines’ function, then the store’s own clean-up', () => {
    // The store swaps hair that fights the ancestry; the line must say what is really kept.
    const traits: CharacterTraits = { sex: 'woman', ethnicity: 'white', hairStyle: 'locs' };
    const raw = physicalDescriptionFromTraits(traits, { hasPicture: true }).descriptor!;
    const after = descriptionAfterSave(traits, { hasPicture: true });
    assert.ok(after.certain);
    assert.equal(after.words, sanitizeCharacterAppearanceDescriptor(raw));
    assert.notEqual(after.words, raw);
    assert.deepEqual(descriptionAfterSave({}, { hasPicture: true }), { certain: true, words: '' });
  });
});

describe('swatches', () => {
  it('every colour has one; Custom… and Bald are buttons without', () => {
    for (const key of ['hairColor', 'skinTone', 'eyeColor'] as const) {
      for (const { value } of TRAIT_FIELDS[key].options) {
        const colour = TRAIT_SWATCHES[key]?.[value];
        if (key === 'hairColor' && HAIR_COLOUR_BUTTONS.has(value)) assert.equal(colour, undefined);
        else assert.match(colour ?? '', /^#[0-9a-f]{6}$/, `${key} ${value}`);
      }
    }
  });
});
