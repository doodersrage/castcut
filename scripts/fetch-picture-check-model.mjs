#!/usr/bin/env node
/**
 * The picture check's model for the copy that ships with the app (the Docker image and the
 * desktop installers): `npm run model:fetch [-- --dest <dir>] [--from <url-or-folder>]`.
 *
 * The small files (config.json, preprocessor_config.json, LICENSE, NOTICE) are in git under
 * models/picture-check/castcut/nsfw_image_detection/. The weights (~87 MB) are not: they are
 * downloaded from our pinned release asset (NUDITY_MODEL_RELEASE_URL in
 * src/lib/adult/nudity-model-pins.ts; GitHub answers with a redirect, which is followed) and
 * checked against their pin — size while streaming, then sha256 — before the file is moved into
 * place. Every pinned file is checked the same way; anything that doesn't match stops the build
 * and nothing is written. A download that stalls or runs too long is stopped, never left hanging.
 *
 * --dest   where the copy goes (default models/picture-check); <dest>/castcut/nsfw_image_detection/
 * --from   another source for the weights: an http(s) base URL or a folder holding the asset
 *          (tests and local builds before the release asset exists)
 * --verify check only, never download: exit 1 unless every file is there and matches
 *
 * Every file and folder of the copy gets the same fixed time, so the Docker layer it ends up in
 * is the same from one build to the next. The pins are read from the TypeScript file itself
 * (Node 24 strips its types: it is pure, with no imports).
 *
 * No dependencies beyond Node's own.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PINS_FILE = path.join(repoRoot, 'src', 'lib', 'adult', 'nudity-model-pins.ts');
export const COMMITTED_DIR = path.join(repoRoot, 'models', 'picture-check');
/** The shipped copy's model folder under its root (NUDITY_BUNDLED_MODEL_ID). */
export const MODEL_FOLDER = ['castcut', 'nsfw_image_detection'];
/** Shipped beside the model, not read by it. */
export const NOTICE_FILES = ['LICENSE', 'NOTICE'];
/** 1980-01-01T00:00:00Z: one fixed time for every file and folder of the copy. */
export const FIXED_TIME = new Date('1980-01-01T00:00:00Z');

const DEFAULT_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_STALL_MS = 60_000;

/** The pins, read from nudity-model-pins.ts (Node 24 type stripping). */
export async function readPins() {
  const pins = await import(pathToFileURL(PINS_FILE).href);
  if (pins.NUDITY_BUNDLED_MODEL_ID !== MODEL_FOLDER.join('/')) {
    throw new Error(
      `nudity-model-pins.ts names the shipped folder ${pins.NUDITY_BUNDLED_MODEL_ID}, not ${MODEL_FOLDER.join('/')}`
    );
  }
  return {
    pins: pins.NUDITY_MODEL_PINS,
    weightsFile: pins.NUDITY_MODEL_FILE,
    releaseUrl: pins.NUDITY_MODEL_RELEASE_URL,
    assetName: pins.nudityModelAssetName,
  };
}

async function sha256OfFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** 'ok', 'missing' or a reason it doesn't match. */
export async function checkFile(file, pin) {
  let info;
  try {
    info = await stat(file);
  } catch {
    return 'missing';
  }
  if (!info.isFile()) return 'missing';
  if (info.size !== pin.bytes) return `${info.size} bytes, not the pinned ${pin.bytes}`;
  const sha256 = await sha256OfFile(file);
  return sha256 === pin.sha256 ? 'ok' : `sha256 ${sha256}, not the pinned ${pin.sha256}`;
}

/**
 * Stream one asset into `target` through a `.part` file: stopped when it is bigger than the pin,
 * stalls for `stallMs` or runs past `timeoutMs`; moved into place only when size and sha256
 * match. Nothing is left behind on failure.
 */
