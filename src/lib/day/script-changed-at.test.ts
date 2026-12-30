/**
 * A change to a script is never stamped at or before the copy it was made from. With this
 * computer's clock behind, the server took the change for the older copy and sent the old words
 * back. The app's own changes, store and requests; a server with the real one's rules on time.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { DayToolCache } from '../play/settings';
import { parseScript } from '../script/parse';
import { dayAsShort, shortScriptWithCard } from './day-as-short';
import {
  removeScriptPatch,
  renameScriptPatch,
  setScriptBiblePatch,
  setScriptCastPatch,
  setScriptPlacePatch,
  setScriptReadNotesPatch,
  setScriptShotsPatch,
  type SavedScript,
} from './scene-scripts';
import { draftShots } from './script-shots';
import { shortCardsForScriptScenes } from './short-cards';
import { withMomentDialogue } from './short-dialogue';
import { shortShotScenes } from './short-render';
import { applyReimport, reconcileScript } from './script-reimport';

/** The script was last changed at this time; this computer's clock is an hour behind it. */
const LAST = 10_000_000;
const NOW = LAST - 3_600_000;
const SOURCE = 'INT. KITCHEN - DAY\n\nMara pours coffee.\n';

const script = (more: Partial<SavedScript> = {}): SavedScript => ({
  id: 'script-1',
  castId: 'cast-mara',
  name: 'Coffee',
  source: SOURCE,
  createdAt: 1,
  updatedAt: LAST,
  ...more,
});
const shot = { id: 'shot-1', sceneId: 's1', action: 'Mara pours.' } as never;
const day = {
  stillsCharacterId: 'cast-mara',
  dayLength: 4,
  slots: [{ id: 'morning', label: 'Morning', location: 'kitchen', sceneHints: 'pours coffee' }],
  stills: [],
} as unknown as DayToolCache;

const one = (patch: { scripts?: SavedScript[] } | null) => patch!.scripts![0]!;
const cache = () => ({ scripts: [script()] });

/** Every change a script can get, made at `now`. */
const changes: Record<string, (now: number) => SavedScript> = {
  'its name': now => one(renameScriptPatch(cache(), 'script-1', 'Tea', now)),
  'its bible': now =>
    one(setScriptBiblePatch(cache(), 'script-1', { people: 'Mara talks fast.', happened: [], open: '' }, now)),
  'its read notes': now => one(setScriptReadNotesPatch(cache(), 'script-1', [], now)),
  "Who's who": now => one(setScriptCastPatch(cache(), 'script-1', 'MARA', 'cast-mara', now)),
  'a place': now => one(setScriptPlacePatch(cache(), 'script-1', 'KITCHEN', 'home' as never, now)),
  'its shots': now => one(setScriptShotsPatch(cache(), 'script-1', [shot], now)),
  'a new version': now => {
    const source = `${SOURCE}\nEXT. BEACH - DAY\n\nMara walks.\n`;
    const rows = reconcileScript(parseScript(SOURCE), parseScript(source), [], new Set());
    return applyReimport(script(), source, rows, { madeSceneIds: new Set(), now });
  },
  "Short's cards": now => {
    const first = dayAsShort({ day, castId: 'cast-mara', leadName: 'Mara', now: LAST })!;
    const slots = [{ ...(day.slots as object[])[0], sceneHints: 'pours tea' }];
    return dayAsShort({
      day: { ...day, slots } as DayToolCache,
      castId: 'cast-mara',
      leadName: 'Mara',
      now,
      existing: { script: first.script, scenes: first.scenes },
    })!.script;
  },
  'a moment written by Write it': now => {
    const first = dayAsShort({ day, castId: 'cast-mara', leadName: 'Mara', now: LAST })!;
    return withMomentDialogue({
      script: { ...first.script, shots: first.shots, updatedAt: LAST },
      scenes: first.scenes,
      slotId: 'morning',
      written: 'INT. KITCHEN - MORNING\n\nMara pours tea.\n\nMARA\nTea first.\n',
      castId: 'cast-mara',
      leadName: 'Mara',
      people: [],
      now,
    })!.script;
  },
  'a scene of its own given a card': now => {
    const first = dayAsShort({ day, castId: 'cast-mara', leadName: 'Mara', now: LAST })!;
    const source = `${first.script.source}\nINT. CAFE - EVENING\n\nMara waits.\n\nMARA\nHe is late.\n`;
    const parsed = parseScript(source);
    const shots = [...first.shots, ...draftShots(parsed.scenes.at(-1)!)];
    return shortCardsForScriptScenes({
      day,
      script: { ...first.script, source, shots, updatedAt: LAST },
      scenes: first.scenes,
      castId: 'cast-mara',
      leadName: 'Mara',
      now,
    })!.script;
  },
  'its missing Shots made for a render': now => {
    const first = dayAsShort({ day, castId: 'cast-mara', leadName: 'Mara', now: LAST })!;
    const source = `${first.script.source}\nINT. CAFE - EVENING\n\nMara waits.\n`;
    const shots = [...first.shots, ...draftShots(parseScript(source).scenes.at(-1)!)];
    const made = shortShotScenes({
      day,
      script: { ...first.script, source, shots, updatedAt: LAST },
      scenes: first.scenes,
      castId: 'cast-mara',
      cast: [{ id: 'cast-mara', name: 'Mara' }],
      now,
    });
    assert.ok(made.created.length);
    return made.script;
  },
  "a card's own words kept": now => {
    const first = dayAsShort({ day, castId: 'cast-mara', leadName: 'Mara', now: LAST })!;
    const scene = first.scenes[0]!;
    const slot = { ...scene.slot, sceneHints: 'pours tea' };
    const base = { ...first.script, shots: first.shots, updatedAt: LAST };
    return shortScriptWithCard(base, { ...scene, slot }, now)!;
  },
};

