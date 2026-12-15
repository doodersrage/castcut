import fs from 'node:fs/promises';
import { apiError, apiJson } from '@/lib/api/response';
import { resolveComfyUiRoot } from '@/lib/comfyui/comfy-asset-paths';
import { resolvePromptDataDir } from '@/lib/prompt/data-paths';
import { isPlaywrightBuild } from '@/lib/adult/nudity-classifier';
import { lowSpaceCheck } from '@/lib/storage/usage';
import { storageViewerOf, storageViewerSeesInstall } from '@/lib/storage/usage-viewer-server';

export const runtime = 'nodejs';

/**
 * The e2e harness's free space (a spec adds the header to the page's request): honoured only in a
 * Playwright build (isPlaywrightBuild), never in a release build.
 */
function testFreeBytes(request: Request): number | null {
  if (!isPlaywrightBuild()) return null;
  const header = request.headers.get('x-castcut-e2e-free-bytes');
  if (header === null) return null;
  const raw = Number(header);
  return Number.isFinite(raw) && raw >= 0 ? raw : null;
}

async function freeBytesAt(dir: string | null): Promise<number | null> {
  if (!dir) return null;
  try {
    const stats = await fs.statfs(/* turbopackIgnore: true */ dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/**
 * The low-space warning before a run or an export (warn only, never block): free space on the
 * data folder's disk and on ComfyUI's, against the page's estimate — under twice the estimate or
 * under 10 GB warns. POST { estimateBytes, purpose: 'run' | 'export' } → { checks }.
 * The free space itself is shown only to those who see the whole install (the admin; everyone
 * with sign-in off); anyone else is told it is low, and the line it warns below.
 */
export async function POST(request: Request) {
  const viewer = storageViewerOf(request);
  if (!viewer) return apiError('Sign in required.', 401);
  let body: { estimateBytes?: unknown; purpose?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return apiError('Invalid JSON body.', 400);
  }
  const estimate = Number(body.estimateBytes);
  const estimateBytes = Number.isFinite(estimate) && estimate > 0 ? Math.min(estimate, 1e15) : 0;
  const purpose = body.purpose === 'export' ? 'export' : 'run';
  const fake = testFreeBytes(request);
  const disks: Array<{ id: 'data' | 'comfy'; label: string; dir: string | null }> = [
    { id: 'data', label: 'the data folder’s disk', dir: resolvePromptDataDir() },
  ];
  // A run's renders land in ComfyUI's output folder too (when it is on this server).
  if (purpose === 'run') {
    disks.push({ id: 'comfy', label: 'ComfyUI’s disk', dir: resolveComfyUiRoot().root });
  }
  const whole = storageViewerSeesInstall(viewer);
  const checks = await Promise.all(
    disks.map(async disk => {
      const free = fake ?? (await freeBytesAt(disk.dir));
      const check = lowSpaceCheck({ freeBytes: free, estimateBytes });
      return {
        disk: disk.id,
        label: disk.label,
        ...check,
        freeBytes: whole ? check.freeBytes : null,
      };
    })
  );
  // ComfyUI elsewhere (no folder here): nothing to say about its disk, not a warning.
  return apiJson({
    checks: checks.filter(check => check.disk === 'data' || check.level !== 'unknown'),
  });
}
