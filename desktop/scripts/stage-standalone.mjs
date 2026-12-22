import { cp, lstat, mkdir, readdir, readFile, readlink, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMITTED_DIR,
  MODEL_FOLDER,
  fetchPictureCheckModel,
} from '../../scripts/fetch-picture-check-model.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dest = path.join(repoRoot, 'desktop', 'src-tauri', 'resources', 'server');

async function mustExist(filePath, hint) {
  try {
    await stat(filePath);
  } catch {
    throw new Error(
      `${hint} Missing ${path.relative(repoRoot, filePath)}. Run npm run build first.`
    );
  }
}

/** The native files each onnxruntime-node platform folder needs besides its binding: the runtime it
 * links (Linux RUNPATH $ORIGIN/, macOS @loader_path, Windows the binding's own folder). CPU only:
 * CUDA/TensorRT provider files pull libcublas and break AppImage packaging on CI runners. */
export const ONNX_NATIVE_FILES = [
  // [platform, arch, the runtime library the binding links, optional extra files]
  ['linux', 'x64', 'libonnxruntime.so.1', ['libonnxruntime_providers_shared.so']],
  ['linux', 'arm64', 'libonnxruntime.so.1', ['libonnxruntime_providers_shared.so']],
  // 1.30.0's binding links @rpath/libonnxruntime.1.dylib (the list named 1.24.3's file before).
  ['darwin', 'arm64', 'libonnxruntime.1.dylib', []],
  ['darwin', 'x64', 'libonnxruntime.1.dylib', []],
  ['win32', 'x64', 'onnxruntime.dll', []],
];

/** Every file vendored for a platform folder ([] for one not listed). */
function nativeFiles(os, arch) {
  const row = ONNX_NATIVE_FILES.find(([o, a]) => o === os && a === arch);
  return row ? ['onnxruntime_binding.node', row[2], ...row[3]] : [];
}

const GPU_PROVIDERS = [
  'libonnxruntime_providers_cuda.so',
  'libonnxruntime_providers_tensorrt.so',
  'onnxruntime_providers_cuda.dll',
  'onnxruntime_providers_tensorrt.dll',
];

/** Every folder under `dir` holding an onnxruntime_binding.node, with its platform and arch. */
async function bindingFolders(dir) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await bindingFolders(full)));
    else if (entry.name === 'onnxruntime_binding.node') {
      const parts = dir.split(path.sep);
      out.push({ dir, os: parts.at(-2), arch: parts.at(-1) });
    }
  }
  return out;
}

/**
 * onnxruntime-node's native runtime beside every binding in the staged server. Next's trace
 * copies onnxruntime_binding.node but not the library it links, and the server loads the package
 * from Turbopack's hashed copy (.next/node_modules/onnxruntime-node-<hash>), not from
 * node_modules/onnxruntime-node. With only the latter filled, the v4.64.0 AppImage failed in
 * linuxdeploy ("Could not find dependency: libonnxruntime.so.1") and the .deb, .dmg and .exe
 * read pictures on the WebAssembly fallback ("libonnxruntime.so.1: cannot open shared object
 * file"). So every folder holding a binding gets the runtime it links, and node_modules/
 * onnxruntime-node gets this machine's platform (each installer is built on its own OS; the other
 * platforms' libraries were dead weight, and the macOS one would now add 44 MB to the others).
 */
export async function vendorOnnxRuntimeNativeLibs(
  serverDir,
  sourceNodeModules,
  { platform = process.platform, arch: hostArch = process.arch } = {}
) {
  const sourceBin = path.join(sourceNodeModules, 'onnxruntime-node', 'bin', 'napi-v6');
  const mainBin = path.join(serverDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6');
  const targets = [];
  if (nativeFiles(platform, hostArch).length) {
    try {
      await stat(path.join(sourceBin, platform, hostArch));
      targets.push({ dir: path.join(mainBin, platform, hostArch), os: platform, arch: hostArch });
    } catch {
      // not shipped by this onnxruntime-node
    }
  }
  for (const found of await bindingFolders(serverDir)) {
    if (!targets.some(t => t.dir === found.dir)) targets.push(found);
  }
  let copied = 0;
  for (const { dir, os, arch } of targets) {
    const files = nativeFiles(os, arch);
    if (files.length) await mkdir(dir, { recursive: true });
    for (const file of files) {
      const from = path.join(sourceBin, os, arch, file);
      try {
        await stat(from);
      } catch {
        continue;
      }
      await cp(from, path.join(dir, file), { force: true });
      copied += 1;
    }
    for (const file of GPU_PROVIDERS) await rm(path.join(dir, file), { force: true });
  }
  if (copied > 0) {
    console.log(
      `Vendored ${copied} onnxruntime-node CPU native file(s) into ${targets.length} folder(s) of the staged server`
    );
  }
}

/** Bindings in the staged server whose runtime library is not beside them ([] when all are). */
export async function onnxBindingsMissingRuntime(serverDir) {
  const missing = [];
  for (const { dir, os, arch } of await bindingFolders(serverDir)) {
    const runtime = ONNX_NATIVE_FILES.find(([o, a]) => o === os && a === arch)?.[2];
    if (!runtime) continue;
    try {
      await stat(path.join(dir, runtime));
    } catch {
      missing.push(path.relative(serverDir, path.join(dir, runtime)));
    }
  }
  return missing;
}

async function dropMuslNativePackages() {
  // The desktop app runs on glibc Linux, macOS and Windows — never musl (Alpine). Next's
  // standalone trace can copy sharp's musl build (@img/sharp-linuxmusl-*, @img/sharp-libvips-
  // linuxmusl-*), and linuxdeploy then fails the AppImage: "Could not find dependency:
  // libc.musl-x86_64.so.1" (v2.3.1 release, 2026-10-05).
  // Every copy, nested ones included (next/node_modules/@img/sharp-linuxmusl-x64 on v2.3.2).
  const dropped = [];
  const walk = async dir => {
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (path.basename(dir) === '@img' && entry.name.includes('linuxmusl')) {
        await rm(full, { recursive: true, force: true });
        dropped.push(path.relative(dest, full));
      } else if (
        entry.name === 'node_modules' ||
        entry.name.startsWith('@') ||
        dir.endsWith('node_modules')
      ) {
        await walk(full);
      }
    }
  };
  await walk(path.join(dest, 'node_modules'));
  if (dropped.length > 0) {
    console.log(`Dropped ${dropped.length} musl-only native package(s): ${dropped.join(', ')}`);
  }
}

