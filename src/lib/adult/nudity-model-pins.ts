/**
 * The picture check's model (nudity-classifier.ts), pinned: one commit of its Hugging Face repo
 * and the sha256 of every file the app reads from it. The model integrity check
 * (nudity-classifier-server.ts) hashes each file against these on every load, wherever the file
 * came from, and a file that doesn't match is never used. The weights alone are not enough:
 * config.json names the labels and preprocessor_config.json sets the resize and normalisation,
 * and either changes the scores.
 *
 * Change this file only to move the pin, and measure the rates again when you do.
 *
 * Pure — no imports.
 */

/** The model, as Hugging Face names it. */
export const NUDITY_MODEL_ID = 'onnx-community/nsfw_image_detection-ONNX';

/**
 * The commit its files are fetched from (huggingface.co/api/models/<id> → sha, 2026-12-07), not
 * `main`. Its config.json says it was converted from Falconsai/nsfw_image_detection without naming
 * a revision; that repo's weights (model.safetensors, sha256 97b2ce64…) have not changed since
 * 2023-11-18, so every revision up to the conversion (2025-05-09) has the same weights.
 */
export const NUDITY_MODEL_REVISION = '1ceb3c7fe1e9f3f2507e6df577437f23a9149fd5';

/** The weights used (q8): the file measured. */
export const NUDITY_MODEL_FILE = 'onnx/model_quantized.onnx';

export type NudityModelFilePin = {
  /** Path in the repo (and under <root>/<model id>/ on disk). */
  file: string;
  sha256: string;
  bytes: number;
};

/**
 * Every file the app reads, with its sha256 and size at NUDITY_MODEL_REVISION (measured
 * 2026-12-08; the weights' hash is also the Hub's LFS oid for that file).
 */
export const NUDITY_MODEL_PINS: readonly NudityModelFilePin[] = [
  {
    file: 'config.json',
    sha256: '0e01783cf842a0acaa6b3b6594b941bee4d39a1918756b27d23f503878889696',
    bytes: 764,
  },
  {
    file: 'preprocessor_config.json',
    sha256: 'ae9bb157b9629887cc74913a4e7c12c9308f374f0930e8072320e8f2e1583c5e',
    bytes: 353,
  },
  {
    file: NUDITY_MODEL_FILE,
    sha256: 'd9afb1e057104e6cc8616d174f0f6a8b8b0389c839eea7d5efa4bdf1a77efd27',
    bytes: 87_333_629,
  },
];

/** About this much is downloaded when the model is fetched (all pinned files, in MB). */
export const NUDITY_MODEL_DOWNLOAD_MB = Math.round(
  NUDITY_MODEL_PINS.reduce((sum, pin) => sum + pin.bytes, 0) / 1_000_000
);
