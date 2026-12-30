/**
 * The picture check model's status (nudityModelStatus) asked for many times at once: one read of
 * each file, shared by the asks that wait for it. A load still reads and hashes the files itself.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

mock.module('server-only', { defaultExport: {}, namedExports: {} });
const server = () => import('./nudity-classifier-server');

const WEIGHTS = 'onnx/model_quantized.onnx';
const GOOD: Record<string, string> = {
  'config.json': '{"id2label":{"0":"normal","1":"nsfw"}}',
  'preprocessor_config.json': '{"image_mean":[0.5,0.5,0.5]}',
  [WEIGHTS]: 'weights-as-measured',
};
const pins = Object.entries(GOOD).map(([file, text]) => ({
  file,
  sha256: createHash('sha256').update(text).digest('hex'),
  bytes: Buffer.byteLength(text),
}));
const saved = {
  data: process.env.CASTCUT_NUDITY_MODEL_DIR,
  bundled: process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR,
};
const restore = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};
const picture = (shade: number) =>
  sharp({
    create: { width: 24, height: 24, channels: 3, background: { r: shade, g: shade, b: shade } },
  })
    .png()
    .toBuffer();
/** Waits for what must happen first, however slow the machine is. */
async function until(happened: () => boolean, what: string): Promise<void> {
  for (const end = Date.now() + 30_000; !happened(); ) {
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

describe('the model status, asked for many times at once', () => {
  let root = '';
  let loads = 0;
  /** Reads of the weights begun so far; `held` runs on each one's bytes before they are given. */
  let reads = 0;
  /** Looks at the weights' size and time so far: two an ask (is it there; its key). */
  let looks = 0;
  let held: (nth: number) => Promise<void> = async () => {};
  const at = (file: string) =>
    path.join(root, 'onnx-community', 'nsfw_image_detection-ONNX', ...file.split('/'));

  const reading = () => until(() => reads === 1, 'the first read of the weights');

  /** The first read of the weights waits until the returned function is called. */
  function holdFirst(): () => void {
    let go = () => {};
    const gate = new Promise<void>(resolve => (go = resolve));
    held = async nth => {
      if (nth === 1) await gate;
    };
    return () => go();
  }

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-model-status-'));
    for (const [file, text] of Object.entries(GOOD)) {
      fs.mkdirSync(path.dirname(at(file)), { recursive: true });
      fs.writeFileSync(at(file), text);
      // A whole second, so a test can put the very same time back.
      fs.utimesSync(at(file), 1_700_000_000, 1_700_000_000);
    }
    process.env.CASTCUT_NUDITY_MODEL_DIR = root;
    delete process.env.CASTCUT_NUDITY_BUNDLED_MODEL_DIR;
    loads = 0;
    reads = 0;
    looks = 0;
    held = async () => {};
    const stat = fs.promises.stat;
    mock.method(fs.promises, 'stat', async (...args: Parameters<typeof stat>) => {
      const found = await stat(...args);
      // Counted once the asker has had its answer.
      if (String(args[0]) === at(WEIGHTS)) setImmediate(() => (looks += 1));
      return found;
    });
    const real = fs.promises.readFile;
    mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof real>) => {
      const nth = String(args[0]) === at(WEIGHTS) ? (reads += 1) : 0;
      const bytes = await real(...args);
      if (nth) await held(nth);
      return bytes;
    });
    (await server()).setNudityClassifierForTests({
      pins,
      runtime: async () => {
        loads += 1;
        return async () => 0.01;
      },
      fetch: (async () => {
        throw new Error('no network in tests');
      }) as unknown as typeof fetch,
    });
  });
  afterEach(async () => {
    mock.restoreAll();
    (await server()).setNudityClassifierForTests(null);
    fs.rmSync(root, { recursive: true, force: true });
    restore('CASTCUT_NUDITY_MODEL_DIR', saved.data);
    restore('CASTCUT_NUDITY_BUNDLED_MODEL_DIR', saved.bundled);
  });

  it('200 asks at once make one read, and all get its answer', async () => {
    const { nudityModelStatus } = await server();
    const go = holdFirst();
    const asks = Array.from({ length: 200 }, () => nudityModelStatus());
    await until(() => looks >= 2 * 200, '200 asks at the weights');
    // One that comes while the read runs joins it too.
    asks.push(nudityModelStatus());
    await until(() => looks >= 2 * 201, 'one more ask');
    go();
    const states = (await Promise.all(asks)).map(status => status.state);
    assert.deepEqual([...new Set(states)], ['downloaded']);
    assert.equal(reads, 1);
    assert.equal((await nudityModelStatus()).state, 'downloaded');
    assert.equal(reads, 1, 'remembered after it');
  });

  it('a read that fails is good for none of its asks, and the next ask reads again', async () => {
    const { nudityModelStatus } = await server();
    held = async nth => {
      if (nth === 1) await until(() => looks >= 2 * 20, '20 asks at the weights');
      if (nth === 1) throw new Error('the disk did not answer');
    };
    const failed = await Promise.all(Array.from({ length: 20 }, () => nudityModelStatus()));
    assert.equal(reads, 1);
    for (const status of failed) {
      assert.equal(status.state, 'missing');
      assert.match(status.lastError ?? '', /the disk did not answer/);
    }
    assert.equal((await nudityModelStatus()).state, 'downloaded');
    assert.equal(reads, 2);
  });

  it('a file swapped during a read: an ask then makes its own read, and the old one is not kept', async () => {
    const { nudityModelStatus } = await server();
    const go = holdFirst();
    const early = nudityModelStatus();
    await reading();
    fs.writeFileSync(at(WEIGHTS), 'another file, of another size');
    assert.equal((await nudityModelStatus()).state, 'mismatch', 'not given the read under way');
    assert.equal(reads, 2);
    go();
    await early;
    const later = await nudityModelStatus();
    assert.equal(later.state, 'mismatch');
    assert.deepEqual(later.files, [WEIGHTS]);
    assert.equal(reads, 2, 'the newer answer is still the one remembered');
  });

  it('a file swapped during a read and put back: the read of the other bytes is not remembered', async () => {
    const { nudityModelStatus } = await server();
    const go = holdFirst();
    const early = nudityModelStatus();
    await reading();
    // Another file now: the first read ends on a file that isn't the one it was asked about.
    fs.writeFileSync(at(WEIGHTS), 'another file, of another size');
    go();
    await early;
    fs.writeFileSync(at(WEIGHTS), 'weights-as-swapped!');
    fs.utimesSync(at(WEIGHTS), 1_700_000_000, 1_700_000_000);
    assert.equal((await nudityModelStatus()).state, 'mismatch', 'read again, not remembered');
    assert.equal(reads, 2);
  });

  it('a file swapped after its read is read again', async () => {
    const { nudityModelStatus } = await server();
    assert.equal((await nudityModelStatus()).state, 'downloaded');
    fs.writeFileSync(at(WEIGHTS), 'another file, of another size');
    assert.equal((await nudityModelStatus()).state, 'mismatch');
    assert.equal(reads, 2);
  });

  it('a load hashes the bytes afresh, whatever a status remembers', async () => {
    const { classifyPictureBytes, nudityModelStatus } = await server();
    assert.equal((await nudityModelStatus()).state, 'downloaded');
    // Changed with the same size and time: a status can't tell, a load must.
    fs.writeFileSync(at(WEIGHTS), 'weights-as-swapped!');
    fs.utimesSync(at(WEIGHTS), 1_700_000_000, 1_700_000_000);
    assert.equal((await nudityModelStatus()).state, 'downloaded');
    assert.equal(reads, 1);
    const read = await classifyPictureBytes(await picture(5));
    assert.equal(read.flag, 'unknown');
    assert.match(read.why ?? '', /model integrity check failed/);
    assert.equal(loads, 0);
    assert.equal(reads, 2, 'its own read');
  });

  it("a load during a status's read makes its own", async () => {
    const { classifyPictureBytes, nudityModelStatus } = await server();
    const go = holdFirst();
    const status = nudityModelStatus();
    await reading();
    assert.equal(reads, 1);
    assert.equal((await classifyPictureBytes(await picture(6))).flag, 'clean');
    assert.equal(loads, 1);
    assert.equal(reads, 2);
    go();
    assert.equal((await status).state, 'downloaded');
  });

  it('the reset for tests forgets a read under way', async () => {
    const { nudityModelStatus, setNudityClassifierForTests } = await server();
    const go = holdFirst();
    const early = nudityModelStatus();
    await reading();
    setNudityClassifierForTests({ pins });
    assert.equal((await nudityModelStatus()).state, 'downloaded');
    assert.equal(reads, 2);
    go();
    await early;
  });
});
