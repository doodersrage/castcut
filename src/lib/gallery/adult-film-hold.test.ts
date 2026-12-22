/**
 * A film's hold follows its clips within one Gallery push (2026-12-09): nextAdultHeldRegister
 * matched a film's shots against the register as it was before the push, so a film pushed with
 * the clip that had just passed was held again by that clip's old record (released only by some
 * later push), and a film listed before a clip newly held in the same push was not held by it.
 * Films are now matched after the push's other entries are applied.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ComfyGalleryEntry } from './comfyui-gallery-entry';
import {
  adultHeldIndex,
  emptyAdultHeldRegister,
  nextAdultHeldRegister,
  nextAdultHeldRegisterWithAsks,
  type AdultHeldRegister,
  type GalleryAdultCheckState,
} from './adult-check';

const view = (name: string) => `/api/comfyui/view?filename=${name}&subfolder=&type=output`;

const clip = (name: string, state?: GalleryAdultCheckState): ComfyGalleryEntry =>
  ({
    id: `entry-${name}`,
    promptId: name,
    prompt: '',
    tool: 'scene',
    comfyUrl: 'http://comfy.test',
    status: 'completed',
    images: [{ filename: `${name}.mp4`, subfolder: '', type: 'output' }],
    queuedAt: 1,
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
  }) as ComfyGalleryEntry;

/**
 * A film cut from these clips. Its shots name each clip by address and entry id; `byAddress`:
 * by address only (an older film, or a shot relinked to a file), so only the register can match
 * them. No mark of its own.
 */
const film = (clips: string[], options: { byAddress?: boolean } = {}): ComfyGalleryEntry =>
  ({
    id: 'entry-film',
    promptId: 'film',
    prompt: '',
    tool: 'cut',
    derivedKind: 'film',
    comfyUrl: 'http://comfy.test',
    status: 'completed',
    images: [{ filename: 'film.mp4', subfolder: '', type: 'output' }],
    queuedAt: 2,
    cutRecipe: {
      shots: clips.map(name => ({
        url: view(`${name}.mp4`),
        ...(options.byAddress ? {} : { entryId: `entry-${name}` }),
      })),
    },
  }) as unknown as ComfyGalleryEntry;

/** The film's mark by every key a route asks by (entry, job, file); null when it may leave. */
const filmState = (register: AdultHeldRegister) => {
  const index = adultHeldIndex(register);
  const marks = [
    index.state({ entryId: 'entry-film' }),
    index.state({ promptId: 'film' }),
    index.state({ url: view('film.mp4') }),
  ];
  assert.ok(
    marks.every(mark => mark === marks[0]),
    `every key agrees (${marks.join(', ')})`
  );
  return marks[0];
};

describe('a film’s hold within one Gallery push', () => {
  for (const byAddress of [true, false]) {
    it(`(a) a film pushed with its clip that just passed is released in that push (shots by ${byAddress ? 'address only' : 'address and entry'})`, () => {
      const before = nextAdultHeldRegister(
        emptyAdultHeldRegister(),
        [clip('a', 'pending'), film(['a'], { byAddress })],
        10
      );
      assert.equal(filmState(before), 'pending', 'held while its clip is');
      // P3: the push only asks the server to release them; the page's word alone lifts nothing.
      const pushed = nextAdultHeldRegisterWithAsks(
        before,
        [film(['a'], { byAddress }), clip('a', 'passed')],
        20
      );
      assert.equal(filmState(pushed.register), 'pending', 'still held on the page’s word');
      assert.ok(pushed.asks.some(ask => ask.id === 'entry-a'), 'the server is asked about its clip');
      // The server's own check passes what it was asked about (stood in): its holds, and those
      // that followed them, come off.
      const lift = (result: typeof pushed) => {
        const asked = new Set(result.asks.map(ask => ask.id));
        return {
          ...result.register,
          entries: Object.fromEntries(
            Object.entries(result.register.entries).filter(
              ([id, record]) => !asked.has(id) && !asked.has(record.from ?? '')
            )
          ),
        };
      };
      const clipLifted = lift(pushed);
      // The film's own hold is not lifted with its clip's: the next push asks about the film,
      // and the server checks the film itself (it waits once more), then lets it go.
      const again = nextAdultHeldRegisterWithAsks(clipLifted, [film(['a'], { byAddress })], 30);
      assert.ok(again.asks.some(ask => ask.id === 'entry-film'), 'the server is asked about the film');
      const after = lift(again);
      assert.equal(filmState(after), null);
      assert.equal(after.entries['entry-film'], undefined);
    });
  }

  for (const state of ['pending', 'withheld'] as const) {
    for (const byAddress of [true, false]) {
      it(`(b) a film listed before its clip, newly ${state} in the same push, is held in that push (shots by ${byAddress ? 'address only' : 'address and entry'})`, () => {
        const before = nextAdultHeldRegister(
          emptyAdultHeldRegister(),
          [clip('a', 'passed'), film(['a'], { byAddress })],
          10
        );
        assert.equal(filmState(before), null, 'free while its clip is');
        const after = nextAdultHeldRegister(
          before,
          [film(['a'], { byAddress }), clip('a', state)],
          20
        );
        assert.equal(filmState(after), state);
      });
    }
  }

  for (const byAddress of [true, false]) {
    it(`(c) a film pushed alone while its clip is still held stays held (shots by ${byAddress ? 'address only' : 'address and entry'})`, () => {
      // The clip held first, then the film cut from it: no same-push ordering involved.
      const held = nextAdultHeldRegister(emptyAdultHeldRegister(), [clip('a', 'pending')], 5);
      const before = nextAdultHeldRegister(held, [film(['a'], { byAddress })], 10);
      assert.equal(filmState(before), 'pending');
      const after = nextAdultHeldRegister(before, [film(['a'], { byAddress })], 20);
      assert.equal(filmState(after), 'pending');
    });

    it(`(d) a film pushed with another of its clips that passed stays held by the one still held (shots by ${byAddress ? 'address only' : 'address and entry'})`, () => {
      const held = nextAdultHeldRegister(
        emptyAdultHeldRegister(),
        [clip('a', 'withheld'), clip('b', 'pending')],
        5
      );
      const before = nextAdultHeldRegister(held, [film(['a', 'b'], { byAddress })], 10);
      assert.equal(filmState(before), 'withheld', 'held by its clips');
      const after = nextAdultHeldRegister(before, [film(['a', 'b'], { byAddress }), clip('b', 'passed')], 20);
      assert.equal(filmState(after), 'withheld', 'still held by clip a');
    });
  }
});
