import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asksForNudity } from '../adult/clothed-words';
import {
  composeAnotherPictureLeads,
  composeCompletedInstruction,
  composeMovesFromWords,
  composeRecipeInstruction,
  normalizeComposePictureFacts,
  type ComposePictureFacts,
} from './compose-picture-words';
import { COMPOSE_TRANSFER_TEMPLATES } from './compose-prompt';
import {
  COMPOSE_TRANSFER_RECIPE_IDS,
  COMPOSE_TRANSFER_RECIPE_OPTIONS,
  normalizeComposeTransferRecipe,
} from './compose-transfer-scan-shared';

const facts = (value: object) => normalizeComposePictureFacts(value)!;
const woman = facts({
  people: [
    {
      who: 'woman',
      hair: 'short black hair',
      pose: 'standing with her arms crossed',
      clothes: { top: 'Red wool sweater', bottom: 'blue jeans', shoes: 'brown ankle boots' },
    },
  ],
  place: 'A white kitchen with a wooden floor.',
  light: 'soft daylight',
});
const man = facts({
  people: [
    {
      who: 'man',
      looks: 'white beard and round glasses',
      pose: 'standing with his hands in his pockets',
      clothes: { outer: 'green hooded rain jacket', bottom: 'brown trousers' },
    },
  ],
  place: 'sandy beach with sea and cliffs',
  light: 'none',
});
const room = facts({ people: [], place: 'library with a green armchair' });
const dusk = facts({ people: [], place: 'harbor', light: 'orange low sunset light' });
const parts = (...all: ComposePictureFacts[]) =>
  all.map((entry, order) => ({ index: order + 1, facts: entry }));

describe('Compose transfer recipes', () => {
  it('lists every recipe in the UI catalog', () => {
    assert.equal(COMPOSE_TRANSFER_RECIPE_OPTIONS.length, COMPOSE_TRANSFER_RECIPE_IDS.length);
    for (const id of COMPOSE_TRANSFER_RECIPE_IDS) {
      assert.ok(COMPOSE_TRANSFER_RECIPE_OPTIONS.some(option => option.id === id));
      assert.equal(normalizeComposeTransferRecipe(id), id);
    }
    assert.equal(normalizeComposeTransferRecipe('nope'), 'pose-from-1-people-from-rest');
  });

  it('outfit: names the clothes that go and the clothes that come', () => {
    assert.equal(
      composeRecipeInstruction(parts(woman, man), 'outfit-from-2'),
      'Keep the woman from Image 1: the same face, hair, pose and place. Replace the red wool sweater and blue jeans with the clothes from Image 2: the green hooded rain jacket and brown trousers.'
    );
  });

  it('people: names who goes, who comes, and who is not in the photo', () => {
    assert.equal(
      composeRecipeInstruction(parts(woman, man), 'pose-from-1-people-from-rest'),
      'Keep the pose, framing and white kitchen from Image 1. Replace the woman with the man from Image 2: white beard and round glasses, green hooded rain jacket and brown trousers. The man has the pose from Image 1: standing with arms crossed. The woman is not in the photo.'
    );
  });

  it('your own words: the pose of Image 1 is named when they keep it, and not otherwise', () => {
    const complete = (words: string) =>
      composeCompletedInstruction(
        words,
        parts(woman, man),
        composeMovesFromWords(words, [2]).moves
      ).prompt;
    assert.match(
      complete('Keep the pose from Image 1. Replace the person with the person from Image 2.'),
      /The man has the pose from Image 1: standing with arms crossed\. The woman is not in the photo\.$/
    );
    assert.doesNotMatch(
      complete('Replace the person with the person from Image 2.'),
      /has the pose from/
    );
    assert.doesNotMatch(
      complete('Replace the person with the person from Image 2, in the pose of Image 2.'),
      /has the pose from/
    );
  });

  it('background: names both places, and whoever stood in the new one is not in the photo', () => {
    assert.equal(
      composeRecipeInstruction(parts(woman, man), 'background-from-2'),
      'Keep the woman from Image 1: the same face, hair, clothes and pose. Replace the white kitchen with the place from Image 2: the sandy beach with sea and cliffs. The man from Image 2 is not in the photo.'
    );
  });

  it('two women are told apart by their hair', () => {
    const other = facts({ people: [{ who: 'woman', hair: 'long red hair' }], place: 'a pier' });
    const text = composeRecipeInstruction(parts(woman, other), 'pose-from-1-people-from-rest');
    assert.match(text, /Replace the woman with short black hair with the woman from Image 2/);
    assert.match(text, /The woman with short black hair from Image 1 is not in the photo\.$/);
  });

  it('a white backdrop (Isolate on white) is not something to keep', () => {
    const cut = { ...woman, place: 'plain white background' };
    const text = composeRecipeInstruction(parts(cut, man), 'pose-from-1-people-from-rest');
    assert.match(text, /^Keep the pose and framing from Image 1\./);
  });

  it('an empty beach is a place; "not visible" and "no jacket" are nothing', () => {
    const place = (value: string) => facts({ people: [], place: value, light: 'soft' }).place;
    assert.equal(place('An empty beach with cliffs'), 'empty beach with cliffs');
    for (const none of ['none', 'N/A', 'not visible', 'No place visible.', 'nothing']) {
      assert.equal(place(none), '', none);
    }
  });

  it('stays short with four pictures and a talkative model', () => {
    const long = 'very long and detailed description of the thing '.repeat(20);
    const clothes = { outer: long, top: long, bottom: long, shoes: long, extras: long };
    const person = { who: long, looks: long, hair: long, expression: long, pose: long, clothes };
    const all = facts({ people: [person], things: long, place: long, light: long, style: long });
    for (const recipe of COMPOSE_TRANSFER_RECIPE_IDS) {
      const text = composeRecipeInstruction(parts(all, all, all, all), recipe);
      assert.ok(text.length < 1600, `${recipe}: ${text.length}`);
    }
  });
});

