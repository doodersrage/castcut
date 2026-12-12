import { NextResponse } from 'next/server';
import {
  collabProjectsFor,
  isCollabEnabled,
  resolveCollabMember,
} from '@/lib/storage/collab-access-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Is collab on, and which rooms may this account join? Off: `{ enabled: false }` and nothing else
 * (the page then shows no presence bar and joins nothing). On: the account's name as the room
 * shows it, and the shared projects whose rooms are open to it.
 */
export async function GET(request: Request) {
  if (!isCollabEnabled()) {
    return NextResponse.json({ enabled: false }, { headers: { 'Cache-Control': 'no-store' } });
  }
  const resolved = resolveCollabMember(request);
  if (!resolved.ok) {
    return NextResponse.json(
      { enabled: true, ok: false, error: resolved.error },
      { status: resolved.status, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const { member } = resolved;
  return NextResponse.json(
    {
      enabled: true,
      ok: true,
      signInOn: member.signInOn,
      displayName: member.displayName,
      projects: collabProjectsFor(member),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
