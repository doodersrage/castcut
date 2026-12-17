/**
 * Server-side ComfyUI `/free` — unload models so Diffusers can own the GPU.
 * Best-effort; never throws to the caller.
 */

import { getComfyUiBaseUrl } from './client';
import { stripEmptyComfyUiRuntime } from './config';

export async function freeComfyUiMemoryServer(comfyUrl?: string): Promise<boolean> {
  try {
    const runtime = stripEmptyComfyUiRuntime({ apiUrl: comfyUrl });
    return await freeComfyUiMemoryAt(getComfyUiBaseUrl(runtime));
  } catch {
    return false;
  }
}

/**
 * `/free` at an address already resolved (getComfyUiBaseUrl) — the one a caller also read
 * ComfyUI's queue at, so both go to the same host. Never follows a redirect. Never throws.
 */
export async function freeComfyUiMemoryAt(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/free`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
      redirect: 'manual',
      signal: AbortSignal.timeout(2500),
    });
    return response.ok;
  } catch {
    return false;
  }
}
