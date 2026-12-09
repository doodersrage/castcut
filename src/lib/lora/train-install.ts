/**
 * Copy a finished LoRA weight into COMFYUI_ROOT/models/loras.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  canWriteComfyModelsRoot,
  getComfyUiRoot,
  resolveAssetDestinationPath,
} from '../comfyui/comfy-asset-paths';
import { resolvePromptDataDir } from '../prompt/data-paths';

export type InstallTrainLoraResult = {
  installed: boolean;
  /** Basename under models/loras (ComfyUI token value). */
  filename: string;
  destPath?: string;
  sourcePath?: string;
  skippedReason?: string;
  /**
   * Set when the install was refused (nothing was copied): the source is outside the folders the
   * server takes LoRA output from, or a different LoRA with that name is already installed.
   */
  refused?: 'outside-output-folders' | 'would-overwrite' | 'install-failed';
};

export const TRAIN_OUTPUT_OUTSIDE_MESSAGE =
  "The LoRA file was not installed: it must be in the data folder's lora-output folder, or in a folder listed in TRAINER_OUTPUT_DIRS on the server.";

/** Where LoRA trainers' output may be installed from: lora-output in the data folder. */
export function loraTrainOutputRoot(): string {
  return path.join(/* turbopackIgnore: true */ resolvePromptDataDir(), 'lora-output');
}

/**
 * The folders a LoRA weight may be installed from: lora-output in the data folder, plus the
 * absolute folders in TRAINER_OUTPUT_DIRS (path-list separated) for webhook and manual trainers.
 */
export function allowedTrainOutputRoots(): string[] {
  const fromEnv = (process.env.TRAINER_OUTPUT_DIRS ?? '')
    .split(path.delimiter)
    .map(entry => entry.trim())
    .filter(entry => entry && path.isAbsolute(entry))
    .map(entry => path.resolve(/* turbopackIgnore: true */ entry));
  return [loraTrainOutputRoot(), ...fromEnv];
}

/** The real path of `target`, or of its nearest existing parent with the rest appended. */
function realPathOfNearest(target: string): string {
  let existing = path.resolve(/* turbopackIgnore: true */ target);
  const rest: string[] = [];
  while (!fs.existsSync(/* turbopackIgnore: true */ existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  let real = existing;
  try {
    real = fs.realpathSync(/* turbopackIgnore: true */ existing);
  } catch {
    // keep the resolved path
  }
  return path.join(real, ...rest);
}

function insideAllowedRoot(target: string): boolean {
  const real = realPathOfNearest(target);
  return allowedTrainOutputRoots().some(root => {
    const realRoot = realPathOfNearest(root);
    return real.startsWith(`${realRoot}${path.sep}`);
  });
}

/** A requested output path as an absolute path: relative ones are under lora-output. */
function absoluteOutputPath(outputPath: string): string {
  const trimmed = outputPath.trim();
  return path.isAbsolute(trimmed)
    ? path.resolve(/* turbopackIgnore: true */ trimmed)
    : path.resolve(loraTrainOutputRoot(), trimmed);
}

/** The installed LoRA with this file's name, when the path is exactly it (nothing to copy). */
function isInstalledLoraItself(target: string): boolean {
  const root = getComfyUiRoot();
  if (!root) return false;
  try {
    const { destPath } = resolveAssetDestinationPath({
      root,
      kind: 'lora',
      filename: path.basename(target),
    });
    return realPathOfNearest(target) === realPathOfNearest(destPath);
  } catch {
    return false;
  }
}

/** Whether an output path (progress, complete) may be installed from; never touches its file. */
export function isTrainOutputPathAllowed(outputPath: string): boolean {
  if (!outputPath.trim()) return true;
  const target = absoluteOutputPath(outputPath);
  return insideAllowedRoot(target) || isInstalledLoraItself(target);
}

/** Throws {@link TRAIN_OUTPUT_OUTSIDE_MESSAGE} for an output path that may not be installed. */
export function assertTrainOutputPathAllowed(outputPath: string): void {
  if (!isTrainOutputPathAllowed(outputPath)) {
    throw new Error(TRAIN_OUTPUT_OUTSIDE_MESSAGE);
  }
}

function sameBytes(a: string, b: string): boolean {
  const statA = fs.statSync(/* turbopackIgnore: true */ a);
  const statB = fs.statSync(/* turbopackIgnore: true */ b);
  if (statA.size !== statB.size) return false;
  const fdA = fs.openSync(/* turbopackIgnore: true */ a, 'r');
  const fdB = fs.openSync(/* turbopackIgnore: true */ b, 'r');
  try {
    const bufA = Buffer.alloc(1 << 20);
    const bufB = Buffer.alloc(1 << 20);
    for (let offset = 0; offset < statA.size;) {
      const readA = fs.readSync(fdA, bufA, 0, bufA.length, offset);
      const readB = fs.readSync(fdB, bufB, 0, bufB.length, offset);
      if (readA !== readB || readA === 0) return readA === readB;
      if (!bufA.subarray(0, readA).equals(bufB.subarray(0, readB))) return false;
      offset += readA;
    }
    return true;
  } finally {
    fs.closeSync(fdA);
    fs.closeSync(fdB);
  }
}

function resolveSourceSafetensors(outputPath: string): string | null {
  const trimmed = outputPath.trim();
  if (!trimmed) {
    return null;
  }

  const candidates: string[] = [absoluteOutputPath(trimmed)];

  // If outputPath is a directory or missing extension, look for *.safetensors beside it.
  for (const candidate of candidates) {
    try {
      // Only LoRA weights are copied into ComfyUI, whatever path a request names.
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        if (candidate.toLowerCase().endsWith('.safetensors')) return candidate;
        continue;
      }
      if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        const files = fs
          .readdirSync(candidate)
          .filter(name => name.toLowerCase().endsWith('.safetensors'))
          .sort();
        if (files[0]) {
          return path.join(candidate, files[0]);
        }
      }
      const withExt = candidate.toLowerCase().endsWith('.safetensors')
        ? candidate
        : `${candidate}.safetensors`;
      if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
        return withExt;
      }
      const parent = path.dirname(candidate);
      const stem = path.basename(candidate).replace(/\.safetensors$/i, '');
      if (fs.existsSync(parent) && fs.statSync(parent).isDirectory()) {
        const match = fs
          .readdirSync(parent)
          .filter(
            name =>
              name.toLowerCase().endsWith('.safetensors') &&
              name.toLowerCase().startsWith(stem.toLowerCase())
          )
          .sort();
        if (match[0]) {
          return path.join(parent, match[0]);
        }
      }
    } catch {
      // try next
    }
  }
  return null;
}

