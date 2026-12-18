import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  dayClothedLeadLines,
  dayGarmentPromptName,
  dayOutfitPromptName,
} from './clothed-lead';

describe('Day clothed lead lines', () => {
  it('names both people on a two-person beat', () => {
    const [line] = dayClothedLeadLines({
      beat: 'walking hand in hand with her partner under the streetlights',
      setting: 'quiet city street under warm streetlights',
      headcount: 2,
      dayMood: 'date-night',
      adult: false,
    });
    assert.match(line!, /^TWO PEOPLE in this photo: she and her partner — .+, in their own different clothes — are both fully in frame/);
    assert.doesNotMatch(line!, /\b(?:scar|tattoo|mole)\b/i);
    assert.match(line!, /her partner — an? [^,]*\bman\b/);
    const [chosen] = dayClothedLeadLines({
      beat: 'hugging her partner goodnight',
      headcount: 2,
      dayMood: 'date-night',
      adult: false,
      companionLook: 'a tall man with a short beard',
    });
    assert.match(chosen!, /her partner — a tall man with a short beard, in their own different clothes/);
  });

  it('names the partner kit instead of a generic different outfit', () => {
    const [line] = dayClothedLeadLines({
      beat: 'standing in the kitchen with her partner',
      headcount: 2,
      dayMood: 'everyday',
      adult: false,
      companionLook: 'a woman with dark hair',
      leadOutfit: 'Rust camisole',
      partnerOutfit: 'Cream turtleneck',
    });
    assert.match(line!, /she \(wearing rust camisole\) and her partner \(wearing cream turtleneck\)/);
    assert.doesNotMatch(line!, /in their own different clothes/);
  });

  it('puts shoes on outdoors, not indoors, not on Vacation or adult stills', () => {
    const base = { beat: 'walking home', headcount: 1, adult: false };
    assert.deepEqual(
      dayClothedLeadLines({ ...base, setting: 'city street at night', dayMood: 'night-out' }),
      ['She wears shoes that suit the outfit (outdoors — never barefoot).']
    );
    assert.deepEqual(
      dayClothedLeadLines({
        ...base,
        beat: 'walking home at night with heels in one hand',
        setting: 'empty city street',
        dayMood: 'night-out',
      }),
      []
    );
    assert.deepEqual(
      dayClothedLeadLines({ ...base, setting: 'cozy bedroom', dayMood: 'lazy-sunday' }),
      []
    );
    assert.deepEqual(
      dayClothedLeadLines({ ...base, setting: 'sandy beach', dayMood: 'vacation' }),
      []
    );
    assert.deepEqual(
      dayClothedLeadLines({ ...base, setting: 'city street', dayMood: 'raunchy', adult: true }),
      []
    );
  });

  it('names a clothing photo by the first sentence of its description', () => {
    assert.equal(
      dayGarmentPromptName(
        'A black strapless mini dress made of sheer floral lace with a fitted silhouette. The bodice is structured.'
      ),
      'black strapless mini dress made of sheer floral lace with a fitted silhouette'
    );
    assert.equal(dayGarmentPromptName('  '), null);
    const [line] = dayClothedLeadLines({
      beat: 'walking hand in hand with a friend to the café',
      setting: 'corner café',
      headcount: 2,
      dayMood: 'everyday',
      adult: false,
      leadOutfit: dayGarmentPromptName('A black strapless mini dress. Lace.'),
    });
    assert.match(line!, /she \(wearing black strapless mini dress\) and her friend/);
  });

  it('drops revealing fit words from outfit names', () => {
    assert.equal(dayOutfitPromptName('cropped cream tuxedo'), 'cream tuxedo');
    assert.equal(dayOutfitPromptName('low-rise moss cocktail dress'), 'moss cocktail dress');
    assert.equal(dayOutfitPromptName('high-waisted sepia wizard robe outfit'), 'high-waisted sepia wizard robe outfit');
  });
});

describe('an invented companion’s look from the take’s own draws', () => {
  it('the same seed draws the same companion; the default stays random', async () => {
    const { pickCompanionLook } = await import('./clothed-lead');
    const { createDeterministicRandom } = await import('../prompt/wildcard-expand');
    const seeded = (seed: number) => pickCompanionLook('any', true, createDeterministicRandom(seed));
    assert.equal(seeded(0x2f6b1e35), seeded(0x2f6b1e35));
    const looks = new Set(Array.from({ length: 40 }, (_, seed) => seeded(seed + 1)));
    assert.ok(looks.size > 1, 'two different seeds can give different looks');
    // The default (no draws given): still random, never fixed.
    const unseeded = new Set(Array.from({ length: 40 }, () => pickCompanionLook('any', true)));
    assert.ok(unseeded.size > 1);
  });

  it('every look can still be drawn from the take’s draws (the same choice of looks)', async () => {
    const seed = await import('../variation/seed');
    const { createDeterministicRandom } = await import('../prompt/wildcard-expand');
    const minimal = /\b(bald|balding|shaved|buzzed|monk|tonsure|hairless)\b/i;
    for (const [gender, ages, hairs, noun] of [
      ['women', seed.COMPOSE_AGE_WOMEN, seed.COMPOSE_HAIR_WOMEN, 'woman'],
      ['men', seed.COMPOSE_AGE_MEN, seed.COMPOSE_HAIR_MEN, 'man'],
    ] as const) {
      const drawn = Array.from(
        { length: 6000 },
        (_, index) =>
          seed.pickDistinctSubjects(1, gender, createDeterministicRandom(index + 1))[0] ?? ''
      ).join('\n');
      for (const ancestry of seed.COMPOSE_ANCESTRY) {
        const word =
          ancestry === 'Latina' && noun === 'man'
            ? 'Latino'
            : ancestry === 'Latino' && noun === 'woman'
              ? 'Latina'
              : ancestry;
        assert.ok(drawn.includes(` ${word} ${noun} `), `${gender}: ${word}`);
      }
      for (const age of ages) assert.ok(drawn.includes(age), `${gender}: ${age}`);
      for (const face of seed.COMPOSE_FACE) assert.ok(drawn.includes(face), `${gender}: ${face}`);
      for (const hair of hairs.filter(entry => !minimal.test(entry))) {
        assert.ok(drawn.includes(hair), `${gender}: ${hair}`);
      }
      for (const body of seed.COMPOSE_BODY_ARCHETYPES) {
        assert.ok(drawn.includes(body.proportions), `${gender}: ${body.proportions}`);
      }
    }
  });

  it('a two-person beat’s invented friend comes from the take’s draws', () => {
    const lines = async (seed: number) => {
      const { createDeterministicRandom } = await import('../prompt/wildcard-expand');
      return dayClothedLeadLines({
        beat: 'laughing with a friend over coffee at the counter',
        setting: 'small kitchen',
        headcount: 2,
        dayMood: 'everyday',
        adult: false,
        random: createDeterministicRandom(seed),
      });
    };
    return Promise.all([lines(7), lines(7)]).then(([a, b]) => assert.deepEqual(a, b));
  });
});
