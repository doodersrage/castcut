/**
 * Cast item 4, PR 1 (read first, no data): a Location can say whose home or workplace it is
 * (castId, kind, rooms, roomPhotos). Stored, synced and sent to a server run with those fields
 * kept and checked; read first for her place's words and room photo. Nothing writes them yet, so
 * every record today normalises exactly as before (and places-parity.test.ts is unchanged).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  castPlaceNote,
  castPlacePhotoFor,
  HOME_DESIGNS,
  HOME_ROOM_NAMES,
  placeRoomOfSetting,
  resolveCastPlace,
  withCastPlace,
  WORK_DESIGNS,
  WORK_ROOM_NAMES,
} from '../cast/places';
import { dayContinuityLocks } from '../day/continuity-locks';
import { placeShotJob, takeSceneRoom } from '../day/take-helpers';
import { storyCastLines, storyPlaceLine } from '../story/cast-lines';
import { normalizeRunBundlePage } from '../day/run-bundle';
import { buildDaySlotPromptForStill } from '../day/still-prompt';
import { resolveDayQueueIdentityPlate } from '../day/plate';
import { LOCATION_ROOMS, normalizeLocation, normalizeLocations, ownedLocation } from './records';

const OLD_SHAPES: Array<[unknown, string]> = [
  [
    {
      id: 'loc-a',
      name: 'Corner café',
      setting: 'INT',
      look: 'green tiles',
      aliases: ['the cafe'],
      photo: 'cafe.png',
      createdAt: 5,
      updatedAt: 9,
    },
    '{"id":"loc-a","name":"Corner café","setting":"INT","look":"green tiles","aliases":["cafe"],"photo":"cafe.png","createdAt":5,"updatedAt":9}',
  ],
  [
    { id: 'loc-b', name: 'Pier', setting: 'EXT', look: '', aliases: [], createdAt: 1 },
    '{"id":"loc-b","name":"Pier","setting":"EXT","look":"","aliases":[],"createdAt":1}',
  ],
  [
    { id: ' loc-c ', name: '  Flat  ', setting: 'nope', look: 7, aliases: 'x', createdAt: 2, extra: 1 },
    '{"id":"loc-c","name":"Flat","setting":"INT","look":"","aliases":[],"createdAt":2}',
  ],
];

const OWNED_RAW = {
  id: 'loc-home-cast-wren',
  name: 'Wren’s loft',
  setting: 'INT',
  look: 'white-painted brick walls, honey oak floorboards',
  aliases: [],
  createdAt: 3,
  updatedAt: 4,
  castId: 'cast-wren',
  kind: 'home',
  rooms: { kitchen: 'sage-green cabinets', bedroom: 'a low oak bed' },
  roomPhotos: { kitchen: 'wren-kitchen.png' },
};

const WREN = {
  id: 'cast-wren',
  name: 'Wren Parity',
  version: 1,
  updatedAt: 1,
  // Not Brick loft, whose words the Location below borrows: so a match is the Location's.
  places: { home: { design: 'scandi' } },
  placePhotos: { 'home:kitchen': 'cast-kitchen.png', 'home:bedroom': 'cast-bedroom.png' },
};

describe('Location owner fields (Cast item 4, read first)', () => {
  it('records without them normalise byte for byte as before', () => {
    for (const [raw, expected] of OLD_SHAPES) {
      assert.equal(JSON.stringify(normalizeLocation(raw)), expected);
    }
  });

  it('keeps castId, kind, rooms and roomPhotos through storage, sync and a server run', () => {
    const stored = normalizeLocation(OWNED_RAW)!;
    assert.equal(stored.castId, 'cast-wren');
    assert.equal(stored.kind, 'home');
    assert.deepEqual(stored.rooms, { bedroom: 'a low oak bed', kitchen: 'sage-green cabinets' });
    assert.deepEqual(stored.roomPhotos, { kitchen: 'wren-kitchen.png' });
    // Sync (studio-extras → replaceLocations) and the server run (run-bundle) both normalise.
    const synced = normalizeLocations(JSON.parse(JSON.stringify([OWNED_RAW])));
    const run = normalizeRunBundlePage({ sceneTool: {}, locations: [OWNED_RAW] })!.locations;
    assert.deepEqual(synced, [stored]);
    assert.deepEqual(run, [stored]);
    // Normalising again changes nothing.
    assert.deepEqual(normalizeLocation(stored), stored);
  });

  it('drops malformed owner fields and leaves the rest of the record', () => {
    const bad = normalizeLocation({
      ...OWNED_RAW,
      castId: 42,
      kind: 'garage',
      rooms: { kitchen: 7, attic: 'dusty', bedroom: '  ', 'living room': 'x'.repeat(400) },
      roomPhotos: ['kitchen.png'],
    })!;
    assert.equal(bad.castId, undefined);
    assert.equal(bad.kind, undefined);
    assert.deepEqual(bad.rooms, { 'living room': 'x'.repeat(300) });
    assert.equal(bad.roomPhotos, undefined);
    assert.equal(bad.look, OWNED_RAW.look);
    assert.equal('castId' in bad || 'kind' in bad || 'roomPhotos' in bad, false);
  });

  it('finds her own home or workplace by id and kind; an unknown id means no owner', () => {
    const locations = normalizeLocations([OWNED_RAW, { ...OWNED_RAW, id: 'loc-2', kind: 'work' }]);
    assert.equal(ownedLocation('cast-wren', 'home', locations)?.id, 'loc-home-cast-wren');
    assert.equal(ownedLocation('cast-wren', 'work', locations)?.id, 'loc-2');
    assert.equal(ownedLocation('cast-other', 'home', locations), undefined);
    assert.equal(ownedLocation('', 'home', locations), undefined);
    assert.equal(ownedLocation('cast-wren', 'home', []), undefined);
  });
});

describe('her place read from her own Location first', () => {
  const locations = normalizeLocations([OWNED_RAW]);

  it('the words: the Location’s look and room, else the Cast record as before', () => {
    assert.equal(
      withCastPlace('warm kitchen', WREN, 'woman', locations),
      'warm kitchen, in her apartment: white-painted brick walls, honey oak floorboards; sage-green cabinets'
    );
    assert.equal(resolveCastPlace(WREN, 'home', locations)?.label, 'Wren’s loft');
    // No Location of hers, or another Cast's: the Cast record, exactly as without a list.
    for (const list of [[], normalizeLocations([{ ...OWNED_RAW, castId: 'cast-other' }])]) {
      assert.equal(withCastPlace('warm kitchen', WREN, 'woman', list), withCastPlace('warm kitchen', WREN));
    }
    // Her workplace is still the Cast record's (only her home is a Location here).
    assert.equal(
      withCastPlace('open-plan office', WREN, 'woman', locations),
      withCastPlace('open-plan office', WREN)
    );
  });

  it('the room photo: the Location’s, and never the Cast record’s while she has that Location', () => {
    assert.deepEqual(castPlacePhotoFor(WREN, 'warm kitchen', locations), {
      filename: 'wren-kitchen.png',
      kind: 'home',
      room: 'kitchen',
    });
    assert.equal(castPlacePhotoFor(WREN, 'bedroom', locations), null);
    assert.deepEqual(castPlacePhotoFor(WREN, 'bedroom', []), {
      filename: 'cast-bedroom.png',
      kind: 'home',
      room: 'bedroom',
    });
  });

  it('the page and a server run give the same still words and photo', () => {
    // The page reads its Locations from storage (loadLocations → normalizeLocations); a server run
    // gets them in the run bundle (normalizeRunBundlePage), sent as JSON.
    const page = normalizeLocations([OWNED_RAW]);
    const server = normalizeRunBundlePage(
      JSON.parse(JSON.stringify({ sceneTool: {}, locations: [OWNED_RAW] }))
    )!.locations;
    const plate = { filename: 'cast-plate-wren.png', source: 'cast' as const };
    const still = (list: typeof page) =>
      buildDaySlotPromptForStill(
        {
          id: 'morning',
          label: 'morning',
          location: 'warm kitchen with a pot on the stove',
          sceneHints: 'stirs the pot',
        } as never,
        {
          plate,
          queuePlate: resolveDayQueueIdentityPlate({ character: WREN, displayPlate: plate } as never),
          character: WREN,
          hasPlate: true,
          leadNoun: 'woman',
          dayMood: 'everyday',
          intimateEnabled: false,
          allowCompanions: false,
          locations: list,
          model: 'qwen-image-edit-2511-lightning-8',
          defaultPoseGuideStyle: 'openpose',
        } as never
      );
    const onPage = still(page);
    assert.equal(still(server), onPage);
    assert.match(onPage, /in her apartment: white-painted brick walls, honey oak floorboards; sage-green cabinets/);
    const setting = 'warm kitchen with a pot on the stove';
    assert.deepEqual(castPlacePhotoFor(WREN, setting, server), castPlacePhotoFor(WREN, setting, page));
    assert.equal(castPlacePhotoFor(WREN, setting, server)?.filename, 'wren-kitchen.png');
  });
});

describe('LOCATION_ROOMS', () => {
  it('is exactly the rooms of a home and a workplace, and records.ts does not import places.ts', () => {
    assert.deepEqual(
      [...new Set(LOCATION_ROOMS)].sort(),
      [...new Set([...HOME_ROOM_NAMES, ...WORK_ROOM_NAMES])].sort()
    );
    assert.equal(new Set(LOCATION_ROOMS).size, LOCATION_ROOMS.length, 'each room once');
    // The names are the rooms places.ts actually uses: every design's rooms and every room a
    // Setting reads as.
    for (const design of HOME_DESIGNS) {
      for (const room of Object.keys(design.rooms)) assert.ok(HOME_ROOM_NAMES.includes(room as never), room);
    }
    for (const design of WORK_DESIGNS) {
      for (const room of Object.keys(design.rooms)) assert.ok(WORK_ROOM_NAMES.includes(room as never), room);
    }
    for (const setting of ['bedroom', 'shower', 'fridge', 'sofa', 'hallway', 'balcony', 'office', 'boardroom', 'office pantry']) {
      const where = placeRoomOfSetting(setting)!;
      const names: readonly string[] = where.kind === 'home' ? HOME_ROOM_NAMES : WORK_ROOM_NAMES;
      assert.ok(names.includes(where.room), `${setting} → ${where.room}`);
    }
    const source = readFileSync(new URL('./records.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from ['"][^'"]*cast\/places['"]/);
  });
});

describe('an owned Location wins over the Cast record', () => {
  it('also when the Cast record says that place is off', () => {
    const off = { ...WREN, places: { home: { off: true as const } } };
    const locations = normalizeLocations([OWNED_RAW]);
    assert.equal(resolveCastPlace(off, 'home'), null, 'off without a Location');
    assert.equal(resolveCastPlace(off, 'home', locations)?.label, 'Wren’s loft');
    assert.match(withCastPlace('warm kitchen', off, 'woman', locations) ?? '', /sage-green cabinets/);
    assert.equal(castPlacePhotoFor(off, 'warm kitchen', locations)?.filename, 'wren-kitchen.png');
  });
});

describe('every reader reads her own Location first', () => {
  const locations = normalizeLocations([OWNED_RAW]);
  const kitchen = 'warm kitchen with a pot on the stove';

  it('take labels: the place-only shot and the one-room-a-scene room', async () => {
    const job = JSON.stringify(placeShotJob({ location: kitchen, sceneHints: '' }, { character: WREN as never, leadNoun: 'woman', locations }));
    assert.match(job, /sage-green cabinets/);
    assert.doesNotMatch(
      JSON.stringify(placeShotJob({ location: kitchen, sceneHints: '' }, { character: WREN as never, leadNoun: 'woman' })),
      /sage-green cabinets/
    );
    const names: string[] = [];
    await takeSceneRoom({ id: 's', label: 'S', location: kitchen, sceneHints: 'stirs' } as never, {
      oneRoom: true,
      rooms: {},
      link: { scriptId: 'script', sceneId: 'scene' },
      character: WREN as never,
      leadNoun: 'woman',
      locations,
      render: async place => {
        names.push(place.name);
        return 'room.png';
      },
      keep: () => {},
    });
    assert.match(names[0] ?? '', /in her apartment: white-painted brick walls, honey oak floorboards; sage-green cabinets/);
  });

  it('the continuity lock names her Location', () => {
    const lock = dayContinuityLocks({
      cast: WREN,
      locations,
      hasPlate: true,
      faceFinish: false,
      clothing: { summary: '', set: false },
      differingSlots: 0,
      slots: [{ location: kitchen }, { location: 'bedroom' }],
      weather: '',
    }).find(entry => entry.id === 'place');
    assert.equal(lock?.label, 'Place · Wren’s loft home (2)');
  });

  it('Story: the place line and the still’s lines', () => {
    const scene = 'back in her kitchen, she burns the toast';
    assert.equal(
      storyPlaceLine(WREN, scene, false, locations),
      'The place is her apartment, the same every time: white-painted brick walls, honey oak floorboards; sage-green cabinets.'
    );
    assert.match(storyCastLines(WREN, { scene, locations }), /sage-green cabinets/);
    assert.equal(storyPlaceLine(WREN, scene, false, []), storyPlaceLine(WREN, scene));
  });

  it('the Cast page’s Places line', () => {
    assert.equal(
      castPlaceNote(WREN, 'home', 'kitchen, bedroom', locations),
      'White-painted brick walls, honey oak floorboards. Used for: kitchen, bedroom.'
    );
    const off = { ...WREN, places: { home: { off: true as const } } };
    assert.equal(castPlaceNote(off, 'home', 'kitchen'), 'Off — each still in these rooms is made up on its own.');
  });
});
