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
      '[extend] part 2/5, render 3/3: heard wrong, no more tries — line "Is that a challenge?", heard "Is that a challenge? This is what I sound like."'
    );
    assert.match(
      partHearingLogLine({ part: 2, parts: 5, render: 2, renders: 3, line: 'Hi.', heard: 'No.', wrong: true }),
      /render 2\/3: heard wrong, made again — /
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

  it('strips partsHardCut from the journal and reports it in the done notice (#532)', async () => {
    const { extendJobNotice, storedExtendJob } = await import('./extend-server');
    const job = {
      id: 'j-cut',
      status: 'completed' as const,
      done: 3,
      total: 3,
      url: '/cut.mp4',
      partsHardCut: [2],
    };
    assert.deepEqual(storedExtendJob(job), { id: 'j-cut', status: 'completed', done: 3, total: 3, url: '/cut.mp4' });
    const notice = extendJobNotice(job);
    assert.match(notice.title, /check its cuts/);
    assert.match(notice.body ?? '', /Part 2 still has a hard cut\./);
    assert.equal(notice.tone, 'danger');
  });
});

describe('extendVoiceWouldBeKept (#529)', () => {
  it('is true when only the partner speaks with a kept voice and the lead has none', async () => {
    const { extendVoiceWouldBeKept } = await import('./extend-server');
    assert.equal(
      extendVoiceWouldBeKept({
        spokenCount: 1,
        firstSpeaks: false,
        partnerSpeaks: true,
        partnerVoiceClip: 'partner-voice.wav',
      }),
      true
    );
    assert.equal(
      extendVoiceWouldBeKept({
        spokenCount: 1,
        firstSpeaks: false,
        partnerSpeaks: false,
        partnerVoiceClip: 'partner-voice.wav',
      }),
      false
    );
    assert.equal(
      extendVoiceWouldBeKept({
        spokenCount: 0,
        firstSpeaks: false,
        partnerSpeaks: true,
        partnerVoiceClip: 'partner-voice.wav',
      }),
      false
    );
  });
});

