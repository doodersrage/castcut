import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  asLead,
  castGridShows,
  castInFilm,
  castPickerOrder,
  castRoleOf,
  castSourceScriptOf,
  normalizeCastRoleFields,
  normalizeCastSourceScript,
  supportingPartFields,
  type CastScopeScript,
} from './role';
import {
  applySyncedCast,
  castSyncSnapshot,
  getCharacter,
  loadCharacters,
  normalizeCharacterRecord,
  saveCharacters,
  upsertCharacter,
  type CharacterRecord,
} from './os';
import { mergeCastSync } from '../storage/record-list-sync';
import { resetBrowserStorageCache } from '../storage/browser-storage';

function withMockLocalStorage(run: () => void): void {
  const storage = new Map<string, string>();
  const originalWindow = globalThis.window;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      dispatchEvent: () => true,
    },
  });
  resetBrowserStorageCache();
  try {
    run();
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    resetBrowserStorageCache();
  }
}

const record = (id: string, extra: Partial<CharacterRecord> = {}): CharacterRecord => ({
  id,
  name: id,
  version: 1,
  updatedAt: 1,
  ...extra,
});

const tommy = record('tommy', {
  castRole: 'supporting',
  sourceScript: { scriptId: 'script-cafe', castId: 'nora', name: 'Cafe' },
});

describe('Cast roles: old and malformed records', () => {
  it('a record with no role (every record before roles) reads as a lead, unchanged', () => {
    const old = record('nora');
    assert.equal(castRoleOf(old), 'lead');
    assert.equal(castSourceScriptOf(old), undefined);
    const normalized = normalizeCharacterRecord(old);
    assert.equal('castRole' in normalized, false);
    assert.equal('sourceScript' in normalized, false);
    assert.equal(normalizeCastRoleFields(old), old);
  });

  it('malformed roles and source scripts are dropped, and read as a lead', () => {
    for (const castRole of ['star', 1, null, { role: 'supporting' }, 'Supporting']) {
      const read = normalizeCharacterRecord(
        record('x', { castRole } as unknown as Partial<CharacterRecord>)
      );
      assert.equal('castRole' in read, false, String(castRole));
      assert.equal(castRoleOf(read), 'lead');
    }
    for (const sourceScript of [
      'script-cafe',
      [],
      null,
      { scriptId: '' },
      { scriptId: 7 },
      { castId: 'nora' },
    ]) {
      const read = normalizeCharacterRecord(
        record('x', { castRole: 'supporting', sourceScript } as unknown as Partial<CharacterRecord>)
      );
      assert.equal('sourceScript' in read, false, JSON.stringify(sourceScript));
      assert.equal(read.castRole, 'supporting');
    }
  });

  it('a source script is trimmed, and its junk keys and bad fields dropped', () => {
    assert.deepEqual(
      normalizeCastSourceScript({ scriptId: ' s1 ', castId: 4, name: ' Cafe ', extra: true }),
      { scriptId: 's1', name: 'Cafe' }
    );
    assert.equal(normalizeCastSourceScript({ scriptId: 'x'.repeat(500) })?.scriptId.length, 200);
  });

  it('a good supporting record is kept as it is', () => {
    const read = normalizeCharacterRecord(tommy);
    assert.equal(read.castRole, 'supporting');
    assert.deepEqual(read.sourceScript, tommy.sourceScript);
  });
});

describe('Cast roles: made from a script, made a lead', () => {
  it('a part made Cast from a script is supporting, with the script', () => {
    assert.deepEqual(supportingPartFields({ id: 'script-cafe', castId: 'nora', name: 'Cafe' }), {
      castRole: 'supporting',
      sourceScript: { scriptId: 'script-cafe', castId: 'nora', name: 'Cafe' },
    });
  });

  it('Make a lead keeps the source script, and an update without the fields keeps them', () => {
    withMockLocalStorage(() => {
      saveCharacters([tommy]);
      // A screen that knows nothing of roles saves him (its record has no castRole).
      upsertCharacter({ ...record('tommy'), hints: 'grey stubble' });
      assert.equal(getCharacter('tommy')?.castRole, 'supporting');
      assert.equal(getCharacter('tommy')?.hints, 'grey stubble');
      upsertCharacter(asLead(getCharacter('tommy')!));
      const lead = getCharacter('tommy')!;
      assert.equal(castRoleOf(lead), 'lead');
      assert.equal(lead.castRole, 'lead');
      assert.equal(lead.sourceScript?.scriptId, 'script-cafe');
    });
  });
});

