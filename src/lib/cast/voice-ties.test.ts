/**
 * What Cast → Voice makes from a picture or a clip is recorded with it: the voice clip cut from a
 * talking clip, the same one made deeper, and an audition. Asked through the page's own routes,
 * with a stand-in ComfyUI and picture check; ffmpeg is the real one, and every clip is made up.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it, mock } from 'node:test';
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
  usableInApp,
  userOf,
  view,
  letGo,
  withholdTake,
  type Mode,
  type Who,
} from '../adult/copies-of-held-harness';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasFfmpeg && process.env.CASTCUT_REQUIRE_FFMPEG === '1') {
  throw new Error('ffmpeg must be on the PATH (CASTCUT_REQUIRE_FFMPEG=1).');
}
const NEEDS_FFMPEG = { skip: hasFfmpeg ? false : 'ffmpeg is not on the PATH' };

setUpExits();

const EVERY_WAY = ['page', 'film', 'zip', 'cloud', 'review', 'backup', 'bundle'];
/** An input file's ways out. The backup and a Cast bundle pack no voice clip. */
const EVERY_WAY_OF_AN_INPUT = EVERY_WAY.filter(way => way !== 'backup' && way !== 'bundle');

let talking: Buffer;
let recording: Buffer;
before(() => {
  if (!hasFfmpeg) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-voice-ties-'));
  const file = path.join(dir, 'clip.mp4');
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x192:rate=24'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=220', '-t', '3', '-pix_fmt', 'yuv420p', file],
  ]);
  talking = fs.readFileSync(file);
  const wav = path.join(dir, 'me.wav');
  const tone = ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=220'];
  execFileSync('ffmpeg', [...tone, '-t', '5', wav]);
  recording = fs.readFileSync(wav);
  fs.rmSync(dir, { recursive: true, force: true });
});

const storeDir = process.env.CASTCUT_INPUT_STORE_DIR;
after(() => {
  if (storeDir === undefined) delete process.env.CASTCUT_INPUT_STORE_DIR;
  else process.env.CASTCUT_INPUT_STORE_DIR = storeDir;
});

/** The harness's ComfyUI, answering under the graph's own save node. */
beforeEach(() => {
  // The app's own copies, apart for each row.
  process.env.CASTCUT_INPUT_STORE_DIR = path.join(process.env.PROMPT_DATA_DIR!, 'inputs');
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
});

type Answer = { sample?: string; clip?: string; url?: string; error?: string };
async function ask(who: Who, route: 'voice' | 'audition', body: object) {
  const { POST } =
    route === 'voice'
      ? await import('../../app/api/cast-voice/route')
      : await import('../../app/api/cast-voice/audition/route');
  const response = await POST(
    new Request('http://castcut.test/api/cast-voice', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(who.cookie ? { cookie: who.cookie } : {}) },
      body: JSON.stringify(body),
    })
  );
  return { status: response.status, body: (await response.json()) as Answer };
}

async function voiceClip(who: Who, body: object): Promise<string> {
  const { status, body: said } = await ask(who, 'voice', body);
  assert.equal(status, 200, said.error);
  assert.ok(said.clip, 'a voice clip was cut');
  return said.clip;
}

async function voiceSample(who: Who, body: object): Promise<string> {
  const { status, body: said } = await ask(who, 'voice', body);
  assert.equal(status, 200, said.error);
  assert.ok(said.sample, 'a voice sample was cut');
  return said.sample;
}

const MADE = {
  'a voice clip cut from a talking clip': {
    source: () => talking,
    ways: EVERY_WAY_OF_AN_INPUT,
    make: async (who: Who) => view(await voiceClip(who, { clipUrl: view(TAKE) }), 'input'),
  },
  'that voice clip made deeper': {
    source: () => talking,
    ways: EVERY_WAY_OF_AN_INPUT,
    make: async (who: Who) => {
      const { body } = await ask(who, 'voice', { clipUrl: view(TAKE) });
      const deeper = await voiceClip(who, {
        sample: body.sample,
        clip: body.clip,
        shift: 'deeper',
      });
      assert.notEqual(deeper, body.clip);
      return view(deeper, 'input');
    },
  },
  'a voice sample cut from a talking clip': {
    source: () => talking,
    ways: EVERY_WAY_OF_AN_INPUT,
    make: async (who: Who) => view(await voiceSample(who, { clipUrl: view(TAKE) }), 'input'),
  },
  'that sample made deeper': {
    source: () => talking,
    ways: EVERY_WAY_OF_AN_INPUT,
    make: async (who: Who) => {
      const sample = await voiceSample(who, { clipUrl: view(TAKE) });
      const deeper = await voiceSample(who, { sample, shift: 'deeper' });
      assert.notEqual(deeper, sample);
      return view(deeper, 'input');
    },
  },
  'a voice audition': {
    source: () => picture('her plate'),
    ways: EVERY_WAY,
    make: async (who: Who) => {
      const { status, body } = await ask(who, 'audition', { plateUrl: view(TAKE), index: 0 });
      assert.equal(status, 200, body.error);
      return body.url!;
    },
  },
};

