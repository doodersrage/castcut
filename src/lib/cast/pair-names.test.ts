import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pairInShot, pairNamesByHair } from './pair-names';

describe('pairNamesByHair', () => {
  it('names two people by their picked hair colour', () => {
    assert.deepEqual(
      pairNamesByHair(
        { traits: { hairColor: 'red', hairLength: 'long' } },
        { traits: { hairColor: 'dark-brown', hairLength: 'shoulder-length' } },
        'woman'
      ),
      { lead: 'the woman with red hair', partner: 'the woman with dark brown hair' }
    );
  });

  it('reads the description when no trait is picked, not body hair', () => {
    assert.deepEqual(
      pairNamesByHair(
        { descriptor: 'a woman in her thirties with green eyes and long wavy red hair, light body hair' },
        { descriptor: 'a woman, slender, with shoulder-length dark brown hair' },
        'woman'
      ),
      { lead: 'the woman with red hair', partner: 'the woman with dark brown hair' }
    );
    assert.equal(
      pairNamesByHair({ descriptor: 'a man with black body hair' }, { traits: { hairColor: 'red' } }, 'man'),
      null
    );
  });

  it('a picked trait wins over an old description', () => {
    assert.equal(
      pairNamesByHair(
        { traits: { hairColor: 'blonde' }, descriptor: 'a woman with black hair' },
        { descriptor: 'a woman with red hair' },
        'woman'
      )?.lead,
      'the woman with blonde hair'
    );
  });

  it('uses short against long when the colours are alike or unknown', () => {
    for (const color of ['black', undefined] as const) {
      assert.deepEqual(
        pairNamesByHair(
          { traits: { hairColor: color, hairLength: 'short' } },
          { traits: { hairColor: color && 'dark-brown', hairLength: 'long' } },
          'man'
        ),
        { lead: 'the man with short hair', partner: 'the man with long hair' }
      );
    }
  });

  it('names nobody when hair is missing, alike, bald or of two colours', () => {
    const red = { traits: { hairColor: 'red' as const } };
    for (const other of [
      null,
      {},
      { traits: { hairColor: 'auburn' as const } },
      { traits: { hairColor: 'bald' as const } },
      { descriptor: 'a woman with brown hair with grey streaks' },
      { traits: { hairColor: 'custom' as const, hairColorCustom: 'copper with blonde streaks' } },
    ]) {
      assert.equal(pairNamesByHair(red, other, 'woman'), null, JSON.stringify(other));
      assert.equal(pairNamesByHair(other, red, 'woman'), null, JSON.stringify(other));
    }
  });
});

describe('pairInShot', () => {
  const red = { traits: { hairColor: 'red' as const } };
  const dark = { traits: { hairColor: 'dark-brown' as const } };
  const shot = (over: Partial<Parameters<typeof pairInShot>[0]> = {}) =>
    pairInShot({
      lead: red,
      leadNoun: 'woman',
      partner: dark,
      partnerNoun: 'woman',
      partnerSpeaks: true,
      byHair: true,
      ...over,
    });

  it('names whoever speaks, and who they say it to', () => {
    assert.deepEqual(shot(), {
      speaker: 'the woman with dark brown hair',
      listener: 'the woman with red hair',
    });
    assert.deepEqual(shot({ partnerSpeaks: false }), {
      speaker: 'the woman with red hair',
      listener: 'the woman with dark brown hair',
    });
  });

  it('never calls a woman partner a man (nor a man partner a woman)', () => {
    for (const over of [{ byHair: false }, { partner: red }, { partner: undefined }]) {
      for (const partnerSpeaks of [true, false]) {
        assert.deepEqual(shot({ ...over, partnerSpeaks }), { listener: 'the woman beside her' });
        assert.deepEqual(shot({ ...over, partnerSpeaks, leadNoun: 'man', partnerNoun: 'man' }), {
          listener: 'the man beside him',
        });
      }
    }
  });

  it('keeps a man and a woman as they were, and an unknown partner as the opposite', () => {
    for (const partnerNoun of ['man', 'person', undefined] as const) {
      assert.deepEqual(shot({ partnerNoun, partnerSpeaks: false }), { listener: 'the man beside her' });
      assert.deepEqual(shot({ partnerNoun }), { listener: 'the woman beside him' });
    }
    // Unknown and speaking is "He" (the hook's partnerWho): "him" must match it.
    assert.deepEqual(shot({ leadNoun: 'man', partnerNoun: undefined }), {
      listener: 'the man beside him',
    });
    assert.deepEqual(shot({ leadNoun: 'man', partnerNoun: undefined, partnerSpeaks: false }), {
      listener: 'the woman beside him',
    });
    assert.deepEqual(shot({ leadNoun: 'man', partnerNoun: 'woman', partnerSpeaks: false }), {
      listener: 'the woman beside him',
    });
    assert.deepEqual(shot({ leadNoun: 'man', partnerNoun: 'woman' }), { listener: 'the man beside her' });
  });
});
