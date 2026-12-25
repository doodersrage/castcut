import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { createHash } from 'node:crypto';
import {
  materializeHashedExternals,
  onnxBindingsMissingRuntime,
  stagePictureCheckModel,
  vendorOnnxRuntimeNativeLibs,
} from './stage-standalone.mjs';

// Issue #8 (Windows 4.2.2): the installed server had no `.next/node_modules/sharp-<hash>`, and
// every route loading sharp failed with "Cannot find package 'sharp-20c6a5da84e2135f'".
describe('desktop staging: Turbopack hashed externals', () => {
  const dirs = [];
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });

  async function server() {
    const root = await mkdtemp(path.join(tmpdir(), 'castcut-stage-'));
    dirs.push(root);
    const serverDir = path.join(root, 'server');
    const repoModules = path.join(root, 'repo-node_modules');
    await mkdir(path.join(serverDir, '.next', 'server', 'chunks'), { recursive: true });
    await writeFile(
      path.join(serverDir, '.next', 'server', 'chunks', 'a.js'),
      'e.x("sharp-0123456789abcdef", () => require("sharp-0123456789abcdef")); e.y("@scope/pkg-fedcba9876543210")'
    );
    // sharp traced into the server, linked as Turbopack links it.
    await mkdir(path.join(serverDir, 'node_modules', 'sharp'), { recursive: true });
    await writeFile(path.join(serverDir, 'node_modules', 'sharp', 'package.json'), '{"name":"sharp"}');
    await mkdir(path.join(serverDir, '.next', 'node_modules'), { recursive: true });
    await symlink(
      '../../node_modules/sharp',
      path.join(serverDir, '.next', 'node_modules', 'sharp-0123456789abcdef')
    );
    // @scope/pkg: no link at all (as on the Windows installer), only in the repo's node_modules.
    await mkdir(path.join(repoModules, '@scope', 'pkg'), { recursive: true });
    await writeFile(path.join(repoModules, '@scope', 'pkg', 'package.json'), '{"name":"@scope/pkg"}');
    return { serverDir, repoModules };
  }

  it('replaces a link with a real copy and makes a missing one from node_modules', async () => {
    const { serverDir, repoModules } = await server();
    const made = await materializeHashedExternals(serverDir, repoModules);
    assert.deepEqual(made.sort(), ['@scope/pkg-fedcba9876543210', 'sharp-0123456789abcdef']);
    for (const name of made) {
      const at = path.join(serverDir, '.next', 'node_modules', name);
      assert.equal((await lstat(at)).isSymbolicLink(), false);
      assert.match(await readFile(path.join(at, 'package.json'), 'utf8'), /"name"/);
    }
    // Run again: nothing left to do.
    assert.deepEqual(await materializeHashedExternals(serverDir, repoModules), []);
  });

  it('fails the staging when a package the server asks for is nowhere', async () => {
    const { serverDir } = await server();
    await assert.rejects(
      materializeHashedExternals(serverDir, path.join(serverDir, 'no-such-node_modules')),
      /@scope\/pkg-fedcba9876543210/
    );
  });
});

