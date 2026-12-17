/**
 * Cast item 4, PR 2: the import of Cast → Places into Locations she owns, the Cast page's writes
 * to both, and the Cast file. The converter's byte-for-byte check against every reader is in
 * places-parity.test.ts ("PR 2 converter").
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { resetBrowserStorageCache, writeBrowserValue } from '../storage/browser-storage';
import { mergeRecordList, recordListSpec } from '../storage/record-list-sync';
import { RECORD_TOMBSTONES_KEY } from '../storage/record-tombstones';
import { getCharacter, upsertCharacter, type CharacterRecord } from '../character/os';
import {
  castPlacePhotoFor,
  castWithPlace,
  castWithPlacePhoto,
  HOME_DESIGNS,
  resolveCastPlace,
  withCastPlace,
} from './places';
import { castPlaceRefusal, changeCastPlace } from './place-writes';
import { buildCastFile, castOnlyNote, parseCastFile, placeImportedCast } from './transfer';
import { loadNotifications } from '../app/notification-center';
import {
  LOCATIONS_LIMIT,
  loadLocations,
  normalizeLocation,
  type LocationRecord,
} from '../location/records';
import {
  castPlaceAsLocation,
  importReport,
  ownedLocationId,
  planCastPlaceImport,
} from './place-import';
import {
  loadCastPlaceImportMark,
  resetCastPlaceImportForTests,
  runCastPlaceImport,
} from './place-import-client';

function installWindow() {
  const storage = new Map<string, string>();
  const original = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
    },
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  return () => {
    (globalThis as { window?: unknown }).window = original;
  };
}

const PHOTOS = {
  'home:living room': 'p-living.png',
  'home:kitchen': 'p-kitchen.png',
  'home:bedroom': 'p-bedroom.png',
  'home:bathroom': 'p-bathroom.png',
  'work:desk': 'p-desk.png',
};

const cast = (id: string, extra: Partial<CharacterRecord> = {}): CharacterRecord =>
  ({ id, name: `Imp ${id}`, version: 1, updatedAt: 1, ...extra }) as CharacterRecord;

const SETTINGS = [
  'warm kitchen with a pot on the stove',
  'living room sofa',
  'sunlit bedroom',
  'open-plan office',
  'office kitchen',
];

/** Every reader's output for a Cast, with these Locations. */
const reads = (entry: CharacterRecord, locations?: LocationRecord[]) =>
  JSON.stringify({
    home: resolveCastPlace(entry, 'home', locations),
    work: resolveCastPlace(entry, 'work', locations),
    words: SETTINGS.map(s => [
      withCastPlace(s, entry, 'woman', locations),
      withCastPlace(s, entry, 'man', locations),
      castPlacePhotoFor(entry, s, locations),
    ]),
  });

