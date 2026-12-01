import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pairNamesByHair } from './pair-names';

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
