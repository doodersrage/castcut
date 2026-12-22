/**
 * The picture check's runtimes for real (onnxruntime-node and onnxruntime-web), on a tiny model
 * built here: the load asks no server — before and after the isolate tool has changed
 * transformers.js's settings — the WebAssembly fallback is said with its reason, and a missing or
 * mismatched file still holds every take.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const server = () => import('./nudity-classifier-server');

/* ------------------------- a tiny ONNX model, encoded by hand ------------------------- */

function varint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest > 127) {
    out.push((rest & 127) | 128);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return out;
}
const field = (number: number, data: number[]) => [
  ...varint((number << 3) | 2),
  ...varint(data.length),
  ...data,
];
const int = (number: number, value: number) => [...varint(number << 3), ...varint(value)];
const text = (number: number, value: string) => field(number, [...Buffer.from(value)]);
const valueInfo = (name: string, dims: number[]) => [
  ...text(1, name),
  ...field(2, field(1, [...int(1, 1), ...field(2, dims.flatMap(dim => field(1, int(1, dim))))])),
];

/**
 * pixel_values [1,3,224,224] → logits [1,2] = channel means × [[0,4],[0,0],[0,-4]]: a red picture
 * reads as nsfw (score ~1), a blue one as normal (~0), on the model's ±1 input.
 */
function tinyModel(): Buffer {
  const weights = Buffer.alloc(6 * 4);
  [0, 4, 0, 0, 0, -4].forEach((value, index) => weights.writeFloatLE(value, index * 4));
  const node = (inputs: string[], outputs: string[], op: string, attributes: number[][] = []) => [
    ...inputs.flatMap(name => text(1, name)),
    ...outputs.flatMap(name => text(2, name)),
    ...text(4, op),
    ...attributes.flatMap(attribute => field(5, attribute)),
  ];
  const graph = [
    ...field(
      1,
      node(['pixel_values'], ['mean'], 'ReduceMean', [
        [...text(1, 'axes'), ...int(8, 2), ...int(8, 3), ...int(20, 7)],
        [...text(1, 'keepdims'), ...int(3, 0), ...int(20, 2)],
      ])
    ),
    ...field(1, node(['mean', 'w'], ['logits'], 'MatMul')),
    ...text(2, 'tiny'),
    ...field(5, [...int(1, 3), ...int(1, 2), ...int(2, 1), ...text(8, 'w'), ...field(9, [...weights])]),
    ...field(11, valueInfo('pixel_values', [1, 3, 224, 224])),
    ...field(12, valueInfo('logits', [1, 2])),
  ];
  return Buffer.from([...int(1, 7), ...field(8, [...text(1, ''), ...int(2, 13)]), ...field(7, graph)]);
}

/* ------------------------------------ the folders ------------------------------------ */

const REPO_MODEL = path.join(process.cwd(), 'models', 'picture-check', 'castcut', 'nsfw_image_detection');
/** The shipped config files (as pinned) and the tiny weights. */
const FILES: Record<string, Buffer> = {
  'config.json': fsSync.readFileSync(path.join(REPO_MODEL, 'config.json')),
  'preprocessor_config.json': fsSync.readFileSync(path.join(REPO_MODEL, 'preprocessor_config.json')),
  'onnx/model_quantized.onnx': tinyModel(),
};
const pins = Object.entries(FILES).map(([file, bytes]) => ({
  file,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  bytes: bytes.length,
}));

const SHIPPED_ID = 'castcut/nsfw_image_detection';
const DATA_ID = 'onnx-community/nsfw_image_detection-ONNX';
let dirs: string[] = [];
const saved = {
  data: process.env.CASTCUT_NUDITY_MODEL_DIR,
  bundled: process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR,
  backend: process.env.CASTCUT_NUDITY_BACKEND,
};

function folder(files: Record<string, Buffer>, id: string): string {
  const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'castcut-nudity-runtime-'));
  dirs.push(root);
  for (const [file, bytes] of Object.entries(files)) {
    const target = path.join(root, ...id.split('/'), ...file.split('/'));
    fsSync.mkdirSync(path.dirname(target), { recursive: true });
    fsSync.writeFileSync(target, bytes);
  }
  return root;
}

