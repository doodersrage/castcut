import { COMFY_RUN_READ_MS } from '../comfyui/read-limits';
import { parseComfyUiSystemStats } from '../comfyui/system-stats';
import type { VramSnapshot } from './vram-queue-guard';

/**
 * The card's VRAM as a server run reads it (audit B1): ComfyUI's own /system_stats, parsed as
 * /api/health parses it for the page (service-health.ts), so the VRAM guard lowers a Max take on
 * a full card on runs as it does on the page. Null when ComfyUI can't be read: the guard then
 * keeps the profile, as the page's does without a reading.
 */
export async function readComfyVramOnServer(
  comfyUrl: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}
): Promise<VramSnapshot | null> {
  const base = comfyUrl.trim().replace(/\/+$/, '');
  if (!base) return null;
  try {
    const response = await (options.fetchImpl ?? fetch)(`${base}/system_stats`, {
      signal: AbortSignal.timeout(options.timeoutMs ?? COMFY_RUN_READ_MS),
      redirect: 'manual',
    });
    if (!response.ok) return null;
    return parseComfyUiSystemStats(await response.json().catch(() => null)).vram ?? null;
  } catch {
    return null;
  }
}
