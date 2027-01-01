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
});
