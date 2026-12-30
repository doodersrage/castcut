import { NextResponse } from 'next/server';
import { keptPictureLeaving, pictureWaitingAnswer } from '@/lib/adult/untraced-egress-server';
import { heldForPictureCheckOnly } from '@/lib/adult/untraced-waiting';
import { mcpGetOnlyOptions, requireMcpScope } from '@/lib/auth/mcp-request-server';
import { MCP_NO_STORE_HEADERS, mcpJsonResponse } from '@/lib/auth/mcp-tokens-server';
import { contentTypeForViewBytes } from '@/lib/comfyui/outputs';
import { adultEntryMayLeave, effectiveAdultCheck } from '@/lib/gallery/adult-check';
import { adultHeldIndexFor } from '@/lib/gallery/adult-held-server';
import { adultFileVerdict, sha256Hex } from '@/lib/gallery/adult-seal-server';
import { readGalleryMediaVariant } from '@/lib/gallery/media-store';
import { mcpEntryFilesHeld } from '@/lib/mcp/read-format';
import { readStoredEntry, storedParentLookup } from '@/lib/mcp/stored-entries-server';
import { galleryEntryIdAdultMarks } from '@/lib/sqlite/gallery';

export const runtime = 'nodejs';

/** Hard byte cap for images returned to an MCP client (4 MiB). */
const MCP_MEDIA_MAX_BYTES = 4 * 1024 * 1024;

const notFound = () => mcpJsonResponse({ error: 'Not found.' }, { status: 404 });

/**
 * Serves a single kept Gallery image (`thumb` by default, or `original`) to an MCP client: only a
 * picture whose adult check has passed, its own mark or one inherited from what it was made from.
 *
 * - Refused (404), even for its owner: a `pending`, `withheld` or `unchecked` mark on it or on
 *   anything it was made from (adultEntryMayLeave), one the server's held list names (by entry,
 *   job or one of its own files), a hash or
 *   entry mark in the adult record, and anything when the held list can't be read.
 * - No check state (saved before the check): its picture check starts on this first ask, the one a
 *   ZIP runs (untraced-egress-server.ts keptPictureLeaving), and the answer is 409 with
 *   Retry-After until the check lets it go. A check that withholds it: refused.
 * - A passed one still goes only when its kept copies may leave as a ZIP would send them.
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

  // 1. The shared exit rule: the held list (unreadable: nothing leaves), the entry's own mark and
  //    every mark up what it was made from, read from the stored rows (held ones included).
  const heldIndex = adultHeldIndexFor(userId);
  if (heldIndex.unreadable) return notFound();
  const parentOf = storedParentLookup(owner, heldIndex);
  const entry = readStoredEntry(owner, entryId);
  if (!entry || !adultEntryMayLeave(entry, parentOf)) return notFound();
  const ref = { entryId, promptId: entry.promptId };
  // Held only while its picture check runs: answered as waiting below, by that check.
  if (heldIndex.held(ref) && !heldForPictureCheckOnly(heldIndex, ref)) return notFound();
  // Its own files, held by name (a tool result linked to a held source is held that way).
  if (
    mcpEntryFilesHeld(entry as Parameters<typeof mcpEntryFilesHeld>[0], heldIndex, file =>
      heldForPictureCheckOnly(heldIndex, file)
    )
  ) {
    return notFound();
  }
  const effective = effectiveAdultCheck(entry, parentOf)?.state;
  if (effective && effective !== 'passed') return notFound();

  // 2. Read the owner's kept file variant.
  let file;
  try {
    file = readGalleryMediaVariant({ userId, entryId, index, variant });
  } catch {
    return mcpJsonResponse({ error: 'Invalid gallery id.' }, { status: 400 });
  }
  if (!file) return notFound();

  // 3. Enforce image-only content type and size cap (before any check is started for it).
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

  // 4. As a ZIP would send it, and every picture is checked by the server before MCP serves it
  //    (started now the first time; the answer is kept by content).
  const leaving = await keptPictureLeaving({
    userId,
    entryId,
    index: index ?? 0,
    unmarked: true,
  });
  if (leaving === 'adult') return notFound();
  if (leaving === 'waiting') {
    const { message, retryAfterSec } = await pictureWaitingAnswer({
      userId,
      entryId,
      index: index ?? 0,
    });
    return mcpJsonResponse(
      { error: message, pictureCheckWaiting: true },
      { status: 409, headers: { 'Retry-After': String(retryAfterSec) } }
    );
  }

  // 5. The adult record by entry id and by the bytes' hash (fails closed on an unreadable record).
  const rowMarks = galleryEntryIdAdultMarks(owner, entryId);
  for (const sha256 of [null, sha256Hex(file.buffer)]) {
    const verdict = adultFileVerdict(userId, { entryId, sha256, ownedBy: userId }, rowMarks);
    if (verdict.verdict === 'refuse' || verdict.marked) return notFound();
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
