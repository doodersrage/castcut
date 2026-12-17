import { NextResponse } from 'next/server';
import { mcpGetOnlyOptions, requireMcpScope } from '@/lib/auth/mcp-request-server';
import { MCP_NO_STORE_HEADERS, mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { contentTypeForViewBytes } from '@/lib/comfyui/outputs';
import { isGalleryEntryHidden } from '@/lib/gallery/adult-check';
import { adultFileVerdict, sha256Hex } from '@/lib/gallery/adult-seal-server';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { galleryEntryIdAdultMarks, readGalleryEntryById } from '@/lib/sqlite/gallery';

export const runtime = 'nodejs';

/** Hard byte cap for images returned to an MCP client (4 MiB). */
export const MCP_MEDIA_MAX_BYTES = 4 * 1024 * 1024;

const BLOCKED_ADULT_STATES = new Set(['pending', 'withheld', 'unchecked']);

/**
 * Serves a single kept Gallery image (`thumb` by default, or `original`) to an MCP client.
 *
 * Stricter than `/api/gallery/media/[id]`: the page reader lets an owner inspect their own
 * `pending` / `unchecked` (held) items inside the app, whereas MCP pictures return **only** items
 * with no held/withheld mark (`verdict === 'serve' && !marked`, and adult-check state is either
 * `'passed'` or unset). An unreadable adult register yields `marked: true` and is refused (404).
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const ctx = requireMcpScope(request, 'read:media');
  if (ctx instanceof NextResponse) return ctx;

  const { id } = await context.params;
  const entryId = id.trim();
  if (!entryId || entryId.length > 200) {
    return mcpJsonResponse({ error: 'Invalid gallery id.' }, { status: 400 });
  }

  const { searchParams } = new URL(request.url);
  const variant = searchParams.get('variant')?.trim() === 'original' ? 'original' : 'thumb';
  const rawIndex = searchParams.get('index');
  const parsedIndex = rawIndex !== null && rawIndex.trim() !== '' ? Number(rawIndex) : undefined;
  const index =
    typeof parsedIndex === 'number' && Number.isInteger(parsedIndex) && parsedIndex >= 0
      ? parsedIndex
      : undefined;

  const userId = ctx.authEnabled ? ctx.token.userId : null;
  const owner = ctx.galleryOwner;

  // 1. Entry must exist in this owner's Gallery and not be hidden or in a blocked adult state.
  const entry = readGalleryEntryById(owner, entryId);
  if (!entry || isGalleryEntryHidden(entry)) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }
  const adultState = entry.adultCheck?.state;
  if (typeof adultState === 'string' && BLOCKED_ADULT_STATES.has(adultState)) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }

  // 2. Entry-level adult-register check (fails closed on unreadable register or any held mark).
  const rowMarks = galleryEntryIdAdultMarks(owner, entryId);
  const entryVerdict = adultFileVerdict(
    userId,
    { entryId, sha256: null, ownedBy: userId },
    rowMarks
  );
  if (entryVerdict.verdict === 'refuse' || entryVerdict.marked) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }

  // 3. Read the owner's kept file variant.
  let file;
  try {
    file = readGalleryMediaVariant({ userId, entryId, index, variant });
  } catch {
    return mcpJsonResponse({ error: 'Invalid gallery id.' }, { status: 400 });
  }
  if (!file) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }

  // 4. Content-hash adult-register check (always hash bytes, regardless of adultFileChecksActive).
  const contentVerdict = adultFileVerdict(
    userId,
    { entryId, sha256: sha256Hex(file.buffer), ownedBy: userId },
    rowMarks
  );
  if (contentVerdict.verdict === 'refuse' || contentVerdict.marked) {
    return mcpJsonResponse({ error: 'Not found.' }, { status: 404 });
  }

  // 5. Enforce image-only content type and size cap.
  const filename = file.filename?.replace(/[\r\n"]+/g, '') || `${variant}.webp`;
  const contentType = contentTypeForViewBytes(filename, file.contentType, file.buffer);
  if (!contentType.startsWith('image/')) {
    return mcpJsonResponse({ error: 'Only image media is supported by MCP.' }, { status: 415 });
  }
  if (file.buffer.byteLength > MCP_MEDIA_MAX_BYTES) {
    return mcpJsonResponse(
      { error: 'Image exceeds the 4 MiB MCP limit. Request variant=thumb instead.' },
      { status: 413 }
    );
  }

  return new NextResponse(new Uint8Array(file.buffer), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(file.buffer.byteLength),
      'X-Content-Type-Options': 'nosniff',
      ...MCP_NO_STORE_HEADERS,
    },
  });
}

export async function OPTIONS() {
  return mcpGetOnlyOptions();
}
