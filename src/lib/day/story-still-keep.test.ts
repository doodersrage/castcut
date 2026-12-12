import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it, mock } from 'node:test';

// Check and keep's page half (Story brief item 1, the owner's option 1): the new Gallery entry is
// added as a new take (never `restored`), held pending for the adult check — never passed.

type Added = { input: Record<string, unknown>; options: unknown };
const added: Added[] = [];
let answer: unknown = null;

let keepStoryStill: typeof import('./story-still-keep').keepStoryStill;

before(async () => {
  mock.module('../gallery/comfyui-gallery', {
    namedExports: {
      addComfyGalleryEntry: (input: Record<string, unknown>, options?: unknown) => {
        added.push({ input, options });
        return { id: input.id ?? 'made', promptId: input.promptId, ...input };
      },
    },
  });
  mock.module('../comfyui/settings', {
    namedExports: { loadComfyUiSettings: () => ({ apiUrl: 'http://127.0.0.1:8188' }) },
  });
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(answer), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  ({ keepStoryStill } = await import('./story-still-keep'));
});
after(() => mock.reset());
beforeEach(() => {
  added.length = 0;
});

const OLD = '11111111-2222-4333-8444-555555555555';
const NEW = '99999999-8888-4777-8666-555555555555';

describe('Check and keep adds the new entry held for the check', () => {
  it('a removed kept copy: a new entry, pending, never restored, on its new id', async () => {
    answer = {
      status: 'copied',
      id: NEW,
      originalUrl: `/api/gallery/media/${NEW}?variant=original`,
      originalPath: `gallery-media/_global/${NEW}/original`,
    };
    const result = await keepStoryStill({
      still: { url: `/api/gallery/media/${OLD}?variant=original` },
      castId: 'cast-a',
      now: 5,
    });
    assert.deepEqual(result, { checkingId: `story-still-${NEW}` });
    assert.equal(added.length, 1);
    const [{ input, options }] = added;
    assert.equal(input.id, NEW);
    assert.equal((input.adultCheck as { state?: string }).state, 'pending');
    assert.equal((options as { restored?: boolean } | undefined)?.restored, undefined);
    assert.doesNotMatch(JSON.stringify(input), new RegExp(OLD));
  });

  it('a ComfyUI file with no entry: an entry on the file, pending', async () => {
    answer = { status: 'comfy' };
    const result = await keepStoryStill({
      still: { url: '/api/comfyui/view?filename=s9.png&subfolder=&type=output', promptId: 'p9' },
      castId: 'cast-a',
      now: 5,
    });
    assert.ok('checkingId' in result && result.checkingId.startsWith('story-still-'));
    const [{ input, options }] = added;
    assert.equal((input.adultCheck as { state?: string }).state, 'pending');
    assert.equal((options as { restored?: boolean } | undefined)?.restored, undefined);
    assert.deepEqual(input.images, [{ filename: 's9.png', subfolder: '', type: 'output' }]);
  });

  it('an entry already there: waited on as it is, nothing added', async () => {
    answer = { status: 'in-gallery', promptId: 'p-live' };
    const result = await keepStoryStill({
      still: { url: `/api/gallery/media/${OLD}?variant=original` },
      castId: 'cast-a',
    });
    assert.deepEqual(result, { checkingId: 'p-live' });
    assert.equal(added.length, 0);
  });

  it('nothing left to keep: said, nothing added', async () => {
    answer = { status: 'missing' };
    const result = await keepStoryStill({
      still: { url: `/api/gallery/media/${OLD}?variant=original` },
      castId: 'cast-a',
    });
    assert.deepEqual(result, { outcome: 'missing' });
    assert.equal(added.length, 0);
  });
});
