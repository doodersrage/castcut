import { comfyFileOnlyAnothers } from '@/lib/sqlite/comfy-file-owners';
import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { isAuthEnabled } from '@/lib/auth/store';
import { getComfyUiBaseUrl } from '@/lib/comfyui/client';
import { stripEmptyComfyUiRuntime } from '@/lib/comfyui/config';
import {
  readAdultSeals,
  recordAdultSeals,
  sealOneForPage,
  sha256Hex,
} from '@/lib/gallery/adult-seal-server';
import { holdReadAhead, proveHoldReads, type HeldFileRead } from '@/lib/adult/hold-reads-server';
import { adultRegisterUnreadableMessage } from '@/lib/gallery/adult-check';
import {
  isAdultRegisterUnreadable,
  reportAdultRegisterUnreadable,
  sealAdultHold,
} from '@/lib/sqlite/adult-held';
import {
  ADULT_SEAL_PICTURES_MAX,
  type AdultSealEntry,
  type AdultSealResult,
} from '@/lib/gallery/adult-seal';
import {
  adultFileKey,
  normalizeAdultSha256,
  type GalleryAdultCheck,
} from '@/lib/gallery/adult-check';
import { readGalleryThumbFile } from '@/lib/gallery/media-store';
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
 * file now and judge it by the rollout's rule (adult-seal.ts) — `{ results }` by entry id. A take
 * whose mark has its hash gets no result, and the mark stays as it is: its picture is read only to
 * keep what the server read with the hold, and only when that isn't kept yet and can be shown
 * (hold-reads-server.ts); its further ones as above. `done`: the takes whose pictures were all
 * asked for (a missing one too) and whose hold was found; one with nothing but its picture to
 * prove, once that is kept.
 */
export async function POST(request: Request) {
  const owner = requestOwner(request);
  if (!owner.ok) return apiError('Sign in required.', 401);
  const body = (await request.json().catch(() => ({}))) as { items?: unknown };
  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_ITEMS) : [];
  const results: Record<string, AdultSealResult> = {};
  const missing: Record<string, { id: string; m: number }> = {};
  const read = new Map<string, Parameters<typeof sealAdultHold>[2][number][]>();
  const reads = new Map<string, HeldFileRead[]>();
  const answered = new Set<string>();
  const onlyToProve = new Set<string>();
  const done: string[] = [];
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
    const pictures = (Array.isArray(item.images) ? item.images : [])
      .slice(0, ADULT_SEAL_PICTURES_MAX)
      .map(raw => {
        const image = (raw ?? {}) as Record<string, unknown>;
        return {
          filename: typeof image.filename === 'string' ? image.filename : undefined,
          subfolder: typeof image.subfolder === 'string' ? image.subfolder : undefined,
          type: typeof image.type === 'string' ? image.type : undefined,
        };
      });
    const entry: AdultSealEntry = {
      id: item.id,
      status: typeof item.status === 'string' ? item.status : undefined,
      completedAt: typeof item.completedAt === 'number' ? item.completedAt : undefined,
      adultCheck: {
        state: item.adultCheck.state,
        at: Number(item.adultCheck.at) || 0,
      },
      images: pictures.slice(0, 1),
    };
    // A file on record for another account only is not read for this take: its content goes neither
    // to the page nor on the hold, which stays by name.
    const anothers = pictures.map(file => comfyFileOnlyAnothers(owner.userId, file));
    const furtherOnly = normalizeAdultSha256(item.adultCheck.sha256) !== null;
    if (furtherOnly && entry.adultCheck!.state === 'passed') continue;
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
      read.set(entry.id, []);
      const toProve = (
        { result, modifiedMs }: { result: AdultSealResult; modifiedMs?: number | null },
        at: number
      ) => {
        if (result.c !== 'sealed' || !result.h) return;
        reads.set(entry.id, [
          ...(reads.get(entry.id) ?? []),
          { file: pictures[at]!, sha256: result.h, modifiedMs, comfyUrl: baseUrl },
        ]);
      };
      // Unchanged since its mark: this is the picture the hold is about.
      const unchanged = (
        { result, modifiedMs }: { result: AdultSealResult; modifiedMs?: number | null },
        at: number
      ) => {
        if (result.c !== 'sealed' || !result.h) return;
        const known = read.get(entry.id) ?? [];
        const file = pictures[at]!;
        // Its small copy in the Gallery is the same picture under other bytes.
        const small = readGalleryThumbFile({ userId: owner.userId, entryId: entry.id, index: at });
        toProve({ result, modifiedMs }, at);
        read.set(entry.id, [
          ...known,
          { file, sha256: result.h, first: at === 0 },
          ...(small ? [{ file, sha256: sha256Hex(small.buffer), first: false }] : []),
        ]);
      };
      if (anothers[0]) {
        // Nothing to read.
      } else if (furtherOnly) {
        // The mark keeps its hash; this read goes with the hold.
        const ahead = isServerStorageEnabled()
          ? await holdReadAhead(owner.userId, entry.id, pictures[0] ?? {}, baseUrl)
          : 'no';
        const sealed = ahead === 'provable' ? await sealOneForPage(baseUrl, entry) : null;
        if (sealed) toProve(sealed, 0);
        if (pictures.length < 2 && ahead !== 'kept') onlyToProve.add(entry.id);
      } else {
        const sealed = await sealOneForPage(baseUrl, entry);
        if (!sealed) continue;
        results[entry.id] = sealed.result;
        unchanged(sealed, 0);
        const key = sealed.missing ? adultFileKey(entry.images![0]!) : null;
        if (key && sealed.missing) missing[key] = sealed.missing;
      }
      // The take's further pictures, by the same rule: they are held with it (sealAdultHold).
      for (let at = 1; at < pictures.length; at += 1) {
        if (anothers[at]) continue;
        const further = await sealOneForPage(baseUrl, { ...entry, images: [pictures[at]!] });
        if (further) unchanged(further, at);
      }
      answered.add(entry.id);
    } catch {
      // ComfyUI didn't answer: tried again next round. What was read of a take is kept above; the
      // take itself is not answered, so the page asks about it again.
      delete results[entry.id];
    }
  }
  if (isServerStorageEnabled()) {
    for (const [id, pictures] of read) {
      try {
        const found = sealAdultHold(owner.userId, id, pictures);
        const proven = await proveHoldReads(owner.userId, id, reads.get(id) ?? []);
        if (found && answered.has(id) && (!onlyToProve.has(id) || proven.length > 0)) done.push(id);
      } catch (error) {
        // Said by sealAdultHold; the page's next push brings the hash.
        if (!isAdultRegisterUnreadable(error))
          console.error('[adult-check] hold not sealed:', error);
      }
    }
    try {
      recordAdultSeals(owner.userId, results, missing);
    } catch (error) {
      // Kept by the page either way; a record that can't be read is said (nothing written).
      if (isAdultRegisterUnreadable(error)) {
        reportAdultRegisterUnreadable(error, "a page's seal round");
      }
    }
  }
  return apiJson({ results, done });
}

export function PUT() {
  return apiMethodNotAllowed(['GET', 'POST'], '/api/adult-check/seal');
}
