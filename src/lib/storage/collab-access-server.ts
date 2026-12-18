/**
 * Who may join which collab room (2026-12-10). Collab is a server setting, off unless
 * COLLAB_ENABLED is set. With it on, the server works out the room from the signed-in account
 * and its own list of shared projects — a page only names the project it asks for:
 *
 * - no project: the account's own room (`user:<id>`), so its tabs and devices sync and no other
 *   account's do (the old shared "default" room is gone);
 * - a shared project: its room (`project:<id>`), open only to accounts in one of the project's
 *   groups. Anyone else, and any id that isn't a shared project, gets the same refusal, so ids
 *   can't be probed or guessed into.
 *
 * The presence name is the account's own; the presence id is issued here, signed for that account
 * and room, so a page can't speak as another peer. With sign-in off there is one local user: one
 * room for the whole install (every tab and device that reaches the server), and no project rooms.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolveRequestUser } from '@/lib/auth/access';
import { getSessionSecret } from '@/lib/auth/config';
import { isAuthEnabled } from '@/lib/auth/store';
import { isCollabEnabled } from './collab-config';
import { listSharedProjects, type SharedProject } from './shared-projects-store';

export { isCollabEnabled } from './collab-config';

/** The user id rooms use with sign-in off (one local user). */
export const COLLAB_LOCAL_USER_ID = 'local';
/** The presence name with sign-in off. */
export const COLLAB_LOCAL_DISPLAY_NAME = 'This install';

export const COLLAB_OFF_MESSAGE = 'Collab is off on this server (COLLAB_ENABLED).';
export const COLLAB_ROOM_REFUSED_MESSAGE = 'This project’s room isn’t open to your account.';
export const COLLAB_NO_PROJECT_ROOMS_MESSAGE =
  'Project rooms need sign-in: with sign-in off there is one room for this install.';

export type CollabMember = {
  userId: string;
  displayName: string;
  signInOn: boolean;
  groupIds: string[];
};

export type CollabRefusal = { ok: false; status: number; error: string; collabDisabled?: true };

export type CollabRoomAccess = {
  ok: true;
  /** Server-side key: `user:<id>` or `project:<id>`. Never sent by a page. */
  roomKey: string;
  /** The shared project, or null for the account's own room. */
  projectId: string | null;
  member: CollabMember;
};

/** The account a collab request is from, from its session (or API key) — never from the body. */
export function resolveCollabMember(
  request: Request
): { ok: true; member: CollabMember } | CollabRefusal {
  if (!isCollabEnabled()) {
    return { ok: false, status: 403, error: COLLAB_OFF_MESSAGE, collabDisabled: true };
  }
  if (!isAuthEnabled()) {
    return {
      ok: true,
      member: {
        userId: COLLAB_LOCAL_USER_ID,
        displayName: COLLAB_LOCAL_DISPLAY_NAME,
        signInOn: false,
        groupIds: [],
      },
    };
  }
  const user = resolveRequestUser(request);
  if (!user?.enabled) {
    return { ok: false, status: 401, error: 'Sign in required.' };
  }
  return {
    ok: true,
    member: {
      userId: user.id,
      displayName: user.username,
      signInOn: true,
      groupIds: [...(user.groupIds ?? [])],
    },
  };
}

function memberOf(project: SharedProject, member: CollabMember): boolean {
  const groups = new Set(member.groupIds);
  return project.groupIds.some(groupId => groups.has(groupId));
}

/** The shared projects whose rooms this account may join (none with sign-in off). */
export function collabProjectsFor(member: CollabMember): Array<{ id: string; name: string }> {
  if (!member.signInOn) return [];
  return listSharedProjects()
    .filter(project => memberOf(project, member))
    .map(project => ({ id: project.id, name: project.name }));
}

/** A page's project id, or null for the account's own room ('' and the old 'default' included). */
export function requestedCollabProjectId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'default') return null;
  return trimmed.slice(0, 200);
}

/** The room a request may use, worked out on the server from its account and the project list. */
export function resolveCollabRoom(
  request: Request,
  rawProjectId: unknown
): CollabRoomAccess | CollabRefusal {
  const resolved = resolveCollabMember(request);
  if (!resolved.ok) return resolved;
  const { member } = resolved;
  const requested = requestedCollabProjectId(rawProjectId);
  if (!requested) {
    return { ok: true, roomKey: `user:${member.userId}`, projectId: null, member };
  }
  if (!member.signInOn) {
    return { ok: false, status: 403, error: COLLAB_NO_PROJECT_ROOMS_MESSAGE };
  }
  const project = listSharedProjects().find(entry => entry.id === requested);
  // One refusal for "no such project" and "not shared with you": an id can't be probed.
  if (!project || !memberOf(project, member)) {
    return { ok: false, status: 403, error: COLLAB_ROOM_REFUSED_MESSAGE };
  }
  return { ok: true, roomKey: `project:${project.id}`, projectId: project.id, member };
}

function peerSignature(nonce: string, userId: string, roomKey: string): string {
  return createHmac('sha256', getSessionSecret())
    .update(`collab-peer|${nonce}|${userId}|${roomKey}`)
    .digest('base64url')
    .slice(0, 32);
}

/** A presence id for one connection, bound to this account and room. */
export function mintCollabPeerId(userId: string, roomKey: string): string {
  const nonce = randomBytes(12).toString('base64url');
  return `${nonce}.${peerSignature(nonce, userId, roomKey)}`;
}

/** True when a page-sent presence id was issued to this account for this room. */
export function verifyCollabPeerId(peerId: unknown, userId: string, roomKey: string): boolean {
  if (typeof peerId !== 'string' || peerId.length > 100) return false;
  const [nonce, signature, extra] = peerId.split('.');
  if (!nonce || !signature || extra !== undefined) return false;
  const expected = Buffer.from(peerSignature(nonce, userId, roomKey));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