const solid = (r: number, g: number, b: number) =>
  sharp({ create: { width: 32, height: 32, channels: 3, background: { r, g, b } } })
    .png()
    .toBuffer();

/** Every TCP connection the code under test tries while `run` goes (the guard refuses them). */
async function connectionsDuring(run: () => Promise<void>): Promise<string[]> {
  const tried: string[] = [];
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = (Array.isArray(args[0]) ? args[0][0] : args[0]) as
      | { host?: string; port?: number }
      | undefined;
    tried.push(`${first?.host ?? '?'}:${first?.port ?? '?'}`);
    return (connect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof connect;
  try {
    await run();
  } finally {
    net.Socket.prototype.connect = connect;
  }
  return tried;
}

/** What isolate-subject-server.ts does to transformers.js's settings when its tool loads. */
async function isolateToolLoaded(): Promise<() => void> {
  const { env } = await import('@huggingface/transformers');
  const before = {
    allowLocalModels: env.allowLocalModels,
    allowRemoteModels: env.allowRemoteModels,
    remoteHost: env.remoteHost,
  };
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.remoteHost = 'https://hf-mirror.invalid/';
  return () => Object.assign(env, before);
}

afterEach(async () => {
  (await server()).setNudityClassifierForTests(null);
  for (const dir of dirs) fsSync.rmSync(dir, { recursive: true, force: true });
  dirs = [];
  for (const [name, value] of [
    ['CASTCUT_NUDITY_MODEL_DIR', saved.data],
    ['CASTCUT_NUDITY_BUNDLED_MODEL_DIR', saved.bundled],
    ['CASTCUT_NUDITY_BACKEND', saved.backend],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** Reads a red and a blue still with the real runtime; returns the scores and the status. */
async function readRedAndBlue() {
  const s = await server();
  s.setNudityClassifierForTests({ pins });
  const red = await s.classifyPictureBytes(await solid(255, 0, 0));
  const blue = await s.classifyPictureBytes(await solid(0, 0, 255));
  return { red, blue, status: s.nudityClassifierStatus(), model: await s.nudityModelStatus() };
}

describe('the model runtime (real onnxruntime, tiny model)', () => {
  for (const isolate of [false, true]) {
    for (const where of ['shipped', 'data'] as const) {
      it(`onnxruntime-node reads the ${where} copy and asks no server${isolate ? ', after the isolate tool changed transformers.js settings' : ''}`, async () => {
        delete process.env.CASTCUT_NUDITY_BACKEND;
        if (where === 'shipped') {
          process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = folder(FILES, SHIPPED_ID);
        } else {
          delete process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR;
          process.env.CASTCUT_NUDITY_MODEL_DIR = folder(FILES, DATA_ID);
        }
        const restore = isolate ? await isolateToolLoaded() : () => {};
        let result!: Awaited<ReturnType<typeof readRedAndBlue>>;
        try {
          const tried = await connectionsDuring(async () => {
            result = await readRedAndBlue();
          });
          assert.deepEqual(tried, [], 'the model load made no connection');
        } finally {
          restore();
        }
        assert.equal(result.red.flag, 'adult');
        assert.ok((result.red.score ?? 0) > 0.99);
        assert.equal(result.blue.flag, 'clean');
        assert.ok((result.blue.score ?? 1) < 0.01);
        assert.equal(result.status.backend, 'onnxruntime-node');
        assert.equal(result.status.backendWhy, undefined);
        assert.equal(result.model.loadedFrom, where === 'shipped' ? 'bundled' : 'downloaded');
      });
    }
  }

  it('onnxruntime-node failing to start: WebAssembly, logged and shown with the reason, same scores', async () => {
    process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = folder(FILES, SHIPPED_ID);
    const warn = mock.method(console, 'warn', () => {});
    try {
      const s = await server();
      s.setNudityClassifierForTests({
        pins,
        native: async () => {
          throw new Error('no native build for this system');
        },
      });
      const red = await s.classifyPictureBytes(await solid(255, 0, 0));
      const blue = await s.classifyPictureBytes(await solid(0, 0, 255));
      assert.equal(red.flag, 'adult');
      assert.equal(blue.flag, 'clean');
      const status = s.nudityClassifierStatus();
      assert.equal(status.backend, 'onnxruntime-web');
      assert.match(status.backendWhy ?? '', /onnxruntime-node could not start: no native build/);
      const lines = warn.mock.calls.map(call => String(call.arguments[0]));
      assert.ok(lines.some(line => /onnxruntime-web.*no native build for this system/.test(line)));
    } finally {
      warn.mock.restore();
    }
  });

  it('WebAssembly asked for (CASTCUT_NUDITY_BACKEND=wasm) is said as such', async () => {
    process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = folder(FILES, SHIPPED_ID);
    process.env.CASTCUT_NUDITY_BACKEND = 'wasm';
    const warn = mock.method(console, 'warn', () => {});
    try {
      const { red, status } = await readRedAndBlue();
      assert.equal(red.flag, 'adult');
      assert.equal(status.backend, 'onnxruntime-web');
      assert.match(status.backendWhy ?? '', /CASTCUT_NUDITY_BACKEND=wasm/);
    } finally {
      warn.mock.restore();
    }
  });

  it('a mismatched weights file holds every take: unknown, nothing loaded, no connection', async () => {
    const other = Buffer.concat([FILES['onnx/model_quantized.onnx']!, Buffer.from([0])]);
    process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = folder(
      { ...FILES, 'onnx/model_quantized.onnx': other },
      SHIPPED_ID
    );
    let result!: Awaited<ReturnType<typeof readRedAndBlue>>;
    const tried = await connectionsDuring(async () => {
      result = await readRedAndBlue();
    });
    assert.deepEqual(tried, []);
    assert.equal(result.red.flag, 'unknown');
    assert.equal(result.blue.flag, 'unknown');
    assert.match(result.red.why ?? '', /integrity check failed/);
    assert.equal(result.status.loaded, false);
    assert.equal(result.model.state, 'mismatch');
  });

  it('a missing file in the shipped copy holds every take: unknown, nothing loaded, no connection', async () => {
    const { 'preprocessor_config.json': _missing, ...rest } = FILES;
    process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR = folder(rest, SHIPPED_ID);
    let result!: Awaited<ReturnType<typeof readRedAndBlue>>;
    const tried = await connectionsDuring(async () => {
      result = await readRedAndBlue();
    });
    assert.deepEqual(tried, []);
    assert.equal(result.red.flag, 'unknown');
    assert.equal(result.blue.flag, 'unknown');
    assert.match(result.red.why ?? '', /reinstall the app/);
    assert.equal(result.status.loaded, false);
    assert.equal(result.model.state, 'missing');
  });
});

describe('the model input', () => {
  it('is transformers.js\'s preprocessing bit for bit (the pipeline the rates were measured with)', async () => {
    const { AutoProcessor, RawImage } = await import('@huggingface/transformers');
    const root = path.join(process.cwd(), 'models', 'picture-check');
    const { nudityInputTensor } = await server();
    const tried = await connectionsDuring(async () => {
      const processor = await AutoProcessor.from_pretrained(SHIPPED_ID, {
        cache_dir: root,
        local_files_only: true,
      });
      // Sizes that resize unevenly, a gradient (where a last-bit difference moved the 8-bit
      // model's score by ~0.01) and noise.
      for (const [width, height, seed] of [
        [442, 296, 1],
        [283, 900, 2],
        [1059, 186, 3],
        [224, 224, 4],
      ] as const) {
        const data = new Uint8Array(width * height * 3);
        for (let index = 0; index < data.length; index += 1) {
          const pixel = Math.floor(index / 3);
          data[index] =
            seed % 2
              ? Math.floor(((pixel % width) / width) * 200 + ((pixel / width / height) * 55))
              : (index * 2654435761 + seed) % 251;
        }
        const ours = await nudityInputTensor({ data, width, height });
        const theirs = await processor(new RawImage(new Uint8ClampedArray(data), width, height, 3));
        assert.deepEqual(theirs.pixel_values.dims, [1, 3, 224, 224]);
        const expected = theirs.pixel_values.data as Float32Array;
        let differing = 0;
        for (let index = 0; index < ours.length; index += 1) {
          if (ours[index] !== expected[index]) differing += 1;
        }
        assert.equal(differing, 0, `${width}x${height}: ${differing} values differ`);
      }
    });
    assert.deepEqual(tried, []);
  });
});