describe('readPartOutput (#478)', () => {
  it('never falls back to another node when saveNode is known and empty', async () => {
    const { readPartOutput } = await import('./extend-server');
    const previewOnly = {
      outputs: {
        '12': { videos: [{ filename: 'voice-preview.mp4', subfolder: '', type: 'input' }] },
        '99': { videos: [] },
      },
    };
    assert.equal(readPartOutput(previewOnly as never, '99'), undefined);
  });

  it('reads the save node when present, and falls back to any node only without saveNode', async () => {
    const { readPartOutput } = await import('./extend-server');
    const entry = {
      outputs: {
        '12': { videos: [{ filename: 'voice-preview.mp4', subfolder: '', type: 'input' }] },
        '99': { videos: [{ filename: 'part-001.mp4', subfolder: '', type: 'output' }] },
      },
    };
    assert.equal(readPartOutput(entry as never, '99')?.filename, 'part-001.mp4');
    assert.equal(readPartOutput(entry as never, undefined)?.filename, 'voice-preview.mp4');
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

describe('Make it 30 s: a last frame the vision model couldn’t look at is said (#417)', () => {
  it('a failed look gives why, never a quiet empty answer', async () => {
    const saved = { url: process.env.LLM_API_BASE_URL, model: process.env.LLM_VISION_MODEL };
    process.env.LLM_API_BASE_URL = 'http://127.0.0.1:1/v1';
    try {
      const { describeShot } = await import('./extend-server');
      const shot = await describeShot(Buffer.from('not a picture'));
      assert.deepEqual(shot.held, []);
      assert.equal(typeof shot.unread, 'string', 'why it couldn’t look');
    } finally {
      for (const [key, value] of [
        ['LLM_API_BASE_URL', saved.url],
        ['LLM_VISION_MODEL', saved.model],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('one person when nothing says otherwise; two when the lines give a part to a partner', async () => {
    const { shotForParts } = await import('./extend-server');
    const one = shotForParts({ held: [], unread: 'off' }, {});
    assert.equal(one.shot.people, undefined);
    assert.equal(
      one.unreadLine,
      'The clip’s last frame couldn’t be looked at (the LLM is off), so the added parts were made as for one person, and anything held in it may not stay in hand.'
    );
    const two = shotForParts({ held: [], unread: 'timeout' }, { speakers: ['lead', 'partner'] });
    assert.equal(two.shot.people, 2);
    assert.equal(
      two.unreadLine,
      'The clip’s last frame couldn’t be looked at (the LLM timed out), so the added parts were made for two people because the lines give a part to a partner, and anything held in it may not stay in hand.'
    );
    // Looked at: nothing said, the vision answer stands (a partner's line doesn't override it).
    const seen = shotForParts({ held: ['a mug'], people: 2 }, {});
    assert.deepEqual(seen, { shot: { held: ['a mug'], people: 2 } });
  });

  it('said in the notice; never journaled', async () => {
    const { extendJobNotice, storedExtendJob } = await import('./extend-server');
    const shotUnread =
      'The clip’s last frame couldn’t be looked at (the LLM is off), so the added parts were made as for one person, and anything held in it may not stay in hand.';
    const job = { id: 'j4', status: 'completed' as const, done: 2, total: 2, url: '/x.mp4', shotUnread };
    assert.deepEqual(extendJobNotice(job), {
      title: 'Your longer clip is ready',
      body: shotUnread,
      tone: 'success',
    });
    assert.deepEqual(storedExtendJob(job), { id: 'j4', status: 'completed', done: 2, total: 2, url: '/x.mp4' });
  });

  it('the stored job keeps none of the live answer’s fields (#240, #373, #389, #417)', async () => {
    const { storedExtendJob } = await import('./extend-server');
    const base = { id: 'j10', status: 'completed' as const, done: 4, total: 4, url: '/x.mp4' };
    const live = {
      ...base,
      linesHeardWrong: ['part 2'],
      linesUnheard: ['part 3'],
      shotUnread: 'The clip’s last frame couldn’t be looked at.',
      engineFallback: 'The added parts were made with LTX-2.5.',
      restoreSkipped: 'failed' as const,
      restoreSkippedParts: 1,
      restoreJoins: 3,
    };
    assert.deepEqual(Object.keys(storedExtendJob(live)).sort(), Object.keys(base).sort());
    assert.deepEqual(storedExtendJob(live), base);
  });
});

describe('Make it 30 s: the parts’ engine when the first clip’s graph can’t be read (#389)', () => {
  type Answer = { status: number; body?: unknown };
  let answer: Answer = { status: 404 };
  let base = '';
  let deadBase = '';
  let server: import('node:http').Server;
  const H3_GRAPH = { '1': { class_type: 'MiniMaxH3ImageToVideo', inputs: { prompt: 'she waves' } } };

  before(async () => {
    const { createServer } = await import('node:http');
    server = createServer((_req, res) => {
      res.statusCode = answer.status;
      res.setHeader('content-type', 'application/json');
      res.end(answer.body === undefined ? '{}' : JSON.stringify(answer.body));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    const probe = createServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    deadBase = `http://127.0.0.1:${(probe.address() as import('node:net').AddressInfo).port}`;
    await new Promise<void>(resolve => probe.close(() => resolve()));
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('a graph ComfyUI no longer has: LTX-2.5, and it says so', async () => {
    const { firstClipEngine } = await import('./extend-server');
    for (const missing of [
      { status: 404 } as Answer,
      { status: 200, body: {} } as Answer,
      { status: 200, body: { 'p-first': { prompt: [0, 'p-first'] } } } as Answer,
    ]) {
      answer = missing;
      const read = await firstClipEngine(base, 'p-first');
      assert.equal(read.engine, 'ltx');
      assert.equal(
        read.engineFallback,
        'The added parts were made with LTX-2.5, not the first clip’s engine: ComfyUI no longer has the first clip’s graph (it may have restarted since).'
      );
    }
    const noId = await firstClipEngine(base, undefined);
    assert.equal(noId.engine, 'ltx');
    assert.equal(
      noId.engineFallback,
      'The added parts were made with LTX-2.5, not the first clip’s engine: the first clip has no ComfyUI job to read its graph from.'
    );
  });

  it('a graph that is there: its own engine, nothing said', async () => {
    const { firstClipEngine } = await import('./extend-server');
    answer = { status: 200, body: { 'p-first': { prompt: [0, 'p-first', H3_GRAPH] } } };
    const read = await firstClipEngine(base, 'p-first');
    assert.equal(read.engine, 'h3');
    assert.equal(read.engineFallback, undefined);
  });

  it('a history that can’t be read (another status, no answer): an error with why, no guess', async () => {
    const { readFirstClipGraph } = await import('./extend-server');
    answer = { status: 500 };
    await assert.rejects(
      readFirstClipGraph(base, 'p-first'),
      /^Error: Couldn’t read the first clip’s graph from ComfyUI \(it answered HTTP 500\), so nothing was made\. Try again when ComfyUI answers\.$/
    );
    await assert.rejects(
      readFirstClipGraph(deadBase, 'p-first'),
      /^Error: Couldn’t read the first clip’s graph from ComfyUI \(it couldn’t be reached\), so nothing was made\. Try again when ComfyUI answers\.$/
    );
  });

  it('the job fails with that reason before anything is made (not LTX-2.5 quietly)', async () => {
    const saved = process.env.COMFYUI_API_URL;
    process.env.COMFYUI_API_URL = deadBase;
    try {
      const { extendClip } = await import('./extend-server');
      await assert.rejects(
        extendClip({
          clipUrl: '/api/comfyui/view?filename=first.mp4&type=output',
          clipPromptId: 'p-first',
          comfyUrl: deadBase,
          scene: 'a kitchen',
          targetSec: 30,
        } as never),
        /Couldn’t read the first clip’s graph from ComfyUI/
      );
    } finally {
      if (saved === undefined) delete process.env.COMFYUI_API_URL;
      else process.env.COMFYUI_API_URL = saved;
    }
  });

  it('said in the notice and the kept clip’s notes; never journaled', async () => {
    const { extendJobNotice, storedExtendJob } = await import('./extend-server');
    const { extendGalleryQueueNotes } = await import('./extend-references');
    const engineFallback =
      'The added parts were made with LTX-2.5, not the first clip’s engine: ComfyUI no longer has the first clip’s graph (it may have restarted since).';
    const job = {
      id: 'j9',
      status: 'completed' as const,
      done: 4,
      total: 4,
      url: '/x.mp4',
      engineFallback,
    };
    assert.deepEqual(extendJobNotice(job), {
      title: 'Your longer clip is ready',
      body: engineFallback,
      tone: 'success',
    });
    assert.deepEqual(extendGalleryQueueNotes(job), [engineFallback]);
    assert.equal(extendGalleryQueueNotes({}), undefined);
    assert.deepEqual(storedExtendJob(job), { id: 'j9', status: 'completed', done: 4, total: 4, url: '/x.mp4' });
  });
});

describe('a start frame left unrestored is said once per job, with why (#373)', () => {
  // A flat frame against an unreachable target: always "soft", so the restore is always tried.
  const soft = { full: 1e12, half: 1e12 };
  const frame = async () => {
    const sharp = (await import('sharp')).default;
    return sharp({ create: { width: 64, height: 48, channels: 3, background: '#808080' } })
      .png()
      .toBuffer();
  };
  /** A stand-in ComfyUI answering /object_info/UNETLoader with `answer`. */
  const standIn = async (answer: (response: import('node:http').ServerResponse) => void) => {
    const { createServer } = await import('node:http');
    const server = createServer((_request, response) => answer(response));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    return {
      base: `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`,
      close: async () => {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      },
    };
  };

  it('SeedVR2 not installed: "not-installed"', async () => {
    const comfy = await standIn(response => {
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ UNETLoader: { input: { required: { unet_name: [['other.safetensors']] } } } })
      );
    });
    try {
      const { restoreStartFrame, seedVrCheck } = await import('./extend-server');
      assert.equal(await seedVrCheck(comfy.base), 'missing');
      assert.deepEqual(await restoreStartFrame(comfy.base, await frame(), soft), {
        skipped: 'not-installed',
      });
    } finally {
      await comfy.close();
    }
  });

  it('the UNETLoader read fails: "unchecked", not "not installed"', async () => {
    const comfy = await standIn(response => {
      response.statusCode = 500;
      response.end('boom');
    });
    try {
      const { restoreStartFrame, seedVrCheck } = await import('./extend-server');
      assert.equal(await seedVrCheck(comfy.base), 'unchecked');
      assert.deepEqual(await restoreStartFrame(comfy.base, await frame(), soft), {
        skipped: 'unchecked',
      });
    } finally {
      await comfy.close();
    }
  });

  it('the UNETLoader read times out: "unchecked"', async () => {
    const held: import('node:http').ServerResponse[] = [];
    const comfy = await standIn(response => {
      held.push(response); // never answered
    });
    try {
      const { seedVrCheck } = await import('./extend-server');
      assert.equal(await seedVrCheck(comfy.base, 300), 'unchecked');
    } finally {
      for (const response of held) response.destroy();
      await comfy.close();
    }
  });

  it('the restore run fails or gives nothing back: "failed"', async () => {
    const { restoreStartFrame } = await import('./extend-server');
    const check = async () => 'installed' as const;
    const warn = mock.method(console, 'warn', () => undefined);
    try {
      assert.deepEqual(
        await restoreStartFrame('http://x', await frame(), soft, {
          check,
          restore: async () => {
            throw new Error('upload refused');
          },
        }),
        { skipped: 'failed' }
      );
      assert.deepEqual(
        await restoreStartFrame('http://x', await frame(), soft, { check, restore: async () => null }),
        { skipped: 'failed' }
      );
    } finally {
      warn.mock.restore();
    }
  });

  it('a job stopped through its signal is rethrown, never a failed restore', async () => {
    const { restoreStartFrame, extendStartFrame } = await import('./extend-server');
    const { RequestAbandonedError } = await import('../server/request-abort');
    const deps = {
      check: async () => 'installed' as const,
      restore: async (): Promise<Buffer | null> => {
        throw new RequestAbandonedError('extend-restore');
      },
    };
    await assert.rejects(restoreStartFrame('http://x', await frame(), soft, deps), RequestAbandonedError);
    const job: { restoreSkipped?: 'not-installed' | 'unchecked' | 'failed' } = {};
    await assert.rejects(extendStartFrame('http://x', await frame(), soft, job, deps), RequestAbandonedError);
    assert.equal(job.restoreSkipped, undefined, 'nothing recorded');
  });

  it('one note per job, not per part: the first reason, said once', async () => {
    const { extendStartFrame, extendJobNotice, storedExtendJob } = await import('./extend-server');
    const RESTORED = Buffer.from('restored');
    const job: import('./extend').ExtendRestoreReport = {};
    // Five joins: two restored, three skipped (the first one's reason is the one said).
    const reasons = ['unchecked', 'installed', 'missing', 'installed', 'unchecked'] as const;
    for (const reason of reasons) {
      const next = await extendStartFrame('http://x', await frame(), soft, job, {
        check: async () => reason,
        restore: async () => RESTORED,
      });
      assert.ok(Buffer.isBuffer(next), 'the part goes on with a frame');
      if (reason === 'installed') assert.equal(next, RESTORED);
    }
    assert.equal(job.restoreSkipped, 'unchecked');
    assert.equal(job.restoreSkippedParts, 3);
    assert.equal(job.restoreJoins, 5);
    const done = {
      id: 'j373',
      status: 'completed',
      done: 5,
      total: 5,
      url: '/x.mp4',
      ...job,
    } as ClipExtendJob;
    const notice = extendJobNotice(done);
    assert.equal(notice.tone, 'success');
    assert.equal(
      notice.body,
      'Detail wasn’t restored at 3 of 5 part joins: ComfyUI couldn’t be checked for the SeedVR2 model. Those start frames were sharpened instead. Make it longer again to retry.'
    );
    assert.equal(notice.body?.match(/wasn’t restored/g)?.length, 1);
    // Live answer only: the journal's stored shape doesn't change (no reason, no counts).
    assert.deepEqual(storedExtendJob(done), {
      id: 'j373',
      status: 'completed',
      done: 5,
      total: 5,
      url: '/x.mp4',
    });
  });

  it('a frame too large to restore is not a skip, even without SeedVR2', async () => {
    const { extendStartFrame } = await import('./extend-server');
    const sharp = (await import('sharp')).default;
    const large = await sharp({
      create: { width: 2048, height: 1152, channels: 3, background: '#808080' },
    })
      .png()
      .toBuffer();
    let checked = 0;
    const job: import('./extend').ExtendRestoreReport = {};
    await extendStartFrame('http://x', large, soft, job, {
      check: async () => {
        checked += 1;
        return 'missing';
      },
    });
    assert.equal(job.restoreSkipped, undefined);
    assert.equal(job.restoreSkippedParts, undefined);
    assert.equal(checked, 0, 'ComfyUI isn’t asked about a frame it wouldn’t restore');
  });

  const note = async (restoreSkipped: unknown, restoreSkippedParts?: number, restoreJoins?: number) => {
    const { extendRestoreSkippedNote } = await import('./extend');
    return extendRestoreSkippedNote({ restoreSkipped, restoreSkippedParts, restoreJoins } as never);
  };
  const links = async (text: string) => {
    const { noteParts } = await import('../app/setting-links');
    return noteParts(text).filter(part => part.link);
  };

  it('no model: says so, and links Get models to install SeedVR2 (#380)', async () => {
    const said = await note('not-installed', 3, 5);
    assert.equal(
      said,
      'Detail wasn’t restored at 3 of 5 part joins: this ComfyUI has no SeedVR2 model. Those start frames were sharpened instead, so the joins may look a little softer. To restore detail, install SeedVR2 from Settings → ComfyUI → Models → Get models, then make it longer again.'
    );
    // Where the note is shown (NoteText), the path is the Get models link.
    assert.deepEqual(await links(said), [
      { text: 'Settings → ComfyUI → Models → Get models', link: 'get-models' },
    ]);
    // One skipped: that frame, the join (#380 review).
    assert.equal(
      await note('not-installed', 1, 1),
      'Detail wasn’t restored at 1 of 1 part join: this ComfyUI has no SeedVR2 model. That start frame was sharpened instead, so the join may look a little softer. To restore detail, install SeedVR2 from Settings → ComfyUI → Models → Get models, then make it longer again.'
    );
    assert.equal(
      await note('not-installed'),
      'Detail between parts wasn’t restored: this ComfyUI has no SeedVR2 model. The start frames were sharpened instead, so the joins may look a little softer. To restore detail, install SeedVR2 from Settings → ComfyUI → Models → Get models, then make it longer again.'
    );
  });

  it('couldn’t be checked: says so, and to make it longer again (#380)', async () => {
    const said = await note('unchecked', 2, 4);
    assert.equal(
      said,
      'Detail wasn’t restored at 2 of 4 part joins: ComfyUI couldn’t be checked for the SeedVR2 model. Those start frames were sharpened instead. Make it longer again to retry.'
    );
    assert.deepEqual(await links(said), []);
    assert.equal(
      await note('unchecked'),
      'Detail between parts wasn’t restored: ComfyUI couldn’t be checked for the SeedVR2 model. The start frames were sharpened instead. Make it longer again to retry.'
    );
  });

  it('restore failed: says so, and to make it longer again (#380)', async () => {
    const said = await note('failed', 2, 3);
    assert.equal(
      said,
      'Detail wasn’t restored at 2 of 3 part joins: the SeedVR2 restore failed. Those start frames were sharpened instead. Make it longer again to retry.'
    );
    // One skipped: that frame (#380 review).
    assert.equal(
      await note('failed', 1, 3),
      'Detail wasn’t restored at 1 of 3 part joins: the SeedVR2 restore failed. That start frame was sharpened instead. Make it longer again to retry.'
    );
    assert.deepEqual(await links(said), []);
    assert.equal(
      await note('failed'),
      'Detail between parts wasn’t restored: the SeedVR2 restore failed. The start frames were sharpened instead. Make it longer again to retry.'
    );
  });

  it('counts that don’t add up give the reason alone; only its own reasons', async () => {
    assert.match(await note('failed', 5, 2), /^Detail between parts wasn’t restored/);
    assert.equal(await note(undefined), '');
    assert.equal(await note('other'), '');
    assert.equal(await note('toString', 1, 1), '', 'only its own reasons, not inherited keys');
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