describe('a change to a script is newer than the copy it was made from', () => {
  for (const [what, change] of Object.entries(changes)) {
    it(`${what}: with the clock behind`, () => assert.ok(change(NOW).updatedAt > LAST));
    it(`${what}: with a clock that is right, the time it was made`, () =>
      assert.equal(change(LAST + 5_000).updatedAt, LAST + 5_000));
  }
  it('a deletion too', () => {
    assert.ok(removeScriptPatch(cache(), 'script-1', NOW).removedScriptAt['script-1']! > LAST);
    assert.equal(removeScriptPatch(cache(), 'gone', NOW).removedScriptAt.gone, NOW);
  });
});

describe('with the clock behind, a change here and on the server', () => {
  let client: typeof import('./scene-script-store-client');
  let held: SavedScript | null;
  let removedAt: number | null;
  let load = 0;
  const before = { window: globalThis.window, fetch: globalThis.fetch, now: Date.now };
  const settle = async () => {
    for (let i = 0; i < 40; i += 1) await new Promise(done => setImmediate(done));
  };
  /** sqlite/scene-scripts.ts: the newer copy stays, a deletion before it is refused. */
  const answer = async (url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === 'POST') {
      const sent = JSON.parse(String(init.body)).script as SavedScript;
      if (!held || held.updatedAt <= sent.updatedAt) held = sent;
      return Response.json({ script: held });
    }
    if (init?.method === 'DELETE') {
      const at = Number(new URL(url, 'http://localhost').searchParams.get('at'));
      const refused = Boolean(held && held.updatedAt > at);
      if (!refused) [held, removedAt] = [null, at];
      return Response.json({ removed: !refused });
    }
    return Response.json({
      scripts: held ? [held] : [],
      removedAt: removedAt ? { 'script-1': removedAt } : {},
    });
  };

  beforeEach(async () => {
    globalThis.window = Object.assign(new EventTarget(), {
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    }) as unknown as Window & typeof globalThis;
    globalThis.fetch = answer as typeof fetch;
    held = null;
    removedAt = null;
    load += 1;
    client = await import(`./scene-script-store-client?stamp=${load}`);
    client.clearLocalSceneScripts();
    client.applySceneScriptsPatch({ scripts: [script()] });
    await settle();
    assert.equal(held!.name, 'Coffee');
    Date.now = () => NOW;
  });
  afterEach(() => {
    Date.now = before.now;
    globalThis.window = before.window;
    globalThis.fetch = before.fetch;
  });

  it('new words stay', async () => {
    client.applySceneScriptsPatch(
      renameScriptPatch({ scripts: client.loadSceneScriptStore().scripts }, 'script-1', 'Tea')!
    );
    await settle();
    assert.equal(client.loadSceneScriptStore().scripts[0]!.name, 'Tea');
    assert.equal(held!.name, 'Tea');
  });
  it('a deleted script stays deleted', async () => {
    client.applySceneScriptsPatch(
      removeScriptPatch({ scripts: client.loadSceneScriptStore().scripts }, 'script-1')
    );
    await settle();
    await client.syncSceneScriptsWithServer();
    await settle();
    assert.deepEqual(client.loadSceneScriptStore().scripts, []);
    assert.equal(held, null);
  });
});
