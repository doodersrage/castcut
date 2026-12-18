import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CharacterRecord } from '@/lib/character/os';
import type { DayDressPlateEntry } from '@/lib/day/dress-plate-cache';
import {
  outfitColourFamilies,
  readTwoPeopleOutfit,
  runTwoPersonShots,
  shortTwoPeople,
  shotLeadOutfit,
  twoPeopleDressedPlate,
  twoPeopleOutfitNotes,
  twoPeoplePerson,
} from './two-people';

const kit = (kitId: string, kitLabel: string, footwear?: string) => ({
  kitId,
  kitLabel,
  ...(footwear ? { footwear } : {}),
});

describe('two people: colours', () => {
  it('reads colour families in order, longest words first', () => {
    assert.deepEqual(outfitColourFamilies('midnight blue wool coat'), ['navy']);
    assert.deepEqual(outfitColourFamilies('off-white linen shirt and black jeans'), [
      'white',
      'black',
    ]);
    assert.deepEqual(outfitColourFamilies('Slate Gray suit'), ['grey']);
    // Not inside other words: "tank" is not tan, "rosemary" not rose, "redwood" not red.
    assert.deepEqual(outfitColourFamilies('a tank top with rosemary print'), []);
    assert.deepEqual(outfitColourFamilies(''), []);
  });
});

describe('two people: reading an outfit', () => {
  it('splits a kit label into colour, fabric and garment', () => {
    const read = readTwoPeopleOutfit(
      kit('outfit-oversized-crimson-denim-overall-dress', 'oversized crimson denim overall dress')
    );
    assert.deepEqual(read.colours, ['red']);
    assert.equal(read.fabric, 'denim');
    assert.equal(read.garment, 'overall dress');
    assert.equal(read.garmentHead, 'dress');
    assert.equal(read.whole, true);
  });

  it('reads the id as words when the label has not loaded', () => {
    const read = readTwoPeopleOutfit({ kitId: 'top-clay-polyester-mock-neck-sweater' });
    assert.deepEqual(read.colours, ['brown']);
    assert.equal(read.fabric, 'polyester');
    assert.equal(read.garmentHead, 'sweater');
    // A top alone leaves the rest of her to the still.
    assert.equal(read.whole, false);
  });

  it('reads a clothing photo’s description', () => {
    const read = readTwoPeopleOutfit({
      description: 'A navy cotton shirt dress with a belt',
      footwear: 'navy suede pumps',
    });
    assert.deepEqual(read.colours, ['navy']);
    assert.equal(read.fabric, 'cotton');
    assert.equal(read.garmentHead, 'dress');
    assert.deepEqual(read.shoeColours, ['navy']);
  });

  it('knows nothing of an empty outfit, and barefoot has no colour', () => {
    assert.equal(readTwoPeopleOutfit({}).known, false);
    assert.equal(readTwoPeopleOutfit(null).known, false);
    assert.deepEqual(readTwoPeopleOutfit({ footwear: 'barefoot' }).shoeColours, []);
  });
});

