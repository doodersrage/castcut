/**
 * The one real model the unit tests run: the local matte's (edit/isolate-model.ts), fetched from
 * Hugging Face into the cache the tests read (CASTCUT_ISOLATE_MODEL_DIR, else transformers.js's
 * own folder). The tests never go online themselves (scripts/unit-test-network-guard.mjs) and skip
 * without it.
 *
 *   npm run test:models
 *
 * A network reason (the Hub's 429, a 5xx, no DNS) is said and is not a failure, so it can't turn
 * CI red (2026-12-07); anything else, a wrong pin say, is.
 */
import { env, pipeline } from '@huggingface/transformers';
import { ISOLATE_MODEL_ID, ISOLATE_MODEL_REVISION } from '../src/lib/edit/isolate-model';
import { modelDownloadUnavailableReason } from '../src/lib/model/download-unavailable';

const cacheDir = process.env.CASTCUT_ISOLATE_MODEL_DIR?.trim() || String(env.cacheDir);
env.allowLocalModels = false;
try {
  // As isolate-subject-server.ts loads it, so the files land where it looks.
  await pipeline('background-removal', ISOLATE_MODEL_ID, {
    dtype: 'q8',
    revision: ISOLATE_MODEL_REVISION,
    cache_dir: cacheDir,
  });
  console.log(`${ISOLATE_MODEL_ID} is in ${cacheDir}.`);
} catch (error) {
  const reason = modelDownloadUnavailableReason(error);
  if (!reason) throw error;
  console.warn(`${ISOLATE_MODEL_ID} could not be fetched; its tests will skip: ${reason}`);
}