describe('what the person’s own words move', () => {
  const moved = (words: string, donors = [2, 3, 4]) =>
    composeMovesFromWords(words, donors).moves.map(
      move => `${move.image} ${move.kind}${move.parts ? ` ${move.parts}` : ''}${move.joins ? ' +' : ''}`
    );

  it('reads what comes from each picture', () => {
    const cases: Array<[string, string[]]> = [
      [
        'Keep the person from Image 1. Dress them in the jacket from Image 2, put them in the room from Image 3, with the light of Image 4.',
        ['2 clothes outer', '3 place', '4 light'],
      ],
      ['Put the outfit worn by the man in Image 2 on her.', ['2 clothes']],
      ['Put her into Image 3', ['3 place']],
      ['Swap the person in Image 1 for the person in Image 2', ['2 person']],
      ['Use Image 1 for the pose, Image 2 for wardrobe, Image 3 for background.', ['2 clothes', '3 place']],
      ['Combine subjects from Image 1 and Image 2 into the environment from Image 3.', ['2 person +', '3 place']],
      ['Replace the kitchen with the beach from Image 2. The man from Image 2 is not in the photo.', ['2 place']],
      ['swap the outfit', ['2 clothes']],
    ];
    for (const [words, expected] of cases) assert.deepEqual(moved(words), expected, words);
  });

  it('says when it can’t tell, and never falls back to a recipe then', () => {
    for (const words of ['Make her look like Image 2', 'Make the person in Image 1 smile']) {
      const read = composeMovesFromWords(words, [2]);
      assert.deepEqual(read, { moves: [], unsure: [2], silent: false }, words);
    }
    assert.equal(composeMovesFromWords('at sunset', [2]).silent, true);
    assert.equal(composeMovesFromWords('change the background to a forest', [2]).silent, true);
  });

  it('a starter that keeps the person of Image 1 never replaces them', () => {
    const replaced = COMPOSE_TRANSFER_TEMPLATES.filter(template =>
      composeMovesFromWords(template.instruction, [2, 3, 4]).moves.some(
        move => move.kind === 'person' && !move.joins
      )
    ).map(template => template.label);
    assert.deepEqual(replaced, []);
  });

  it('a starter for facial hair does not swap the whole face', () => {
    const starter = COMPOSE_TRANSFER_TEMPLATES.find(entry => entry.label === 'Grooming style')!;
    const read = composeMovesFromWords(starter.instruction, [2]);
    assert.deepEqual([read.moves, read.unsure], [[], [2]]);
  });

  it('completes four pictures and leaves the words as they were', () => {
    const words =
      'Keep the person from Image 1. Dress them in the jacket from Image 2, put them in the room from Image 3, with the light of Image 4.';
    const all = parts(woman, man, room, dusk);
    const { moves } = composeMovesFromWords(words, [2, 3, 4]);
    assert.deepEqual(composeCompletedInstruction(words, all, moves), {
      prompt: `${words} Replace the red wool sweater with the clothes from Image 2: the green hooded rain jacket. Replace the white kitchen with the place from Image 3: the library with a green armchair. Replace the soft daylight with the light from Image 4: the orange low sunset light.`,
      unnamed: [],
    });
  });

  it('says nothing twice, and reports what the picture does not show', () => {
    const named =
      'Replace the red wool sweater with the green hooded rain jacket from Image 2';
    const first = composeMovesFromWords(named, [2]);
    assert.equal(
      composeCompletedInstruction(named, parts(woman, man), first.moves).prompt,
      named
    );
    const shoes = composeMovesFromWords('Use the shoes from Image 2', [2]);
    assert.deepEqual(composeCompletedInstruction('Use the shoes from Image 2', parts(woman, man), shoes.moves), {
      prompt: 'Use the shoes from Image 2',
      unnamed: [2],
    });
  });

  it('two people brought together stay apart from a third in the borrowed place', () => {
    const park = facts({ people: [{ who: 'woman', hair: 'long red hair' }], place: 'park' });
    const words = 'Combine subjects from Image 1 and Image 2 into the environment from Image 3.';
    const { moves } = composeMovesFromWords(words, [2, 3]);
    const { prompt } = composeCompletedInstruction(words, parts(woman, man, park), moves);
    assert.match(prompt, /both the woman from Image 1 and the man from Image 2/);
    assert.match(prompt, /The woman with long red hair from Image 3 is not in the photo\.$/);
  });

  it('words read from a picture never ask for nudity the person didn’t', () => {
    const seen = facts({
      people: [
        {
          who: 'woman',
          looks: 'topless with freckles',
          hair: 'long red hair',
          pose: 'lying naked on her side',
          clothes: { top: 'black lace lingerie', bottom: 'nude', extras: 'nude heels' },
        },
      ],
      place: 'bedroom with a nude statue',
      light: 'warm lamp light',
    });
    const complete = (words: string) =>
      composeCompletedInstruction(words, parts(man, seen), composeMovesFromWords(words, [2]).moves)
        .prompt;
    for (const [words, comes] of [
      ['Replace the person with the person from Image 2.', /long red hair/],
      ['Replace the clothes with the outfit from Image 2.', /black lace lingerie/],
      ['Use the pose from Image 2.', /^Use the pose/],
      ['Put the man in the place from Image 2.', /^Put the man/],
    ] as const) {
      const text = complete(words);
      assert.equal(asksForNudity(text), false, text);
      assert.match(text, comes);
    }
    const typed = 'Replace the person with the topless person from Image 2.';
    assert.equal(asksForNudity(complete(typed)), true);
    for (const recipe of COMPOSE_TRANSFER_RECIPE_IDS) {
      const text = composeRecipeInstruction(parts(man, seen), recipe);
      assert.equal(asksForNudity(text), false, text);
    }
    // Cut to length, "nude heels" must not end as "nude".
    const cut = facts({ people: [{ who: 'woman', clothes: { extras: `${'long '.repeat(11)}nude heels` } }] });
    assert.equal(asksForNudity(cut.people[0]!.clothes.extras), false);
  });

  it('only the person the words name is replaced', () => {
    const pair = { ...woman, people: [...woman.people, { ...man.people[0]!, who: 'boy', looks: '' }] };
    const words = 'Replace the boy with the man from Image 2';
    const { moves } = composeMovesFromWords(words, [2]);
    const { prompt } = composeCompletedInstruction(words, parts(pair, man), moves);
    assert.match(prompt, /Replace the boy with the man from Image 2: .* The boy is not in the photo\.$/);
    assert.equal(/woman/.test(prompt), false);
  });

  it('knows when another picture supplies the person, pose or scene', () => {
    assert.equal(composeAnotherPictureLeads('Use the pose from Image 2', [2]), true);
    assert.equal(composeAnotherPictureLeads('Put her in the room from Image 2', [2]), true);
    assert.equal(composeAnotherPictureLeads('Dress her in the coat from Image 2', [2]), false);
  });
});