describe('converting one place', () => {
  it('a design: its label, look and rooms; her room photos of that kind', () => {
    const made = castPlaceAsLocation(
      cast('c1', { places: { home: { design: 'old-flat' } }, placePhotos: PHOTOS }),
      'home',
      5
    );
    assert.ok(made && 'location' in made);
    const design = HOME_DESIGNS.find(entry => entry.id === 'old-flat')!;
    assert.equal(made.location.id, 'loc-home-c1');
    assert.equal(made.location.name, design.label);
    assert.equal(made.location.look, design.style);
    assert.deepEqual(made.location.rooms, design.rooms);
    assert.deepEqual(made.location.roomPhotos, {
      bedroom: 'p-bedroom.png',
      bathroom: 'p-bathroom.png',
      kitchen: 'p-kitchen.png',
      'living room': 'p-living.png',
    });
    assert.equal(made.location.castId, 'c1');
    assert.equal(made.location.kind, 'home');
  });

  it('own words, unset with photos (the design picked from her id), off, unset without', () => {
    const own = castPlaceAsLocation(cast('c2', { places: { work: { custom: 'a bike workshop' } } }), 'work', 1);
    assert.ok(own && 'location' in own);
    assert.equal(own.location.name, 'Own description');
    assert.equal(own.location.look, 'a bike workshop');
    const unset = castPlaceAsLocation(cast('c3', { placePhotos: { 'work:desk': 'd.png' } }), 'work', 1);
    assert.ok(unset && 'location' in unset);
    assert.equal(unset.location.name, resolveCastPlace(cast('c3'), 'work')!.label);
    assert.deepEqual(castPlaceAsLocation(cast('c4', { places: { home: { off: true } } }), 'home', 1), {
      skip: 'off',
    });
    assert.equal(castPlaceAsLocation(cast('c5'), 'home', 1), null);
    assert.equal(castPlaceAsLocation(cast('c5', { placePhotos: PHOTOS }), 'work', 1) !== null, true);
  });

  it('skipped, never changed: a photo of a room the place has not, a name it would change', () => {
    assert.deepEqual(
      castPlaceAsLocation(cast('c6', { placePhotos: { 'home:office': 'x.png' } }), 'home', 1),
      { skip: 'mismatch' }
    );
    assert.deepEqual(
      castPlaceAsLocation(cast('c6', { placePhotos: { 'work:bedroom': 'x.png' } }), 'work', 1),
      { skip: 'mismatch' }
    );
    // A file name a Location would store differently (doubled space).
    assert.deepEqual(
      castPlaceAsLocation(cast('c7', { placePhotos: { 'home:kitchen': 'a  b.png' } }), 'home', 1),
      { skip: 'mismatch' }
    );
  });

  it('an id that would not fit 80 characters is skipped, never cut short', () => {
    const long = 'c'.repeat(80 - 'loc-home-'.length + 1);
    assert.deepEqual(
      castPlaceAsLocation(cast(long, { places: { home: { design: 'scandi' } } }), 'home', 1),
      { skip: 'idTooLong' }
    );
    const fits = 'c'.repeat(80 - 'loc-home-'.length);
    const made = castPlaceAsLocation(cast(fits, { places: { home: { design: 'scandi' } } }), 'home', 1);
    assert.ok(made && 'location' in made);
    assert.equal(made.location.id.length, 80);
  });

  it('malformed places and photos are read as the Cast page reads them, never thrown', () => {
    for (const odd of [
      { places: 'x' },
      { places: { home: { design: 'nope' } } },
      { placePhotos: ['x'] },
      { placePhotos: { 'home:kitchen': 7 } },
    ]) {
      assert.doesNotThrow(() => castPlaceAsLocation(cast('c8', odd as never), 'home', 1));
    }
  });
});

