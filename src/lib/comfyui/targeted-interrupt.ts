/**
 * Whether a ComfyUI stops only the prompt named in `POST /interrupt {prompt_id}`.
 *
 * ComfyUI learned to honour `prompt_id` in commit 464ba1d6140eda6a0173703ac00c69f7fddab6ba
 * ("Accept prompt_id in interrupt handler", Comfy-Org/ComfyUI#9607, 2025-09-02). The first
 * release with it is v0.3.57: v0.3.56 does not contain that commit, v0.3.57 does. An older
 * ComfyUI ignores the body and interrupts whatever is running, which could be the owner's own
 * job. So Castcut interrupts by id only when `/system_stats` reports v0.3.57 or newer. An older
 * or unknown version gets no interrupt: its prompt is only taken off the queue, or left to finish.
 */

import { COMFY_RUN_READ_MS } from './read-limits';

export const TARGETED_INTERRUPT_SINCE = '0.3.57';

/** `0.3.57`, `v0.3.57`, `0.3.57-rc1` → [0, 3, 57]; anything else → null. */
export function parseComfyVersion(version: unknown): [number, number, number] | null {
  if (typeof version !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** True only for a known version at or past TARGETED_INTERRUPT_SINCE. */
export function honoursTargetedInterrupt(version: unknown): boolean {
  const got = parseComfyVersion(version);
  const since = parseComfyVersion(TARGETED_INTERRUPT_SINCE)!;
  if (!got) return false;
  for (let i = 0; i < 3; i++) {
    if (got[i]! !== since[i]!) return got[i]! > since[i]!;
  }
  return true;
}

/** `/system_stats`'s `system.comfyui_version`, or null when it can't be read. Never throws. */
export async function readComfyVersion(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/system_stats`, {
      signal: AbortSignal.timeout(COMFY_RUN_READ_MS),
    });
    if (!response.ok) return null;
    const stats = (await response.json()) as { system?: { comfyui_version?: unknown } } | null;
    const version = stats?.system?.comfyui_version;
    return typeof version === 'string' && version.trim() ? version.trim() : null;
  } catch {
    return null;
  }
}
