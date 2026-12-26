/**
 * The server refuses an upload because of the picture it is made from: the step stops with the
 * server's words and the Cast (or the try-on) keeps the picture it has. ComfyUI being off is no
 * such thing: a plate is still saved then. Every upload says where its picture was read from.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as isolate from '../edit/isolate-subject';
import { resetBrowserStorageCache } from '../storage/browser-storage';

const real = { ...isolate };
delete (real as { default?: unknown }).default;
mock.module('../edit/isolate-subject', {
  namedExports: {
    ...real,
    isolateSubjectOnWhite: async (source: Blob) =>
      new File([source, 'cut'], 'plate-cutout.png', { type: 'image/png' }),
  },
});
let marksAsked = 0;
mock.module('./marks-check-client', {
  namedExports: {
    checkStillMarks: async () => {
      marksAsked += 1;
      return { reading: { glasses: false, tattoos: [] } };
    },
  },
});

const PICTURE = '/api/comfyui/view?filename=a-still.png&type=output';
const OLD = '/api/gallery/media/the-old-plate';
const HELD = "This picture can't be used: the adult check hasn't passed the picture it is made from.";
const UNCHECKED = "Couldn't check the picture this is made from. Try again.";
const REFUSED = {
  withheld: () => Response.json({ error: HELD, sourceRefused: 'held' }, { status: 409 }),
  'not to be checked': () =>
    Response.json({ error: UNCHECKED, sourceRefused: 'unchecked' }, { status: 503 }),
};
const WORDS = { withheld: HELD, 'not to be checked': UNCHECKED };
const off = () => Response.json({ error: 'ComfyUI is off.' }, { status: 502 });
const taken = () => Response.json({ name: 'uploaded.png', type: 'input' });

let answers: (() => Response)[] = [];
let sources: (string | null)[] = [];
let kept: (string | null)[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  answers = [];
  sources = [];
  kept = [];
  marksAsked = 0;
  const storage = new Map<string, string>();
  const store = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage: store, sessionStorage: store, dispatchEvent: () => true },
  });
  resetBrowserStorageCache();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('/api/comfyui/upload')) {
      const body = init!.body;
      sources.push(
        body instanceof FormData
          ? (body.get('sourceUrl') as string | null)
          : ((JSON.parse(String(body)) as { sourceUrl?: string }).sourceUrl ?? null)
      );
      return (answers.shift() ?? taken)();
    }
    if (url.startsWith('/api/gallery/media/persist')) {
      kept.push((init!.body as FormData).get('madeFromUrl') as string | null);
      return Response.json({ originalUrl: '/api/gallery/media/kept' });
    }
    if (url.startsWith('/api/comfyui/view') || url === OLD) {
      return new Response('a picture', { headers: { 'content-type': 'image/png' } });
    }
    return new Response('none', { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Reflect.deleteProperty(globalThis, 'window');
});

/** A Cast with a plate of its own. */
async function cast() {
  const os = await import('../character/os');
  const { assignOutfitPlateToCastAndFitting } = await import('../look/outfit-plate');
  const record = os.createBlankCharacter('Made-up');
  os.upsertCharacter(record);
  assignOutfitPlateToCastAndFitting({
    characterId: record.id,
    imageUrl: OLD,
    filename: 'old.png',
    isolated: true,
    syncFace: true,
  });
  const now = () => JSON.stringify(os.getCharacter(record.id));
  return { id: record.id, now, before: now() };
}
const apply = async (characterId: string, more: object = {}) =>
  (await import('../look/outfit-plate')).applyCastLookPlateFromSource({
    characterId,
    imageUrl: PICTURE,
    filename: 'a-still.png',
    ...more,
  });

describe('an upload the server refuses because of the picture it is made from', () => {
  for (const why of ['withheld', 'not to be checked'] as const) {
    it(`a new Cast plate, its picture ${why}: the Cast keeps its plate, with the server's words`, async () => {
      const { id, now, before } = await cast();
      answers = [REFUSED[why]];
      await assert.rejects(apply(id), { message: WORDS[why] });
      assert.equal(now(), before);
      assert.deepEqual(kept, []);
    });

    it(`refused at the cut-out, its picture ${why}: the same`, async () => {
      const { id, now, before } = await cast();
      answers = [taken, REFUSED[why]];
      await assert.rejects(apply(id), { message: WORDS[why] });
      assert.equal(now(), before);
      assert.deepEqual(kept, []);
    });

    it(`Prepare plate, its picture ${why}: nothing is sent, and it isn't said that ComfyUI may be off`, async () => {
      const { id, now, before } = await cast();
      const { prepareCastPlate } = await import('./plate-prepare');
      let sent = 0;
      answers = [REFUSED[why]];
      await assert.rejects(
        prepareCastPlate({
          characterId: id,
          plate: { imageUrl: OLD, filename: '' },
          options: { stand: false, baseLayer: true, whiteBackground: false },
          sendComfyUi: async () => void (sent += 1),
        }),
        { message: WORDS[why] }
      );
      assert.equal(sent, 0);
      assert.equal(now(), before);
    });

    it(`Outfit's marks repair, its picture ${why}: the try-on stays, the reason is said, once`, async () => {
      const { useFittingMarksCheck } = await import('../../hooks/fitting-room/useFittingMarksCheck');
      const said: string[] = [];
      let sent = 0;
      let cards = [{ promptId: 'a-job', imageUrl: PICTURE }];
      let check: ReturnType<typeof useFittingMarksCheck>;
      const Page = () => {
        check = useFittingMarksCheck(
          {
            character: { marks: [{ what: 'thin round glasses', where: 'face' }] },
            shared: { model: 'qwen-image-edit-2511' },
            actions: { sendComfyUi: async () => void (sent += 1) },
            setSaveStatus: (text: string) => said.push(text),
          } as never,
          update => {
            cards = update(cards as never) as never;
          }
        );
        return null;
      };
      renderToStaticMarkup(createElement(Page));
      answers = [REFUSED[why]];
      check!({ promptId: 'a-job', imageUrl: PICTURE, outfit: 'a coat' });
      for (let i = 0; i < 200 && !said.some(line => line.includes(WORDS[why])); i += 1) {
        await new Promise(done => setTimeout(done, 5));
      }
      assert.ok(said.at(-1)!.includes(WORDS[why]), said.join(' | '));
      assert.doesNotMatch(said.join(' '), /look right/);
      assert.equal(said.filter(line => /repairing/.test(line)).length, 1, 'no second pass');
      assert.equal(marksAsked, 1);
      assert.equal(sent, 0);
      assert.equal(cards[0]!.imageUrl, PICTURE);
    });
  }

  it('ComfyUI is off: the plate is saved all the same', async () => {
    const { id, now, before } = await cast();
    answers = [off, off];
    const { isolated } = await apply(id);
    assert.equal(isolated, true);
    assert.notEqual(now(), before);
  });

  it('both uploads and the kept plate name the picture that was read', async () => {
    const { id } = await cast();
    await apply(id);
    assert.deepEqual(sources, [PICTURE, PICTURE]);
    assert.deepEqual(kept, [PICTURE]);
  });

  it('an own photo names none', async () => {
    const { id } = await cast();
    await apply(id, { imageUrl: undefined, file: new File(['mine'], 'me.png', { type: 'image/png' }) });
    assert.deepEqual(sources, [null, null]);
  });

  it('another photo picked while the old address is still set: the old address is not named', async () => {
    const { id } = await cast();
    await apply(id, { file: new File(['mine'], 'me.png', { type: 'image/png' }) });
    assert.deepEqual(sources, [null, null]);
    assert.deepEqual(kept, [null]);
  });
});
