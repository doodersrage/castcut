/**
 * The picture check's model (nudity-classifier.ts), pinned: where it is fetched from and the sha256 of every file the app reads from it. The model integrity check
 * (nudity-classifier-server.ts) hashes each file against these on every load, wherever the file
 * came from, and a file that doesn't match is never used. The weights alone are not enough:
 * config.json names the labels and preprocessor_config.json sets the resize and normalisation,
 * and either changes the scores.
 *
 * Change this file only to move the pin, and measure the rates again when you do.
 *
 * Pure — no imports.
 */

/**
 * The model: Falconsai/nsfw_image_detection (Apache-2.0) at revision 04367978…, converted to ONNX
 * and 8-bit quantised by the Castcut project with the transformers.js 3.5.0 converter. The result
 * is byte-identical to onnx/model_quantized.onnx in onnx-community/nsfw_image_detection-ONNX
 * (revision 1ceb3c7f…), the file the rates were measured on, so the pins below did not change.
 * LICENSE and NOTICE: models/picture-check/castcut/nsfw_image_detection/.
 */

/**
 * The folder the data folder's downloaded copy lives in (<PROMPT_DATA_DIR>/models/<this>/…). Kept
 * from earlier versions, whose downloads are found there and still pass the pins: never renamed
 * (no data move).
 */
export const NUDITY_MODEL_ID = 'onnx-community/nsfw_image_detection-ONNX';

/**
 * The folder of the copy that ships with the app (<CASTCUT_NUDITY_BUNDLED_MODEL_DIR>/<this>/…):
 * the Docker image and the desktop installers.
 */
export const NUDITY_BUNDLED_MODEL_ID = 'castcut/nsfw_image_detection';

/**
 * Where an install without a shipped copy (a source install, `npm run dev`) downloads the files
 * from: the release asset of our own conversion, one flat asset per file (its basename). The tag
 * is never moved; the pins below are checked on every download.
 */
export const NUDITY_MODEL_RELEASE_TAG = 'picture-check-model-1';
export const NUDITY_MODEL_RELEASE_URL = `https://github.com/doodersrage/castcut/releases/download/${NUDITY_MODEL_RELEASE_TAG}`;

/** The weights used (q8): the file measured. */
export const NUDITY_MODEL_FILE = 'onnx/model_quantized.onnx';

export type NudityModelFilePin = {
  /** Path in the repo (and under <root>/<model id>/ on disk). */
  file: string;
  sha256: string;
  bytes: number;
};

/**
 * Every file the app reads, with its sha256 and size (measured 2026-12-08: our conversion and the
 * onnx-community upload at 1ceb3c7f give the same bytes for all three).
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

/** The release asset a pinned file is downloaded as (its basename). */
export function nudityModelAssetName(file: string): string {
  return file.slice(file.lastIndexOf('/') + 1);
}

/** About this much is downloaded when the model is fetched (all pinned files, in MB). */
export const NUDITY_MODEL_DOWNLOAD_MB = Math.round(
  NUDITY_MODEL_PINS.reduce((sum, pin) => sum + pin.bytes, 0) / 1_000_000
);
