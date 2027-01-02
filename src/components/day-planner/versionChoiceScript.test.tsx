/**
 * "Two versions": Keep this page's writes the card's place, beat and line into the script, so the
 * question shows what the script says now where the saved Shot says something else. The app's own
 * stores and saving; the script is changed as another browser's copy that has arrived here.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DayToolCache } from '../../lib/play/settings';

const kept = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, String(value)),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
  key: (index: number) => [...kept.keys()][index] ?? null,
  get length() {
    return kept.size;
  },
};
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), {
    localStorage,
    setTimeout,
    clearTimeout,
    location: { pathname: '/shot', search: '' },
  }),
  localStorage,
  fetch: async () => Response.json({ ok: true }),
});

let DEFAULT_DAY_TOOL_CACHE: typeof import('../../lib/play/settings').DEFAULT_DAY_TOOL_CACHE;
let DEFAULT_SCENE_TOOL_CACHE: typeof import('../../lib/play/settings').DEFAULT_SCENE_TOOL_CACHE;
let cache: typeof import('../../lib/settings/cache');
let scripts: typeof import('../../lib/day/scene-script-store-client');
let saveDayAsShort: typeof import('../../lib/day/scene-links').saveDayAsShort;
let editedScript: typeof import('../../lib/day/script-edit').editedScript;
let parseScript: typeof import('../../lib/script/parse').parseScript;
let SceneVersionChoice: typeof import('./SceneVersionChoice').default;
before(async () => {
  ({ DEFAULT_DAY_TOOL_CACHE, DEFAULT_SCENE_TOOL_CACHE } = await import('../../lib/play/settings'));
  cache = await import('../../lib/settings/cache');
  scripts = await import('../../lib/day/scene-script-store-client');
  ({ saveDayAsShort } = await import('../../lib/day/scene-links'));
  ({ editedScript } = await import('../../lib/day/script-edit'));
  ({ parseScript } = await import('../../lib/script/parse'));
  ({ default: SceneVersionChoice } = await import('./SceneVersionChoice'));
});

const day = (morning: Record<string, string> = {}) =>
  ({
    ...DEFAULT_DAY_TOOL_CACHE,
    dayLength: 2,
    slots: [
      {
        id: 'morning',
        label: 'Morning',
        location: 'harbour',
        sceneHints: 'she walks\nalong the wall',
        line: 'Hello  there.',
        ...morning,
      },
      { id: 'night', label: 'Night', location: 'kitchen, warm light' },
    ],
  }) as never as DayToolCache;
const shots = () => cache.loadToolSettings('scene', DEFAULT_SCENE_TOOL_CACHE).scenes ?? [];
const script = (id: string) =>
  scripts.loadSceneScriptStore().scripts.find(entry => entry.id === id)!;
/** The page as it is now, its text alone. */
const page = () =>
  renderToStaticMarkup(
    <SceneVersionChoice scenes={shots().filter(scene => scene.pendingEdit)} onChoose={() => {}} />
  );
const said = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/scene-version-script-(\w+)"[^>]*>(.*?)<\/p>/g)].map(([, key, text]) => [
      key,
      text!.replace(/<[^>]*>/g, ''),
    ])
  );

/** Changed in the script (there) and on the card (here), then the card saved into the script. */
function both(there: Array<[string, string]>, here: Record<string, string>) {
  const made = saveDayAsShort({ day: day(), castId: 'bea', leadName: 'Bea' });
  assert.ok('link' in made);
  const now = script(made.scriptId);
  const source = there.reduce((text, [was, next]) => {
    assert.ok(text.includes(was), was);
    return text.replace(was, next);
  }, now.source);
  // As Script saves it: the shots planned for a scene go with it.
  const edited = editedScript(now, parseScript(now.source), source, {
    parse: parseScript,
    madeSceneIds: new Set(shots().map(scene => scene.id)),
    now: now.updatedAt + 1000,
  });
  scripts.applySceneScriptsPatch({ scripts: [edited.script] });
  const again = saveDayAsShort({ day: day(here), castId: 'bea', leadName: 'Bea', link: made.link });
  assert.ok('link' in again);
}

describe('Two versions, with what the script says now', () => {
  beforeEach(() => {
    kept.clear();
    cache.invalidateSettingsCache();
    cache.saveToolSettings('scene', { ...DEFAULT_SCENE_TOOL_CACHE, scenes: [] });
  });

  it('the same field changed in both: the script’s words are there before the choice', () => {
    both([['she walks along the wall', 'she swims out']], { sceneHints: 'she sits down' });
    assert.deepEqual(said(page()), { beat: 'In the script now: she swims out' });
  });

  it('another field changed there as well: that one too, though the two versions agree on it', () => {
    both(
      [
        ['she walks along the wall', 'she swims out'],
        ['Hello there.', 'Wait for me.'],
      ],
      { sceneHints: 'she sits down' }
    );
    const html = page();
    assert.deepEqual(said(html), {
      beat: 'In the script now: she swims out',
      line: 'In the script now: Wait for me.',
    });
    assert.match(html, /scene-version-row-line"[^>]*tint-warning/, 'marked');
  });

  it('the place changed there, her line taken out there', () => {
    both(
      [
        ['EXT. HARBOUR - MORNING', 'EXT. OLD HARBOUR - MORNING'],
        ['BEA\nHello there.', ''],
      ],
      { location: 'station', line: 'Good morning.' }
    );
    assert.deepEqual(said(page()), {
      place: 'In the script now: EXT. OLD HARBOUR - MORNING',
      line: 'In the script now: nothing',
    });
  });

  it('the script as the Shot has it: nothing more is said', () => {
    both([], {});
    const [morning, night] = shots();
    for (const scene of [morning!, night!]) {
      const pendingEdit = { slot: scene.slot, baseRev: 0, at: Date.now(), from: 'short' as const };
      const html = renderToStaticMarkup(
        <SceneVersionChoice scenes={[{ ...scene, pendingEdit }]} onChoose={() => {}} />
      );
      assert.match(html, /Two versions of/);
      assert.deepEqual(said(html), {}, scene.fromDaySlot);
    }
  });
});