describe('two people: notes', () => {
  const ann = (outfit: object | null) => ({ name: 'Ann', outfit });
  const bo = (outfit: object | null) => ({ name: 'Bo', outfit });

  it('says when both wear the same kit', () => {
    const same = kit('outfit-tailored-navy-wrap-dress', 'tailored navy wrap dress');
    const notes = twoPeopleOutfitNotes(ann(same), bo(same));
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.kind, 'near-identical');
    assert.match(notes[0]!.text, /Ann and Bo wear the same kit/);
  });

  it('says when the colour and the garment match (navy and midnight blue read alike)', () => {
    const notes = twoPeopleOutfitNotes(
      ann(kit('outfit-tailored-navy-wrap-dress', 'tailored navy wrap dress')),
      bo(kit('outfit-boxy-midnight-blue-slip-dress', 'boxy midnight blue slip dress'))
    );
    assert.deepEqual(
      notes.map(note => note.kind),
      ['near-identical']
    );
    assert.match(notes[0]!.text, /both in navy dresses/);
  });

  it('says when the colour and the fabric match', () => {
    const notes = twoPeopleOutfitNotes(
      ann(kit('top-black-leather-bomber-jacket', 'black leather bomber jacket')),
      bo(kit('bottom-black-leather-pants', 'black leather pants'))
    );
    assert.equal(notes.length, 1);
    assert.match(notes[0]!.text, /both in black leather clothes/);
  });

  it('is quiet when only one of colour, fabric or garment matches', () => {
    assert.deepEqual(
      twoPeopleOutfitNotes(
        ann(kit('outfit-tailored-navy-wrap-dress', 'tailored navy wrap dress')),
        bo(kit('outfit-tailored-crimson-wrap-dress', 'tailored crimson wrap dress'))
      ),
      []
    );
    assert.deepEqual(
      twoPeopleOutfitNotes(
        ann(kit('top-black-cotton-crewneck-tee', 'black cotton crewneck tee')),
        bo(kit('bottom-black-cargo-pants', 'black cargo pants'))
      ),
      []
    );
  });

  it('says when one person is one colour head to toe, shoes included', () => {
    const notes = twoPeopleOutfitNotes(
      ann(kit('outfit-slim-fit-black-jumpsuit', 'slim-fit black jumpsuit', 'black leather ankle boots')),
      bo(kit('outfit-relaxed-fit-sage-shirt-dress', 'relaxed-fit sage shirt dress', 'white low-top sneakers'))
    );
    assert.deepEqual(notes, [
      {
        kind: 'one-colour',
        who: 'Ann',
        text: 'Ann is black from head to toe, shoes too: one block of colour can hide the shape of the clothes. Shoes or a piece in another colour break it up.',
      },
    ]);
  });

  it('reads no head to toe from a top alone, auto shoes, or two colours', () => {
    // A top: the rest of her is the still's to pick.
    assert.deepEqual(
      twoPeopleOutfitNotes(
        ann(kit('top-black-cotton-turtleneck', 'black cotton turtleneck', 'black boots')),
        bo(null)
      ),
      []
    );
    // Shoes left to the still (auto).
    assert.deepEqual(
      twoPeopleOutfitNotes(ann(kit('outfit-slim-fit-black-jumpsuit', 'slim-fit black jumpsuit')), bo(null)),
      []
    );
    // A photo naming two colours.
    assert.deepEqual(
      twoPeopleOutfitNotes(
        ann({ description: 'black blazer over a white shirt dress', footwear: 'black heels' }),
        bo(null)
      ),
      []
    );
  });

  it('never guesses about an outfit it does not know', () => {
    assert.deepEqual(twoPeopleOutfitNotes(ann({}), bo({})), []);
    assert.deepEqual(
      twoPeopleOutfitNotes(ann(kit('outfit-tailored-navy-wrap-dress', 'tailored navy wrap dress')), bo({})),
      []
    );
  });
});

const entry = (key: string, at: number, extra: Partial<DayDressPlateEntry> = {}) => ({
  key,
  filename: `${key.replace(/[|:~#]/g, '_')}.png`,
  at,
  engine: 'qwen-image-edit-2511',
  ...extra,
});

