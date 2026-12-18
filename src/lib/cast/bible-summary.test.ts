import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildCastBibleSummaries } from './bible-summary';
import type { CharacterRecord } from '@/lib/character/os';

function baseCharacter(overrides: Partial<CharacterRecord> = {}): CharacterRecord {
  return {
    id: 'test-cast-1',
    name: 'Test Lead',
    version: 1,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('buildCastBibleSummaries', () => {
  it('returns clear defaults for an empty character', () => {
    const out = buildCastBibleSummaries({
      character: baseCharacter(),
      voiceLine: null,
      partLabel: null,
      locations: [],
      relationshipCount: 0,
    });
    // Every empty section says the same "None yet"; Places names Home and Work instead.
    for (const id of [
      'cast-bible-appearance',
      'cast-bible-marks',
      'cast-bible-props',
      'cast-bible-voice',
      'cast-bible-speech',
      'cast-bible-relationships',
      'cast-bible-persona',
      'cast-bible-bible',
    ] as const) {
      assert.equal(out[id], 'None yet', id);
    }
    assert.match(out['cast-bible-places'], /^Home: .+ · Work: .+$/);
  });

  it('says Off for a place that is turned off', () => {
    const out = buildCastBibleSummaries({
      character: baseCharacter({ places: { home: { off: true }, work: { off: true } } }),
      voiceLine: null,
      partLabel: null,
      locations: [],
      relationshipCount: 0,
    });
    assert.equal(out['cast-bible-places'], 'Home: Off · Work: Off');
  });

  it('summarizes populated sections in one line each', () => {
    const character = baseCharacter({
      descriptor: 'Tall woman in her 30s with short dark hair',
      marks: [
        { id: 'm1', what: 'thin scar', where: 'face' },
        { id: 'm2', what: 'freckles', where: 'face' },
      ],
      places: {
        home: { design: 'brick-loft' },
        work: { off: true },
      },
      props: [{ id: 'p1', name: 'phone', looks: 'black case' }],
      speech: {
        manner: 'dry humour',
        pronunciations: [{ word: 'Niamh', sayAs: 'Neev' }],
        catchphrases: ['Fair enough', 'Let us go'],
      },
    });
    (character as { bio?: { name?: string; personality?: string } }).bio = {
      name: 'Test Lead',
      personality: 'Calm under pressure',
    };

    const out = buildCastBibleSummaries({
      character,
      voiceLine: 'Voice set · Scottish accent',
      partLabel: 'Best friend',
      locations: [],
      relationshipCount: 2,
    });

    assert.equal(out['cast-bible-appearance'], 'Tall woman in her 30s with short dark hair');
    assert.equal(out['cast-bible-marks'], '2 marks · thin scar, freckles');
    assert.equal(out['cast-bible-places'], 'Home: Brick loft · Work: Off');
    assert.equal(out['cast-bible-props'], '1 prop · phone');
    assert.equal(out['cast-bible-voice'], 'Voice set · Scottish accent');
    assert.equal(out['cast-bible-speech'], 'dry humour · 1 pronunciation · 2 lines');
    assert.equal(out['cast-bible-relationships'], '2 linked');
    assert.equal(out['cast-bible-persona'], 'Best friend');
    assert.equal(out['cast-bible-bible'], 'Test Lead · Calm under pressure');
  });
});
