/**
 * A Scene run renders on ComfyUI only (queue-request-server.ts: "local ComfyUI only"), and every
 * run renders on the server. With Settings → Engine on Diffusers or a cloud engine, the page's own
 * takes go there — a run would have gone to ComfyUI regardless (settings-parity audit B12). It is
 * refused at Start instead, and says why.
 */

import { engineDisplayName, normalizeEngineId } from '../engine/capabilities';
import { envDefaultEngine } from '../engine/settings';

/** Why a run with these settings can't start, or null when its engine is ComfyUI. */
export function runEngineRefusal(
  shared: { inferenceEngine?: unknown } | null | undefined
): string | null {
  // As the page reads it (engine/settings.ts loadEngineSettings).
  const engine = normalizeEngineId(shared?.inferenceEngine ?? envDefaultEngine());
  if (engine === 'comfyui') return null;
  return `Runs render on ComfyUI only, and Settings → Engine is ${engineDisplayName(engine)}. Switch the engine to ComfyUI to start this run.`;
}
