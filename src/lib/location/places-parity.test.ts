/**
 * Cast item 4 (Places → Locations), parity guard: today's output of every path that reads a
 * Cast's home / workplace or a Location, pinned in places-parity.fixture.json. The move (her home
 * and work becoming Locations she owns) must leave every one of these byte for byte the same.
 *
 * Covered (the reviewer's list, cast-2-4-5-decisions-2026-12-16.md):
 * - every home and work design, own words, off, and unset (the design picked from her id);
 * - all 5 room photos (the Cast page's rooms), and the photo picked for a shot;
 * - solo, duo and trio (and four) stills, with the room photo as Image 2, 3, 4 or 5;
 * - adult moods: no place words, the room photo still used;
 * - a shot set in a Location: its look and photo, never her room's;
 * - the Story paths (the writer's Setting, storyPlaceLine);
 * - the continuity-lock label; Script's resolvePlaces; the take labels (place-only shot, one
 *   room a scene); the review check's Location words.
 *
 * A change that is meant to change these is a change to stills: say so in the PR, rewrite the
 * fixture with PLACES_PARITY_WRITE=1 (then `npx prettier --write` on it), and review the fixture's
 * diff line by line.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import { HOME_DESIGNS, WORK_DESIGNS } from '../cast/places';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const FIXTURE = new URL('./places-parity.fixture.json', import.meta.url);

/** The converted Locations each reader was given (the converter test checks it is not empty). */
const made = new Map<string, Record<string, unknown>>();

type Cast = {
  id: string;
  name?: string;
  version: number;
  updatedAt: number;
  places?: Record<string, unknown>;
  placePhotos?: Record<string, string>;
};

const SETTINGS = [
  // Rooms of home.
  'sunlit bedroom with rumpled white sheets',
  'bathroom, steam on the mirror',
  'warm kitchen with a pot on the stove',
  'living room sofa',
  'hallway by the front coat hooks',
  'balcony at dusk',
  'at home',
  'her place',
  // Rooms of work.
  'open-plan office',
  'meeting room with a whiteboard',
  'office kitchen by the coffee machine',
  // Not hers.
  'hotel room bed',
  'corner café',
  'home office nook',
  'quiet city street',
  // Already placed.
  'kitchen, in her apartment: already set',
  '',
];

const SCENES = [
  'back in her kitchen, she burns the toast',
  'at home on the sofa with a book',
  'at the office, late, alone at her desk',
  'a castle bedroom by candlelight',
  'his own bathroom, shaving',
];

const LOCATIONS = [
  {
    id: 'loc-parity-cafe',
    name: 'Corner café',
    setting: 'INT' as const,
    look: 'green tiled counter, brass espresso machine, chalkboard menu',
    aliases: ['the cafe'],
    photo: 'parity-cafe.png',
    createdAt: 1,
  },
  {
    id: 'loc-parity-flat',
    name: 'Rowan flat',
    setting: 'INT' as const,
    look: 'yellow kitchen cabinets, a checkered floor',
    aliases: [],
    createdAt: 1,
  },
  {
    id: 'loc-parity-pier',
    name: 'Old pier',
    setting: 'EXT' as const,
    look: '',
    aliases: [],
    photo: 'parity-pier.png',
    createdAt: 1,
  },
];

const ALL_ROOM_PHOTOS = {
  'home:living room': 'parity-living.png',
  'home:kitchen': 'parity-kitchen.png',
  'home:bedroom': 'parity-bedroom.png',
  'home:bathroom': 'parity-bathroom.png',
  'work:desk': 'parity-desk.png',
};

const cast = (id: string, extra: Partial<Cast> = {}): Cast => ({
  id,
  name: 'Wren Parity',
  version: 1,
  updatedAt: 1,
  ...extra,
});

/**
 * `converted`: every Cast's home and workplace also as the Location she owns, made by the import's
 * converter (cast/place-import.ts) and passed to every reader beside the Locations. The output
 * must be the same, byte for byte (PR 2's converter test).
 */
