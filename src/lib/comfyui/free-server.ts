/**
 * Server-side ComfyUI `/free` — unload models so Diffusers, a local LLM or the next big graph can
 * have the GPU. It unloads everyone's, so it is sent only while ComfyUI has nothing running or
 * waiting. Best-effort; never throws to the caller.
 */

import { getComfyUiBaseUrl } from './client';
import { stripEmptyComfyUiRuntime } from './config';

export type ComfyQueueCounts = { running: number; pending: number };

/** ComfyUI's queue now (GET /queue at a resolved address), or null when it can't be read. */
export async function readComfyQueueAt(baseUrl: string): Promise<ComfyQueueCounts | null> {
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/queue`, {
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    const queue = (await response.json().catch(() => null)) as {
      queue_running?: unknown;
      queue_pending?: unknown;
    } | null;
    // Both lists, or it isn't ComfyUI's queue: a missing one is unknown, not empty.
    if (!Array.isArray(queue?.queue_running) || !Array.isArray(queue.queue_pending)) return null;
    return { running: queue.queue_running.length, pending: queue.queue_pending.length };
  } catch {
    return null;
  }
}

/** What a free did: 'busy' (a job running or waiting) and 'unreadable' sent nothing. */
export type ComfyFreeOutcome = 'freed' | 'busy' | 'unreadable' | 'failed';

/** Free the ComfyUI at a resolved address if its queue, read now, is empty. Never throws. */
export async function freeIdleComfyUiAt(
  baseUrl: string,
  deps: {
    readQueue?: (baseUrl: string) => Promise<ComfyQueueCounts | null>;
    free?: (baseUrl: string) => Promise<boolean>;
  } = {}
): Promise<ComfyFreeOutcome> {
  const queue = await (deps.readQueue ?? readComfyQueueAt)(baseUrl).catch(() => null);
  if (!queue) return 'unreadable';
  if (queue.running > 0 || queue.pending > 0) return 'busy';
  return (await (deps.free ?? sendFree)(baseUrl).catch(() => false)) ? 'freed' : 'failed';
}

/**
 * Free ComfyUI's memory when it is idle. False when it wasn't freed: a job is running or waiting,
 * its queue can't be read, or the call failed. Never throws.
 */
export async function freeComfyUiMemoryServer(comfyUrl?: string): Promise<boolean> {
  try {
    const runtime = stripEmptyComfyUiRuntime({ apiUrl: comfyUrl });
    return (await freeIdleComfyUiAt(getComfyUiBaseUrl(runtime))) === 'freed';
  } catch {
    return false;
  }
}

/** The `/free` itself. Never follows a redirect. Never throws. */
async function sendFree(baseUrl: string): Promise<boolean> {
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
