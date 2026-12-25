/**
 * A starter film for a Cast you have already, whose own Short is put away (#777): that Short opens
 * as it was. No starter moments, no render by itself, no words, pictures or script changed, and one
 * sentence says so. On the real Short page, opened by the address the starter gives, with the app's
 * own watcher and the server's scripts and settings.
 */
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { act } from 'react';
import {
  dismissSystemTrayMessage,
  getSystemTrayMessages,
} from '../app/system-tray-messages';
import { getCharacter, loadCharacters, saveCharacters } from '../character/os';
import { DEFAULT_MOODBOARD_TOOL_CACHE } from '../play/settings';
import { loadToolSettings, saveToolSettings } from '../settings/cache';
import { scriptsCacheOf } from './scene-script-store';
import {
  clearLocalSceneScripts,
  loadSceneScriptStore,
  syncSceneScriptsWithServer,
} from './scene-script-store-client';
import { ada, bea, board, cid, goneQuiet, made, onShort, openAndWhole, picture, pickOnShort, putAwayWhole, reload, withTheApp, writtenShort } from './cast-pick-test-helper';

const NAME = 'Bea';
const NOTICE = `${NAME} already had a Short, so it was opened instead. The starter film was not made.`;
const said = () => getSystemTrayMessages().map(message => message.text);

type Scripts = typeof import('../../app/api/scene-scripts/route');
let scriptRoute: Scripts;
type Start = typeof import('../play/starter').startStarterPlayFilm;
let start: Start;
let asking: typeof import('../../components/play/startStarterFilmAsking').startStarterFilmAsking;

const wordsIn = (scripts: { id: string; castId?: string; shots?: { action?: string }[] }[], id: string) =>
  JSON.stringify(scripts.filter(script => script.castId === id).map(({ id, shots }) => [id, shots]));
const scriptsHere = (id: string) =>
  wordsIn(scriptsCacheOf(loadSceneScriptStore()).scripts as never, id);
async function scriptsOnServer(id: string) {
  const answer = await scriptRoute.GET(new Request('http://localhost/api/scene-scripts'));
  return wordsIn(((await answer.json()) as { scripts: never[] }).scripts, id);
}

/** Opens Short by an address, as the app's own link does. */
async function follow(href: string) {
  const { location } = window as unknown as { location: Record<string, string> };
  const go = (to: string) => {
    const url = new URL(to, 'http://localhost');
    Object.assign(location, { pathname: url.pathname, search: url.search, hash: '', href: url.href });
  };
  Object.assign(window, {
    history: { replaceState: (_state: unknown, _title: string, to: string) => go(to) },
  });
  go(href);
  await onShort();
  await goneQuiet();
}

/** Bea's Short is put away, Ada's is open; nothing of Short is on the page. */
async function beaPutAway(withPicture = true) {
  // (Moments of a mood of its own: a Look brings Everyday ones.)
  saveToolSettings('day', { ...board(), dayMood: 'sport', notes: '' });
  await writtenShort(bea, withPicture);
  await writtenShort(ada);
  await goneQuiet();
  await act(async () => void (await syncSceneScriptsWithServer()));
  putAwayWhole(bea, 'at the start');
}

