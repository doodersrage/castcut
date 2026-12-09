import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import { readAdultSeals, recordAdultSeals, sealOneForPage } from '@/lib/gallery/adult-seal-server';
import { adultRegisterUnreadableMessage } from '@/lib/gallery/adult-check';
import { isAdultRegisterUnreadable, reportAdultRegisterUnreadable } from '@/lib/sqlite/adult-held';
import type { AdultSealEntry, AdultSealResult } from '@/lib/gallery/adult-seal';
import { adultFileKey, type GalleryAdultCheck } from '@/lib/gallery/adult-check';
import { isServerStorageEnabled } from '@/lib/storage/server-storage';

export const runtime = 'nodejs';

/** At most this many entries per seal round. */
const MAX_ITEMS = 25;

function requestOwner(request: Request): { ok: boolean; userId: string | null } {
  if (!isAuthEnabled()) return { ok: true, userId: null };
  const user = resolveRequestUser(request);
  return user?.enabled ? { ok: true, userId: user.id } : { ok: false, userId: null };
}

/**
 * `{ seals }`: the seal results the server keeps for this user (the rollout pass, earlier rounds,
 * a file read) — the page applies them to its Gallery (adult-seal.ts applyAdultSeals).
 */
export async function GET(request: Request) {
  const owner = requestOwner(request);
  if (!owner.ok) return apiError('Sign in required.', 401);
  if (!isServerStorageEnabled()) return apiJson({ seals: {} });
  try {
    return apiJson({ seals: readAdultSeals(owner.userId).entries });
  } catch (error) {
    if (!isAdultRegisterUnreadable(error)) throw error;
    reportAdultRegisterUnreadable(error, 'the seal results for the page');
    return apiError(adultRegisterUnreadableMessage('seal list'), 503, {
      adultRegisterUnreadable: true,
    });
  }
}

/**
 * The page's seal round: for its entries whose adult mark has no content hash, hash ComfyUI's
 * file now and judge it by the rollout's rule (adult-seal.ts) — `{ results }` by entry id.
 */
export async function POST(request: Request) {
  const owner = requestOwner(request);
  if (!owner.ok) return apiError('Sign in required.', 401);
  const body = (await request.json().catch(() => ({}))) as { items?: unknown };
  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
  const results: Record<string, AdultSealResult> = {};
  const missing: Record<string, { id: string; m: number }> = {};
  for (const raw of items) {
    const item = raw as {
      id?: unknown;
      status?: unknown;
      completedAt?: unknown;
      comfyUrl?: unknown;
      adultCheck?: GalleryAdultCheck;
      images?: unknown;
    };
    if (typeof item.id !== 'string' || !item.id.trim() || !item.adultCheck) continue;
    const first = Array.isArray(item.images) ? (item.images[0] as Record<string, unknown>) : null;
    const entry: AdultSealEntry = {
      id: item.id,
      status: typeof item.status === 'string' ? item.status : undefined,
      completedAt: typeof item.completedAt === 'number' ? item.completedAt : undefined,
      adultCheck: {
        state: item.adultCheck.state,
        at: Number(item.adultCheck.at) || 0,
      },
      images: first
        ? [
            {
              filename: typeof first.filename === 'string' ? first.filename : undefined,
              subfolder: typeof first.subfolder === 'string' ? first.subfolder : undefined,
              type: typeof first.type === 'string' ? first.type : undefined,
            },
          ]
        : [],
    };
    let baseUrl: string;
    try {
      baseUrl = getComfyUiBaseUrl(
        stripEmptyComfyUiRuntime({
          apiUrl: typeof item.comfyUrl === 'string' ? item.comfyUrl : undefined,
        })
      );
    } catch {
      continue;
    }
    try {
      const sealed = await sealOneForPage(baseUrl, entry);
      if (!sealed) continue;
      results[entry.id] = sealed.result;
      const key = sealed.missing ? adultFileKey(entry.images![0]!) : null;
      if (key && sealed.missing) missing[key] = sealed.missing;
    } catch {
      // ComfyUI didn't answer: tried again next round
    }
  }
  if (isServerStorageEnabled()) {
    try {
      recordAdultSeals(owner.userId, results, missing);
    } catch (error) {
      // Kept by the page either way; a record that can't be read is said (nothing written).
      if (isAdultRegisterUnreadable(error)) {
        reportAdultRegisterUnreadable(error, "a page's seal round");
      }
    }
  }
  return apiJson({ results });
}

export function PUT() {
  return apiMethodNotAllowed(['GET', 'POST'], '/api/adult-check/seal');
}
