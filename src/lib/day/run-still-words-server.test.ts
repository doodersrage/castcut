/**
 * A run's clip of a kept take it didn't make reads the still's words as the page does
 * (settings-parity A6b): the run's own record first, then the server's Gallery; never silently
 * without them.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import type { GalleryPromptRead } from '@/lib/sqlite/gallery';
import { RAPID_DUO_RECIPE_MARK } from '@/lib/prompt/recipe-mark';
import { serverStillWords, stillWordsMissedNote } from './run-still-words-server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });

const words = (
  read: (owner: string, promptId: string) => GalleryPromptRead,
  over: { takePrompts?: Record<string, string>; storageEnabled?: () => boolean } = {}
) =>
  serverStillWords({
    owner: 'u1',
    storageEnabled: () => true,
    read,
    ...over,
  });

describe('the still’s words for a run’s clip (A6b)', () => {
  it('the run’s own record wins: the Gallery is not read', () => {
    let reads = 0;
    const lookup = words(
      () => {
        reads += 1;
        return { prompt: 'from the Gallery' };
      },
      { takePrompts: { 'job-1': 'as the run queued it' } }
    );
    assert.equal(lookup.prompt('job-1'), 'as the run queued it');
    assert.equal(reads, 0);
    assert.equal(lookup.missed(), undefined);
  });

  it('a kept take made by hand: its words from the Gallery, read once', () => {
    const asked: Array<[string, string]> = [];
    const lookup = words((owner, promptId) => {
      asked.push([owner, promptId]);
      return { prompt: 'made by hand' };
    });
    assert.equal(lookup.prompt('job-hand'), 'made by hand');
    assert.equal(lookup.prompt('job-hand'), 'made by hand');
    assert.deepEqual(asked, [['u1', 'job-hand']]);
    assert.equal(lookup.missed(), undefined);
  });

  for (const [name, read, over, why] of [
    [
      'not on the server yet',
      (): GalleryPromptRead => ({ why: 'missing' }),
      {},
      'its Gallery entry isn’t on the server yet',
    ],
    [
      'held by the adult check',
      (): GalleryPromptRead => ({ why: 'held' }),
      {},
      'its Gallery entry is held by the adult check',
    ],
    [
      'a Gallery entry that can’t be read',
      (): GalleryPromptRead => ({ why: 'unreadable' }),
      {},
      'one of its Gallery entries couldn’t be read',
    ],
    [
      'server storage off',
      (): GalleryPromptRead => {
        throw new Error('never read');
      },
      { storageEnabled: () => false },
      'server storage is off, so the Gallery is only in the browser',
    ],
    [
      'the read throws',
      (): GalleryPromptRead => {
        throw new Error('database is locked');
      },
      {},
      'the Gallery couldn’t be read: database is locked',
    ],
  ] as const) {
    it(`no words (${name}): none, never a failure, and why`, () => {
      const lookup = words(read, over);
      assert.equal(lookup.prompt('job-hand'), undefined);
      assert.equal(lookup.missed(), why);
      assert.equal(
        stillWordsMissedNote(lookup.missed()!),
        `its clip engine and words were chosen without the still’s words (${why})`
      );
    });
  }
});

describe('a hand-made kept take’s clip engine: the run picks the page’s (A6b)', () => {
  const previousDataDir = process.env.PROMPT_DATA_DIR;
  let tempDir = '';
  beforeEach(async () => {
    const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
    closeStudioDb();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-still-words-'));
    process.env.PROMPT_DATA_DIR = tempDir;
  });
  afterEach(async () => {
    const { closeStudioDb } = await import('@/lib/sqlite/studio-db');
    closeStudioDb();
    if (previousDataDir === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  // Invented, non-explicit stills: an adult-mood two-person still (the duo recipe's mark) and a
  // clothed two-person one (read as one person without its words).
  const duo = `${RAPID_DUO_RECIPE_MARK} a woman and a man on the sofa, close together.`;
  const together = 'A woman and a man together at the kitchen table, both fully in frame, sharing coffee.';

  for (const [promptId, prompt, dayMood, video] of [
    ['job-duo', duo, 'intimate', { dayClips: 'ltx' as const }],
    ['job-pair', together, 'everyday', { dayClips: 'ltx' as const, ltxClothedSolo: false }],
  ] as const) {
    it(`${promptId}: the run’s engine is the page’s, from the same Gallery entry`, async () => {
      const { upsertGalleryEntries, readGalleryPromptByPromptId } = await import(
        '@/lib/sqlite/gallery'
      );
      const { dayClipEngineFor } = await import('./clip-engine');
      const entry = {
        id: `entry-${promptId}`,
        promptId,
        prompt,
        comfyUrl: '',
        status: 'completed' as const,
        queuedAt: 1,
        completedAt: 2,
        images: [],
      };
      upsertGalleryEntries('u1', [entry]);
      // The page: its Gallery entry's words (useDayEndPose.ts resolveDayClipEngine).
      const page = dayClipEngineFor({ stillPrompt: [entry].find(e => e.promptId === promptId)?.prompt, dayMood, video });
      // The run: no record of its own for a take made by hand — the server's Gallery.
      const lookup = serverStillWords({
        owner: 'u1',
        takePrompts: {},
        storageEnabled: () => true,
        read: readGalleryPromptByPromptId,
      });
      const run = dayClipEngineFor({ stillPrompt: lookup.prompt(promptId), dayMood, video });
      assert.equal(run, page);
      assert.notEqual(page, dayClipEngineFor({ stillPrompt: undefined, dayMood, video }), 'the words decide');
      assert.equal(lookup.missed(), undefined);
    });
  }
});
