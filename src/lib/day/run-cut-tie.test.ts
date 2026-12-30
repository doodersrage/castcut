/**
 * The record of a shot a server run cuts from its moment's wide. The run is started and left to end
 * by its own service (run-service-server.ts); ComfyUI, the face finder and the picture check are
 * stand-ins, and the pictures are made up.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';
import {
  COMFY,
  MODES,
  TAKE,
  comfyFiles,
  graphs,
  leavesBy,
  picture,
  pictureCheckAnswers,
  setUpExits,
  userOf,
  view,
  withText,
  withholdTake,
  usableInApp,
  type Mode,
  type Who,
} from '../adult/copies-of-held-harness';

const EVERY_WAY = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
const APP = 'http://castcut.test';
const CAST = 'cast-1';
const FACE = 'her-face.png';

before(async () => {
  const locate = await import('../face/locate-server');
  mock.module('../face/locate-server', {
    namedExports: {
      ...locate,
      locateFacesInComfy: async () => [{ x: 100, y: 30, width: 40, height: 50 }],
    },
  });
});
setUpExits();

/** The settings a wide carries, which the cut's detail pass is built from. */
const WIDE_GRAPH = {
  '1': { class_type: 'LoadImage', inputs: { image: FACE } },
  '2': { class_type: 'VAELoader', inputs: {} },
  '3': {
    class_type: 'TextEncodeQwenImage21',
    inputs: { prompt: 'x', 'images.image_1': ['1', 0] },
  },
  '5': { class_type: 'RandomNoise', inputs: { noise_seed: 1 } },
  '6': { class_type: 'ManualSigmas', inputs: { sigmas: '1.0, 0.845148, 0.4, 0.0' } },
  '7': { class_type: 'SamplerCustomAdvanced', inputs: {} },
  '8': { class_type: 'SaveImage', inputs: { filename_prefix: 'Castcut' } },
};

/** The harness's ComfyUI, answering under the graph's own save node. */
function answersUnderSaveNode(): void {
  const comfy = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const answer = await comfy(input, init);
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    if (!pathname.startsWith('/history/') || !answer.ok) return answer;
    const id = decodeURIComponent(pathname.slice('/history/'.length));
    const body = (await answer.json()) as Record<string, { outputs: Record<string, unknown> }>;
    const made = body[id]?.outputs['9'];
    for (const [node, { class_type }] of Object.entries(
      (graphs.get(id) ?? {}) as Record<string, { class_type?: string }>
    ))
      if (made && class_type?.startsWith('Save')) body[id]!.outputs[node] = made;
    return Response.json(body);
  }) as typeof fetch;
}

/** A run of two Shots: the wide, kept already, and the one planned as a cut from it. */
async function runBundle() {
  const { DEFAULT_SHARED_SETTINGS, normalizeSharedSettingsInPlace } =
    await import('../settings/cache');
  const { loadComfyUiSettings } = await import('../comfyui/settings');
  const shared = { ...DEFAULT_SHARED_SETTINGS, activeCharacterId: CAST };
  normalizeSharedSettingsInPlace(shared);
  const scene = (id: string, name: string, more: object = {}) => ({
    id,
    castId: CAST,
    name,
    slot: { id: 'evening', label: 'Evening', location: 'kitchen', sceneHints: 'at the stove' },
    dayMood: 'everyday',
    takes: [],
    createdAt: 1,
    updatedAt: 1,
    ...more,
  });
  const wide = scene('wide', 'Wide', {
    takes: [{ id: 'job-of-the-take', promptId: 'job-of-the-take', imageUrl: view(TAKE), at: 1 }],
    keptTakeId: 'job-of-the-take',
  });
  return {
    version: 1,
    runId: 'run-1',
    castId: CAST,
    capturedAt: 1,
    settings: { model: shared.model, clothingGender: 'women' },
    pagePlate: { hasPlate: true },
    cast: [
      {
        id: CAST,
        name: 'Mara',
        version: 1,
        updatedAt: 1,
        descriptor: 'a woman in her thirties',
        traits: { sex: 'woman' },
        ipAdapter: { imageFilename: FACE, imageUrl: view(FACE, 'input') },
      },
    ],
    scenes: [],
    metrics: { weakLayouts: [] },
    queue: {
      shared,
      comfyUi: { ...loadComfyUiSettings(), useServerDefaults: true },
      workflowFiles: [],
      queueParams: {},
      samplerMemory: {},
    },
    page: {
      sceneTool: {
        isolateSubject: false,
        scenes: [wide, scene('close', 'Close')],
        activeSceneId: 'wide',
        slots: [wide.slot],
        stills: [],
        stillsCharacterId: CAST,
        dayMood: 'everyday',
        run: {
          id: 'run-1',
          castId: CAST,
          label: 'A moment',
          items: [
            { sceneId: 'wide', include: true },
            { sceneId: 'close', include: true },
          ],
          masterCuts: { close: { master: 'wide', who: 'lead', shot: 'head' } },
          maxTakes: 2,
          maxMinutes: 600,
          skipKept: true,
          state: 'prepared',
          position: 0,
          log: [],
          createdAt: 1,
          updatedAt: 1,
          auto: { keep: true, redo: 0, animate: false },
        },
      },
      gallery: [],
      leanChrome: false,
      locations: [],
      poseLibrary: [],
    },
  };
}

