import { NextResponse } from 'next/server';
import { mcpGetOnlyOptions, requireMcpScope } from '@/lib/auth/mcp-request-server';
import { mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import {
  adultRegisterUnreadableMessage,
  type AdultMarked,
  type AdultParentLookup,
} from '@/lib/gallery/adult-check';
import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import type { ComfyGalleryEntry } from '@/lib/gallery/comfyui-gallery-entry';
import {
  clampInt,
  matchesMcpGalleryFilter,
  projectMcpGalleryEntry,
  type McpGalleryItem,
} from '@/lib/mcp/read-format';
import { decodeJson, getStudioDb } from '@/lib/sqlite/studio-db';

export const runtime = 'nodejs';

/**
 * The owner's entries by id, read as stored — held ones included, since a held source is exactly
 * what must keep an entry made from it out. A row that won't decode counts as pending (fail closed).
 */
function storedParentLookup(owner: string): AdultParentLookup {
  const stmt = getStudioDb().prepare(
    'SELECT json FROM gallery_entries WHERE owner = ? AND id = ?'
  );
  const seen = new Map<string, AdultMarked | undefined>();
  return id => {
    if (seen.has(id)) return seen.get(id);
    const row = stmt.get(owner, id) as { json?: unknown } | undefined;
    let found: AdultMarked | undefined;
    if (row) {
      try {
        found = typeof row.json === 'string' ? decodeJson<ComfyGalleryEntry>(row.json) : undefined;
      } catch {
        found = undefined;
      }
      if (!found?.id) found = { id, adultCheck: { state: 'pending', at: 0 } };
    }
    seen.set(id, found);
    return found;
  };
}

export async function GET(request: Request) {
  const ctx = requireMcpScope(request, 'read:gallery');
  if (ctx instanceof NextResponse) return ctx;

  const { searchParams } = new URL(request.url);
  const limit = clampInt(searchParams.get('limit'), 20, 1, 100);
  const offset = clampInt(searchParams.get('offset'), 0, 0, 100_000);
  const q = searchParams.get('q')?.trim() || undefined;
  const tag = searchParams.get('tag')?.trim() || undefined;
  const status = searchParams.get('status')?.trim() || undefined;
  const favorite = searchParams.get('favorite') === 'true' ? true : undefined;
  const minRatingRaw = searchParams.get('minRating');
  const minRating =
    minRatingRaw !== null && minRatingRaw.trim() !== '' ? Number(minRatingRaw) : undefined;

  // The shared exit rule: the server's held list (unreadable: nothing is listed) and each
  // entry's sources looked up among the owner's stored rows.
  const held = adultHeldIndexFor(ctx.galleryOwner || null);
  if (held.unreadable) {
    return mcpJsonResponse(
      { error: adultRegisterUnreadableMessage('Gallery search'), adultRegisterUnreadable: true },
      { status: 503 }
    );
  }
  const parentOf = storedParentLookup(ctx.galleryOwner);

  const filter = {
    q,
    tag,
    status,
    favorite,
    minRating: typeof minRating === 'number' && Number.isFinite(minRating) ? minRating : undefined,
  };

  // Stream rows with stmt.iterate so we never materialize up to 20,000 rows in memory.
  // Collect up to offset + limit + 1 to determine `hasMore` accurately without scanning further.
  const targetCount = offset + limit + 1;
  const stmt = getStudioDb().prepare(
    `SELECT json FROM gallery_entries
     WHERE owner = ?
     ORDER BY COALESCE(completed_at, queued_at, 0) DESC`
  );

  const matched: McpGalleryItem[] = [];
  for (const row of stmt.iterate(ctx.galleryOwner) as Iterable<{ json?: string }>) {
    if (typeof row.json !== 'string') continue;
    let parsed: ComfyGalleryEntry;
    try {
      parsed = decodeJson<ComfyGalleryEntry>(row.json);
    } catch {
      continue;
    }
    const projected = projectMcpGalleryEntry(parsed, { parentOf, held });
    if (!projected) continue;
    if (!matchesMcpGalleryFilter(projected, filter)) continue;
    matched.push(projected);
    if (matched.length >= targetCount) break;
  }

  const hasMore = matched.length > offset + limit;
  const items = matched.slice(offset, offset + limit);

  return mcpJsonResponse({ items, limit, offset, hasMore });
}

export async function OPTIONS() {
  return mcpGetOnlyOptions();
}
