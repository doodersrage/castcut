/**
 * #626: with a full Cast a new Story gets no Cast of its own, and its stills and clips were queued
 * with the active Cast's face. Now nothing is queued, Story says why, and the text is kept. A Story
 * whose Cast is here still queues with its own face, full or not.
 */
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { UseRoleplayBeatQueueOptions } from './useRoleplayBeatQueueCore';
import {
  castFullMessage,
  loadCharacters,
  MAX_CHARACTERS,
  saveCharacters,
  type CharacterRecord,
} from '../../lib/character/os';
import { DEFAULT_ROLEPLAY_TOOL_CACHE, type RoleplayToolCache } from '../../lib/play/settings';
import {
  DEFAULT_SHARED_SETTINGS,
  loadSettingsCache,
  saveSharedSettings,
} from '../../lib/settings/cache';
import { resetBrowserStorageCache } from '../../lib/storage/browser-storage';
import type { RoleplayStoryBeat } from '../../lib/story/roleplay';

let useRoleplayBeatQueue: typeof import('../useRoleplayBeatQueue').useRoleplayBeatQueue;
before(async () => {
  ({ useRoleplayBeatQueue } = await import('../useRoleplayBeatQueue'));
});

const realFetch = globalThis.fetch;
const realWindow = globalThis.window;
beforeEach(() => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      location: { origin: 'http://127.0.0.1', href: 'http://127.0.0.1/' },
      dispatchEvent: () => true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      setTimeout,
      clearTimeout,
    },
  });
  resetBrowserStorageCache();
  globalThis.fetch = (async (input: string | URL | Request) =>
    String(input).includes('/api/video-prompt')
      ? Response.json({ prompt: 'She turns her head.' })
      : String(input).includes('manifest')
        ? Response.json({})
        : Response.json({ error: 'not here' }, { status: 503 })) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: realWindow });
  resetBrowserStorageCache();
});

const withFace = (id: string, name: string): CharacterRecord => ({
  id,
  name,
  version: 1,
  updatedAt: 1,
  ipAdapter: { imageFilename: `${id}-face.png`, imageUrl: `/${id}-face.png` },
});
const JUNE = 'char-rp-roleplay-1';
const beat = {
  id: 'b1',
  at: 1,
  title: 'On the balcony',
  blurb: 'She waters the plants and looks over the street.',
} as RoleplayStoryBeat;
const written = { ...beat, prompt: 'A woman in a green coat waters plants on a balcony.' };
const drawn = {
  ...written,
  imageUrl: '/api/comfyui/view?filename=still.png&type=output',
  stillStatus: 'completed',
} as RoleplayStoryBeat;

/** Story on June's session, with her own reference photo, while Person 0 is the active Cast. */
async function story(
  cast: CharacterRecord[],
  scene: RoleplayStoryBeat,
  act: (queue: ReturnType<typeof useRoleplayBeatQueue>, tool: RoleplayToolCache) => Promise<unknown>
) {
  saveCharacters(cast);
  const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: 'cast-0' };
  saveSharedSettings({ ...loadSettingsCache().shared, activeCharacterId: 'cast-0' });
  let tool = {
    ...DEFAULT_ROLEPLAY_TOOL_CACHE,
    activeSessionId: 'roleplay-1',
    characterName: 'June',
    bio: { name: 'June', look: 'ink coat', personality: 'Dry.' },
    referenceImageFilename: 'june-face.png',
    referenceImageUrl: '/june-face.png',
    playAs: 'cast',
    story: [scene],
  } as unknown as RoleplayToolCache;
  const storyRef = { current: [scene] };
  const sent: Array<{ characterId?: string; queueParamsBase?: Record<string, unknown> }> = [];
  const errors: Array<string | null> = [];
  const options = {
    actions: {
      finalizePrompt: async (prompt: string) => prompt,
      sendComfyUi: async (_p: string, _n: unknown, _s: unknown, job: (typeof sent)[number]) => {
        sent.push(job);
        return `job-${sent.length}`;
      },
    },
    shared,
    toolSettings: tool,
    updateToolSettings: (patch: Partial<RoleplayToolCache>) => {
      tool = { ...tool, ...patch };
      if (patch.story) storyRef.current = patch.story;
    },
    storyRef,
    playAs: 'cast',
    content: 'pg13',
    adult: false,
    companions: [],
    referenceImageUrl: '',
    beatOutput: 'still',
    autoQueue: true,
    setError: (error: string | null) => errors.push(error),
  } as unknown as UseRoleplayBeatQueueOptions;
  let queue: ReturnType<typeof useRoleplayBeatQueue> | undefined;
  function Probe() {
    queue = useRoleplayBeatQueue(options);
    return null;
  }
  renderToStaticMarkup(<Probe />);
  await act(queue!, tool);
  return { sent, error: errors.findLast(Boolean) ?? null, scene: storyRef.current[0]! };
}

const others = Array.from({ length: MAX_CHARACTERS }, (_, n) =>
  withFace(`cast-${n}`, `Person ${n}`)
);
const withJune = [...others.slice(1), withFace(JUNE, 'June')];
const ways = {
  'a new scene': [
    beat,
    (queue, tool) =>
      queue.commitStill({ prompt: written.prompt } as never, beat, tool.bio!, [beat], {
        liveStory: true,
      }),
  ],
  'Queue still': [written, queue => queue.queueBeat(written)],
  'a still again': [drawn, queue => queue.queueBeat(drawn, { retry: true })],
  Animate: [drawn, queue => queue.queueBeatMotion(drawn)],
  'close-ups': [drawn, queue => queue.addStoryCloseUps(drawn)],
} satisfies Record<string, [RoleplayStoryBeat, Parameters<typeof story>[2]]>;

describe('a new Story when the Cast is full (#626)', () => {
  for (const [name, [scene, act]] of Object.entries(ways)) {
    it(`${name}: nothing is queued, Story says why, the text is kept`, async () => {
      const got = await story(others, scene, act);
      assert.deepEqual(got.sent, []);
      assert.equal(got.error, castFullMessage('June'));
      assert.ok(got.scene.prompt?.includes(written.prompt));
      assert.notEqual(got.scene.stillStatus, 'writing');
      assert.equal(got.scene.imageUrl, scene.imageUrl);
      assert.equal(loadCharacters().length, MAX_CHARACTERS);
    });
  }
});

describe('a Story whose Cast is here queues with its own face', () => {
  for (const name of ['a new scene', 'Queue still', 'a still again', 'Animate'] as const) {
    const [scene, act] = ways[name];
    it(`${name}, the Cast full`, async () => {
      const got = await story([others[0]!, ...withJune.slice(1)], scene, act);
      assert.equal(got.error, null);
      assert.equal(got.sent.length, 1);
      assert.equal(got.sent[0]!.characterId, JUNE);
      assert.match(JSON.stringify(got.sent[0]!.queueParamsBase), /roleplay-1-face\.png/);
      assert.doesNotMatch(JSON.stringify(got.sent[0]), /cast-0-face\.png/);
    });
  }

  it('a new Story with room gets its Cast, as before', async () => {
    const [scene, act] = ways['Queue still'];
    const got = await story(others.slice(0, 3), scene, act);
    assert.equal(got.sent[0]?.characterId, JUNE);
    assert.equal(loadCharacters().length, 4);
  });
});
