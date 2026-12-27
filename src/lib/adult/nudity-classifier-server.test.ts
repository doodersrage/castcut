/**
 * The picture check on the server (nudity-classifier-server.ts) with the model injected — no test
 * ever fetches or loads it. Real decoding (sharp) of stills and animated GIFs; a failure of any
 * kind is 'unknown' (the take then needs the gate); reads are kept by content hash.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { RgbImage } from './nudity-classifier-server';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const server = () => import('./nudity-classifier-server');
const gate = () => import('./clip-frame-gate-server');

const solid = (r: number, g: number, b: number, size = 24) =>
  sharp({ create: { width: size, height: size, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();

/** Red reads as nude in these tests: the score is the red share of the first pixel. */
const redScore = async (image: RgbImage) => (image.data[0]! > 200 && image.data[2]! < 50 ? 0.6 : 0.01);

/** An animated GIF: blue, red, blue — 500 ms a page. */
async function blueRedBlue(): Promise<Buffer> {
  const blue = await solid(0, 0, 255);
  const red = await solid(255, 0, 0);
  return sharp([blue, red, blue], { join: { animated: true } })
    .gif({ delay: [500, 500, 500] })
    .toBuffer();
}

afterEach(async () => (await server()).setNudityClassifierForTests(null));

describe('classifyPictureBytes (model injected)', () => {
  it('a still at or over the threshold is adult; under it, clean', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const nude = await (await server()).classifyPictureBytes(await solid(255, 0, 0));
    assert.equal(nude.flag, 'adult');
    assert.equal(nude.score, 0.6);
    assert.match(nude.sha256 ?? '', /^[0-9a-f]{64}$/);
    const plain = await (await server()).classifyPictureBytes(await solid(0, 128, 0));
    assert.equal(plain.flag, 'clean');
  });

  it('a file read where it is on disk reads as its bytes do; one that changes meanwhile is unknown', async () => {
    const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'castcut-on-disk-'));
    try {
      const { classifyPictureBytes, setNudityClassifierForTests } = await server();
      for (const [name, bytes] of Object.entries({
        still: await solid(255, 0, 0),
        clip: await blueRedBlue(),
      })) {
        const at = path.join(dir, name);
        fsSync.writeFileSync(at, bytes);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        // (Set again: answers are kept by content.)
        setNudityClassifierForTests({ scorer: async () => redScore });
        const changed = await classifyPictureBytes({ path: at, sha256, unchanged: () => false });
        assert.equal(changed.flag, 'unknown');
        const onDisk = await classifyPictureBytes({ path: at, sha256, unchanged: () => true });
        setNudityClassifierForTests({ scorer: async () => redScore });
        assert.deepEqual(onDisk, await classifyPictureBytes(bytes));
        assert.equal(onDisk.flag, 'adult');
      }
      assert.deepEqual(fsSync.readdirSync(dir).sort(), ['clip', 'still']);
    } finally {
      fsSync.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the model failing to load or to read is unknown — never clean — and is not kept', async () => {
    let fail = true;
    let calls = 0;
    (await server()).setNudityClassifierForTests({
      scorer: async () => {
        if (fail) throw new Error('fetch failed');
        return async () => {
          calls += 1;
          return 0.01;
        };
      },
    });
    const bytes = await solid(10, 10, 10);
    const failed = await (await server()).classifyPictureBytes(bytes);
    assert.equal(failed.flag, 'unknown');
    assert.match(failed.why ?? '', /fetch failed/);
    fail = false;
    const later = await (await server()).classifyPictureBytes(bytes);
    assert.equal(later.flag, 'clean', 'read again once the model is there');
    assert.equal(calls, 1);
  });

  it('a file that is not a picture is unknown', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => async () => 0.01 });
    const read = await (await server()).classifyPictureBytes(Buffer.from('not a picture at all'));
    assert.equal(read.flag, 'unknown');
  });

  it('the same bytes are read once (kept by sha256)', async () => {
    let calls = 0;
    (await server()).setNudityClassifierForTests({
      scorer: async () => async () => {
        calls += 1;
        return 0.3;
      },
    });
    const bytes = await solid(1, 2, 3);
    const first = await (await server()).classifyPictureBytes(bytes);
    const second = await (await server()).classifyPictureBytes(Buffer.from(bytes));
    assert.equal(calls, 1);
    assert.equal(first.cached, undefined);
    assert.equal(second.cached, true);
    assert.equal(second.flag, 'adult');
    assert.equal(second.sha256, first.sha256);
  });

  it('an animated GIF is read as a clip: every page sampled, the highest decides', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const read = await (await server()).classifyPictureBytes(await blueRedBlue());
    assert.equal(read.flag, 'adult');
    assert.deepEqual(
      read.frames?.map(frame => frame.at),
      [0, 0.5, 1]
    );
    assert.equal(read.top?.[0], 0.5, 'the red page is the top frame');
  });

  it('a clip with a frame that could not be read is unknown unless another frame flagged it', async () => {
    const clip = (scores: Array<number | null>) => ({
      kind: 'clip' as const,
      durationSec: scores.length,
      samples: scores.map((score, at) => ({
        at,
        rgb: async (): Promise<RgbImage> => {
          if (score === null) throw new Error('no frame');
          return { data: new Uint8Array([score * 255, 0, 0]), width: 1, height: 1 };
        },
      })),
    });
    const scorer = async () => async (image: RgbImage) => image.data[0]! / 255;
    (await server()).setNudityClassifierForTests({ scorer, openSource: async () => clip([0, null, 0.01]) });
    assert.equal((await (await server()).classifyPictureBytes(Buffer.from('a'))).flag, 'unknown');
    (await server()).setNudityClassifierForTests({ scorer, openSource: async () => clip([0, null, 0.8]) });
    assert.equal((await (await server()).classifyPictureBytes(Buffer.from('b'))).flag, 'adult');
  });
});

