import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  castPlacePhotoFor,
  defaultPlaceDesign,
  HOME_DESIGNS,
  normalizeCastPlaces,
  placeRoomOfSetting,
  resolveCastPlace,
  withCastPlace,
  withPlacePhotoInAdultPrompt,
  withPlacePhotoInLongAdultBrief,
  withPlacePhotoInPrompt,
  withRoomAsImage4,
  withRoomPhotoAsImage2,
} from './places';

describe('recurring places', () => {
  it('reads which room of her home or office a Setting is', () => {
    const cases: Array<[string, string | null]> = [
      ['sunlit bedroom with rumpled white sheets', 'home:bedroom'],
      ['bedroom vanity with soft window light', 'home:bedroom'],
      ['candlelit bathroom with a big mirror', 'home:bathroom'],
      ['warm kitchen with a pot on the stove', 'home:kitchen'],
      ['apartment at midnight lit by the open fridge and a single lamp', 'home:kitchen'],
      ['living room lit by the TV and a floor lamp', 'home:living room'],
      ['hallway with a full-length mirror', 'home:hallway'],
      ['bright open-plan office with desks and big windows', 'work:desk'],
      ['glass-walled meeting room with a whiteboard', 'work:meeting room'],
      ['office kitchen with a coffee machine and a city view', 'work:kitchen'],
      // Somewhere else.
      ['hotel room with a full-length mirror', null],
      ['busy lunch café near the office', null],
      ['office building entrance at golden hour', null],
      ['apartment front door under a porch light', null],
      ['photo studio with a seamless pale gray backdrop and softboxes', null],
      ['quiet city street under warm streetlights', null],
    ];
    for (const [setting, expected] of cases) {
      const where = placeRoomOfSetting(setting);
      assert.equal(where ? `${where.kind}:${where.room}` : null, expected, setting);
    }
  });

  it('every Cast has a stable home and office without picking one', () => {
    const cast = { id: 'char-nora' };
    assert.equal(defaultPlaceDesign('char-nora', 'home').id, defaultPlaceDesign('char-nora', 'home').id);
    const ids = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(id => defaultPlaceDesign(id, 'home').id));
    assert.ok(ids.size > 1, 'Cast members do not all share one home');
    const kitchen = withCastPlace('warm kitchen with a pot on the stove', cast)!;
    const bedroom = withCastPlace('sunlit bedroom with rumpled white sheets', cast)!;
    const home = resolveCastPlace(cast, 'home')!;
    assert.ok(kitchen.startsWith('warm kitchen with a pot on the stove, in her apartment: '));
    // The whole home's look in both rooms; each room its own pieces.
    assert.ok(kitchen.includes(home.style) && bedroom.includes(home.style));
    assert.ok(kitchen.endsWith(home.rooms.kitchen!) && bedroom.endsWith(home.rooms.bedroom!));
  });

  it('a picked design, own words, or off', () => {
    const scandi = { id: 'x', places: { home: { design: 'scandi' } } };
    assert.match(withCastPlace('bright kitchen with coffee on the counter', scandi)!, /pale ash floors/);
    const own = { id: 'x', places: { home: { custom: 'a tiny attic flat with slanted ceilings' } } };
    assert.equal(
      withCastPlace('bedroom lit by a single bedside lamp', own),
      'bedroom lit by a single bedside lamp, in her apartment: a tiny attic flat with slanted ceilings'
    );
    const off = { id: 'x', places: { home: { off: true as const } } };
    assert.equal(withCastPlace('bedroom lit by a single bedside lamp', off), 'bedroom lit by a single bedside lamp');
    assert.match(withCastPlace('glass-walled meeting room with a whiteboard', off)!, /at her office: /);
  });

  it('leaves other places, no Cast, and an already placed Setting alone', () => {
    assert.equal(withCastPlace('hotel room at night lit by a lamp', { id: 'x' }), 'hotel room at night lit by a lamp');
    assert.equal(withCastPlace('warm kitchen', null), 'warm kitchen');
    const once = withCastPlace('warm kitchen', { id: 'x' })!;
    assert.equal(withCastPlace(once, { id: 'x' }), once);
  });

  it('keeps only valid choices', () => {
    assert.deepEqual(
      normalizeCastPlaces({ home: { design: 'nope' }, work: { custom: `  a  ${'b'.repeat(300)}` } }),
      { work: { custom: `a ${'b'.repeat(198)}` } }
    );
    assert.equal(normalizeCastPlaces('x'), undefined);
    assert.equal(HOME_DESIGNS.length >= 4, true);
  });
});