function wouldOverwriteMessage(filename: string): string {
  return `The LoRA was not installed: a different ${filename} is already in ComfyUI's models/loras and was not replaced. Give the output another name and complete the job again.`;
}

/**
 * Copy job output `.safetensors` into ComfyUI models/loras.
 * Returns the Comfy-relative filename for library registration. Never throws: a file error
 * (another copy landing first, an unreadable file) is a refused install with a reason that names
 * no server path.
 */
export function installTrainLoraIntoComfy(outputPath: string): InstallTrainLoraResult {
  const fallbackName =
    path.basename(outputPath.trim() || 'lora.safetensors').replace(/\.safetensors$/i, '') +
    '.safetensors';
  try {
    return installTrainLora(outputPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === 'EEXIST') {
      return {
        installed: false,
        filename: fallbackName,
        refused: 'would-overwrite',
        skippedReason: wouldOverwriteMessage(fallbackName),
      };
    }
    return {
      installed: false,
      filename: fallbackName,
      refused: 'install-failed',
      skippedReason: `The LoRA could not be installed into ComfyUI's models/loras (${code ?? 'file error'}).`,
    };
  }
}

function installTrainLora(outputPath: string): InstallTrainLoraResult {
  const fallbackName =
    path.basename(outputPath.trim() || 'lora.safetensors').replace(/\.safetensors$/i, '') +
    '.safetensors';
  // Checked before the file is looked at, so a refused path never says whether it exists.
  if (!isTrainOutputPathAllowed(outputPath)) {
    return {
      installed: false,
      filename: fallbackName,
      refused: 'outside-output-folders',
      skippedReason: TRAIN_OUTPUT_OUTSIDE_MESSAGE,
    };
  }
  const source = resolveSourceSafetensors(outputPath);

  if (!source) {
    return {
      installed: false,
      filename: fallbackName,
      skippedReason: 'Output .safetensors not found on disk yet.',
    };
  }

  const filename = path.basename(source);
  // A folder or a stem was resolved to a file: that file (links followed) must be allowed too.
  if (!insideAllowedRoot(source) && !isInstalledLoraItself(source)) {
    return {
      installed: false,
      filename,
      refused: 'outside-output-folders',
      skippedReason: TRAIN_OUTPUT_OUTSIDE_MESSAGE,
    };
  }
  const root = getComfyUiRoot();
  if (!root) {
    return {
      installed: false,
      filename,
      sourcePath: source,
      skippedReason: 'COMFYUI_ROOT is not set.',
    };
  }
  if (!canWriteComfyModelsRoot(root)) {
    return {
      installed: false,
      filename,
      sourcePath: source,
      skippedReason: `Cannot write under ${root}/models/loras.`,
    };
  }

  const { destPath } = resolveAssetDestinationPath({
    root,
    kind: 'lora',
    filename,
  });

  if (
    path.resolve(/* turbopackIgnore: true */ source) ===
    path.resolve(/* turbopackIgnore: true */ destPath)
  ) {
    return { installed: true, filename, destPath, sourcePath: source };
  }

  // Never replace an installed LoRA: the same bytes count as installed, different ones are refused.
  if (fs.existsSync(/* turbopackIgnore: true */ destPath)) {
    if (sameBytes(source, destPath)) {
      return { installed: true, filename, destPath, sourcePath: source };
    }
    return {
      installed: false,
      filename,
      destPath,
      sourcePath: source,
      refused: 'would-overwrite',
      skippedReason: wouldOverwriteMessage(filename),
    };
  }

  fs.mkdirSync(path.dirname(/* turbopackIgnore: true */ destPath), { recursive: true });
  fs.copyFileSync(
    /* turbopackIgnore: true */ source,
    /* turbopackIgnore: true */ destPath,
    fs.constants.COPYFILE_EXCL
  );
  return { installed: true, filename, destPath, sourcePath: source };
}