async function collect(converted = false): Promise<Record<string, unknown>> {
  const places = await import('../cast/places');
  const records = await import('./records');
  const { buildDaySlotPromptForStill, finishDayStillPrompt } = await import('../day/still-prompt');
  const { resolveDayQueueIdentityPlate } = await import('../day/plate');
  const { withThirdPerson } = await import('../day/group');
  const { storyPlaceLine } = await import('../story/cast-lines');
  const { dayContinuityLocks } = await import('../day/continuity-locks');
  const { resolvePlaces } = await import('../day/script-cast');
  const { placeShotJob, takeSceneRoom } = await import('../day/take-helpers');
  const { serverReviewInput } = await import('../day/run-review-server');
  const { castPlaceAsLocation } = await import('../cast/place-import');
  type Location = (typeof LOCATIONS)[number] & Record<string, unknown>;
  /** Her own Locations, as the import makes them (none unless `converted`). */
  const owned = (entry: Cast | null | undefined): Location[] =>
    converted && entry
      ? (['home', 'work'] as const).flatMap(kind => {
          const result = castPlaceAsLocation(entry, kind, 1);
          if (!result || !('location' in result)) return [];
          made.set(result.location.id + JSON.stringify(result.location), result.location);
          return [result.location as unknown as Location];
        })
      : [];
  /** What a reader is given: her own (when converted) and the Locations. */
  const locs = (entry: Cast | null | undefined) => (converted ? [...owned(entry), ...LOCATIONS] : undefined);

  const out: Record<string, unknown> = {};

  // The Casts: each design, own words, off, unset (ids whose picked designs cover every design).
  const casts: Array<[string, Cast]> = [];
  for (const design of places.HOME_DESIGNS) {
    casts.push([`home design ${design.id}`, cast('cast-parity', { places: { home: { design: design.id } } })]);
  }
  for (const design of places.WORK_DESIGNS) {
    casts.push([`work design ${design.id}`, cast('cast-parity', { places: { work: { design: design.id } } })]);
  }
  casts.push([
    'own words',
    cast('cast-parity', {
      places: {
        home: { custom: 'a narrow terraced house, green front door,  creaky stairs ' },
        work: { custom: 'a bike repair workshop with tools on a pegboard' },
      },
    }),
  ]);
  casts.push(['off', cast('cast-parity', { places: { home: { off: true }, work: { off: true } } })]);
  const unsetIds: string[] = [];
  const seenHome = new Set<string>();
  const seenWork = new Set<string>();
  for (let n = 0; n < 400 && unsetIds.length < 12; n += 1) {
    const id = `cast-parity-${n}`;
    const home = places.defaultPlaceDesign(id, 'home').id;
    const work = places.defaultPlaceDesign(id, 'work').id;
    if (seenHome.has(home) && seenWork.has(work)) continue;
    seenHome.add(home);
    seenWork.add(work);
    unsetIds.push(id);
  }
  assert.equal(seenHome.size, places.HOME_DESIGNS.length, 'unset ids reach every home design');
  assert.equal(seenWork.size, places.WORK_DESIGNS.length, 'unset ids reach every work design');
  for (const id of unsetIds) casts.push([`unset ${id}`, cast(id)]);
  casts.push(['malformed places', cast('cast-parity', { places: { home: { design: 'nope' }, work: 'x' } })]);
  casts.push(['no id', cast('', {})]);

  out.designs = {
    home: places.HOME_DESIGNS,
    work: places.WORK_DESIGNS,
    unsetPicks: Object.fromEntries(
      unsetIds.map(id => [
        id,
        [places.defaultPlaceDesign(id, 'home').id, places.defaultPlaceDesign(id, 'work').id],
      ])
    ),
  };
  out.placeRoomOfSetting = Object.fromEntries(
    SETTINGS.map(setting => [setting, places.placeRoomOfSetting(setting)])
  );

  // Her place's words on every Setting (the still, Day's take labels and Story's Setting).
  const words: Record<string, unknown> = {};
  for (const [label, entry] of casts) {
    words[label] = {
      resolved: {
        home: places.resolveCastPlace(entry, 'home', locs(entry)),
        work: places.resolveCastPlace(entry, 'work', locs(entry)),
      },
      woman: Object.fromEntries(SETTINGS.map(s => [s, places.withCastPlace(s, entry, 'woman', locs(entry)) ?? null])),
      man: Object.fromEntries(SETTINGS.map(s => [s, places.withCastPlace(s, entry, 'man', locs(entry)) ?? null])),
    };
  }
  out.withCastPlace = words;

  // Room photos: all 5, on a design, own words and off; then the shot's photo with Locations.
  const withPhotos = {
    design: cast('cast-parity', { places: { home: { design: places.HOME_DESIGNS[0]!.id } }, placePhotos: ALL_ROOM_PHOTOS }),
    own: cast('cast-parity', { places: { home: { custom: 'a houseboat' } }, placePhotos: ALL_ROOM_PHOTOS }),
    unset: cast('cast-parity-photos', { placePhotos: ALL_ROOM_PHOTOS }),
    off: cast('cast-parity', { places: { home: { off: true }, work: { off: true } }, placePhotos: ALL_ROOM_PHOTOS }),
    none: cast('cast-parity'),
  };
  out.photoRooms = places.PLACE_PHOTO_ROOMS;
  out.castPlacePhotoFor = Object.fromEntries(
    Object.entries(withPhotos).map(([label, entry]) => [
      label,
      Object.fromEntries(SETTINGS.map(s => [s, places.castPlacePhotoFor(entry, s, locs(entry))])),
    ])
  );
  const shotPhoto: Record<string, unknown> = {};
  for (const locationId of [undefined, 'loc-parity-cafe', 'loc-parity-flat', 'loc-parity-pier', 'loc-gone']) {
    for (const indoorsOnly of [false, true]) {
      shotPhoto[`${locationId ?? 'no location'} indoorsOnly=${indoorsOnly}`] = Object.fromEntries(
        ['warm kitchen with a pot on the stove', 'open-plan office', 'corner café'].map(s => [
          s,
          records.shotPlacePhoto(
            locationId,
            locs(withPhotos.design) ?? LOCATIONS,
            () => places.castPlacePhotoFor(withPhotos.design, s, locs(withPhotos.design)),
            { indoorsOnly }
          ),
        ])
      );
    }
  }
  out.shotPlacePhoto = shotPhoto;
  out.withLocation = Object.fromEntries(
    LOCATIONS.map(location => [
      location.id,
      Object.fromEntries(['at the counter', 'kitchen', '', 'kitchen, at Corner café: x'].map(s => [s, records.withLocation(s, location)])),
    ])
  );
  out.locationForPlace = Object.fromEntries(
    ['Corner Café', 'the cafe', 'rowan flat', 'kitchen', ''].map(place => [
      place,
      records.locationForPlace(place, locs(withPhotos.design) ?? LOCATIONS)?.id ?? null,
    ])
  );

  // Whole still prompts: solo, man lead, duo, a Location, adult moods.
  const plate = { filename: 'cast-plate-parity.png', source: 'cast' as const };
  const lead = withPhotos.design;
  const still = (
    slot: Record<string, unknown>,
    over: Record<string, unknown> = {},
    options: Record<string, unknown> | undefined = undefined
  ) =>
    buildDaySlotPromptForStill(
      { id: 'morning', label: 'morning', ...slot } as never,
      {
        plate,
        queuePlate: resolveDayQueueIdentityPlate({ character: lead, displayPlate: plate } as never),
        character: lead,
        hasPlate: true,
        leadNoun: 'woman',
        dayMood: 'everyday',
        intimateEnabled: false,
        allowCompanions: false,
        locations: locs((over.character as Cast | undefined) ?? lead) ?? LOCATIONS,
        model: 'qwen-image-edit-2511-lightning-8',
        defaultPoseGuideStyle: 'openpose',
        ...over,
      } as never,
      options as never
    );
  const partner = { name: 'Oak Parity', noun: 'man' as const, descriptor: 'a tall man with a beard' };
  const beats: Array<[string, string, string]> = [
    ['warm kitchen with a pot on the stove', 'stirs the pot', 'cooks dinner with her partner, laughing'],
    ['living room sofa', 'reads on the sofa', 'reads on the sofa with her partner'],
    ['open-plan office', 'types at her desk', 'talks at her desk with her partner'],
    ['corner café', 'orders a coffee', 'orders a coffee with her partner'],
  ];
  const stills: Record<string, string> = {};
  const asMan = (prompt: string) =>
    finishDayStillPrompt(prompt, { adultMood: false, adult: false, swapLead: true });
  for (const [location, sceneHints, together] of beats) {
    stills[`solo | ${location}`] = still({ location, sceneHints });
    stills[`solo man | ${location}`] = asMan(still({ location, sceneHints }, { leadNoun: 'man' }));
    // A clothed two-person still ("A woman and a man together, …"): companions on, her partner's
    // face as Image 2.
    stills[`duo | ${location}`] = still(
      { location, sceneHints: together },
      { allowCompanions: true },
      { partner }
    );
    stills[`location cafe | ${location}`] = still({ location, sceneHints, locationId: 'loc-parity-cafe' });
    stills[`location flat | ${location}`] = still({ location, sceneHints, locationId: 'loc-parity-flat' });
    stills[`location gone | ${location}`] = still({ location, sceneHints, locationId: 'loc-gone' });
    stills[`adult intimate | ${location}`] = still(
      { location, sceneHints },
      { dayMood: 'intimate', intimateEnabled: true, model: 'qwen-rapid-aio-nsfw-v23' }
    );
    stills[`unset cast | ${location}`] = still({ location, sceneHints }, { character: withPhotos.unset });
    stills[`places off | ${location}`] = still({ location, sceneHints }, { character: withPhotos.off });
  }
  out.stills = stills;
  for (const [location] of beats) {
    assert.match(stills[`duo | ${location}`]!, /together, both fully clothed, both fully in frame\./);
  }
  assert.match(stills['solo man | living room sofa']!, /in his apartment:/);

  // The room photo in the prompt, as the take run places it (day-take-run.ts).
  const solo = stills['solo | living room sofa']!;
  const duo = stills['duo | living room sofa']!;
  const third = { noun: 'woman' as const, descriptor: 'a woman with short grey hair' };
  const fourth = { noun: 'man' as const, descriptor: 'a young man in glasses' };
  const adultSolo =
    'Rapid nude still. Moment: she lies on the couch. Room: a dim lounge. Match her body to the second image (pose map).';
  const adultDuo =
    'Rapid nude duo. Moment: they kiss on the couch. Match their two bodies to the third image (pose map).';
  const longAdult =
    'Edit Image 1. Change the scene so she is indoors at a dim lounge, lit by a lamp. Image 3 has two skeletons.';
  assert.notEqual(withThirdPerson(duo, third), duo, 'the trio still has its third person');
  out.roomPhotoPrompts = {
    'solo image 3': places.withPlacePhotoInPrompt(solo, 3),
    'solo image 3 led (Rapid, Qwen-Image 2.1)': places.withPlacePhotoInPrompt(solo, 3, { lead: true }),
    'solo image 3 with words': places.withPlacePhotoInPrompt(solo, 3, { words: 'living room sofa' }),
    'solo image 3 keep words': places.withPlacePhotoInPrompt(solo, 3, { words: 'living room sofa', keepWords: true }),
    'solo location photo image 3': places.withPlacePhotoInPrompt(stills['location cafe | corner café']!, 3, {
      place: 'Corner café',
      words: 'corner café',
    }),
    'solo image 2': places.withRoomPhotoAsImage2(solo, { beat: 'reads on the sofa', words: 'living room sofa' }),
    'solo image 2, nothing to anchor': places.withRoomPhotoAsImage2('A prompt with no place.'),
    'duo image 3': places.withPlacePhotoInPrompt(duo, 3, { words: 'living room sofa' }),
    'trio image 4': places.withPlacePhotoInPrompt(withThirdPerson(duo, third), 4, { lead: true }),
    'four image 5': places.withPlacePhotoInPrompt(withThirdPerson(duo, third, fourth), 5, { lead: true }),
    'trio no photo': withThirdPerson(duo, third),
    'adult solo image 3': places.withPlacePhotoInAdultPrompt(adultSolo),
    'adult duo replaces map': places.withPlacePhotoInAdultPrompt(adultDuo, 3, { replacesMap: true }),
    'adult no room sentence': places.withPlacePhotoInAdultPrompt('Rapid nude still. Moment: she stretches.'),
    'adult long brief image 4': places.withPlacePhotoInLongAdultBrief(longAdult, 4),
    'adult intimate still with photo': places.withPlacePhotoInAdultPrompt(
      stills['adult intimate | living room sofa']!
    ),
  };

  // Story: the writer's Setting (useRoleplayRequestBody) and the scene's place line.
  const story: Record<string, unknown> = {};
  for (const [label, entry] of casts) {
    story[label] = {
      setting: Object.fromEntries(
        ['warm kitchen with a pot on the stove', 'open-plan office', 'a castle bedroom'].map(s => [
          s,
          places.withCastPlace(s, entry, 'woman', locs(entry)) ?? s,
        ])
      ),
      line: Object.fromEntries(SCENES.map(scene => [scene, storyPlaceLine(entry, scene, false, locs(entry))])),
      lineMan: Object.fromEntries(SCENES.map(scene => [scene, storyPlaceLine(entry, scene, true, locs(entry))])),
    };
  }
  out.story = story;

  // The continuity lock's place label.
  const lockInput = (entry: Cast | null, slots: string[], eventPlace?: string) =>
    dayContinuityLocks({
      cast: entry,
      hasPlate: true,
      faceFinish: false,
      clothing: { summary: '', set: false },
      differingSlots: 0,
      slots: slots.map(location => ({ location })),
      weather: '',
      ...(eventPlace ? { eventPlace } : {}),
      ...(converted ? { locations: locs(entry) } : {}),
    }).find(lock => lock.id === 'place');
  const homeSlots = ['warm kitchen with a pot on the stove', 'living room sofa', 'bedroom'];
  const mixed = [...homeSlots, 'open-plan office', 'corner café'];
  const locks: Record<string, unknown> = {};
  for (const [label, entry] of casts) {
    locks[label] = { home: lockInput(entry, homeSlots), mixed: lockInput(entry, mixed) };
  }
  locks['elsewhere only'] = lockInput(withPhotos.design, ['corner café', 'quiet city street']);
  locks['one event'] = lockInput(withPhotos.design, homeSlots, 'the rooftop bar');
  locks['no cast'] = lockInput(null, homeSlots);
  out.continuityLock = locks;

  // Script: each scene place read.
  const scriptPlaces = [
    'INT. KITCHEN',
    'her bedroom',
    'open-plan office',
    'Corner Café',
    'the cafe',
    'Rowan flat',
    'quiet city street',
    'meeting room',
  ];
  out.resolvePlaces = {
    'nothing saved': resolvePlaces(scriptPlaces, undefined, locs(withPhotos.design) ?? LOCATIONS),
    'no locations': resolvePlaces(scriptPlaces, undefined, converted ? owned(withPhotos.design) : []),
    saved: resolvePlaces(
      scriptPlaces,
      {
        // Script's own place key (script-cast.ts placeKey: upper case).
        'INT. KITCHEN': 'work',
        'HER BEDROOM': 'elsewhere',
        'OPEN-PLAN OFFICE': 'home',
        'QUIET CITY STREET': 'location:loc-parity-flat',
        'MEETING ROOM': 'location:loc-gone',
      },
      locs(withPhotos.design) ?? LOCATIONS
    ),
  };

  // Take labels: the place-only shot's job, and the one-room-a-scene room's name.
  const takeLabels: Record<string, unknown> = {};
  for (const [label, entry] of [
    ['design', withPhotos.design],
    ['unset', withPhotos.unset],
    ['off', withPhotos.off],
    ['own words', casts.find(([l]) => l === 'own words')![1]],
  ] as Array<[string, Cast]>) {
    for (const leadNoun of ['woman', 'man'] as const) {
      for (const location of ['warm kitchen with a pot on the stove', 'open-plan office', 'quiet city street outdoors']) {
        const key = `${label} | ${leadNoun} | ${location}`;
        const job = placeShotJob({ location, sceneHints: 'the empty room' }, {
          character: entry as never,
          leadNoun,
          ...(converted ? { locations: locs(entry) as never } : {}),
        });
        const rendered: unknown[] = [];
        await takeSceneRoom(
          { id: 's1', label: 'Shot 1', location, sceneHints: 'stirs the pot' } as never,
          {
            oneRoom: true,
            rooms: {},
            link: { scriptId: 'script-parity', sceneId: 'scene-1' },
            character: entry as never,
            leadNoun,
            ...(converted ? { locations: locs(entry) as never } : {}),
            render: async (place, filename) => {
              rendered.push({ place, filename });
              return 'room.png';
            },
            keep: () => {},
          }
        );
        // The job's seed is random per job: everything else is pinned.
        const unseeded = JSON.parse(
          JSON.stringify(job, (_key, value: unknown) =>
            typeof value === 'string' ? value.replace(/"(noise_seed|seed)":\d+/g, '"$1":0') : value
          )
        ) as unknown;
        takeLabels[key] = { placeShotJob: unseeded, sceneRoom: rendered };
      }
    }
  }
  out.takeLabels = takeLabels;

  // The review check's place words (server; the page's quality gate builds it the same way).
  const review = (slot: Record<string, unknown>) =>
    serverReviewInput({
      imageUrl: '/x.png',
      report: {
        prompt: 'p',
        slot: { id: 'm', label: 'M', sceneHints: 'stirs', ...slot },
        toolSettings: { dayMood: 'everyday' },
        leadNoun: 'woman',
        plate: { filename: 'plate.png', imageUrl: '/gallery/plate.png' },
        wardrobeLabel: () => '',
      } as never,
      shared: {},
      locations: locs(withPhotos.design) ?? LOCATIONS,
      rerollsUsed: 0,
      realismRedone: false,
    }).place;
  out.reviewPlace = {
    'location cafe': review({ location: 'at the counter', locationId: 'loc-parity-cafe' }),
    'location no look': review({ location: 'on the boards', locationId: 'loc-parity-pier' }),
    'location gone': review({ location: 'kitchen', locationId: 'loc-gone' }),
    'her kitchen (no Location)': review({ location: 'warm kitchen with a pot on the stove' }),
  };
  return out;
}