// v4.64.0: the server loads onnxruntime-node from Turbopack's hashed copy, which held the binding
// but not libonnxruntime.so.1 beside it. linuxdeploy failed the AppImage ("Could not find
// dependency: libonnxruntime.so.1") and the .deb read pictures on the WebAssembly fallback.
describe('desktop staging: onnxruntime-node native libraries', () => {
  const dirs = [];
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });
  const HASHED = path.join('.next', 'node_modules', 'onnxruntime-node-439352bfaa39ddc3');
  const bin = (pkg, os, arch) => path.join(pkg, 'bin', 'napi-v6', os, arch);

  async function put(dir, files) {
    await mkdir(dir, { recursive: true });
    for (const file of files) await writeFile(path.join(dir, file), file);
  }

  /** The v4.64.0 staged layout: the main copy vendored, the hashed copy a traced binding only. */
  async function server(os = 'linux', arch = 'x64') {
    const root = await mkdtemp(path.join(tmpdir(), 'castcut-stage-ort-'));
    dirs.push(root);
    const serverDir = path.join(root, 'server');
    const repoModules = path.join(root, 'repo-node_modules');
    const source = path.join(repoModules, 'onnxruntime-node');
    await put(bin(source, 'linux', 'x64'), [
      'onnxruntime_binding.node',
      'libonnxruntime.so.1',
      'libonnxruntime_providers_shared.so',
      'libonnxruntime_providers_cuda.so',
    ]);
    await put(bin(source, 'darwin', 'arm64'), [
      'onnxruntime_binding.node',
      'libonnxruntime.1.dylib',
      'libonnxruntime.1.30.0.dylib',
    ]);
    await put(bin(source, 'win32', 'x64'), ['onnxruntime_binding.node', 'onnxruntime.dll', 'DirectML.dll']);
    await put(bin(path.join(serverDir, 'node_modules', 'onnxruntime-node'), os, arch), [
      'onnxruntime_binding.node',
    ]);
    await put(bin(path.join(serverDir, HASHED), os, arch), ['onnxruntime_binding.node']);
    return { serverDir, repoModules };
  }

  it("finds the v4.64.0 layout's hashed copy without its library", async () => {
    const { serverDir } = await server();
    assert.deepEqual((await onnxBindingsMissingRuntime(serverDir)).sort(), [
      path.join(HASHED, 'bin', 'napi-v6', 'linux', 'x64', 'libonnxruntime.so.1'),
      path.join('node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'linux', 'x64', 'libonnxruntime.so.1'),
    ].sort());
  });

  for (const [os, arch, runtime] of [
    ['linux', 'x64', 'libonnxruntime.so.1'],
    ['darwin', 'arm64', 'libonnxruntime.1.dylib'],
    ['win32', 'x64', 'onnxruntime.dll'],
  ]) {
    it(`puts ${runtime} beside every ${os} binding, the hashed copy too`, async () => {
      const { serverDir, repoModules } = await server(os, arch);
      await vendorOnnxRuntimeNativeLibs(serverDir, repoModules, { platform: os, arch });
      assert.deepEqual(await onnxBindingsMissingRuntime(serverDir), []);
      for (const pkg of [path.join('node_modules', 'onnxruntime-node'), HASHED]) {
        const dir = bin(path.join(serverDir, pkg), os, arch);
        assert.equal(await readFile(path.join(dir, runtime), 'utf8'), runtime);
      }
    });
  }

  it('vendors CPU files only, and only for the platform being built', async () => {
    const { serverDir, repoModules } = await server();
    // A GPU provider the trace pulled in is dropped.
    await put(bin(path.join(serverDir, HASHED), 'linux', 'x64'), ['libonnxruntime_providers_cuda.so']);
    await vendorOnnxRuntimeNativeLibs(serverDir, repoModules, { platform: 'linux', arch: 'x64' });
    for (const pkg of [path.join('node_modules', 'onnxruntime-node'), HASHED]) {
      const dir = bin(path.join(serverDir, pkg), 'linux', 'x64');
      assert.deepEqual((await readdir(dir)).sort(), [
        'libonnxruntime.so.1',
        'libonnxruntime_providers_shared.so',
        'onnxruntime_binding.node',
      ]);
    }
    assert.deepEqual(
      await readdir(path.join(serverDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6')),
      ['linux']
    );
  });
});

describe('desktop staging: the picture check model', () => {
  const dirs = [];
  after(async () => {
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  });
  const sha = text => createHash('sha256').update(text).digest('hex');
  const WEIGHTS = 'pretend weights';
  const SMALL = { 'config.json': '{"a":1}', 'preprocessor_config.json': '{"b":2}' };
  const pins = [
    ...Object.entries(SMALL).map(([file, text]) => ({ file, sha256: sha(text), bytes: text.length })),
    { file: 'onnx/model_quantized.onnx', sha256: sha(WEIGHTS), bytes: WEIGHTS.length },
  ];
  const pinOptions = { pins, weightsFile: 'onnx/model_quantized.onnx', releaseUrl: 'http://unused.invalid', assetName: f => f.split('/').pop() };

  async function repo(weights) {
    const root = await mkdtemp(path.join(tmpdir(), 'castcut-stage-model-'));
    dirs.push(root);
    const dir = path.join(root, 'models', 'castcut', 'nsfw_image_detection');
    await mkdir(path.join(dir, 'onnx'), { recursive: true });
    for (const [file, text] of Object.entries(SMALL)) await writeFile(path.join(dir, file), text);
    await writeFile(path.join(dir, 'LICENSE'), 'Apache License 2.0');
    await writeFile(path.join(dir, 'NOTICE'), `weights ${sha(WEIGHTS)}`);
    if (weights !== undefined) await writeFile(path.join(dir, 'onnx', 'model_quantized.onnx'), weights);
    const serverDir = path.join(root, 'server');
    await mkdir(serverDir, { recursive: true });
    return { committedDir: path.join(root, 'models'), serverDir };
  }

  it('copies the checked model, LICENSE and NOTICE into the staged server', async () => {
    const { committedDir, serverDir } = await repo(WEIGHTS);
    await stagePictureCheckModel(serverDir, { ...pinOptions, committedDir });
    const at = path.join(serverDir, 'picture-check-model', 'castcut', 'nsfw_image_detection');
    assert.equal(await readFile(path.join(at, 'onnx', 'model_quantized.onnx'), 'utf8'), WEIGHTS);
    assert.match(await readFile(path.join(at, 'NOTICE'), 'utf8'), new RegExp(sha(WEIGHTS)));
    assert.equal(await readFile(path.join(at, 'LICENSE'), 'utf8'), 'Apache License 2.0');
  });

  for (const [what, weights] of [['missing', undefined], ['wrong', 'other weights!!']]) {
    it(`refuses to stage when the weights are ${what}, and leaves no partial copy`, async () => {
      const { committedDir, serverDir } = await repo(weights);
      await assert.rejects(
        stagePictureCheckModel(serverDir, { ...pinOptions, committedDir }),
        /can't be staged \(run npm run model:fetch first\)/
      );
      await assert.rejects(lstat(path.join(serverDir, 'picture-check-model')), { code: 'ENOENT' });
    });
  }
});