describe('a photo of their own room', () => {
  const cast = { id: 'c1', placePhotos: { 'home:living room': 'castcut-room-1.png' } };

  it('is found for a Setting in that room only, and not when the place is off', () => {
    assert.deepEqual(castPlacePhotoFor(cast, 'living room with a floor lamp'), {
      filename: 'castcut-room-1.png',
      kind: 'home',
      room: 'living room',
    });
    assert.equal(castPlacePhotoFor(cast, 'warm kitchen with a pot on the stove'), null);
    assert.equal(castPlacePhotoFor(cast, 'hotel lobby'), null);
    assert.equal(
      castPlacePhotoFor({ ...cast, places: { home: { off: true } } }, 'living room'),
      null
    );
  });

  it('takes the place words and the pose map out of the prompt, keeping the pose in words', () => {
    const prompt = [
      'Edit Image 1: POSE FIRST: she kneels on the floor, exactly as the pose map in Image 3 shows.',
      'SCENE: she is in the living room with a floor lamp, in her apartment: warm cream walls, worn herringbone parquet; a rust-orange sofa — show that place around her.',
      'Day photo: One woman alone. Place: living room with a floor lamp, in her apartment: warm cream walls, worn herringbone parquet; a rust-orange sofa. Keep her face from the first image. Match her body to the third image (pose map). Photorealistic photograph.',
    ].join('\n');
    const out = withPlacePhotoInPrompt(prompt);
    assert.match(out, /POSE FIRST: she kneels on the floor\./);
    assert.doesNotMatch(out, /pose map/);
    assert.doesNotMatch(out, /herringbone|rust-orange/);
    assert.match(
      out,
      /living room with a floor lamp, in the room shown in Image 3 — the same walls, floor, windows, furniture, plants and colours — show that place around her\./
    );
    assert.match(out, /Place: living room with a floor lamp, in the room shown in Image 3 — [^.]+\. Keep her face/);
  });
});

describe('a room photo on an adult solo still', () => {
  it('replaces the Room sentence, or adds one after the Moment', () => {
    assert.match(
      withPlacePhotoInAdultPrompt('Moment: alone on the couch. Room: a grey sofa. She is nude.'),
      /Moment: alone on the couch\. Room: the room shown in Image 3 — [^.]+\. She is nude\./
    );
    assert.match(
      withPlacePhotoInAdultPrompt('Moment: alone on the couch. She is nude.'),
      /Moment: alone on the couch\. Room: the room shown in Image 3/
    );
  });
});

describe('room photos on Rapid and duos', () => {
  it('Rapid: the SCENE line leads with the room', () => {
    const out = withPlacePhotoInPrompt(
      'SCENE: she is in the cozy living room, in her apartment: brick walls — show that place around her.',
      3,
      { lead: true }
    );
    assert.match(
      out,
      /^SCENE: the room shown in Image 3 is where she is — exactly that room: the cozy living room, in the room shown in Image 3 — the same walls/
    );
  });

  it('adult duo: the room replaces the pose map, whose sentence goes', () => {
    const out = withPlacePhotoInAdultPrompt(
      'Moment: on the sofa. Keep her face from the first image. Match the two bodies in the third image (pose map). Photorealistic.',
      3,
      { replacesMap: true }
    );
    assert.doesNotMatch(out, /pose map/);
    assert.match(out, /Room: the room shown in Image 3/);
  });

  it('adult solo keeps its map sentence (the map moved to Image 2)', () => {
    const out = withPlacePhotoInAdultPrompt(
      'Moment: on the sofa. Match her body to the second image (pose map).'
    );
    assert.match(out, /Match her body to the second image \(pose map\)/);
  });
});