const stable = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

describe('Places → Locations parity (Cast item 4)', () => {
  it('every place path gives today’s output, byte for byte', async () => {
    const now = stable(await collect());
    if (process.env.PLACES_PARITY_WRITE === '1') {
      writeFileSync(FIXTURE, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    assert.ok(existsSync(FIXTURE), 'places-parity.fixture.json is missing');
    const pinned = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
    const changed: string[] = [];
    const walk = (a: unknown, b: unknown, path: string) => {
      if (changed.length >= 20) return;
      if (a && b && typeof a === 'object' && typeof b === 'object') {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const key of keys) {
          walk(
            (a as Record<string, unknown>)[key],
            (b as Record<string, unknown>)[key],
            `${path}/${key}`
          );
        }
      } else if (JSON.stringify(a) !== JSON.stringify(b)) {
        changed.push(`${path}\n    pinned: ${JSON.stringify(b)}\n    now:    ${JSON.stringify(a)}`);
      }
    };
    walk(now, pinned, '');
    assert.deepEqual(changed, [], `place output changed:\n${changed.join('\n')}`);
  });

  it('PR 2 converter: with every Cast’s places as her own Locations, the same output', async () => {
    made.clear();
    const converted = stable(await collect(true));
    // It really converted: every design, own words, and the room photos (off has none).
    const all = [...made.values()];
    const names = new Set(all.map(location => location.name));
    for (const design of [...HOME_DESIGNS, ...WORK_DESIGNS]) assert.ok(names.has(design.label), design.label);
    assert.ok(names.has('Own description'));
    assert.ok(all.some(location => Object.keys((location.roomPhotos as object) ?? {}).length === 4));
    assert.ok(all.some(location => location.kind === 'work' && location.roomPhotos));
    const pinned = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown>;
    const changed: string[] = [];
    const walk = (a: unknown, b: unknown, path: string) => {
      if (changed.length >= 20) return;
      if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
          walk((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}/${key}`);
        }
      } else if (JSON.stringify(a) !== JSON.stringify(b)) {
        changed.push(`${path}\n    pinned: ${JSON.stringify(b)}\n    converted: ${JSON.stringify(a)}`);
      }
    };
    walk(converted, pinned, '');
    assert.deepEqual(changed, [], `a converted place reads differently:\n${changed.join('\n')}`);
  });

  it('is the same on a second run (nothing random or time-based in it)', async () => {
    assert.deepEqual(stable(await collect()), stable(await collect()));
  });
});