/** Every file under `dir` (recursive), for scanning the server chunks. */
async function listFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full)));
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * Turbopack's hashed externals as real folders. A Turbopack standalone server loads packages it
 * keeps external (sharp, @napi-rs/canvas, @huggingface/transformers) as `<name>-<hash>`, through
 * symlinks in `.next/node_modules` (sharp-20c6a5da84e2135f -> ../../node_modules/sharp). On the
 * Windows installer they were missing: every route that loads sharp failed with
 * ERR_MODULE_NOT_FOUND "Cannot find package 'sharp-20c6a5da84e2135f'", so ComfyUI showed as
 * unreachable (issue #8, v4.2.2). Each name the server chunks ask for is made a real copy of the
 * package: a symlink replaced by what it points at, a missing one copied from node_modules.
 */
export async function materializeHashedExternals(serverDir, fallbackNodeModules) {
  const linkRoot = path.join(serverDir, '.next', 'node_modules');
  const wanted = new Set();
  const pattern = /["']((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)-([0-9a-f]{16})["']/g;
  for (const file of await listFiles(path.join(serverDir, '.next', 'server'))) {
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(pattern)) wanted.add(`${match[1]}|${match[2]}`);
  }
  const made = [];
  for (const key of wanted) {
    const [name, hash] = key.split('|');
    const at = path.join(linkRoot, `${name}-${hash}`);
    let info = null;
    try {
      info = await lstat(at);
    } catch {
      info = null;
    }
    if (info && !info.isSymbolicLink()) continue;
    // Where the package is: the link's own target, else the server's traced copy, else the repo's.
    const candidates = [];
    if (info?.isSymbolicLink()) candidates.push(path.resolve(path.dirname(at), await readlink(at)));
    candidates.push(
      path.join(serverDir, 'node_modules', name),
      path.join(fallbackNodeModules, name)
    );
    let source = null;
    for (const candidate of candidates) {
      try {
        if ((await stat(path.join(candidate, 'package.json'))).isFile()) {
          source = candidate;
          break;
        }
      } catch {
        // next
      }
    }
    if (!source) throw new Error(`No package for the server's external ${name}-${hash}.`);
    await rm(at, { recursive: true, force: true });
    await mkdir(path.dirname(at), { recursive: true });
    await cp(source, at, { recursive: true, dereference: true });
    made.push(`${name}-${hash}`);
  }
  if (made.length)
    console.log(`Made ${made.length} hashed external(s) real folders: ${made.join(', ')}`);
  return made;
}

/**
 * The picture check's model, shipped with the app: copied from models/picture-check (the weights
 * put there by `npm run model:fetch`) into the staged server's picture-check-model/, every file
 * checked against its pin. A missing or wrong file fails the staging — an installer without the
 * model would hold every take for the adult check until reinstalled. lib.rs points the server at
 * it (CASTCUT_NUDITY_BUNDLED_MODEL_DIR).
 */
export async function stagePictureCheckModel(serverDir, options = {}) {
  const committedDir = options.committedDir ?? COMMITTED_DIR;
  const weightsDir = path.join(committedDir, ...MODEL_FOLDER, 'onnx');
  const target = path.join(serverDir, 'picture-check-model');
  await rm(target, { recursive: true, force: true });
  try {
    const result = await fetchPictureCheckModel({
      ...options,
      committedDir,
      dest: target,
      from: weightsDir,
      log: () => {},
    });
    console.log(`Staged the picture check model at ${path.relative(repoRoot, result.modelDir)}`);
    return result;
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw new Error(
      `The picture check model can't be staged (run npm run model:fetch first): ${error instanceof Error ? error.message : error}`
    );
  }
}

async function main() {
  const standalone = path.join(repoRoot, '.next', 'standalone');
  const staticDir = path.join(repoRoot, '.next', 'static');
  const publicDir = path.join(repoRoot, 'public');
  await mustExist(path.join(standalone, 'server.js'), 'Standalone server is not built.');
  await mustExist(staticDir, 'Next static assets are not built.');
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  await cp(standalone, dest, { recursive: true });
  await mkdir(path.join(dest, '.next'), { recursive: true });
  await cp(staticDir, path.join(dest, '.next', 'static'), { recursive: true });
  await cp(publicDir, path.join(dest, 'public'), { recursive: true });
  await dropMuslNativePackages();
  await materializeHashedExternals(dest, path.join(repoRoot, 'node_modules'));
  // After the hashed copies are real folders: they are the copies the server loads.
  await vendorOnnxRuntimeNativeLibs(dest, path.join(repoRoot, 'node_modules'));
  const missing = await onnxBindingsMissingRuntime(dest);
  if (missing.length > 0)
    throw new Error(
      `onnxruntime-node's runtime is missing beside its binding: ${missing.join(', ')}`
    );
  await stagePictureCheckModel(dest);
  console.log(`Staged standalone server at ${path.relative(repoRoot, dest)}`);
}

// Run as a script (npm run desktop:stage); imported, only the helpers.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
