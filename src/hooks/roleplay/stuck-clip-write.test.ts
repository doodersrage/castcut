/**
 * Retry for a Story clip left at "writing" (#754).
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { RoleplayStoryBeat } from '../../lib/story/roleplay';

const beat = (extra: Partial<RoleplayStoryBeat> = {}): RoleplayStoryBeat => ({
  id: 'b1',
  at: 1000,
  title: 'Hallway',
  blurb: 'A quiet pause.',
  prompt: 'portrait',
  stillStatus: 'completed',
  clipStatus: 'writing',
  ...extra,
});

describe('stuck clip writing Retry (#754)', () => {
  afterEach(async () => {
    const mod = (await import('./story-beat-edit')) as {
      forgetClipsWrittenHereForTest?: () => void;
    };
    mod.forgetClipsWrittenHereForTest?.();
  });

  it('offers Retry only when clip is writing with no promptId and not written by this tab', async () => {
    const mod = (await import('./story-beat-edit')) as {
      canRetryStuckClipWrite?: (b: RoleplayStoryBeat) => boolean;
      noteClipWrittenHere?: (b: Pick<RoleplayStoryBeat, 'id' | 'at'>) => void;
      clipWriteEnded?: (b: Pick<RoleplayStoryBeat, 'id' | 'at'>) => void;
    };
    assert.equal(typeof mod.canRetryStuckClipWrite, 'function');
    assert.equal(mod.canRetryStuckClipWrite!(beat()), true);
    assert.equal(mod.canRetryStuckClipWrite!(beat({ clipPromptId: 'job-1' })), false);
    assert.equal(mod.canRetryStuckClipWrite!(beat({ clipStatus: 'running' })), false);

    mod.noteClipWrittenHere!(beat());
    assert.equal(mod.canRetryStuckClipWrite!(beat()), false);

    mod.clipWriteEnded!(beat());
    assert.equal(mod.canRetryStuckClipWrite!(beat()), true);
  });

  it('checks navigator.locks when available and reports unknown without it', async () => {
    const mod = (await import('./story-beat-edit')) as {
      isAnotherTabWritingClip?: (key: string) => Promise<'locked' | 'free' | 'unknown'>;
    };
    assert.equal(typeof mod.isAnotherTabWritingClip, 'function');

    const orig = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {},
      });
      assert.equal(await mod.isAnotherTabWritingClip!('b1:1000'), 'unknown');

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          locks: {
            query: async () => ({ held: [] }),
          },
        },
      });
      assert.equal(await mod.isAnotherTabWritingClip!('b1:1000'), 'free');

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          locks: {
            query: async () => ({ held: [{ name: 'castcut-clip-write:b1:1000' }] }),
          },
        },
      });
      assert.equal(await mod.isAnotherTabWritingClip!('b1:1000'), 'locked');
    } finally {
      if (orig) Object.defineProperty(globalThis, 'navigator', orig);
    }
  });

  it('withClipWriteLock holds the lock while writing and releases it on throw (#754)', async () => {
    const mod = (await import('./story-beat-edit')) as {
      withClipWriteLock: <T>(key: string, work: () => Promise<T>) => Promise<T>;
      isAnotherTabWritingClip: (key: string) => Promise<'locked' | 'free' | 'unknown'>;
    };
    const held = new Set<string>();
    const orig = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    try {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          locks: {
            query: async () => ({ held: [...held].map(name => ({ name })) }),
            request: async (name: string, _opts: unknown, fn: () => Promise<unknown>) => {
              held.add(name);
              try {
                return await fn();
              } finally {
                held.delete(name);
              }
            },
          },
        },
      });
      assert.equal(await mod.isAnotherTabWritingClip('b1:1000'), 'free');
      await assert.rejects(
        () =>
          mod.withClipWriteLock('b1:1000', async () => {
            assert.equal(await mod.isAnotherTabWritingClip('b1:1000'), 'locked');
            throw new Error('boom');
          }),
        /boom/
      );
      assert.equal(await mod.isAnotherTabWritingClip('b1:1000'), 'free');
    } finally {
      if (orig) Object.defineProperty(globalThis, 'navigator', orig);
    }
  });

  // With the runtime's own locks: the stand-in above lets everyone in.
  it('a send never waits for another on the same scene that has not answered (#754)', async () => {
    const { withClipWriteLock, isAnotherTabWritingClip } = await import('./story-beat-edit');
    let answer = () => {};
    const first = withClipWriteLock('b9:1', () => new Promise<void>(done => (answer = done)));
    const second = await Promise.race([
      withClipWriteLock('b9:1', async () => 'sent'),
      new Promise(done => setTimeout(() => done('waited'), 1000)),
    ]);
    assert.equal(second, 'sent');
    assert.equal(await isAnotherTabWritingClip('b9:1'), 'locked', 'the first is still writing');
    answer();
    await first;
    assert.equal(await isAnotherTabWritingClip('b9:1'), 'free');
  });

  it('no lock to be had: the clip is made once, without one (#754)', async () => {
    const { withClipWriteLock } = await import('./story-beat-edit');
    const orig = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { locks: { request: async () => Promise.reject(new Error('not allowed')) } },
    });
    try {
      let made = 0;
      assert.equal(await withClipWriteLock('b9:2', async () => ++made), 1);
      assert.equal(made, 1);
    } finally {
      if (orig) Object.defineProperty(globalThis, 'navigator', orig);
    }
  });
});