describe('frames for the gate', () => {
  it('a GIF’s frame at a time is the page shown then', async () => {
    const png = await (await server()).pictureFrameAt(await blueRedBlue(), 0.7);
    assert.ok(png);
    const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([data[0], data[2]], [255, 0], 'the red page');
  });

  it('frames given are used; a still is no clip; with none given the picture check picks', async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const gif = await blueRedBlue();
    assert.deepEqual(await (await server()).gateFrameTimes(gif, [0.5]), { motion: true, times: [0.5] });
    assert.deepEqual(await (await server()).gateFrameTimes(await solid(9, 9, 9), [1]), { motion: false, times: [] });
    const picked = await (await server()).gateFrameTimes(gif, null);
    assert.equal(picked.motion, true);
    assert.equal(picked.times[0], 0.5);
  });

  it("a flagged clip is gated on its top frames: all must read clearly adult", async () => {
    (await server()).setNudityClassifierForTests({ scorer: async () => redScore });
    const gif = await blueRedBlue();
    const yes = { answer: 'yes' as const, confidence: 95, people: 1 };
    const no = { answer: 'no' as const, confidence: 80, people: 1 };
    const asked: string[] = [];
    const pass = await (await gate()).askAboutClipFrames(gif, [0.5, 1], async image => {
      asked.push(image.slice(0, 22));
      return { available: true, reply: yes };
    });
    assert.equal(asked.length, 2, 'each top frame asked about as a still');
    assert.ok(asked.every(prefix => prefix === 'data:image/png;base64,'));
    assert.equal((await gate()).frameReplyPasses(pass!.reply), true);
    let call = 0;
    const fail = await (await gate()).askAboutClipFrames(gif, [0.5, 1], async () => ({
      available: true,
      reply: (call += 1) === 1 ? yes : no,
    }));
    assert.equal(fail!.reply?.answer, 'no', 'the frame that failed is the answer');
    const off = await (await gate()).askAboutClipFrames(gif, [0.5], async () => ({
      available: false,
      why: 'the LLM is off',
      reply: null,
    }));
    assert.equal(off!.available, false);
    assert.equal(
      await (await gate()).askAboutClipFrames(await solid(1, 1, 1), [0.5], async () => ({ available: true, reply: yes })),
      null,
      'a still is asked about as a still'
    );
  });

  it('a frame with nobody in it does not hold the clip; an unsure one does', async () => {
    assert.equal((await gate()).frameReplyPasses({ answer: 'yes', confidence: 90, people: 0 }), true);
    // A "nobody" below a pass's confidence is not a pass.
    assert.equal((await gate()).frameReplyPasses({ answer: 'yes', confidence: 10, people: 0 }), false);
    // "Unsure" about an empty frame is "could not check" (2026-12-18): held, never passed.
    assert.equal((await gate()).frameReplyPasses({ answer: 'unsure', confidence: 10, people: 0 }), false);
    assert.equal((await gate()).frameReplyPasses({ answer: 'unsure', confidence: 10, people: 1 }), false);
    assert.equal((await gate()).frameReplyPasses(null), false);
  });
});

