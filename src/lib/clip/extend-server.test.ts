import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import type { ClipExtendJob } from './extend';

// extend-server.ts reaches a module marked server-only, which throws outside a server bundle.
mock.module('server-only', { defaultExport: {}, namedExports: {} });

describe('Make it 30 s jobs (extend-server.ts, #240)', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'castcut-extend-jobs-'));
  const saved = process.env.PROMPT_DATA_DIR;
  before(() => {
    process.env.PROMPT_DATA_DIR = root;
  });
  after(() => {
    if (saved === undefined) delete process.env.PROMPT_DATA_DIR;
    else process.env.PROMPT_DATA_DIR = saved;
    (globalThis as { __castcutClipExtendJobs?: Map<string, ClipExtendJob> }).__castcutClipExtendJobs?.clear();
    rmSync(root, { recursive: true, force: true });
  });

  it('a second copy of the module answers with the live job, not its start record', async () => {
    // Dev builds can load a route's modules more than once: a poll served by another copy read
    // the start record (running, 0/0) for as long as the job ran.
    const first = await import('./extend-server');
    const second = await import(`./extend-server.ts?copy=${Date.now()}`);
    assert.notEqual(first, second, 'two copies of the module');
    const live: ClipExtendJob = { id: 'extend-live-1', status: 'running', done: 0, total: 0 };
    const held = (globalThis as { __castcutClipExtendJobs?: Map<string, ClipExtendJob> })
      .__castcutClipExtendJobs;
    assert.ok(held, 'the jobs live on globalThis');
    held.set(live.id, live);
    // Progress as the job reports it (Object.assign on the held job).
    Object.assign(live, { total: 5, done: 2 });
    for (const copy of [first, second]) {
      assert.deepEqual(copy.getClipExtendJob(live.id), { ...live, total: 5, done: 2 });
      assert.equal(copy.clipExtendJobOwner(live.id), null);
    }
  });

  it('logs what each part was heard saying, with its part and render', async () => {
    const { partHearingLogLine } = await import('./extend-server');
    assert.equal(
      partHearingLogLine({
        part: 2,
        parts: 5,
        render: 3,
        renders: 3,
        line: 'Is that a challenge?',
        heard: 'Is that a challenge? This is what I sound like.',
        wrong: true,
      }),
      '[extend] part 2/5, render 3/3: heard wrong, made again — line "Is that a challenge?", heard "Is that a challenge? This is what I sound like."'
    );
    const long = 'word '.repeat(60).trim();
    const line = partHearingLogLine({ part: 1, parts: 1, render: 1, renders: 3, line: 'Hi.', heard: long, wrong: false });
    assert.match(line, /^\[extend\] part 1\/1, render 1\/3: heard right — line "Hi\.", heard "word/);
    assert.ok(line.length < 260, 'a long hearing is cut short');
  });
});

describe('the journal keeps the extend job’s stored shape (#240)', () => {
  it('leaves out the live answer’s linesHeardWrong', async () => {
    const { storedExtendJob } = await import('./extend-server');
    const job = {
      id: 'j1',
      status: 'completed' as const,
      done: 2,
      total: 2,
      url: '/x.mp4',
      linesHeardWrong: ['part 2: “hello”'],
    };
    assert.deepEqual(storedExtendJob(job), { id: 'j1', status: 'completed', done: 2, total: 2, url: '/x.mp4' });
  });
});