describe('a starter film for a Cast whose own Short is put away', () => {
  withTheApp();
  beforeEach(async () => {
    ({ startStarterPlayFilm: start } = await import('../play/starter'));
    ({ startStarterFilmAsking: asking } = await import(
      '../../components/play/startStarterFilmAsking'
    ));
    scriptRoute = await import('../../app/api/scene-scripts/route');
    const { fetch } = globalThis;
    if (!Object.hasOwn(fetch, 'scripts'))
      globalThis.fetch = Object.assign(
        (async (input: string | URL, init?: RequestInit) => {
          const url = new URL(String(input), 'http://localhost');
          if (url.pathname !== '/api/scene-scripts') return fetch(input, init);
          const { body, headers, method = 'GET' } = init ?? {};
          return scriptRoute[method as 'GET'](new Request(url, { method, body, headers }));
        }) as typeof fetch,
        { scripts: true }
      );
    // The Look a starter leaves for Short travels in the tab's own storage.
    const kept = new Map<string, string>();
    Object.assign(window.sessionStorage, {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    });
    for (const { id } of getSystemTrayMessages()) dismissSystemTrayMessage(id);
    saveCharacters(
      loadCharacters().map(cast =>
        cast.id === bea ? { ...cast, name: NAME, descriptor: 'a tall sailor' } : cast
      )
    );
  });

  for (const withPicture of [true, false])
    for (const here of [true, false])
      it(`${withPicture ? 'with a picture' : 'words only'}, the script ${here ? 'in this browser' : 'on the server only'}: the Short opens as it was`, async () => {
        await beaPutAway(withPicture);
        const server = await scriptsOnServer(bea);
        assert.ok(server.includes(made.get(bea)!.script) && server.includes(made.get(bea)!.words[0]!));
        const browser = scriptsHere(bea);
        if (!here) clearLocalSceneScripts();

        let href = '';
        await act(async () => void ({ href } = start({ existingCharacterId: bea })));
        await follow(href);
        openAndWhole(bea, 'once the page is quiet');
        assert.equal(board().notes ?? '', '');
        putAwayWhole(ada, 'once the page is quiet');
        assert.equal(await scriptsOnServer(bea), server, 'the script on the server');
        if (here) assert.equal(scriptsHere(bea), browser, 'the script in this browser');
        assert.deepEqual(said(), [NOTICE]);

        await reload();
        openAndWhole(bea, 'after a reload');
        await pickOnShort(ada);
        openAndWhole(ada, 'opened again');
      });

  it('every moment pictured: no film is cut by itself', async () => {
    await writtenShort(bea);
    saveToolSettings('day', {
      ...board(),
      stills: [picture(`${bea}-morning`, 'morning'), picture(`${bea}-night`)],
    });
    made.get(bea)!.pictures = [`${bea}-morning`, `${bea}-night`];
    await writtenShort(ada);
    await goneQuiet();
    let href = '';
    await act(async () => void ({ href } = start({ existingCharacterId: bea })));
    await follow(href);
    openAndWhole(bea, 'once the page is quiet');
    assert.equal(href, `/day?character=${bea}`);
  });

  it('nothing is replaced: no question, and the mood board and the Cast stay as they are', async () => {
    await beaPutAway();
    const cast = JSON.stringify(getCharacter(bea));
    saveToolSettings('moodboard', { ...DEFAULT_MOODBOARD_TOOL_CACHE, instruction: 'soft light' });
    let opened: string | null = null;
    await act(async () => {
      // (There is no page here to draw a question on: asking one fails.)
      void asking({ existingCharacterId: bea }).then(
        result => (opened = result?.characterId ?? ''),
        () => (opened = 'asked')
      );
      await new Promise(done => setTimeout(done, 50));
    });
    assert.equal(opened, bea, 'opened without a question');
    const mood = loadToolSettings('moodboard', DEFAULT_MOODBOARD_TOOL_CACHE);
    assert.equal(mood.instruction, 'soft light');
    assert.equal(JSON.stringify(getCharacter(bea)), cast);
  });

  it('said with Activity notifications off too', async () => {
    await beaPutAway();
    window.localStorage.setItem('comfy-app-toast-enabled-v1', '0');
    await act(async () => void start({ existingCharacterId: bea }));
    assert.deepEqual(said(), [NOTICE]);
  });

  // As before: a starter's own four moments, asked to render, and nothing said.
  for (const [who, input] of [
    ['a new Cast', { name: 'Nova' }],
    ['the open Cast', { existingCharacterId: ada }],
    ['a Cast with no Short', { existingCharacterId: cid }],
  ] as const)
    it(`${who}: the starter film is made as before`, async () => {
      await beaPutAway();
      let result = {} as ReturnType<Start>;
      await act(async () => void (result = start(input)));
      const query = new URLSearchParams(result.href.split('?')[1]);
      assert.deepEqual(
        [...query],
        [
          ['character', result.characterId],
          ['from', 'look'],
          ['starter', '1'],
          ['autoqueue', '1'],
        ]
      );
      assert.equal(board().slots?.filter(slot => slot.location?.trim()).length, 4);
      assert.equal(board().stillsCharacterId, result.characterId);
      assert.deepEqual(said(), []);
      putAwayWhole(bea, 'left alone');
    });
});