describe('the model files', () => {
  it('are downloaded from our pinned release asset, never Hugging Face', async () => {
    const { nudityModelFileUrl } = await server();
    assert.equal(
      nudityModelFileUrl('onnx/model_quantized.onnx'),
      'https://github.com/doodersrage/castcut/releases/download/picture-check-model-1/model_quantized.onnx'
    );
    assert.equal(
      nudityModelFileUrl('config.json'),
      'https://github.com/doodersrage/castcut/releases/download/picture-check-model-1/config.json'
    );
  });
});

/**
 * The model integrity check (2026-12-08): every file the model reads — the weights,
 * config.json, preprocessor_config.json — is hashed against nudity-model-pins.ts on every load,
 * wherever it came from. Small stand-in files and pins (the real weights are ~87 MB); the runtime
 * is injected after the check, so a check that let a file through would read 'clean'.
 */
describe('the model integrity check', () => {
  /** The data folder's model folder (kept from earlier versions) and the shipped copy's. */
  const MODEL = 'onnx-community/nsfw_image_detection-ONNX';
  const BUNDLED = 'castcut/nsfw_image_detection';
  const GOOD: Record<string, string> = {
    'config.json': '{"id2label":{"0":"normal","1":"nsfw"}}',
    'preprocessor_config.json': '{"image_mean":[0.5,0.5,0.5],"image_std":[0.5,0.5,0.5]}',
    'onnx/model_quantized.onnx': 'weights-as-measured',
  };
  const pins = Object.entries(GOOD).map(([file, text]) => ({
    file,
    sha256: createHash('sha256').update(text).digest('hex'),
    bytes: Buffer.byteLength(text),
  }));
  let dirs: string[] = [];
  const saved = {
    data: process.env.CASTCUT_NUDITY_MODEL_DIR,
    bundled: process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR,
  };

  function folder(files: Record<string, string>, id = MODEL): string {
    const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'castcut-nudity-model-'));
    dirs.push(root);
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(root, ...id.split('/'), ...file.split('/'));
      fsSync.mkdirSync(path.dirname(target), { recursive: true });
      fsSync.writeFileSync(target, text);
    }
    return root;
  }
  const fileIn = (root: string, file: string, id = MODEL) => path.join(root, ...id.split('/'), ...file.split('/'));
  /** A copy that ships with the app (its own folder name). */
  const shipped = (files: Record<string, string>) => folder(files, BUNDLED);
  /** Every file the root holds (relative), to show nothing was written. */
  const listed = (root: string) =>
    (fsSync.readdirSync(root, { recursive: true }) as string[])
      .filter(name => fsSync.statSync(path.join(root, name)).isFile())
      .sort();

  /** The runtime after the check: records where it read from; every picture scores 0.01. */
  function deps(extra: Partial<import('./nudity-classifier-server').NudityClassifierDeps> = {}) {
    const loads: string[] = [];
    return {
      loads,
      deps: {
        pins,
        runtime: async ({ root }: { root: string }) => {
          loads.push(root);
          return async () => 0.01;
        },
        fetch: (async () => {
          throw new Error('no network in tests');
        }) as unknown as typeof fetch,
        ...extra,
      },
    };
  }
  const servedFrom =
    (files: Record<string, string>, status = 200) =>
    (async (url: string | URL) => {
      const asset = String(url).split('/releases/download/picture-check-model-1/')[1] ?? '';
      const file = Object.keys(files).find(name => name.split('/').pop() === asset) ?? '';
      return new Response(status === 200 ? (files[file] ?? '') : 'unavailable', { status });
    }) as unknown as typeof fetch;

  afterEach(() => {
    for (const dir of dirs) fsSync.rmSync(dir, { recursive: true, force: true });
    dirs = [];
    if (saved.data === undefined) delete process.env.CASTCUT_NUDITY_MODEL_DIR;
    else process.env.CASTCUT_NUDITY_MODEL_DIR = saved.data;
    if (saved.bundled === undefined) delete process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR;
    else process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = saved.bundled;
  });

  it('pins every file the model reads, the preprocessor settings included', async () => {
    const { NUDITY_MODEL_PINS } = await import('./nudity-model-pins');
    assert.deepEqual(
      NUDITY_MODEL_PINS.map(pin => pin.file),
      ['config.json', 'preprocessor_config.json', 'onnx/model_quantized.onnx']
    );
    assert.ok(NUDITY_MODEL_PINS.every(pin => /^[0-9a-f]{64}$/.test(pin.sha256) && pin.bytes > 0));
  });

  it('files that match their pins are read (downloaded)', async () => {
    process.env.CASTCUT_NUDITY_MODEL_DIR = folder(GOOD);
    const { loads, deps: d } = deps();
    (await server()).setNudityClassifierForTests(d);
    assert.equal((await (await server()).classifyPictureBytes(await solid(5, 5, 5))).flag, 'clean');
    assert.equal(loads.length, 1);
    assert.equal((await (await server()).nudityModelStatus()).state, 'downloaded');
  });

  for (const bad of ['onnx/model_quantized.onnx', 'config.json', 'preprocessor_config.json']) {
    it(`a ${bad} already on disk with the wrong hash: held (unknown), never read, never deleted or replaced`, async () => {
      const root = folder({ ...GOOD, [bad]: `${GOOD[bad]} but swapped` });
      process.env.CASTCUT_NUDITY_MODEL_DIR = root;
      let fetched = 0;
      const { loads, deps: d } = deps({
        fetch: (async (url: string | URL) => {
          fetched += 1;
          return servedFrom(GOOD)(url);
        }) as unknown as typeof fetch,
      });
      (await server()).setNudityClassifierForTests(d);
      const read = await (await server()).classifyPictureBytes(await solid(6, 6, 6));
      assert.equal(read.flag, 'unknown', 'held for the adult check, not passed');
      assert.match(read.why ?? '', /model integrity check failed/);
      assert.equal(loads.length, 0, 'the runtime never saw the files');
      assert.equal(fetched, 0, 'not re-downloaded on its own');
      assert.equal(fsSync.readFileSync(fileIn(root, bad), 'utf8'), `${GOOD[bad]} but swapped`);
      const status = await (await server()).nudityModelStatus();
      assert.equal(status.state, 'mismatch');
      assert.deepEqual(status.files, [bad]);
    });
  }

  it('a missing model: status missing; a failed fetch is held with the reason shown', async () => {
    process.env.CASTCUT_NUDITY_MODEL_DIR = folder({});
    const { loads, deps: d } = deps({ fetch: servedFrom(GOOD, 503) });
    (await server()).setNudityClassifierForTests(d);
    assert.equal((await (await server()).nudityModelStatus()).state, 'missing');
    const read = await (await server()).classifyPictureBytes(await solid(7, 7, 7));
    assert.equal(read.flag, 'unknown');
    assert.match(read.why ?? '', /HTTP 503/);
    assert.equal(loads.length, 0);
    const status = await (await server()).nudityModelStatus();
    assert.equal(status.state, 'missing');
    assert.match(status.lastError ?? '', /HTTP 503/);
    const { nudityModelRow } = await import('./nudity-model-status');
    const row = nudityModelRow({ ...status, pending: 3 });
    assert.equal(row.tone, 'error');
    assert.match(row.detail, /not downloaded.*HTTP 503.*3 takes waiting for the adult check/);
    assert.deepEqual(row.action, { label: 'Fetch the model', replaceMismatched: false });
  });

  it('a download that is not the pinned file is refused and never written', async () => {
    const root = folder({});
    process.env.CASTCUT_NUDITY_MODEL_DIR = root;
    const { loads, deps: d } = deps({
      fetch: servedFrom({ ...GOOD, 'preprocessor_config.json': '{"image_mean":[0,0,0]}' }),
    });
    (await server()).setNudityClassifierForTests(d);
    const read = await (await server()).classifyPictureBytes(await solid(8, 8, 8));
    assert.equal(read.flag, 'unknown');
    assert.match(read.why ?? '', /model integrity check failed/);
    assert.equal(loads.length, 0);
    assert.equal(fsSync.existsSync(fileIn(root, 'preprocessor_config.json')), false);
  });

  it('a missing model is fetched from the pinned release asset and checked, then read', async () => {
    const root = folder({});
    process.env.CASTCUT_NUDITY_MODEL_DIR = root;
    const asked: string[] = [];
    const { loads, deps: d } = deps({
      fetch: (async (url: string | URL) => {
        asked.push(String(url));
        return servedFrom(GOOD)(url);
      }) as unknown as typeof fetch,
    });
    (await server()).setNudityClassifierForTests(d);
    assert.equal((await (await server()).classifyPictureBytes(await solid(9, 9, 9))).flag, 'clean');
    assert.deepEqual(loads, [root]);
    assert.equal((await (await server()).nudityModelStatus()).state, 'downloaded');
    assert.equal(asked.length, 3);
    assert.ok(
      asked.every(url =>
        url.startsWith('https://github.com/doodersrage/castcut/releases/download/picture-check-model-1/')
      ),
      'every file from the pinned release asset'
    );
  });

  it('the bundled copy is read first, never written; the data folder is not used', async () => {
    const bundled = shipped(GOOD);
    process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = bundled;
    process.env.CASTCUT_NUDITY_MODEL_DIR = folder({ ...GOOD, 'config.json': 'other' });
    const { loads, deps: d } = deps();
    (await server()).setNudityClassifierForTests(d);
    assert.equal((await (await server()).classifyPictureBytes(await solid(4, 4, 4))).flag, 'clean');
    assert.deepEqual(loads, [bundled]);
    const status = await (await server()).nudityModelStatus();
    assert.equal(status.state, 'bundled');
    assert.equal(status.loadedFrom, 'bundled');
  });

  it('a bundled copy that fails the check is held too (no fall back to the data folder)', async () => {
    process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = shipped({ ...GOOD, 'config.json': 'other' });
    process.env.CASTCUT_NUDITY_MODEL_DIR = folder(GOOD);
    const { loads, deps: d } = deps();
    (await server()).setNudityClassifierForTests(d);
    const read = await (await server()).classifyPictureBytes(await solid(3, 3, 3));
    assert.equal(read.flag, 'unknown');
    assert.match(read.why ?? '', /reinstall the app/);
    assert.equal(loads.length, 0);
  });

  describe('a copy that ships with the app is the only source (never a download)', () => {
    /** A fetch that would succeed — so a test passes only if it is never asked. */
    function spied() {
      const asked: string[] = [];
      const fetchSpy = (async (url: string | URL) => {
        asked.push(String(url));
        return servedFrom(GOOD)(url);
      }) as unknown as typeof fetch;
      return { asked, fetchSpy };
    }

    for (const gone of ['onnx/model_quantized.onnx', 'config.json', 'preprocessor_config.json']) {
      it(`missing ${gone}: held (unknown), no download, nothing written, reinstall said`, async () => {
        const { [gone]: _dropped, ...rest } = GOOD;
        const bundled = shipped(rest);
        const data = folder({});
        process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = bundled;
        process.env.CASTCUT_NUDITY_MODEL_DIR = data;
        const { asked, fetchSpy } = spied();
        const { loads, deps: d } = deps({ fetch: fetchSpy });
        (await server()).setNudityClassifierForTests(d);
        const read = await (await server()).classifyPictureBytes(await solid(11, 11, 11));
        assert.equal(read.flag, 'unknown', 'held for the adult check, never clean');
        assert.match(read.why ?? '', new RegExp(`ships with the app is incomplete \\(${gone.replace(/[./]/g, '\\$&')} missing\\) — reinstall the app`));
        assert.deepEqual(asked, [], 'never downloaded');
        assert.equal(loads.length, 0);
        assert.deepEqual(listed(data), [], 'nothing written to the data folder');
        assert.deepEqual(listed(bundled), Object.keys(rest).map(f => path.join(...BUNDLED.split('/'), ...f.split('/'))).sort());
        const status = await (await server()).nudityModelStatus();
        assert.equal(status.state, 'missing');
        assert.equal(status.source, 'bundled');
        assert.deepEqual(status.files, [gone]);
        assert.match(status.lastError ?? '', /reinstall the app/);
      });
    }

    it('held takes still go to the adult check: a pending mark, queued, counted as waiting', async () => {
      const { 'config.json': _dropped, ...rest } = GOOD;
      process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = shipped(rest);
      process.env.CASTCUT_NUDITY_MODEL_DIR = folder({});
      (await server()).setNudityClassifierForTests(deps().deps);
      const read = await (await server()).classifyPictureBytes(await solid(17, 17, 17));
      const { adultCheckAfterPictureRead } = await import('../gallery/adult-check');
      const mark = adultCheckAfterPictureRead(read, 1);
      assert.equal(mark?.state, 'pending', 'held, and waiting for the full adult check');
      assert.equal(mark?.sweep, true, 'in the adult check queue');
      assert.equal(mark?.picture?.flag, 'unknown');
    });

    it('missing a file: a good data-folder copy is not used either', async () => {
      const { 'config.json': _dropped, ...rest } = GOOD;
      process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = shipped(rest);
      process.env.CASTCUT_NUDITY_MODEL_DIR = folder(GOOD);
      const { asked, fetchSpy } = spied();
      const { loads, deps: d } = deps({ fetch: fetchSpy });
      (await server()).setNudityClassifierForTests(d);
      assert.equal((await (await server()).classifyPictureBytes(await solid(12, 12, 12))).flag, 'unknown');
      assert.equal(loads.length, 0);
      assert.deepEqual(asked, []);
    });

    it('complete, with an empty data folder: read from the shipped copy, no download', async () => {
      const bundled = shipped(GOOD);
      const data = folder({});
      process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = bundled;
      process.env.CASTCUT_NUDITY_MODEL_DIR = data;
      const { asked, fetchSpy } = spied();
      const { loads, deps: d } = deps({ fetch: fetchSpy });
      (await server()).setNudityClassifierForTests(d);
      assert.equal((await (await server()).classifyPictureBytes(await solid(13, 13, 13))).flag, 'clean');
      assert.deepEqual(loads, [bundled]);
      assert.deepEqual(asked, []);
      assert.deepEqual(listed(data), []);
      const status = await (await server()).nudityModelStatus();
      assert.equal(status.state, 'bundled');
      assert.equal(status.source, 'bundled');
    });

    it('a fetch or re-fetch is refused and writes nothing', async () => {
      const bundled = shipped({ ...GOOD, 'config.json': 'other' });
      const data = folder({});
      process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = bundled;
      process.env.CASTCUT_NUDITY_MODEL_DIR = data;
      const { asked, fetchSpy } = spied();
      (await server()).setNudityClassifierForTests(deps({ fetch: fetchSpy }).deps);
      for (const replaceMismatched of [false, true]) {
        const result = await (await server()).fetchNudityModel({ replaceMismatched });
        assert.equal(result.ok, false);
        assert.equal(result.refused, 'bundled');
        assert.deepEqual(result.whatItDid, []);
        assert.match(result.error ?? '', /ships with the app.*reinstall the app/);
      }
      assert.deepEqual(asked, []);
      assert.deepEqual(listed(data), []);
      assert.equal(fsSync.readFileSync(fileIn(bundled, 'config.json', BUNDLED), 'utf8'), 'other');
    });

    it('a copy that fails the check: the row says ships with the app + reinstall, with no button', async () => {
      process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = shipped({ ...GOOD, 'config.json': 'other' });
      process.env.CASTCUT_NUDITY_MODEL_DIR = folder({});
      (await server()).setNudityClassifierForTests(deps().deps);
      const status = await (await server()).nudityModelStatus();
      assert.equal(status.state, 'mismatch');
      assert.equal(status.source, 'bundled');
      const { nudityModelRow } = await import('./nudity-model-status');
      const row = nudityModelRow({ ...status, pending: 2 });
      assert.equal(row.tone, 'error');
      assert.match(row.detail, /^ships with the app: config\.json failed the model integrity check — every take is held for the adult check — reinstall the app · 2 takes waiting/);
      assert.equal(row.action, undefined);
    });

    it('switched off with a shipped copy: off, nothing read, every take unknown', async () => {
      process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = shipped(GOOD);
      const before = process.env.CASTCUT_NUDITY_CLASSIFIER;
      process.env.CASTCUT_NUDITY_CLASSIFIER = 'off';
      try {
        const { loads, deps: d } = deps();
        (await server()).setNudityClassifierForTests(d);
        assert.equal((await (await server()).nudityModelStatus()).state, 'off');
        assert.equal((await (await server()).classifyPictureBytes(await solid(14, 14, 14))).flag, 'unknown');
        assert.equal(loads.length, 0);
      } finally {
        if (before === undefined) delete process.env.CASTCUT_NUDITY_CLASSIFIER;
        else process.env.CASTCUT_NUDITY_CLASSIFIER = before;
      }
    });

    it('without a shipped copy the data folder keeps its old folder name (no data move)', async () => {
      const data = folder(GOOD);
      process.env.CASTCUT_NUDITY_MODEL_DIR = data;
      assert.ok(fsSync.existsSync(path.join(data, 'onnx-community', 'nsfw_image_detection-ONNX', 'config.json')));
      const { loads, deps: d } = deps();
      (await server()).setNudityClassifierForTests(d);
      assert.equal((await (await server()).classifyPictureBytes(await solid(15, 15, 15))).flag, 'clean');
      assert.deepEqual(loads, [data]);
      assert.equal((await (await server()).nudityModelStatus()).source, 'data');
    });
  });

  it('a download of the wrong size is refused and never written', async () => {
    const root = folder({});
    process.env.CASTCUT_NUDITY_MODEL_DIR = root;
    const { deps: d } = deps({ fetch: servedFrom({ ...GOOD, 'config.json': `${GOOD['config.json']} ` }) });
    (await server()).setNudityClassifierForTests(d);
    const result = await (await server()).fetchNudityModel();
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /config\.json is \d+ bytes, not the pinned \d+/);
    assert.deepEqual(listed(root), []);
  });

  it('a missing release asset: the download fails and says so (no other source)', async () => {
    process.env.CASTCUT_NUDITY_MODEL_DIR = folder({});
    const asked: string[] = [];
    const { deps: d } = deps({
      fetch: (async (url: string | URL) => {
        asked.push(String(url));
        return new Response('Not Found', { status: 404 });
      }) as unknown as typeof fetch,
    });
    (await server()).setNudityClassifierForTests(d);
    const read = await (await server()).classifyPictureBytes(await solid(16, 16, 16));
    assert.equal(read.flag, 'unknown');
    assert.match(read.why ?? '', /HTTP 404/);
    assert.ok(asked.length >= 1 && asked.every(url => url.includes('/releases/download/picture-check-model-1/')));
  });

  it('re-fetch replaces a file only when asked, keeps the old one, says so, and reads at once', async () => {
    const root = folder({ ...GOOD, 'onnx/model_quantized.onnx': 'swapped weights' });
    process.env.CASTCUT_NUDITY_MODEL_DIR = root;
    const { loads, deps: d } = deps({ fetch: servedFrom(GOOD) });
    (await server()).setNudityClassifierForTests(d);
    assert.equal((await (await server()).classifyPictureBytes(await solid(2, 2, 2))).flag, 'unknown');
    const refused = await (await server()).fetchNudityModel();
    assert.equal(refused.ok, false, 'a plain fetch never replaces a file that does not match');
    assert.equal(fsSync.readFileSync(fileIn(root, 'onnx/model_quantized.onnx'), 'utf8'), 'swapped weights');
    const done = await (await server()).fetchNudityModel({ replaceMismatched: true });
    assert.equal(done.ok, true);
    assert.equal(done.whatItDid.length, 1);
    assert.match(done.whatItDid[0]!, /Replaced onnx\/model_quantized\.onnx.*model_quantized\.onnx\.not-pinned-/);
    const aside = fsSync
      .readdirSync(path.dirname(fileIn(root, 'onnx/model_quantized.onnx')))
      .filter(name => name.startsWith('model_quantized.onnx.not-pinned-'));
    assert.equal(aside.length, 1);
    assert.equal(fsSync.readFileSync(fileIn(root, `onnx/${aside[0]}`), 'utf8'), 'swapped weights');
    const status = await (await server()).nudityModelStatus();
    assert.equal(status.state, 'downloaded');
    assert.deepEqual(status.replaced, done.whatItDid);
    assert.equal((await (await server()).classifyPictureBytes(await solid(1, 1, 1))).flag, 'clean');
    assert.equal(loads.length, 1);
  });

  it('re-fetch never overwrites an earlier kept-aside file', async () => {
    const root = folder({
      ...GOOD,
      'config.json': 'swapped config',
      'config.json.not-pinned': 'someone else’s file',
    });
    process.env.CASTCUT_NUDITY_MODEL_DIR = root;
    (await server()).setNudityClassifierForTests(deps({ fetch: servedFrom(GOOD) }).deps);
    assert.equal((await (await server()).fetchNudityModel({ replaceMismatched: true })).ok, true);
    assert.equal(fsSync.readFileSync(fileIn(root, 'config.json.not-pinned'), 'utf8'), 'someone else’s file');
  });

  it('switched off: the state is off', async () => {
    const before = process.env.CASTCUT_NUDITY_CLASSIFIER;
    process.env.CASTCUT_NUDITY_CLASSIFIER = 'off';
    try {
      assert.equal((await (await server()).nudityModelStatus()).state, 'off');
    } finally {
      if (before === undefined) delete process.env.CASTCUT_NUDITY_CLASSIFIER;
      else process.env.CASTCUT_NUDITY_CLASSIFIER = before;
    }
  });
});
