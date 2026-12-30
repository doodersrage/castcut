import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { installSyncTestBrowser, settleSync } from '../storage/sync-test-browser';

/**
 * #512: opening Cut on a 71-shot film whose takes had landed with no page open. Each take the page
 * files or finishes sends the Gallery, and each send asked /api/health for itself whether the server
 * keeps storage — dozens of the same question in one second, past the 120 a minute one page may
 * ask. A refused answer read as "no storage", so that send was dropped without a word. The sends
 * themselves, each the whole Gallery, would have gone past the same limit: one goes at a time, and
 * one more after it for whatever changed meanwhile.
 *
 * The real modules, in a stand-in browser: made-up takes only.
 */

const server = installSyncTestBrowser();
after(() => server.restore());

let asked = 0;
const answered = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input).startsWith('/api/health')) asked += 1;
  return answered(input, init);
}) as typeof fetch;

describe('many takes landing at once ask the server’s health once (#512)', () => {
  it('142 takes finishing together: one question, and the Gallery is sent with all of them', async () => {
    const { setGalleryCache } = await import('./db-store');
    const { updateComfyGalleryByPromptId } = await import('./comfyui-gallery');
    const { markSettingsSyncedWithServer } = await import('../settings/push-flush');
    await import('./server-sync');
    markSettingsSyncedWithServer();
    const ids = Array.from({ length: 142 }, (_, i) => `take-${i}`);
    setGalleryCache(
      ids.map(id => ({
        id,
        promptId: id,
        prompt: 'a still',
        comfyUrl: 'http://127.0.0.1:27942',
        status: 'running' as const,
        queuedAt: 1_700_000_000_000,
        images: [],
      }))
    );
    asked = 0;
    for (const id of ids) {
      updateComfyGalleryByPromptId(id, { status: 'completed', completedAt: 1_700_000_000_001 });
    }
    await settleSync();
    await settleSync();
    assert.equal(asked, 1, 'one question for them all');
    const posts = server.posts.filter(post => post.namespace === 'comfy-gallery');
    assert.ok(posts.length >= 1 && posts.length <= 2, `${posts.length} sends of the Gallery`);
    const entries = posts.at(-1)?.data as Array<{ status: string }> | undefined;
    assert.equal(entries?.length, ids.length);
    assert.ok(entries?.every(entry => entry.status === 'completed'));
  });
});
