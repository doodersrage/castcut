import { checkComfyUiHealth } from '../server/service-health';
import type { VramSnapshot } from './vram-queue-guard';

/**
 * The card's VRAM as a server run reads it (audit B1): the same health read /api/health makes for
 * the page (service-health.ts checkComfyUiHealth: ComfyUI's /system_stats, an 8 s limit, and only
 * a ComfyUI address this server is configured with), so the VRAM guard lowers a Max take on a full
 * card on runs as it does on the page. Null when ComfyUI can't be read or the address isn't one
 * of the server's: the guard then keeps the profile, as the page's does without a reading.
 */
export async function readComfyVramOnServer(comfyUrl: string): Promise<VramSnapshot | null> {
  if (!comfyUrl.trim()) return null;
  const health = await checkComfyUiHealth({ apiUrl: comfyUrl });
  return health.ok ? (health.vram ?? null) : null;
}
