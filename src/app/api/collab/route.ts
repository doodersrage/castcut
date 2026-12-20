import { NextResponse } from 'next/server';
import {
  pruneStalePeers,
  upsertPresencePeer,
  type CollabDraftFields,
  type CollabDraftPayload,
  type CollabPresencePeer,
} from '@/lib/storage/collab-presence';
import {
  COLLAB_LOCAL_USER_ID,
  mintCollabPeerId,
  resolveCollabRoom,
  verifyCollabPeerId,
  type CollabRefusal,
  type CollabRoomAccess,
} from '@/lib/storage/collab-access-server';
import {
  collabDraftWithoutHeld,
  normalizeCollabDraftFields,
  normalizeCollabDraftSources,
} from '@/lib/storage/collab-draft-server';
import {
  broadcastCollabRoom,
  getCollabRoom,
  subscribeCollabRoom,
  updateCollabRoom,
  type CollabRoomState,
} from '@/lib/storage/collab-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/*
 * Collab (presence + draft sync). Off unless COLLAB_ENABLED is set: every request is refused.
 * The room comes from the signed-in account and the server's shared projects
 * (collab-access-server.ts); the presence name and id from the session; a draft naming a held
 * or pending picture is dropped (collab-draft-server.ts).
 */

function refuse(refusal: CollabRefusal): Response {
  return NextResponse.json(
    {
      ok: false,
      error: refusal.error,
      ...(refusal.collabDisabled ? { collabDisabled: true } : {}),
    },
    { status: refusal.status }
  );
}

/** The adult checks' owner for an account (null: sign-in off, the one local user). */
function adultOwner(userId: string | undefined): string | null {
  return !userId || userId === COLLAB_LOCAL_USER_ID ? null : userId;
}

/** The room's draft as a page may see it: without its author, and only while it may still go. */
function draftForPage(draft: CollabRoomState['draft']): CollabDraftPayload | null {
  if (!draft) return null;
  const { authorId, sources, ...rest } = draft;
  // Kept sources that aren't a list (a damaged or foreign Redis record): can't be checked, not sent.
  if (sources !== undefined && !Array.isArray(sources)) return null;
  try {
    // A picture held since the draft was kept — named in its text or as a source — holds it now.
    const checked = collabDraftWithoutHeld(adultOwner(authorId), {
      ...rest,
      sources: normalizeCollabDraftSources(sources ?? []),
    });
    return checked ? (checked as CollabDraftPayload) : null;
  } catch {
    return null;
  }
}

/** Presence beats in a row whose room read failed before the stream is closed (#358). */
const ROOM_READ_FAILURES_BEFORE_CLOSE = 3;

const PAGE_EVENTS = new Set(['hello', 'presence', 'draft', 'ping']);

/** GET SSE stream — presence snapshots every few seconds + draft pushes. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const access = resolveCollabRoom(request, url.searchParams.get('projectId'));
  if (!access.ok) {
    return refuse(access);
  }
  const { roomKey, member } = access;
  const peerId = mintCollabPeerId(member.userId, roomKey);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        // Only these go to a page (a Redis 'room' sync carries the whole room: never sent).
        if (closed || !PAGE_EVENTS.has(event)) return;
        const payload = event === 'draft' ? draftForPage(data as CollabRoomState['draft']) : data;
        if (event === 'draft' && !payload) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
          );
        } catch {
          closed = true;
        }
      };

      // Who this connection is, as the server says: the page sends this id with its heartbeats.
      send('hello', {
        peerId,
        displayName: member.displayName,
        projectId: access.projectId,
      });
      // Listen first, then send the room as it is: a draft posted while the room is read still
      // arrives (at worst twice, which the page shows once).
      let stopped = false;
      let loggedReadFailure = false;
      let timer: ReturnType<typeof setInterval> | undefined = undefined;
      const unsubscribe = subscribeCollabRoom(roomKey, send);
      // Set up before the room is read: a page gone by then, or a read that fails, leaves nothing.
      const stop = () => {
        if (stopped) return;
        stopped = true;
        closed = true;
        if (timer) clearInterval(timer);
        unsubscribe();
        void updateCollabRoom(roomKey, current => ({
          ...current,
          peers: current.peers.filter(peer => peer.peerId !== peerId),
        }))
          .then(next => broadcastCollabRoom(roomKey, 'presence', { peers: next.peers }))
          .catch(() => undefined);
        try {
          controller.close();
        } catch {
          // ignore
        }
      };
      request.signal.addEventListener('abort', stop, { once: true });
      if (request.signal.aborted) {
        stop();
        return;
      }
      let room: CollabRoomState;
      try {
        room = await getCollabRoom(roomKey);
      } catch {
        stop();
        return;
      }
      if (stopped) return;
      send('presence', { peers: pruneStalePeers(room.peers) });
      if (room.draft) {
        send('draft', room.draft);
      }

      // The stream's own 4 s presence beat (#358). A room read that fails is logged once for
      // this stream and the beat goes on (the ping still goes); a room still unreadable after
      // ROOM_READ_FAILURES_BEFORE_CLOSE beats in a row closes this stream cleanly. Before, the
      // rejection went unhandled.
      let readFailures = 0;
      timer = setInterval(async () => {
        try {
          const current = await getCollabRoom(roomKey);
          readFailures = 0;
          send('presence', { peers: pruneStalePeers(current.peers) });
        } catch (error) {
          readFailures += 1;
          if (!loggedReadFailure) {
            loggedReadFailure = true;
            console.warn(
              `[collab] a room couldn’t be read for the presence beat: ${
                error instanceof Error ? error.message : String(error)
              }`
            );
          }
          if (readFailures >= ROOM_READ_FAILURES_BEFORE_CLOSE) {
            stop();
            return;
          }
        }
        send('ping', { at: Date.now() });
      }, 4000);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}

function toolOf(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 40) : undefined;
}

/** The page's presence id: `peer.peerId` on a heartbeat, `peerId` on a draft. */
function sentPeerId(record: Record<string, unknown>): unknown {
  if (record.type === 'presence' && record.peer && typeof record.peer === 'object') {
    return (record.peer as { peerId?: unknown }).peerId;
  }
  return record.peerId;
}