describe('the import plan', () => {
  const characters = [
    cast('a', { places: { home: { design: 'scandi' }, work: { off: true } }, placePhotos: PHOTOS }),
    cast('b', { places: { home: { custom: 'a houseboat' } } }),
    cast('c'),
    cast('gone', { places: { home: { design: 'scandi' } } }),
  ];

  it('makes only changed places or ones with photos; never for a removed Cast', () => {
    const { create, counts } = planCastPlaceImport({
      characters,
      removedIds: ['gone'],
      locations: [],
      now: 9,
    });
    assert.deepEqual(create.map(entry => entry.id), ['loc-home-a', 'loc-home-b']);
    assert.deepEqual(counts.created, { home: 2, work: 0, roomPhotos: 4 });
    assert.equal(counts.skipped.off, 1);
    // The Cast records are not touched.
    assert.deepEqual(characters[0]!.places, { home: { design: 'scandi' }, work: { off: true } });
  });

  it('run twice makes nothing twice; a deleted one is not made again', () => {
    const first = planCastPlaceImport({ characters, locations: [], now: 1 });
    const again = planCastPlaceImport({ characters, locations: first.create, now: 2 });
    assert.equal(again.create.length, 0);
    assert.equal(again.counts.skipped.alreadyOwned, first.create.length);
    const deleted = planCastPlaceImport({
      characters,
      locations: [],
      deleted: { 'loc-home-a': 5 },
      now: 3,
    });
    assert.deepEqual(deleted.create.map(entry => entry.id), ['loc-home-b', 'loc-home-gone']);
    assert.equal(deleted.counts.skipped.deletedBefore, 1);
  });

  it('two devices make the same records, and the sync merges them into one each', () => {
    const one = planCastPlaceImport({ characters, locations: [], now: 100 }).create;
    const two = planCastPlaceImport({ characters, locations: [], now: 200 }).create;
    const strip = (list: LocationRecord[]) =>
      list.map(({ createdAt: _c, updatedAt: _u, ...rest }) => rest);
    assert.deepEqual(strip(one), strip(two));
    const merged = mergeRecordList(recordListSpec('locations'), one, two, undefined);
    assert.equal(merged.length, one.length);
  });

  it('the list limit holds', () => {
    const full = Array.from({ length: LOCATIONS_LIMIT - 1 }, (_, n) =>
      normalizeLocation({ id: `loc-${n}`, name: `Place ${n}`, createdAt: 1 })!
    );
    const { create, counts } = planCastPlaceImport({ characters, locations: full, now: 1 });
    assert.equal(create.length, 1);
    assert.equal(counts.skipped.limit, 2);
  });

  it('every reader gives the same before and after (and an older build, the Cast record alone)', () => {
    const { create } = planCastPlaceImport({ characters, locations: [], now: 1 });
    for (const entry of characters) {
      assert.equal(reads(entry, create), reads(entry), entry.id);
      // The way back: a build that drops the owner fields reads the untouched Cast record.
      const older = create.map(({ castId: _c, kind: _k, rooms: _r, roomPhotos: _p, ...rest }) => rest);
      assert.equal(reads(entry, older as LocationRecord[]), reads(entry), `${entry.id} older`);
    }
  });

  it('says what it made and what it left, in words', () => {
    const { counts } = planCastPlaceImport({ characters, locations: [], now: 1 });
    assert.deepEqual(importReport(counts), {
      title: 'Homes and workplaces are now Locations',
      body: '3 homes from Cast → Places are now kept as Locations too. They stay on the Cast page, where they are still edited, and stills come out as before.',
    });
    counts.skipped.mismatch = 1;
    counts.skipped.limit = 1;
    assert.match(
      importReport(counts)!.body,
      /2 places stay on the Cast page as before \(1 would not have come out the same; 1 didn't fit: the Locations list is full\)\.$/
    );
    assert.equal(importReport({ ...counts, created: { home: 0, work: 0, roomPhotos: 0 }, skipped: { ...counts.skipped, mismatch: 0, limit: 0 } }), null);
  });
});

describe('in the browser', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installWindow();
    resetBrowserStorageCache();
    resetCastPlaceImportForTests();
  });
  afterEach(() => {
    resetBrowserStorageCache();
    restore();
  });

  const seed = () => {
    upsertCharacter(cast('w1', { places: { home: { design: 'scandi' } }, placePhotos: { 'home:kitchen': 'k.png' } }));
    upsertCharacter(cast('w2'));
  };

  it('a start that did not pull moves nothing, marks nothing, and says so once', () => {
    seed();
    assert.equal(runCastPlaceImport({ pulled: false }), null);
    assert.equal(runCastPlaceImport({ pulled: false }), null);
    assert.equal(loadLocations().length, 0);
    assert.equal(loadCastPlaceImportMark(), null);
    const notes = loadNotifications();
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.title, 'Homes and workplaces not moved yet');
  });

  it('after the pull: makes her Location, marks the device, reports it; then never again', () => {
    seed();
    writeBrowserValue(RECORD_TOMBSTONES_KEY, { locations: {} });
    const mark = runCastPlaceImport({ pulled: true, now: 7 });
    assert.deepEqual(mark?.created, ['loc-home-w1']);
    assert.deepEqual(loadLocations().map(entry => [entry.id, entry.castId, entry.kind]), [
      ['loc-home-w1', 'w1', 'home'],
    ]);
    assert.equal(loadNotifications()[0]!.title, 'Homes and workplaces are now Locations');
    assert.equal(runCastPlaceImport({ pulled: true }), null);
    assert.equal(loadLocations().length, 1);
    // The Cast record keeps its places (the way back).
    assert.deepEqual(getCharacter('w1')?.places, { home: { design: 'scandi' } });
  });

  it('a Location that fails to save is counted as not saved, and said', () => {
    seed();
    const mark = runCastPlaceImport({ pulled: true }, { saveLocation: () => null });
    assert.deepEqual(mark?.created, []);
    assert.equal(mark?.counts.skipped.notSaved, 1);
    assert.equal(mark?.counts.skipped.mismatch, 0);
    const [note] = loadNotifications();
    assert.equal(note!.title, 'Homes and workplaces not moved');
    assert.equal(
      note!.body,
      "1 place stays on the Cast page as before (1 couldn't be saved)."
    );
  });

  it('a throw while moving: no mark, it says so, and it runs again next start', () => {
    seed();
    const result = runCastPlaceImport(
      { pulled: true },
      {
        saveLocation: () => {
          throw new Error('quota');
        },
      }
    );
    assert.equal(result, null);
    assert.equal(loadCastPlaceImportMark(), null);
    const [note] = loadNotifications();
    assert.equal(note!.title, 'Homes and workplaces not moved');
    assert.equal(
      note!.body,
      'Something went wrong while moving them, so they stay on the Cast page. Castcut tries again the next time it starts.'
    );
    assert.deepEqual(runCastPlaceImport({ pulled: true })?.created, ['loc-home-w1']);
  });

  it('nothing to move: marked done, nothing said', () => {
    upsertCharacter(cast('w3'));
    assert.deepEqual(runCastPlaceImport({ pulled: true })?.created, []);
    assert.equal(loadNotifications().length, 0);
  });
});