async function download({ url, target, pin, fetchImpl, timeoutMs, stallMs }) {
  const controller = new AbortController();
  let why = '';
  const stop = reason => {
    why = reason;
    controller.abort(new Error(reason));
  };
  const overall = setTimeout(() => stop(`timed out after ${timeoutMs} ms`), timeoutMs);
  let stall = setTimeout(() => stop(`stalled for ${stallMs} ms`), stallMs);
  const part = `${target}.${randomUUID()}.part`;
  try {
    const response = await fetchImpl(url, { redirect: 'follow', signal: controller.signal });
    if (!response.ok || !response.body) {
      throw new Error(`HTTP ${response.status}`);
    }
    const said = Number(response.headers.get('content-length'));
    if (Number.isFinite(said) && said > 0 && said !== pin.bytes) {
      throw new Error(`the server says ${said} bytes, not the pinned ${pin.bytes}`);
    }
    await mkdir(path.dirname(target), { recursive: true });
    const hash = createHash('sha256');
    const out = createWriteStream(part);
    let size = 0;
    try {
      for await (const chunk of response.body) {
        clearTimeout(stall);
        stall = setTimeout(() => stop(`stalled for ${stallMs} ms`), stallMs);
        size += chunk.length;
        if (size > pin.bytes) throw new Error(`more than the pinned ${pin.bytes} bytes`);
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
      }
    } finally {
      await new Promise(resolve => out.end(resolve));
    }
    if (size !== pin.bytes) throw new Error(`${size} bytes, not the pinned ${pin.bytes}`);
    const sha256 = hash.digest('hex');
    if (sha256 !== pin.sha256) throw new Error(`sha256 ${sha256}, not the pinned ${pin.sha256}`);
    await rename(part, target);
  } catch (error) {
    await rm(part, { force: true });
    const reason = why || (error instanceof Error ? error.message : String(error));
    throw new Error(`${pin.file} from ${url}: ${reason}`);
  } finally {
    clearTimeout(overall);
    clearTimeout(stall);
  }
}