describe('Cast roles: the sync round trip', () => {
  it('the role and source script go to the server and come back on another device', () => {
    let sent = '';
    withMockLocalStorage(() => {
      saveCharacters([record('nora', { updatedAt: 2 }), tommy]);
      sent = JSON.stringify(castSyncSnapshot());
    });
    withMockLocalStorage(() => {
      // The other device has an older Nora and never saw Tommy.
      saveCharacters([record('nora')]);
      const server = JSON.parse(sent) as ReturnType<typeof castSyncSnapshot>;
      const merged = mergeCastSync(server, castSyncSnapshot());
      applySyncedCast(merged);
      const back = loadCharacters();
      const gotTommy = back.find(entry => entry.id === 'tommy')!;
      assert.equal(gotTommy.castRole, 'supporting');
      assert.deepEqual(gotTommy.sourceScript, tommy.sourceScript);
      const gotNora = back.find(entry => entry.id === 'nora')!;
      assert.equal('castRole' in gotNora, false);
      assert.equal(castRoleOf(gotNora), 'lead');
    });
  });

  it('a malformed role from the server is read as a lead, not kept', () => {
    withMockLocalStorage(() => {
      applySyncedCast({
        characters: [
          record('odd', {
            castRole: 'extra',
            sourceScript: 'cafe',
          } as unknown as Partial<CharacterRecord>),
        ],
      });
      const odd = getCharacter('odd')!;
      assert.equal('castRole' in odd, false);
      assert.equal('sourceScript' in odd, false);
      assert.equal(castRoleOf(odd), 'lead');
    });
  });
});

describe('Cast roles: the grid and the pickers', () => {
  const nora = record('nora');
  const sam = record('sam');
  const mira = record('mira', {
    castRole: 'supporting',
    sourceScript: { scriptId: 'script-gym', castId: 'sam', name: 'Gym' },
  });
  const pat = record('pat', {
    castRole: 'supporting',
    sourceScript: { scriptId: 'script-other', castId: 'sam' },
  });
  const cast = [mira, nora, tommy, sam, pat];
  const scripts: CastScopeScript[] = [
    { id: 'script-cafe', castId: 'nora', castMap: { TOMMY: 'tommy', SAM: 'sam', KID: null } },
    { id: 'script-gym', castId: 'sam', castMap: { MIRA: 'mira', PAT: 'pat' } },
  ];

  it('the grid shows leads by default, supporting on its filter', () => {
    const leads = cast.filter(member => castGridShows(member, 'leads', {}));
    assert.deepEqual(
      leads.map(member => member.id),
      ['nora', 'sam']
    );
    const supporting = cast.filter(member => castGridShows(member, 'supporting', {}));
    assert.deepEqual(
      supporting.map(member => member.id),
      ['mira', 'tommy', 'pat']
    );
  });

  it('in this film: the lead, the parts its scripts give, the supporting parts made for it', () => {
    const film = cast.filter(member => castInFilm(member, { leadId: 'nora', scripts }));
    // Sam plays a part in Nora's cafe script; Mira and Pat are Sam's film's.
    assert.deepEqual(
      film.map(member => member.id),
      ['nora', 'tommy', 'sam']
    );
    assert.deepEqual(
      cast.filter(member => castInFilm(member, { leadId: 'sam', scripts })).map(m => m.id),
      ['mira', 'sam', 'pat']
    );
    assert.deepEqual(
      cast.filter(member => castInFilm(member, {})),
      [],
      'no lead and no script: nobody'
    );
  });

  it('the open script: its lead, its Who’s who and the parts made from it', () => {
    const open = cast.filter(member =>
      castInFilm(member, { scriptId: 'script-gym', scripts })
    );
    assert.deepEqual(
      open.map(member => member.id),
      ['mira', 'sam', 'pat']
    );
  });

  it('pickers list the leads first, then the open script’s supporting parts', () => {
    const order = castPickerOrder(cast, { scriptId: 'script-cafe', leadId: 'nora', scripts });
    assert.deepEqual(
      order.map(member => member.id),
      ['nora', 'sam', 'tommy']
    );
    // Without scripts (the shared picker): the lead's film by the source script's lead.
    assert.deepEqual(
      castPickerOrder(cast, { leadId: 'sam' }).map(member => member.id),
      ['nora', 'sam', 'mira', 'pat']
    );
  });

  it('a picker keeps the one picked now even when it is another film’s part', () => {
    assert.deepEqual(
      castPickerOrder(cast, { leadId: 'nora', keepIds: ['pat', null] }).map(member => member.id),
      ['nora', 'sam', 'tommy', 'pat']
    );
  });

  it('a Cast with no roles keeps its order in the pickers', () => {
    const old = [record('b'), record('a'), record('c')];
    assert.deepEqual(
      castPickerOrder(old, { leadId: 'a' }).map(member => member.id),
      ['b', 'a', 'c']
    );
  });
});