describe('the Cast page writes both', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installWindow();
    resetBrowserStorageCache();
  });
  afterEach(() => {
    resetBrowserStorageCache();
    restore();
  });

  const design = (id: string) => (record: CharacterRecord) => castWithPlace(record, 'home', { design: id });

  it('her first change makes her Location; later ones keep both in step', () => {
    upsertCharacter(cast('x1'));
    changeCastPlace('x1', 'home', design('brick-loft'), []);
    assert.deepEqual(loadLocations().map(entry => [entry.id, entry.name]), [['loc-home-x1', 'Brick loft']]);
    changeCastPlace('x1', 'home', record => castWithPlacePhoto(record, 'home', 'kitchen', 'k.png'), []);
    changeCastPlace('x1', 'home', design('old-flat'), []);
    const [home] = loadLocations();
    assert.equal(home!.name, 'Cozy old flat');
    assert.deepEqual(home!.roomPhotos, { kitchen: 'k.png' });
    const record = getCharacter('x1')!;
    assert.deepEqual(record.places, { home: { design: 'old-flat' } });
    assert.equal(reads(record, loadLocations()), reads(record));
  });

  it('Off removes her Location; a design again makes it with her photos back', () => {
    upsertCharacter(cast('x2', { placePhotos: { 'home:kitchen': 'k.png', 'home:bedroom': 'b.png' } }));
    changeCastPlace('x2', 'home', design('scandi'), []);
    changeCastPlace('x2', 'home', record => castWithPlace(record, 'home', { off: true }), []);
    assert.equal(loadLocations().length, 0);
    assert.equal(resolveCastPlace(getCharacter('x2'), 'home', loadLocations()), null);
    changeCastPlace('x2', 'home', design('city-modern'), []);
    const [home] = loadLocations();
    assert.equal(home!.id, ownedLocationId('x2', 'home'));
    assert.deepEqual(home!.roomPhotos, { bedroom: 'b.png', kitchen: 'k.png' });
    const record = getCharacter('x2')!;
    assert.equal(reads(record, loadLocations()), reads(record));
  });

  it('Off is refused, with neither store changed, while a Scene is set in her Location', () => {
    upsertCharacter(cast('x3'));
    changeCastPlace('x3', 'home', design('scandi'), []);
    const before = JSON.stringify([getCharacter('x3'), loadLocations()]);
    const result = changeCastPlace('x3', 'home', record => castWithPlace(record, 'home', { off: true }), [
      { name: '4B KITCHEN', slot: { locationId: 'loc-home-x3' } },
    ]);
    assert.deepEqual(result, { refusedBy: ['4B KITCHEN'] });
    assert.equal(JSON.stringify([getCharacter('x3'), loadLocations()]), before);
    assert.equal(
      castPlaceRefusal(result.refusedBy!, true),
      'Not turned off: 4B KITCHEN is set here. Set it somewhere else first.'
    );
  });

  it('a failed Location write says so; the Cast record was written first', () => {
    upsertCharacter(cast('x4'));
    assert.throws(
      () => changeCastPlace('x4', 'home', design('scandi'), [], { stores: { saveLocation: () => null } }),
      /Saved on the Cast record, but this place's Location couldn't be made\.$/
    );
    assert.deepEqual(getCharacter('x4')?.places, { home: { design: 'scandi' } });
    // Her Location exists now: a failed update says stills still use the old place.
    changeCastPlace('x4', 'home', design('scandi'), []);
    assert.throws(
      () =>
        changeCastPlace('x4', 'home', design('old-flat'), [], {
          stores: { saveLocation: () => null },
        }),
      /this place's Location couldn't be updated, so stills still use the old place\.$/
    );
    assert.throws(
      () =>
        changeCastPlace('x4', 'home', record => castWithPlace(record, 'home', { off: true }), [], {
          stores: { deleteLocation: () => ({ deleted: false, usedBy: [] }) },
        }),
      /this place's Location couldn't be removed, so stills still use the old place\.$/
    );
    // A failed Cast write stops before the Location.
    let locationWritten = false;
    assert.throws(() =>
      changeCastPlace('x4', 'home', design('old-flat'), [], {
        stores: {
          upsertCharacter: () => {
            throw new Error('quota');
          },
          saveLocation: () => {
            locationWritten = true;
            return null;
          },
        },
      })
    );
    assert.equal(locationWritten, false);
  });
});