describe('a Make it 30 s part that couldn’t be heard is never passed (#240 review)', () => {
  it('a talking part not heard: unheard with why, not "right"', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const notes: string[] = [];
    const verdict = await partHeardWrong(
      'ffmpeg',
      'http://127.0.0.1:1',
      '/nowhere.mp4',
      'Is that a challenge?',
      heard => void notes.push(heard),
      async () => ({ unheard: 'ComfyUI has no Whisper (transcribe) node' })
    );
    assert.deepEqual(verdict, { wrong: false, unheard: 'ComfyUI has no Whisper (transcribe) node' });
    assert.deepEqual(notes, [], 'nothing heard, nothing logged as heard');
  });
  it('a hearing that throws is unheard too, never swallowed as a pass', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const verdict = await partHeardWrong(
      'ffmpeg',
      'http://127.0.0.1:1',
      '/nowhere.mp4',
      'Hello.',
      undefined,
      async () => {
        throw new Error('upload refused');
      }
    );
    assert.deepEqual(verdict, { wrong: false, unheard: 'the hearing failed (upload refused)' });
  });
  it('heard: right or wrong as before', async () => {
    const { partHeardWrong } = await import('./extend-server');
    const hear = (said: string) => async () => ({ heard: said });
    assert.deepEqual(
      await partHeardWrong('ffmpeg', 'x', '/f.mp4', 'Hello there.', undefined, hear('Hello there.')),
      { wrong: false }
    );
    assert.deepEqual(
      await partHeardWrong('ffmpeg', 'x', '/f.mp4', 'Hello there.', undefined, hear('This is what I sound like. Hello there.')),
      { wrong: true }
    );
  });
  it('the notice says which part wasn’t heard, never "ready" as a pass', async () => {
    const { extendJobNotice } = await import('./extend-server');
    const notice = extendJobNotice({
      id: 'j2',
      status: 'completed',
      done: 3,
      total: 3,
      url: '/x.mp4',
      linesUnheard: ['part 3: couldn’t be heard — Whisper gave nothing back'],
    } as ClipExtendJob);
    assert.equal(notice.tone, 'danger');
    assert.equal(notice.title, 'Your longer clip is ready — check what it says');
    assert.match(notice.body ?? '', /Part 3 couldn’t be heard — Whisper gave nothing back\./);
  });
  it('the journal leaves out linesUnheard as it does linesHeardWrong', async () => {
    const { storedExtendJob } = await import('./extend-server');
    const stored = storedExtendJob({
      id: 'j3',
      status: 'completed',
      done: 1,
      total: 1,
      linesUnheard: ['part 1: couldn’t be heard — x'],
    } as ClipExtendJob);
    assert.deepEqual(stored, { id: 'j3', status: 'completed', done: 1, total: 1 });
  });
});

