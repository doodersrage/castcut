/**
 * Cast item 4, PR 1 (read first, no data): a Location can say whose home or workplace it is
 * (castId, kind, rooms, roomPhotos). Stored, synced and sent to a server run with those fields
 * kept and checked; read first for her place's words and room photo. Nothing writes them yet, so
 * every record today normalises exactly as before (and places-parity.test.ts is unchanged).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { castPlacePhotoFor, resolveCastPlace, withCastPlace } from '../cast/places';
import { normalizeRunBundlePage } from '../day/run-bundle';
import { buildDaySlotPromptForStill } from '../day/still-prompt';
import { resolveDayQueueIdentityPlate } from '../day/plate';
import { normalizeLocation, normalizeLocations, ownedLocation } from './records';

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
  places: { home: { design: 'brick-loft' } },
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