/** POST presence heartbeat or draft update. */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = undefined;
  }
  const record =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  // Refused first (collab off, signed out, a room not open to this account), whatever the body.
  const access: CollabRoomAccess | CollabRefusal = resolveCollabRoom(request, record?.projectId);
  if (!access.ok) {
    return refuse(access);
  }
  if (!record) {
    return NextResponse.json(
      { ok: false, error: body === undefined ? 'Invalid JSON' : 'Invalid body' },
      { status: 400 }
    );
  }
  const { roomKey, member } = access;
  // The id must be one this server issued to this account for this room (the hello event).
  const peerId = sentPeerId(record);
  if (!verifyCollabPeerId(peerId, member.userId, roomKey)) {
    return NextResponse.json(
      { ok: false, error: 'Unknown collab connection: reconnect to the room.' },
      { status: 403 }
    );
  }
  const verifiedPeerId = peerId as string;
  const roomProjectId = access.projectId ?? 'default';

  if (record.type === 'presence') {
    const peer = (record.peer ?? {}) as Record<string, unknown>;
    const next: CollabPresencePeer = {
      peerId: verifiedPeerId,
      // Never the page's: the account's own name.
      displayName: member.displayName,
      projectId: roomProjectId,
      tool: toolOf(peer.tool),
      lastSeenAt: Date.now(),
    };
    const room = await updateCollabRoom(roomKey, current => ({
      ...current,
      peers: upsertPresencePeer(current.peers, next),
    }));
    broadcastCollabRoom(roomKey, 'presence', { peers: room.peers });
    return NextResponse.json({ ok: true, peers: room.peers });
  }

  if (record.type === 'draft' && typeof record.draft === 'string') {
    const fields = normalizeCollabDraftFields(record.fields);
    const changedFields = Array.isArray(record.changedFields)
      ? record.changedFields.filter(
          (entry): entry is keyof CollabDraftFields =>
            typeof entry === 'string' && Boolean(fields && Object.hasOwn(fields, entry))
        )
      : undefined;
    const sources = normalizeCollabDraftSources(record.sources);
    const checked = collabDraftWithoutHeld(adultOwner(member.userId), {
      draft: record.draft.slice(0, 20_000),
      ...(fields ? { fields } : {}),
      sources,
    });
    if (!checked) {
      // Names a held or pending picture: nothing of it is kept or sent.
      return NextResponse.json({ ok: true, withheld: true, draft: null });
    }
    const payload: CollabDraftPayload = {
      projectId: roomProjectId,
      peerId: verifiedPeerId,
      tool: toolOf(record.tool),
      draft: checked.draft,
      ...(checked.fields ? { fields: checked.fields } : {}),
      ...(changedFields?.length ? { changedFields } : {}),
      updatedAt: Date.now(),
    };
    // The sources stay with the draft on the server (never sent): checked again on delivery.
    const stored = { ...payload, authorId: member.userId, ...(sources.length ? { sources } : {}) };
    await updateCollabRoom(roomKey, current => ({
      ...current,
      draft: stored,
    }));
    broadcastCollabRoom(roomKey, 'draft', stored);
    return NextResponse.json({ ok: true, draft: payload });
  }

  return NextResponse.json({ ok: false, error: 'Unknown event' }, { status: 400 });
}