describe('room photos in the long Outfit Keep brief', () => {
  it('drops the lines that call Image 3 a pose map, and leads the SETTING with the room', () => {
    const brief = [
      'SETTING (mandatory — replace Image 1 background entirely): living room, in her apartment: brick walls — put them here',
      'Match Image 3 body positions and headcount exactly — do not keep Image 1 standing portrait pose.',
      'Image 3 is an OpenPose keypoint skeleton map (pose control only, not part of the picture). Pose the people.',
      'Image 3 is only a pose map — never draw its lines.',
      'single-subject framing — the Image 3 keypoint skeleton is pose control, never drawn into the scene. clean skin',
    ].join('\n');
    const out = withPlacePhotoInPrompt(brief, 3, { lead: true });
    assert.doesNotMatch(out, /OpenPose|only a pose map|Match Image 3 body|keypoint skeleton/);
    assert.match(
      out,
      /^SETTING \(mandatory — replace Image 1 background entirely\): the room shown in Image 3 is where the subject is — exactly that room: living room, in the room shown in Image 3/
    );
    assert.match(out, /single-subject framing\. clean skin/);
  });
});

describe('withPlacePhotoInLongAdultBrief', () => {
  it('names the room in the brief\'s scene sentence; the map lines stay', () => {
    const brief =
      'Change the scene so she is indoors at sunlit bedroom with rumpled sheets — opaque walls only, lit only by indoor lamp or window light. Image 3 has two skeletons.';
    const out = withPlacePhotoInLongAdultBrief(brief, 4);
    assert.match(
      out,
      /^Change the scene so she is indoors in the room shown in Image 4 — exactly that room: the same walls, floor, windows, furniture, plants and colours — opaque walls only/
    );
    assert.match(out, /Image 3 has two skeletons\./);
  });

  it('falls back to a Room sentence', () => {
    assert.match(
      withPlacePhotoInLongAdultBrief('Moment: on the sofa.', 4),
      /Moment: on the sofa\. Room: the room shown in Image 4/
    );
  });

  // M8 T3: a location record's picture stands for its words, as her home's photo does.
  it('makes a location\'s words the room in its photo, given its name', () => {
    const prompt =
      'SCENE: she is in at the counter, at Corner café (2): green tiles, a brass machine. She orders.';
    const out = withPlacePhotoInPrompt(prompt, 3, { place: 'Corner café (2)' });
    assert.match(out, /at the counter, in the room shown in Image 3 — the same walls/);
    assert.doesNotMatch(out, /green tiles/);
    // Without the name it is left as it was (no other place's words are touched).
    assert.equal(withPlacePhotoInPrompt(prompt, 3), prompt);
  });

  // Qwen-Image 2.1 from a dressed plate: the room photo as Image 2 (live 2026-10-28).
  it('puts a room photo as Image 2: the beat first, the room empty, one person', () => {
    const brief =
      'Edit Image 1. SETTING (mandatory — replace Image 1 background entirely): cafe, at Harbour café: pale blue counter, a copper machine — put them in this real location. Beat: Lena reads a book at a corner table.';
    const out = withRoomPhotoAsImage2(brief, {
      beat: 'Lena reads a book at a corner table.',
      place: 'Harbour café',
    });
    assert.ok(out);
    assert.match(
      out,
      /^POSE \(most important\): Lena reads a book at a corner table — the body as that says, never standing square-on/
    );
    assert.match(out, /Image 2 is a photo of an EMPTY room/);
    assert.match(out, /cafe, in the room shown in Image 2 — the same walls/);
    assert.doesNotMatch(out, /pale blue counter/);
    assert.match(out, /Exactly one person in the whole picture: the one from Image 1/);
    // Her own apartment's words too; no beat: no pose line.
    const home = withRoomPhotoAsImage2(
      'SETTING: kitchen, in her apartment: white walls, oak floors — put them here.'
    );
    assert.match(home ?? '', /^Image 2 is a photo of an EMPTY room/);
    assert.match(home ?? '', /kitchen, in the room shown in Image 2/);
    // Nothing to replace: no photo.
    assert.equal(withRoomPhotoAsImage2('SETTING: a street at night.', { place: 'Harbour café' }), null);
  });

  it('anchors on the Setting\'s own words — a location made from a photo has no look', () => {
    // The user's face-break still (Qwen-Image 2.1 Turbo, 2026-11-04): the photo never rode along,
    // its words had no ", at …: …" to replace. With them replaced: the exact room 3/3, the crouch
    // kept, the woman in the photo left out.
    const day =
      'POSE FIRST: she crouches low. SCENE: she is in the Place from a photo — show that place around her. Day photo: One woman alone. Place: Place from a photo. The woman: …';
    const out = withRoomPhotoAsImage2(day, { place: 'Place from a photo', words: 'Place from a photo' })!;
    assert.match(out, /SCENE: she is in the room shown in Image 2 — the same walls/);
    assert.match(out, /Place: the room shown in Image 2\./);
    assert.doesNotMatch(out, /Place from a photo/);
    // The words with their own article, or any case.
    assert.match(
      withPlacePhotoInPrompt('SCENE: she is in the sunlit Terrace — show that place around her.', 2, {
        words: 'a sunlit terrace',
      }),
      /SCENE: she is in the room shown in Image 2/
    );
    // Not these words: left alone.
    assert.equal(withRoomPhotoAsImage2(day, { words: 'a kitchen' }), null);
    // A script scene's own room (One room a scene) keeps its words beside the photo: s22's
    // close-ups, with only "the room shown in Image 2", kept the plate's studio wall.
    const street = withRoomPhotoAsImage2(
      'POSE FIRST: she lifts her phone. SCENE: she is in the quiet city street, outdoors — show that place around her. Place: quiet city street, outdoors.',
      { words: 'quiet city street, outdoors', keepWords: true }
    )!;
    assert.match(
      street,
      /SCENE: she is at the quiet city street, outdoors, in the room shown in Image 2 — the same walls/
    );
    assert.match(street, /Place: the room shown in Image 2\./);
  });
});

describe('withRoomAsImage4: the room photo as Image 4 (#322)', () => {
  it('the Rapid AIO adult duo keeps its words: nothing names Image 4', () => {
    const brief =
      'Change the scene so she is indoors at a sunny loft with a green sofa, lit only by indoor lamp or window light. Image 3 has two skeletons: the two of them on the sofa.';
    const out = withRoomAsImage4(brief, 'rapid-adult-duo');
    assert.equal(out, brief);
    assert.doesNotMatch(out, /Image 4/);
    assert.doesNotMatch(out, /the room shown in/);
    // What main sent: the old wrapper names the room in the scene sentence.
    assert.match(
      withPlacePhotoInLongAdultBrief(brief, 4),
      /^Change the scene so she is indoors in the room shown in Image 4 — exactly that room/
    );
  });

  it('a group still is unchanged: the room is named as Image 4', () => {
    const group =
      'SCENE: she is in the bright kitchen, in her flat: white tiles — show that place around her. Three people at the counter, each in their own clothes; Image 3 is the third person’s face.';
    const out = withRoomAsImage4(group, 'group');
    assert.equal(out, withPlacePhotoInPrompt(group, 4, { lead: true }));
    assert.match(out, /the room shown in Image 4/);
  });
});

