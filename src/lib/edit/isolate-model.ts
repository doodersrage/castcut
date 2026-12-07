/**
 * The local matte's model (isolate-subject-server.ts), pinned to one commit of its Hugging Face
 * repo so the files fetched never change under the app (2026-12-07: CI went red when the Hub
 * answered 429; the user asked for every model the app downloads to be pinned). CI keys its model
 * cache on this file (.github/workflows/ci.yml), so change it only to move the pin.
 *
 * Pure — no imports.
 */

/** The model, as Hugging Face names it. */
export const ISOLATE_MODEL_ID = 'Xenova/modnet';
/**
 * The commit used (huggingface.co/api/models/Xenova/modnet → sha, 2026-12-07). Its
 * onnx/model_quantized.onnx (q8, the first tried) has sha256
 * 92e49898c3e05a6d7a944fc67a8cb87c4aad754ffb6ebd949528c7d1105fee3a.
 */
export const ISOLATE_MODEL_REVISION = 'fa2fa546052fba4c08921230a26cc69a333fca12';