describe('two people: the dressed plate', () => {
  const entries: DayDressPlateEntry[] = [
    entry('dress|ann.png|kit:outfit-navy-dress|#', 10, { imageUrl: '/ann-old.png' }),
    entry('dress|ann.png|kit:outfit-navy-dress|black heels#', 20, { imageUrl: '/ann-new.png' }),
    entry('dress|ann.png|kit:outfit-red-dress|#', 30, { imageUrl: '/ann-red.png' }),
    entry('dress|ann.png|photo-1.png~abc123|#', 40),
    entry('dress|bo.png|kit:outfit-navy-dress|#', 50, { imageUrl: '/bo.png' }),
  ];

  it('takes the kept try-on’s plate first', () => {
    assert.deepEqual(
      twoPeopleDressedPlate({
        entries,
        keptKey: 'dress|ann.png|kit:outfit-navy-dress|#',
        plateFiles: ['ann.png'],
        clothing: { kitId: 'outfit-navy-dress' },
      }),
      { key: 'dress|ann.png|kit:outfit-navy-dress|#', url: '/ann-old.png' }
    );
  });

  it('else the newest plate of this person in this clothing — never another outfit’s', () => {
    assert.equal(
      twoPeopleDressedPlate({
        entries,
        keptKey: 'dress|gone|kit:x|#',
        plateFiles: ['folder/ann.png'],
        clothing: { kitId: 'outfit-navy-dress' },
      })?.url,
      '/ann-new.png'
    );
    // A photo's plate (its key carries the description's hash), served from ComfyUI's input.
    assert.match(
      twoPeopleDressedPlate({ entries, plateFiles: ['ann.png'], clothing: { photoFile: 'photo-1.png' } })
        ?.url ?? '',
      /^\/api\/comfyui\/view\?filename=dress_ann\.png_photo-1\.png_abc123_/
    );
  });

  it('is null when there is none — no stand-in, no other person’s plate', () => {
    assert.equal(
      twoPeopleDressedPlate({
        entries,
        plateFiles: ['ann.png'],
        clothing: { kitId: 'outfit-green-dress' },
      }),
      null
    );
    assert.equal(
      twoPeopleDressedPlate({ entries, plateFiles: ['cy.png'], clothing: { kitId: 'outfit-navy-dress' } }),
      null
    );
    assert.equal(twoPeopleDressedPlate({ entries, plateFiles: ['ann.png'], clothing: {} }), null);
  });

  it('leaves out a plate from the retired engine (it is made anew)', () => {
    assert.equal(
      twoPeopleDressedPlate({
        entries: [entry('dress|ann.png|kit:k|#', 5, { engine: 'flux-2-klein-9b-distilled' })],
        plateFiles: ['ann.png'],
        clothing: { kitId: 'k' },
      }),
      null
    );
  });
});