describe('the Extend restore check reads ComfyUI with a time limit (#367)', () => {
  it('a ComfyUI that never answers is "not installed" within the limit, not a hang', async () => {
    const { createServer } = await import('node:http');
    const held: import('node:http').ServerResponse[] = [];
    const server = createServer((_request, response) => {
      held.push(response); // never answered
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as import('node:net').AddressInfo).port;
    try {
      const { seedVrInstalled } = await import('./extend-server');
      const started = Date.now();
      assert.equal(await seedVrInstalled(`http://127.0.0.1:${port}`, 300), false);
      assert.ok(Date.now() - started < 5_000, 'gave up at the limit');
      assert.equal(held.length, 1, 'the read reached the stand-in');
    } finally {
      for (const response of held) response.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('reads the SeedVR2 model from the UNETLoader list', async () => {
    const { createServer } = await import('node:http');
    const { CLIP_FINISH_MODELS } = await import('./finish');
    let names: string[] = [];
    const server = createServer((request, response) => {
      assert.equal(request.url, '/object_info/UNETLoader');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [names] } } } }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const { seedVrInstalled } = await import('./extend-server');
      names = ['other.safetensors'];
      assert.equal(await seedVrInstalled(base), false);
      names = ['other.safetensors', CLIP_FINISH_MODELS.seedvr];
      assert.equal(await seedVrInstalled(base), true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('Make longer checks H3’s reference model before a talking part uses it (#418)', () => {
  /** A stand-in ComfyUI with these nodes and model files; every answer 200 (or `down`). */
  async function standIn(input: { nodes: string[]; unets?: string[]; loras?: string[]; down?: boolean }) {
    const { createServer } = await import('node:http');
    const server = createServer((request, response) => {
      const name = decodeURIComponent((request.url ?? '').replace(/^\/object_info\//, ''));
      if (input.down) {
        response.statusCode = 500;
        return response.end('down');
      }
      response.setHeader('content-type', 'application/json');
      if (name === 'UNETLoader') {
        return response.end(
          JSON.stringify({ UNETLoader: { input: { required: { unet_name: [input.unets ?? []] } } } })
        );
      }
      if (name === 'LoraLoaderModelOnly') {
        return response.end(
          JSON.stringify({
            LoraLoaderModelOnly: { input: { required: { lora_name: [input.loras ?? []] } } },
          })
        );
      }
      // ComfyUI answers {} for a node it doesn't have.
      response.end(
        JSON.stringify(input.nodes.includes(name) ? { [name]: { input: { required: {} } } } : {})
      );
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    return {
      base,
      close: async () => {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      },
    };
  }

  it('names the missing nodes (both checked, as the first clip does) and the missing files', async () => {
    const { h3ReferenceModelGaps } = await import('./extend-server');
    const { H3_REF_FILES } = await import('../engine/h3-renderer');
    const files = { unets: [H3_REF_FILES.transformer], loras: [H3_REF_FILES.turboLora] };
    const cases: Array<[Parameters<typeof standIn>[0], { nodes: string[]; files: string[] }]> = [
      [{ nodes: ['MiniMaxH3ReferenceToVideo', 'MiniMaxH3AddGuide'], ...files }, { nodes: [], files: [] }],
      [{ nodes: ['MiniMaxH3ReferenceToVideo'], ...files }, { nodes: ['MiniMaxH3AddGuide'], files: [] }],
      [{ nodes: [], ...files }, { nodes: ['MiniMaxH3ReferenceToVideo', 'MiniMaxH3AddGuide'], files: [] }],
      [
        { nodes: ['MiniMaxH3ReferenceToVideo', 'MiniMaxH3AddGuide'] },
        { nodes: [], files: [H3_REF_FILES.transformer, H3_REF_FILES.turboLora] },
      ],
    ];
    for (const [setup, gaps] of cases) {
      const comfy = await standIn(setup);
      try {
        assert.deepEqual(
          await h3ReferenceModelGaps(comfy.base, { guide: true }),
          gaps,
          JSON.stringify(setup.nodes)
        );
      } finally {
        await comfy.close();
      }
    }
  });

  it('the Cast pictures need no guide node: reference node and files there, guide missing → ready (#426)', async () => {
    const { h3ReferenceModelGaps, h3ReferenceModelState } = await import('./extend-server');
    const { H3_REF_FILES } = await import('../engine/h3-renderer');
    const comfy = await standIn({
      nodes: ['MiniMaxH3ReferenceToVideo'],
      unets: [H3_REF_FILES.transformer],
      loras: [H3_REF_FILES.turboLora],
    });
    try {
      // The pictures' graph (withH3References) pins no frames: ready without the guide node.
      assert.equal(await h3ReferenceModelState(comfy.base), 'ready');
      assert.deepEqual(await h3ReferenceModelGaps(comfy.base, { guide: false }), {
        nodes: [],
        files: [],
      });
      // A voice anchor or a two-person part pins its frames with it: missing.
      assert.equal(await h3ReferenceModelState(comfy.base, { guide: true }), 'missing');
    } finally {
      await comfy.close();
    }
  });

  it('a ComfyUI that can’t be asked is never “not installed”: it throws', async () => {
    const { h3ReferenceModelGaps } = await import('./extend-server');
    const comfy = await standIn({ nodes: [], down: true });
    try {
      await assert.rejects(() => h3ReferenceModelGaps(comfy.base, { guide: true }));
    } finally {
      await comfy.close();
    }
  });

  it('the job’s notice says it; the journal leaves it out (live answer only)', async () => {
    const { extendJobNotice, storedExtendJob } = await import('./extend-server');
    const voiceFallback =
      'The added parts speak in a voice MiniMax-H3 made up, not the kept voice: this ComfyUI doesn’t have MiniMax-H3’s voice-reference node (MiniMaxH3AddGuide). Update ComfyUI, then make it longer again.';
    const job: ClipExtendJob = {
      id: 'j',
      status: 'completed',
      done: 3,
      total: 3,
      url: '/x.mp4',
      voiceFallback,
      referenceModelMissing: true,
    };
    assert.equal(
      extendJobNotice(job).body,
      `${voiceFallback} Made without the Cast’s pictures: this ComfyUI has no MiniMax-H3 reference model.`
    );
    assert.equal('voiceFallback' in storedExtendJob(job), false);
  });
});