describe('the Cast file', () => {
  const wren = cast('cast-file-wren', {
    places: { home: { design: 'scandi' } },
    placePhotos: { 'home:kitchen': 'k.png' },
  });
  const owned = (castPlaceAsLocation(wren, 'home', 1) as { location: LocationRecord }).location;
  const other = { ...owned, id: 'loc-home-someone', castId: 'someone' };

  it('carries her own Locations only, and lands them under the id she gets', () => {
    const file = buildCastFile({ character: wren, stories: [], locations: [owned, other], now: 1 });
    assert.deepEqual(file.locations?.map(entry => entry.id), [owned.id]);
    const parsed = parseCastFile(JSON.parse(JSON.stringify(file)))!;
    const placed = placeImportedCast(parsed, {
      idTaken: () => true,
      nameTaken: () => false,
      newId: () => 'cast-new',
      sessionIdFor: id => `cast-${id}`,
      now: 2,
    });
    assert.deepEqual(placed.locations.map(entry => [entry.id, entry.castId]), [
      ['loc-home-cast-new', 'cast-new'],
    ]);
    assert.equal(reads(placed.character, placed.locations), reads(placed.character));
  });

  it('an older build reads the new file as the same Cast record (it drops `locations`)', () => {
    const file = JSON.parse(
      JSON.stringify(buildCastFile({ character: wren, stories: [], locations: [owned], now: 1 }))
    );
    const { locations: _dropped, ...asOlder } = file;
    assert.deepEqual(parseCastFile(asOlder)!.character, parseCastFile(file)!.character);
    assert.deepEqual(parseCastFile(asOlder)!.character.places, wren.places);
    assert.deepEqual(parseCastFile(asOlder)!.character.placePhotos, wren.placePhotos);
  });

  it('an id too long here is dropped and counted, and the import says so', () => {
    const file = parseCastFile(
      JSON.parse(JSON.stringify(buildCastFile({ character: wren, stories: [], locations: [owned], now: 1 })))
    )!;
    const placed = placeImportedCast(file, {
      idTaken: () => true,
      nameTaken: () => false,
      newId: () => 'n'.repeat(80),
      sessionIdFor: id => `cast-${id}`,
    });
    assert.deepEqual(placed.locations, []);
    assert.equal(placed.locationsDropped, 1);
    assert.equal(castOnlyNote(1), ' 1 home/workplace kept on the Cast record only.');
    assert.equal(castOnlyNote(0), '');
  });

  it('an old file makes no Location here, and her stills read as before', () => {
    const old = JSON.parse(JSON.stringify(buildCastFile({ character: wren, stories: [], now: 1 })));
    assert.equal(old.locations, undefined);
    const placed = placeImportedCast(parseCastFile(old)!, {
      idTaken: () => false,
      nameTaken: () => false,
      newId: () => 'unused',
      sessionIdFor: id => `cast-${id}`,
    });
    assert.deepEqual(placed.locations, []);
    assert.equal(reads(placed.character), reads(wren));
  });
});