/** The ways out, once its own picture check has answered. */
async function leaves(who: Who, url: string): Promise<string[]> {
  await leavesBy(who, url);
  await pictureCheckAnswers();
  return leavesBy(who, url);
}

for (const mode of MODES) {
  for (const [name, { source, ways, make }] of Object.entries(MADE)) {
    describe(`${name} (${mode})`, NEEDS_FFMPEG, () => {
      const start = async (as: Mode): Promise<Who> => {
        comfyFiles.set(TAKE, source());
        const who = userOf(as);
        await pictureCheckAnswers();
        return who;
      };

      for (const [record, sealed] of [
        ['its content hash', true],
        ['no hash', false],
      ] as const) {
        it(`its source changes state later, the record with ${record}`, async () => {
          const who = await start(mode);
          const made = await make(who);
          withholdTake(who, sealed);
          assert.deepEqual(await leaves(who, made), []);
        });

        it(`its source is waiting for its check, the record with ${record}`, async () => {
          const who = await start(mode);
          withholdTake(who, sealed, [TAKE], 'pending');
          const made = await make(who);
          assert.deepEqual(await leaves(who, made), []);
          assert.equal(await usableInApp(who, made), true);
        });
      }

      it('guard: a source with nothing on record', async () => {
        const who = await start(mode);
        assert.deepEqual(await leaves(who, await make(who)), ways);
      });
    });
  }

  describe(`a talking clip made with a voice clip (${mode})`, NEEDS_FFMPEG, () => {
    /** Queued as the app queues it, for this account: a job that loads the voice clip. */
    async function talkingClip(who: Who): Promise<string> {
      const { runAsComfyOwner } = await import('../comfyui/file-owner-server');
      const { runComfyUtilityGraph } = await import('../comfyui/comfy-utility-graph-server');
      return runAsComfyOwner(who.userId ?? '', async () => {
        const { voiceAnchorFromClipUrl } = await import('./voice-anchor-server');
        const voice = await voiceAnchorFromClipUrl({
          clipUrl: view(TAKE),
          baseUrl: COMFY,
          userId: who.userId,
        });
        const { result } = await runComfyUtilityGraph<{ filename: string }>({
          baseUrl: COMFY,
          label: 'a talking clip',
          timeoutMs: 9000,
          prompt: {
            '1': { class_type: 'LoadVideo', inputs: { file: voice!.clip } },
            '9': { class_type: 'SaveVideo', inputs: { video: ['1', 0] } },
          },
          read: entry =>
            (Object.values(entry.outputs ?? {})[0] as { images: { filename: string }[] }).images[0],
        });
        return view(result!.filename);
      });
    }

    for (const state of ['pending', 'withheld'] as const) {
      for (const sealed of [true, false]) {
        it(`the voice’s source ${state}, ${sealed ? 'with' : 'without'} its content, then passed`, async () => {
          comfyFiles.set(TAKE, talking);
          const who = userOf(mode);
          await pictureCheckAnswers();
          if (state === 'pending') withholdTake(who, sealed, [TAKE], state);
          const made = await talkingClip(who);
          if (state === 'withheld') {
            assert.deepEqual(await leaves(who, made), EVERY_WAY, 'guard');
            withholdTake(who, sealed, [TAKE], state);
          }
          assert.deepEqual(await leaves(who, made), []);
          letGo(who);
          assert.deepEqual(await leaves(who, made), EVERY_WAY);
        });
      }
    }
  });

  describe(`what it is made from can’t be recorded (${mode})`, NEEDS_FFMPEG, () => {
    /** The stand-in store refuses new links while `what` runs. */
    async function unrecorded<T>(what: () => Promise<T>): Promise<T> {
      const { ADULT_LINKS_KEY } = await import('../sqlite/adult-held');
      const { getStudioDb } = await import('../sqlite/studio-db');
      const db = getStudioDb();
      for (const change of ['INSERT', 'UPDATE'])
        db.exec(`CREATE TEMP TRIGGER no_links_${change} BEFORE ${change} ON kv
          WHEN new.key = '${ADULT_LINKS_KEY}'
          BEGIN SELECT RAISE(ABORT, 'made up: not written'); END`);
      const errors = mock.method(console, 'error', () => undefined);
      try {
        return await what();
      } finally {
        errors.mock.restore();
        for (const change of ['INSERT', 'UPDATE']) db.exec(`DROP TRIGGER no_links_${change}`);
      }
    }
    const kept = async () => {
      const { comfyInputCopyPath } = await import('../comfyui/input-store-server');
      return [...comfyFiles.keys()].filter(
        filename =>
          filename.startsWith('castcut-voice-anchor') &&
          fs.existsSync(comfyInputCopyPath({ filename, subfolder: '', type: 'input' })!)
      ).length;
    };

    it('no voice clip is kept, nor a deeper one, and the page is told', async () => {
      comfyFiles.set(TAKE, talking);
      const who = userOf(mode);
      await pictureCheckAnswers();
      const cut = await unrecorded(() => ask(who, 'voice', { clipUrl: view(TAKE) }));
      assert.equal(cut.status, 503);
      assert.equal(cut.body.clip, undefined);
      assert.match(cut.body.error ?? '', /wasn’t kept: the voice clip couldn’t be recorded/);
      assert.equal(await kept(), 0);
      assert.equal(
        [...comfyFiles.keys()].some(name => name.endsWith('.wav')),
        false,
        'no sample is left either'
      );

      const only = await unrecorded(() =>
        ask(who, 'voice', { clipUrl: view(TAKE), clipOnly: true })
      );
      assert.equal(only.status, 422);
      assert.match(only.body.error ?? '', /couldn’t be recorded/);

      const { body } = await ask(who, 'voice', { clipUrl: view(TAKE) });
      assert.equal(await kept(), 1);
      const deeper = await unrecorded(() =>
        ask(who, 'voice', { sample: body.sample, clip: body.clip, shift: 'deeper' })
      );
      assert.equal(deeper.status, 503);
      assert.equal(deeper.body.sample, undefined);
      assert.equal(await kept(), 1);
    });

    it('no audition is handed out, and the page is told', async () => {
      comfyFiles.set(TAKE, picture('her plate'));
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { status, body } = await unrecorded(() =>
        ask(who, 'audition', { plateUrl: view(TAKE), index: 0 })
      );
      assert.equal(status, 502);
      assert.equal(body.url, undefined);
      assert.match(body.error ?? '', /The audition wasn’t kept: it couldn’t be recorded/);
    });

    it('a plain sample made deeper: nothing is sent, and the page is told', async () => {
      comfyFiles.set(TAKE, talking);
      const who = userOf(mode);
      await pictureCheckAnswers();
      const { body } = await ask(who, 'voice', { clipUrl: view(TAKE) });
      const had = comfyFiles.size;
      const deeper = await unrecorded(() =>
        ask(who, 'voice', { sample: body.sample, shift: 'deeper' })
      );
      assert.equal(deeper.status, 503);
      assert.match(deeper.body.error ?? '', /The voice wasn’t kept/);
      assert.equal(comfyFiles.size, had);
    });

    it('guard: your own recording is made from nothing here: kept, with no source', async () => {
      const who = userOf(mode);
      const form = new FormData();
      form.set('file', new Blob([new Uint8Array(recording)]), 'me.wav');
      const { POST } = await import('../../app/api/cast-voice/route');
      const { status } = await unrecorded(async () =>
        POST(
          new Request('http://castcut.test/api/cast-voice', {
            method: 'POST',
            headers: who.cookie ? { cookie: who.cookie } : {},
            body: form,
          })
        )
      );
      assert.equal(status, 200);
    });

    it('a voice clip, a deeper one and an audition’s picture: nothing is sent to ComfyUI', async () => {
      comfyFiles.set(TAKE, talking);
      const who = userOf(mode);
      await pictureCheckAnswers();
      const sent = (start: string) =>
        [...comfyFiles.keys()].filter(name => name.startsWith(start)).length;
      await unrecorded(() => ask(who, 'voice', { clipUrl: view(TAKE) }));
      assert.equal(sent('castcut-voice-anchor'), 0);
      const { body } = await ask(who, 'voice', { clipUrl: view(TAKE) });
      assert.equal(sent('castcut-voice-anchor'), 1);
      await unrecorded(() =>
        ask(who, 'voice', { sample: body.sample, clip: body.clip, shift: 'deeper' })
      );
      assert.equal(sent('castcut-voice-anchor'), 1);
      comfyFiles.set(TAKE, picture('her plate'));
      const before = graphs.size;
      await unrecorded(() => ask(who, 'audition', { plateUrl: view(TAKE), index: 0 }));
      assert.equal(sent('castcut-voice-audition'), 0);
      assert.equal(graphs.size, before);
    });
  });
}
