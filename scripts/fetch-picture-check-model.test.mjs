/**
 * The build-time fetch of the picture check's model (fetch-picture-check-model.mjs): checked
 * size and sha256, the redirect followed, stopped on a stall or a timeout, nothing written on any
 * failure — and the places that ship the copy kept in step with the pins.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXED_TIME, fetchPictureCheckModel } from './fetch-picture-check-model.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(repoRoot, 'scripts', 'fetch-picture-check-model.mjs');
const sha = text => createHash('sha256').update(text).digest('hex');

const WEIGHTS = 'pretend weights, as converted';
const SMALL = { 'config.json': '{"a":1}', 'preprocessor_config.json': '{"b":2}' };
const pins = [
  ...Object.entries(SMALL).map(([file, text]) => ({ file, sha256: sha(text), bytes: text.length })),
  { file: 'onnx/model_quantized.onnx', sha256: sha(WEIGHTS), bytes: WEIGHTS.length },
];

let dirs = [];
let servers = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'castcut-model-fetch-'));
  dirs.push(dir);
  return dir;
};

/** A folder laid out like models/picture-check in git. */
function committed({ notice = `weights sha256 ${sha(WEIGHTS)}` } = {}) {
  const root = tmp();
  const dir = path.join(root, 'castcut', 'nsfw_image_detection');
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(SMALL)) fs.writeFileSync(path.join(dir, file), text);
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Apache License 2.0');
  fs.writeFileSync(path.join(dir, 'NOTICE'), notice);
  return root;
}