type Take = { id: string; imageUrl: string };
type Ended = {
  scenes: { id: string; takes: Take[]; keptTakeId?: string }[];
  run: { state: string; log: { detail?: string }[] };
};

/** The run started on the server and left to end: the Close's kept take, and what the run said. */
async function runToEnd(who: Who): Promise<{ kept?: Take; said: string[] }> {
  const service = await import('./run-service-server');
  const bundles = await import('../sqlite/scene-run-bundles');
  const patches = await import('../sqlite/scene-run-patches');
  const scope = who.userId ? `user:${who.userId}` : 'global';
  bundles.writeRunBundle(scope, 'run-1', await runBundle());
  assert.deepEqual(service.startServerRun(scope, 'run-1', APP), { ok: true, started: true });
  // The run's wait before it tries a take again, cut short.
  const later = globalThis.setTimeout;
  const waits = mock.method(globalThis, 'setTimeout', ((
    run: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => later(run, ms === 30_000 ? 0 : ms, ...args)) as typeof setTimeout);
  const deadline = Date.now() + 20_000;
  while (service.serverRunActive(scope, 'run-1')) {
    assert.ok(Date.now() < deadline, 'the run never ended');
    await new Promise(resolve => setTimeout(resolve, 10));
    // Waiting to try a take again (the stand-in ComfyUI has no models for one): stopped there.
    const going = patches.readRunState(scope, 'run-1') as { sceneTool?: Ended } | null;
    if (going?.sceneTool?.run.state === 'paused') service.pauseServerRun(scope, 'run-1');
  }
  waits.mock.restore();
  const { sceneTool } = patches.readRunState(scope, 'run-1') as { sceneTool: Ended };
  const close = sceneTool.scenes.find(each => each.id === 'close')!;
  return {
    kept: close.takes.find(take => take.id === close.keptTakeId),
    said: sceneTool.run.log.map(line => line.detail ?? ''),
  };
}

/** The cut of a run, kept: its address. */
async function runCuts(who: Who): Promise<string> {
  const { kept, said } = await runToEnd(who);
  assert.match(kept?.id ?? '', /^master-lead-head-/, said.join('\n'));
  return kept!.imageUrl;
}

/** Every file a cut put in ComfyUI: the two staged copies, the plain crop and the detailed cut. */
const filesMade = (): string[] =>
  [...comfyFiles.keys()].flatMap(name =>
    name.startsWith('made_')
      ? [view(name)]
      : name.startsWith('castcut-scene-master')
        ? [view(name, 'input')]
        : []
  );

/** What the record of each says it was made from, in the order they were made. */
async function madeFrom(who: Who): Promise<({ src: string[]; from?: unknown } | null)[]> {
  const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
  const { adultFileKey } = await import('../gallery/adult-check');
  const { decodeJson, getStudioDb } = await import('../sqlite/studio-db');
  const row = getStudioDb()
    .prepare('SELECT json FROM kv WHERE scope = ? AND key = ?')
    .get(who.userId ? `user:${who.userId}` : 'global', ADULT_LINKS_KEY) as { json: string };
  const { links } = decodeJson(row.json) as {
    links: Record<string, { src: string[]; from?: unknown }>;
  };
  return filesMade().map(url => {
    const asked = new URL(url, COMFY).searchParams;
    const key = adultFileKey({ filename: asked.get('filename')!, type: asked.get('type')! });
    const link = links[`file:${key}`];
    return link ? { src: link.src, from: link.from } : null;
  });
}

/** What the app answers for it, once its own picture check has answered. */
async function leaves(who: Who, url: string): Promise<string[]> {
  await leavesBy(who, url);
  await pictureCheckAnswers();
  return leavesBy(who, url);
}

async function start(mode: Mode): Promise<Who> {
  comfyFiles.set(TAKE, withText(picture('the wide'), 'prompt', JSON.stringify(WIDE_GRAPH)));
  comfyFiles.set(FACE, picture('her face'));
  const who = userOf(mode);
  const { recordComfyFileOwner } = await import('../sqlite/comfy-file-owners');
  recordComfyFileOwner({ filename: FACE, type: 'input' }, who.userId ?? '', 'upload', {});
  await pictureCheckAnswers();
  return who;
}

for (const mode of MODES) {
  describe(`a run's shot cut from its wide (${mode})`, () => {
    beforeEach(answersUnderSaveNode);

    for (const [record, sealed] of [
      ['its content hash', true],
      ['no hash', false],
    ] as const) {
      it(`the wide's state changes after the cut, the record with ${record}`, async () => {
        const who = await start(mode);
        const cut = await runCuts(who);
        withholdTake(who, sealed);
        assert.deepEqual(await leaves(who, cut), []);
        // All four files: the two staged copies, the plain crop and the detailed cut.
        const files = filesMade();
        assert.equal(files.length, 4);
        for (const url of files) assert.deepEqual(await leaves(who, url), [], url);
      });

      it(`the wide is waiting for its check, the record with ${record}`, async () => {
        const who = await start(mode);
        withholdTake(who, sealed, [TAKE], 'pending');
        const cut = await runCuts(who);
        assert.deepEqual(await leaves(who, cut), []);
        assert.equal(await usableInApp(who, cut), true);
        // Its state, as Animate asks for it.
        const { serverStillHeld } = await import('./run-clip-adult-server');
        assert.equal(serverStillHeld(who.userId, { url: cut }), 'pending');
      });
    }

    it('the record can’t be written: the shot is rendered on its own, and the run says so', async () => {
      const who = await start(mode);
      const db = (await import('../sqlite/studio-db')).getStudioDb();
      db.exec(`CREATE TEMP TRIGGER no_links BEFORE INSERT ON kv WHEN new.key = 'adult-derived-links'
        BEGIN SELECT RAISE(ABORT, 'made up: not written'); END`);
      const again = () => db.exec('DROP TRIGGER IF EXISTS no_links');
      // It can be written again before the Shot's own render.
      const errors = mock.method(console, 'error', (...words: unknown[]) => {
        if (String(words[0]).includes('could not be tied to its wide')) again();
      });
      try {
        const { kept, said } = await runToEnd(who);
        assert.doesNotMatch(kept?.id ?? '', /^master-/);
        assert.ok(
          said.some(line => /not cut from its wide — .*recorded.*; rendered on its own/.test(line)),
          said.join('\n')
        );
        assert.ok(said.some(line => /a take was not queued/.test(line)), 'its own render followed');
      } finally {
        errors.mock.restore();
        again();
      }
    });

    it('the record can’t be read: the shot is rendered on its own, and the run says so', async () => {
      const who = await start(mode);
      const { getStudioDb } = await import('../sqlite/studio-db');
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      const errors = mock.method(console, 'error', () => undefined);
      try {
        getStudioDb()
          .prepare('INSERT OR REPLACE INTO kv (scope, key, json, updated_at) VALUES (?, ?, ?, 1)')
          .run(who.userId ? `user:${who.userId}` : 'global', ADULT_LINKS_KEY, 'made up: not JSON');
        const { kept, said } = await runToEnd(who);
        assert.doesNotMatch(kept?.id ?? '', /^master-/);
        assert.ok(
          said.some(line => line.includes('not cut from its wide — the adult check record')),
          said.join('\n')
        );
        assert.equal(filesMade().filter(url => url.includes('scene-master')).length, 0);
      } finally {
        errors.mock.restore();
      }
    });

    it('a run and the page leave the same record of what each file was made from', async () => {
      const who = await start(mode);
      await runCuts(who);
      const run = await madeFrom(who);
      assert.equal(run.length, 4);
      assert.ok(run.every(Boolean), JSON.stringify(run));
      const { getStudioDb } = await import('../sqlite/studio-db');
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      getStudioDb().prepare('DELETE FROM kv WHERE key = ?').run(ADULT_LINKS_KEY);
      // The staged wide stays: it is named by its content, and not sent twice.
      for (const name of [...comfyFiles.keys()])
        if (/^(made_|castcut-scene-master-cut)/.test(name)) comfyFiles.delete(name);
      const { POST } = await import('../../app/api/scene-master/route');
      const answer = await POST(
        new Request(`${APP}/api/scene-master`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(who.cookie ? { cookie: who.cookie } : {}),
          },
          body: JSON.stringify({
            masterUrl: view(TAKE),
            who: 'lead',
            shot: 'head',
          }),
        })
      );
      assert.equal(((await answer.json()) as { available?: boolean }).available, true);
      // The page names the wide by its address only: the same record, less the Gallery entry's key.
      const entry = 'e:job-of-the-take';
      assert.ok(run.every(link => link!.src.includes(entry)), JSON.stringify(run));
      assert.deepEqual(
        await madeFrom(who),
        run.map(link => ({ ...link!, src: link!.src.filter(key => key !== entry) }))
      );
    });

    it('guard: a wide with nothing on record', async () => {
      const who = await start(mode);
      assert.deepEqual(await leaves(who, await runCuts(who)), EVERY_WAY);
    });
  });
}