describe('two people: a run’s pair', () => {
  const scenes = [
    { id: 's1', partnerCharacterId: 'bo', allowCompanions: false },
    { id: 's2', partnerCharacterId: 'bo', allowCompanions: true },
    { id: 's3', partnerCharacterId: 'invented-man', allowCompanions: true },
    { id: 's4', partnerCharacterId: 'bo', allowCompanions: true },
  ];
  const run = {
    items: [
      { sceneId: 's1', include: true },
      { sceneId: 's2', include: true },
      { sceneId: 's3', include: true },
      { sceneId: 's4', include: false },
    ],
  };

  it('lists the included shots that show a Cast partner in frame', () => {
    assert.deepEqual(
      runTwoPersonShots(run, scenes, id => id === 'bo'),
      [{ sceneId: 's2', partnerId: 'bo' }]
    );
  });

  it('reads the shot’s own outfit for the lead: its photo before its kit', () => {
    assert.equal(shotLeadOutfit({ slot: { id: 'morning' } } as never), null);
    assert.deepEqual(
      shotLeadOutfit({
        slot: { id: 'morning', wardrobeId: 'outfit-navy-dress' },
        outfit: { footwear: 'black heels', plateImageFilename: 'ann.png' },
      } as never),
      { kitId: 'outfit-navy-dress', footwear: 'black heels', plateFiles: ['ann.png'] }
    );
    assert.deepEqual(
      shotLeadOutfit({
        slot: { id: 'morning', wardrobeId: 'outfit-navy-dress' },
        outfit: { customGarmentImageFilename: 'photo-1.png', customGarmentDescription: 'a red coat' },
      } as never),
      { photoFile: 'photo-1.png', description: 'a red coat', plateFiles: [] }
    );
  });

  const cast = (id: string, look: Record<string, unknown>): CharacterRecord =>
    ({
      id,
      name: id === 'ann' ? 'Ann' : 'Bo',
      version: 1,
      updatedAt: 1,
      reference: { originalFilename: `${id}.png`, originalUrl: `/${id}.png` },
      looks: [{ id: `${id}-look`, name: 'Look 1', ...look }],
      activeLookId: `${id}-look`,
    }) as unknown as CharacterRecord;

  it('dresses a person from their kept outfit, with its plate', () => {
    const person = twoPeoplePerson({
      character: cast('bo', {
        reference: { originalFilename: 'bo.png', originalUrl: '/bo.png' },
        lockedWardrobeId: 'outfit-navy-dress',
        keptOutfit: {
          wardrobeId: 'outfit-navy-dress',
          footwear: 'white sneakers',
          dressPlateKey: 'dress|bo.png|kit:outfit-navy-dress|#',
        },
      }),
      entries: [entry('dress|bo.png|kit:outfit-navy-dress|#', 1, { imageUrl: '/bo-dressed.png' })],
      kitLabel: () => 'navy dress',
    });
    assert.equal(person.from, 'outfit');
    assert.equal(person.words, 'navy dress, white sneakers');
    assert.equal(person.plate?.url, '/bo-dressed.png');
  });

  it('says nothing is kept, and has no plate, when Outfit kept nothing', () => {
    const person = twoPeoplePerson({
      character: cast('bo', { reference: { originalFilename: 'bo.png' } }),
      entries: [entry('dress|bo.png|kit:outfit-navy-dress|#', 1)],
      kitLabel: id => id,
    });
    assert.equal(person.from, 'none');
    assert.equal(person.words, '');
    assert.equal(person.plate, null);
  });

  it('a shot’s own outfit is not shown in the kept try-on’s plate', () => {
    const character = cast('ann', {
      reference: { originalFilename: 'ann.png' },
      keptOutfit: { wardrobeId: 'outfit-red-dress', dressPlateKey: 'dress|ann.png|kit:outfit-red-dress|#' },
    });
    const entries = [entry('dress|ann.png|kit:outfit-red-dress|#', 1, { imageUrl: '/red.png' })];
    const person = twoPeoplePerson({
      character,
      shot: { kitId: 'outfit-navy-dress', plateFiles: [] },
      entries,
      kitLabel: () => 'navy dress',
    });
    assert.equal(person.from, 'shot');
    assert.equal(person.plate, null);
    // The same kit as kept: its try-on stands.
    assert.equal(
      twoPeoplePerson({
        character,
        shot: { kitId: 'outfit-red-dress', plateFiles: [] },
        entries,
        kitLabel: () => 'red dress',
      }).plate?.url,
      '/red.png'
    );
  });
});

describe('two people: Short’s pair', () => {
  const isCast = (id: string) => id === 'bo' || id === 'ann';
  const day = { allowCompanions: true, partnerCharacterId: 'bo', dayMood: 'everyday' };

  it('pairs the lead with the Cast partner, in the short’s outfit', () => {
    assert.deepEqual(shortTwoPeople(day, 'outfit-navy-dress', 'ann', isCast), {
      partnerId: 'bo',
      leadShot: { kitId: 'outfit-navy-dress', plateFiles: [] },
    });
    // A clothing photo is the outfit over the kit lock.
    assert.deepEqual(
      shortTwoPeople(
        { ...day, customGarmentImageFilename: 'p.png', footwear: 'red heels' },
        'outfit-navy-dress',
        'ann',
        isCast
      )?.leadShot,
      { photoFile: 'p.png', footwear: 'red heels', plateFiles: [] }
    );
    // Nothing picked: the lead's kept outfit is read instead.
    assert.equal(shortTwoPeople(day, '', 'ann', isCast)?.leadShot, null);
  });

  it('is null for solo moments, an invented partner, the lead, or an adult mood', () => {
    assert.equal(shortTwoPeople({ ...day, allowCompanions: false }, '', 'ann', isCast), null);
    assert.equal(
      shortTwoPeople({ ...day, partnerCharacterId: 'new-man' }, '', 'ann', isCast),
      null
    );
    assert.equal(shortTwoPeople({ ...day, partnerCharacterId: 'ann' }, '', 'ann', isCast), null);
    assert.equal(shortTwoPeople({ ...day, dayMood: 'intimate' }, '', 'ann', isCast), null);
  });
});