/** Copy one asset from a folder, with the same checks (a local build before the release exists). */
async function copyFromFolder({ folder, asset, target, pin }) {
  const source = path.join(folder, asset);
  const state = await checkFile(source, pin);
  if (state !== 'ok') throw new Error(`${pin.file} from ${source}: ${state}`);
  await mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.${randomUUID()}.part`;
  try {
    await copyFile(source, part);
    const copied = await checkFile(part, pin);
    if (copied !== 'ok') throw new Error(`${pin.file}: the copy is ${copied}`);
    await rename(part, target);
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}

/** Every file and folder under `root` (itself included) gets FIXED_TIME. */
async function fixTimes(root) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) await fixTimes(full);
    else await utimes(full, FIXED_TIME, FIXED_TIME);
  }
  await utimes(root, FIXED_TIME, FIXED_TIME);
}

/**
 * Make (or check) the shipped copy at `dest`. Options for tests: `pins`, `weightsFile`,
 * `releaseUrl`, `assetName`, `committedDir`, `fetchImpl`, `timeoutMs`, `stallMs`, `log`.
 * Throws on any mismatch; returns what it did.
 */
export async function fetchPictureCheckModel(options = {}) {
  const read = options.pins ? null : await readPins();
  const pins = options.pins ?? read.pins;
  const weightsFile = options.weightsFile ?? read.weightsFile;
  const releaseUrl = options.releaseUrl ?? read.releaseUrl;
  const assetName = options.assetName ?? read.assetName;
  const committedDir = path.resolve(options.committedDir ?? COMMITTED_DIR);
  const dest = path.resolve(options.dest ?? committedDir);
  const from = options.from ?? releaseUrl;
  const log = options.log ?? (line => console.log(line));
  const fetchImpl = options.fetchImpl ?? fetch;
  const modelDir = path.join(dest, ...MODEL_FOLDER);
  const committedModelDir = path.join(committedDir, ...MODEL_FOLDER);
  const did = [];

  // The files in git: checked against their pins, then copied when the copy goes elsewhere.
  for (const pin of pins.filter(p => p.file !== weightsFile)) {
    const source = path.join(committedModelDir, ...pin.file.split('/'));
    const state = await checkFile(source, pin);
    if (state !== 'ok') throw new Error(`${pin.file} in git (${source}): ${state}`);
  }
  for (const name of NOTICE_FILES) {
    const source = path.join(committedModelDir, name);
    const info = await stat(source).catch(() => null);
    if (!info?.isFile() || info.size === 0)
      throw new Error(`${name} is missing from ${committedModelDir}`);
  }
  const weightsPin = pins.find(p => p.file === weightsFile);
  if (!weightsPin) throw new Error(`no pin for ${weightsFile}`);
  const notice = await readFile(path.join(committedModelDir, 'NOTICE'), 'utf8');
  if (!notice.includes(weightsPin.sha256)) {
    throw new Error(`NOTICE does not name the pinned weights (sha256 ${weightsPin.sha256})`);
  }

  const weightsTarget = path.join(modelDir, ...weightsFile.split('/'));
  const weightsState = await checkFile(weightsTarget, weightsPin);
  if (options.verify) {
    // Checked below with the rest.
  } else if (weightsState === 'ok') {
    did.push(`${weightsFile} already there and matches its pin`);
  } else if (weightsState !== 'missing') {
    // Never over a file that is there and wrong: someone should look at it first.
    throw new Error(
      `${weightsFile} at ${weightsTarget} does not match its pin (${weightsState}); move it away first`
    );
  } else {
    const asset = assetName(weightsFile);
    if (/^https?:\/\//i.test(from)) {
      const url = `${from.replace(/\/+$/, '')}/${asset}`;
      log(`Downloading ${asset} (${weightsPin.bytes.toLocaleString('en-US')} bytes) from ${url}`);
      await download({
        url,
        target: weightsTarget,
        pin: weightsPin,
        fetchImpl,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        stallMs: options.stallMs ?? DEFAULT_STALL_MS,
      });
    } else {
      await copyFromFolder({
        folder: path.resolve(from),
        asset,
        target: weightsTarget,
        pin: weightsPin,
      });
    }
    did.push(`${weightsFile} fetched; size and sha256 match its pin`);
  }

  if (dest !== committedDir && !options.verify) {
    for (const name of [
      ...pins.filter(p => p.file !== weightsFile).map(p => p.file),
      ...NOTICE_FILES,
    ]) {
      const target = path.join(modelDir, ...name.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(path.join(committedModelDir, ...name.split('/')), target);
    }
    did.push(`copied the files in git to ${modelDir}`);
  }
  // Every pinned file of the copy, and its LICENSE and NOTICE, checked where they now are.
  for (const pin of pins) {
    const state = await checkFile(path.join(modelDir, ...pin.file.split('/')), pin);
    if (state !== 'ok') throw new Error(`${pin.file} in ${modelDir}: ${state}`);
  }
  for (const name of NOTICE_FILES) {
    const info = await stat(path.join(modelDir, name)).catch(() => null);
    if (!info?.isFile() || info.size === 0) throw new Error(`${name} is missing from ${modelDir}`);
  }
  if (!options.verify) await fixTimes(path.join(dest, MODEL_FOLDER[0]));
  else did.push(`every file in ${modelDir} matches its pin`);
  return { dest, modelDir, did };
}

function parseArgs(argv) {
  const out = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--verify') out.verify = true;
    else if (arg === '--dest' || arg === '--from') out[arg.slice(2)] = argv[++index];
    else throw new Error(`unknown argument ${arg}`);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fetchPictureCheckModel(parseArgs(process.argv.slice(2)))
    .then(result => {
      for (const line of result.did) console.log(line);
      console.log(`Picture check model ready at ${result.modelDir}`);
    })
    .catch(error => {
      console.error(`Picture check model: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    });
}
