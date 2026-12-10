/**
 * The Queue page's Active and Failed rows: a take the Gallery hides (held, withheld, unchecked,
 * or made from such a take) keeps its row — status, progress, Cancel, Retry — but none of its
 * prompt or pictures; Recent leaves it out. The buttons act on the take as stored.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { ComfyGalleryEntry } from '../gallery/comfyui-gallery-entry';
import type { GalleryAdultCheckState } from '../gallery/adult-check';
import { galleryJobOutcome } from '../gallery/stalled-recovery';
import { queueJobLists } from './queue-lists';

function entry(
  id: string,
  status: ComfyGalleryEntry['status'],
  state?: GalleryAdultCheckState,
  extra: Partial<ComfyGalleryEntry> = {}
): ComfyGalleryEntry {
  return {
    id,
    promptId: `p-${id}`,
    clientId: `c-${id}`,
    prompt: `Secret words for ${id}`,
    negativePrompt: `Secret negative for ${id}`,
    comfyUrl: 'http://127.0.0.1:27942',
    status,
    statusMessage: status === 'error' ? 'Out of memory' : undefined,
    queuedAt: 1000,
    progressValue: 3,
    progressMax: 10,
    model: 'engine.safetensors',
    characterId: 'cast-1',
    images: [{ filename: `${id}.png`, subfolder: '', type: 'output' }],
    ...(state ? { adultCheck: { state, at: 1 } } : {}),
    ...extra,
  } as ComfyGalleryEntry;
}

const noWords = (value: unknown) => !JSON.stringify(value).includes('Secret');

describe('Queue page lists and the adult check', () => {
  it('a held or withheld take waiting, rendering or failed shows no prompt or pictures', () => {
    const gallery = [
      entry('open', 'running'),
      entry('held', 'pending', 'pending'),
      entry('gone', 'running', 'withheld'),
      entry('heldFail', 'error', 'pending'),
      entry('openFail', 'error'),
      entry('done', 'completed'),
      entry('heldDone', 'completed', 'withheld'),
    ];
    const lists = queueJobLists(gallery);

    assert.deepEqual(
      lists.pending.map(job => job.id),
      ['open', 'held', 'gone'],
      'every take in flight keeps its row'
    );
    assert.deepEqual(
      lists.failed.map(job => job.id),
      ['heldFail', 'openFail']
    );
    assert.deepEqual(
      lists.recent.map(job => job.id),
      ['done']
    );

    for (const job of [...lists.pending, ...lists.failed]) {
      const hidden = job.id === 'held' || job.id === 'gone' || job.id === 'heldFail';
      if (!hidden) {
        assert.equal(job.prompt, `Secret words for ${job.id}`);
        assert.equal(job.adultHidden, undefined);
        continue;
      }
      assert.equal(job.adultHidden, true, `${job.id}: marked hidden`);
      assert.equal(job.prompt, '', `${job.id}: no prompt`);
      assert.deepEqual(job.images, [], `${job.id}: no pictures`);
      assert.ok(noWords(job), `${job.id}: no words of it anywhere`);
      // What the row's status line, progress and Cancel need is still there.
      assert.equal(job.promptId, `p-${job.id}`);
      assert.equal(job.comfyUrl, 'http://127.0.0.1:27942');
      assert.equal(job.progressValue, 3);
    }
    assert.equal(lists.failed[0]?.statusMessage, 'Failed', 'that it failed is still said');
    assert.equal(lists.failed[1]?.statusMessage, 'Out of memory', 'an open take keeps the reason');
  });

  it('a take the check could not read (unchecked, or withheld as unchecked) is hidden waiting and failed', () => {
    const couldNot = { state: 'withheld', at: 1, cause: 'unchecked' } as const;
    const gallery = [
      entry('legacyWait', 'pending', 'unchecked'),
      entry('legacyFail', 'error', 'unchecked'),
      entry('couldNotWait', 'running', undefined, { adultCheck: couldNot }),
      entry('couldNotFail', 'error', undefined, { adultCheck: couldNot }),
      entry('couldNotDone', 'completed', undefined, { adultCheck: couldNot }),
    ];
    const lists = queueJobLists(gallery as ComfyGalleryEntry[]);
    assert.deepEqual(
      lists.pending.map(job => job.id),
      ['legacyWait', 'couldNotWait']
    );
    assert.deepEqual(
      lists.failed.map(job => job.id),
      ['legacyFail', 'couldNotFail']
    );
    for (const job of [...lists.pending, ...lists.failed]) {
      assert.equal(job.adultHidden, true, `${job.id}: hidden`);
      assert.equal(job.prompt, '');
      assert.deepEqual(job.images, []);
      assert.ok(noWords(job), `${job.id}: no words of it`);
    }
    assert.deepEqual(lists.recent, [], 'not a recent output either');
  });

  it('a hidden row’s status line says only what became of it, never the engine’s own words', () => {
    // ComfyUI's error text can quote a node's inputs — the prompt among them.
    const leaky = 'Prompt outputs failed validation: CLIPTextEncode: Secret words for x too long';
    const gallery = [
      entry('heldFail', 'error', 'pending', { statusMessage: leaky }),
      entry('heldRun', 'running', 'withheld', { statusMessage: `Running: ${leaky}` }),
      entry('heldCancel', 'error', 'withheld', { statusMessage: 'Cancelled' }),
      entry('heldLost', 'error', 'withheld', {
        statusMessage: 'Job not found (engine restarted). Secret words for y',
      }),
      entry('heldLate', 'error', 'withheld', {
        statusMessage: 'Timed out waiting for ComfyUI on Secret words for z',
      }),
      entry('openFail', 'error', undefined, { statusMessage: leaky }),
    ];
    const lists = queueJobLists(gallery);
    const byId = new Map([...lists.pending, ...lists.failed].map(job => [job.id, job]));
    assert.equal(byId.get('heldFail')?.statusMessage, 'Failed');
    assert.equal(byId.get('heldRun')?.statusMessage, undefined);
    assert.equal(byId.get('heldCancel')?.statusMessage, 'Cancelled');
    assert.equal(byId.get('heldLost')?.statusMessage, 'Job not found');
    assert.equal(byId.get('heldLate')?.statusMessage, 'Timed out waiting for the engine');
    for (const id of ['heldFail', 'heldRun', 'heldCancel', 'heldLost', 'heldLate']) {
      assert.ok(noWords(byId.get(id)), `${id}: no words of it`);
    }
    // Each keeps its outcome (Retry all failed skips a cancel; lost and timed out say so).
    assert.equal(galleryJobOutcome(byId.get('heldCancel')!), 'cancelled');
    assert.equal(galleryJobOutcome(byId.get('heldLost')!), 'lost');
    assert.equal(galleryJobOutcome(byId.get('heldLate')!), 'timed-out');
    assert.equal(galleryJobOutcome(byId.get('heldFail')!), 'failed');
    // A take that isn't hidden keeps the engine's message.
    assert.equal(byId.get('openFail')?.statusMessage, leaky);
    // The fixes read the stored take's message (an out-of-memory error still offers its fix).
    assert.equal(lists.source(byId.get('heldFail')!)?.statusMessage, leaky);
  });

  it('a take made from a withheld take is hidden here as in the Gallery', () => {
    const gallery = [
      entry('parent', 'completed', 'withheld'),
      entry('child', 'running', undefined, { parentGalleryEntryId: 'parent' }),
      entry('childFail', 'error', undefined, { parentGalleryEntryId: 'parent' }),
    ];
    const lists = queueJobLists(gallery);
    assert.equal(lists.pending[0]?.adultHidden, true);
    assert.equal(lists.failed[0]?.adultHidden, true);
    assert.ok(noWords(lists.pending) && noWords(lists.failed));
  });

  it('Retry, Run next and the fixes get the take as stored, not the stripped row', () => {
    const held = entry('held', 'error', 'pending');
    const lists = queueJobLists([held]);
    const row = lists.failed[0]!;
    assert.equal(row.prompt, '');
    assert.equal(lists.source(row), held, 'the stored take, prompt and all');
    assert.equal(lists.source({ id: 'missing' }), null);
  });

  it('the Queue page builds its rows from these lists and shows no live preview of a hidden take', () => {
    const root = path.resolve(import.meta.dirname, '../../..');
    const hook = fs.readFileSync(path.join(root, 'src/hooks/useQueueToolOrchestration.ts'), 'utf8');
    assert.match(hook, /queueJobLists\(entries\)/);
    assert.doesNotMatch(
      hook,
      /entries\.filter\(entry => entry\.status === '(pending|error)'/,
      'Active and Failed are not taken from the gallery unfiltered'
    );
    const row = fs.readFileSync(path.join(root, 'src/components/queue/QueueActiveJobRow.tsx'), 'utf8');
    assert.match(row, /hidden \? null : getComfyLivePreviewUrl/);
    const sections = fs.readFileSync(
      path.join(root, 'src/components/queue/QueueToolSections.tsx'),
      'utf8'
    );
    assert.doesNotMatch(sections, /requeueComfyJobFromEntry\(entry\)/, 'Retry uses the stored take');
    assert.doesNotMatch(sections, /FailedJobFixButtons\s+entry=\{entry\}/);
  });
});