/** A local server: `/asset/model_quantized.onnx` redirects to `/files/…`, as GitHub does. */
async function serve(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
const redirectingTo = body => (request, response) => {
  if (request.url === '/asset/model_quantized.onnx') {
    response.writeHead(302, { location: '/files/model_quantized.onnx' });
    response.end();
  } else if (request.url === '/files/model_quantized.onnx') {
    response.end(body);
  } else {
    response.writeHead(404);
    response.end('Not Found');
  }
};

const options = (committedDir, dest, from, extra = {}) => ({
  pins,
  weightsFile: 'onnx/model_quantized.onnx',
  releaseUrl: 'http://unused.invalid',
  assetName: file => file.split('/').pop(),
  committedDir,
  dest,
  from,
  log: () => {},
  ...extra,
});
const listed = root =>
  fs.existsSync(root)
    ? fs.readdirSync(root, { recursive: true }).filter(name => fs.statSync(path.join(root, name)).isFile()).sort()
    : [];

afterEach(async () => {
  for (const server of servers) await new Promise(resolve => server.close(resolve));
  servers = [];
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe('fetch-picture-check-model', () => {
  it('follows the redirect, checks size and sha256, copies the files in git, fixes every time', async () => {
    const base = await serve(redirectingTo(WEIGHTS));
    const dest = tmp();
    const result = await fetchPictureCheckModel(options(committed(), dest, `${base}/asset`));
    const dir = path.join(dest, 'castcut', 'nsfw_image_detection');
    assert.equal(result.modelDir, dir);
    assert.equal(fs.readFileSync(path.join(dir, 'onnx', 'model_quantized.onnx'), 'utf8'), WEIGHTS);
    assert.deepEqual(listed(dest), [
      'castcut/nsfw_image_detection/LICENSE',
      'castcut/nsfw_image_detection/NOTICE',
      'castcut/nsfw_image_detection/config.json',
      'castcut/nsfw_image_detection/onnx/model_quantized.onnx',
      'castcut/nsfw_image_detection/preprocessor_config.json',
    ].map(name => name.split('/').join(path.sep)));
    // The copy's own folder too: a Docker COPY of it carries that folder's time into the layer.
    for (const name of ['.', 'castcut', ...listed(dest)]) {
      assert.equal(fs.statSync(path.join(dest, name)).mtimeMs, FIXED_TIME.getTime(), name);
    }
  });

  it('wrong bytes of the right size: refused, nothing written', async () => {
    const base = await serve(redirectingTo('x'.repeat(WEIGHTS.length)));
    const dest = tmp();
    await assert.rejects(fetchPictureCheckModel(options(committed(), dest, `${base}/asset`)), /sha256 [0-9a-f]{64}, not the pinned/);
    assert.deepEqual(listed(dest), []);
  });

  it('more bytes than the pin: stopped, nothing written', async () => {
    const base = await serve((request, response) => {
      response.writeHead(200);
      response.end(`${WEIGHTS} and then some more`);
    });
    const dest = tmp();
    await assert.rejects(fetchPictureCheckModel(options(committed(), dest, base)), /pinned \d+/);
    assert.deepEqual(listed(dest), []);
  });

  it('a missing asset (404): the build stops, nothing written', async () => {
    const base = await serve(redirectingTo(WEIGHTS));
    const dest = tmp();
    await assert.rejects(fetchPictureCheckModel(options(committed(), dest, `${base}/nothing-here`)), /HTTP 404/);
    assert.deepEqual(listed(dest), []);
  });

  it('a stalled download is stopped, not left hanging; nothing written', async () => {
    const base = await serve((request, response) => {
      response.writeHead(200);
      response.write(WEIGHTS.slice(0, 4)); // then nothing more
    });
    const dest = tmp();
    const started = Date.now();
    await assert.rejects(
      fetchPictureCheckModel(options(committed(), dest, base, { stallMs: 200, timeoutMs: 5000 })),
      /stalled for 200 ms/
    );
    assert.ok(Date.now() - started < 4000);
    assert.deepEqual(listed(dest), []);
  });

  it('a download that runs too long is stopped', async () => {
    const base = await serve((request, response) => {
      response.writeHead(200);
      const timer = setInterval(() => response.write('.'), 20);
      response.on('close', () => clearInterval(timer));
    });
    await assert.rejects(
      fetchPictureCheckModel(options(committed(), tmp(), base, { stallMs: 5000, timeoutMs: 300 })),
      /timed out after 300 ms|more than the pinned/
    );
  });

  it('weights already there and matching: no download', async () => {
    const base = await serve(redirectingTo(WEIGHTS));
    const source = committed();
    const dest = tmp();
    await fetchPictureCheckModel(options(source, dest, `${base}/asset`));
    let asked = 0;
    const result = await fetchPictureCheckModel(
      options(source, dest, `${base}/asset`, { fetchImpl: async () => (asked += 1, new Response('')) })
    );
    assert.equal(asked, 0);
    assert.match(result.did[0], /already there and matches/);
  });

  it('weights there but wrong: never overwritten', async () => {
    const dest = tmp();
    const target = path.join(dest, 'castcut', 'nsfw_image_detection', 'onnx', 'model_quantized.onnx');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'someone else’s file');
    await assert.rejects(fetchPictureCheckModel(options(committed(), dest, 'http://unused.invalid')), /does not match its pin/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'someone else’s file');
  });

  it('a file in git that does not match its pin, or a NOTICE without the weights hash, stops the build', async () => {
    const source = committed();
    fs.writeFileSync(path.join(source, 'castcut', 'nsfw_image_detection', 'config.json'), '{"a":2}');
    await assert.rejects(fetchPictureCheckModel(options(source, tmp(), 'http://unused.invalid')), /config\.json in git/);
    await assert.rejects(
      fetchPictureCheckModel(options(committed({ notice: 'no hash here' }), tmp(), 'http://unused.invalid')),
      /NOTICE does not name the pinned weights/
    );
  });

  it('from a local folder (a build before the release asset exists): same checks', async () => {
    const folder = tmp();
    fs.writeFileSync(path.join(folder, 'model_quantized.onnx'), WEIGHTS);
    const dest = tmp();
    await fetchPictureCheckModel(options(committed(), dest, folder));
    assert.equal(listed(dest).length, 5);
    const bad = tmp();
    fs.writeFileSync(path.join(bad, 'model_quantized.onnx'), 'short');
    const dest2 = tmp();
    await assert.rejects(fetchPictureCheckModel(options(committed(), dest2, bad)), /5 bytes, not the pinned/);
    assert.deepEqual(listed(dest2), []);
  });

  it('runs on plain Node (type stripping reads the pins), without tsx', () => {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const dest = tmp();
    const run = spawnSync(process.execPath, [SCRIPT, '--verify', '--dest', dest], { env, encoding: 'utf8' });
    assert.equal(run.status, 1, run.stderr);
    // The pins were read (it names the pinned file), and the copy at dest is incomplete.
    assert.match(run.stderr, /Picture check model: config\.json in .*: missing/);
  });
});

describe('the shipped copy, kept in step with the pins', () => {
  const read = file => fs.readFileSync(path.join(repoRoot, file), 'utf8');

  it('the files in git match their pins, and the NOTICE names the weights', async () => {
    const pinsModule = await import('../src/lib/adult/nudity-model-pins.ts');
    const dir = path.join(repoRoot, 'models', 'picture-check', ...pinsModule.NUDITY_BUNDLED_MODEL_ID.split('/'));
    for (const pin of pinsModule.NUDITY_MODEL_PINS.filter(p => p.file !== pinsModule.NUDITY_MODEL_FILE)) {
      const bytes = fs.readFileSync(path.join(dir, pin.file));
      assert.equal(bytes.length, pin.bytes, pin.file);
      assert.equal(sha(bytes), pin.sha256, pin.file);
    }
    const weights = pinsModule.NUDITY_MODEL_PINS.find(p => p.file === pinsModule.NUDITY_MODEL_FILE);
    assert.match(read('models/picture-check/castcut/nsfw_image_detection/NOTICE'), new RegExp(weights.sha256));
    assert.match(read('models/picture-check/castcut/nsfw_image_detection/LICENSE'), /Apache License\s+Version 2\.0/);
    assert.match(read('.gitattributes'), /^models\/picture-check\/\*\* -text$/m);
    assert.match(read('.gitignore'), /^models\/picture-check\/\*\*\/onnx\/$/m);
  });

  it('the Docker image fetches it in its own stage and points the server at it', () => {
    const dockerfile = read('Dockerfile');
    assert.match(dockerfile, /^FROM base AS picture-check-model$/m);
    assert.match(dockerfile, /RUN node scripts\/fetch-picture-check-model\.mjs --dest \/picture-check-model/);
    assert.match(dockerfile, /^COPY --link --from=picture-check-model \/picture-check-model \/app\/picture-check-model$/m);
    assert.match(dockerfile, /^ENV CASTCUT_NUDITY_BUNDLED_MODEL_DIR=\/app\/picture-check-model$/m);
  });

  it('the release fetches it before the desktop staging, and the desktop app points the server at it', () => {
    const release = read('.github/workflows/release.yml');
    const desktop = release.slice(release.indexOf('\n  desktop:'));
    const fetchAt = desktop.indexOf('npm run model:fetch');
    assert.ok(fetchAt > 0 && fetchAt < desktop.indexOf('npm run desktop:stage'), 'model:fetch before desktop:stage');
    const releaseJob = release.slice(0, release.indexOf('\n  docker:'));
    assert.ok(releaseJob.includes('npm run model:fetch'), 'the release job (dry runs too) checks the asset');
    assert.match(read('desktop/src-tauri/src/lib.rs'), /"CASTCUT_NUDITY_BUNDLED_MODEL_DIR",\s*resource_dir\.join\("picture-check-model"\)/);
  });
});
