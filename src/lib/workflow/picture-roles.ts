/**
 * What each picture a still goes out with is (the room photo, the pose map, the partner's plate…),
 * carried with the job so the queue's notes can name it. Set where a take builds its reference
 * list (runDayTake, the same code on the page and in a server run), turned into a by-filename
 * map once the pictures are uploaded (buildQueueSingleParams, both routes), and read by the edit
 * encoder cap (qwenEditEncoderCapNotes). A file name can't say it: a server run uploads every
 * picture as `castcut-run-…`. A picture with no role is "Image N", as before.
 */

import { MAX_INPUT_IMAGE_FILENAMES } from './load-image-bindings';

export const QUEUE_PICTURE_ROLES = [
  'face',
  'lead-plate',
  'partner-face',
  'partner-plate',
  'clothing',
  'pose-map',
  'room',
  'third-face',
  'fourth-face',
] as const;

export type QueuePictureRole = (typeof QUEUE_PICTURE_ROLES)[number];

/** The picture as a note's subject, in the app's own words; never a Cast member's name. */
const LABELS: Record<QueuePictureRole, string> = {
  face: 'The face close-up',
  'lead-plate': 'The lead’s plate',
  'partner-face': 'The partner’s face picture',
  'partner-plate': 'The partner’s plate',
  clothing: 'The outfit reference',
  'pose-map': 'The pose map',
  room: 'The room photo',
  'third-face': 'The third person’s face picture',
  'fourth-face': 'The fourth person’s face picture',
};

export function queuePictureLabel(role: QueuePictureRole): string {
  return LABELS[role];
}

export function isQueuePictureRole(value: unknown): value is QueuePictureRole {
  return typeof value === 'string' && (QUEUE_PICTURE_ROLES as readonly string[]).includes(value);
}

/** A LoadImage value as the file it names ("name.png [input]" → "name.png"). */
function bareFilename(value: string): string {
  return value.replace(/\s*\[(?:input|output|temp)\]\s*$/i, '').trim();
}

/**
 * The roles by uploaded filename: `filenames` and `roles` positional (index 0 is Image 1).
 * Undefined when no picture has one.
 */
export function queuePictureRolesByFilename(
  filenames: ReadonlyArray<string | null | undefined>,
  roles: ReadonlyArray<QueuePictureRole | null | undefined> | undefined
): Record<string, QueuePictureRole> | undefined {
  if (!roles?.length) return undefined;
  const byFile: Record<string, QueuePictureRole> = {};
  roles.slice(0, MAX_INPUT_IMAGE_FILENAMES).forEach((role, index) => {
    const filename = bareFilename(filenames[index]?.trim() ?? '');
    if (filename && isQueuePictureRole(role)) byFile[filename] = role;
  });
  return Object.keys(byFile).length > 0 ? byFile : undefined;
}

/**
 * A job's roles as sent (request params are untrusted): known roles on non-empty names only, and
 * no more than the pictures a job carries (MAX_INPUT_IMAGE_FILENAMES).
 */
export function readQueuePictureRoles(
  value: unknown
): Record<string, QueuePictureRole> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const byFile: Record<string, QueuePictureRole> = {};
  for (const [filename, role] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(byFile).length >= MAX_INPUT_IMAGE_FILENAMES) break;
    const name = bareFilename(filename);
    if (name && name.length <= 512 && isQueuePictureRole(role)) byFile[name] = role;
  }
  return Object.keys(byFile).length > 0 ? byFile : undefined;
}

/** The role of the picture a LoadImage loads, when the job says. */
export function queuePictureRoleFor(
  roles: Readonly<Record<string, QueuePictureRole>> | null | undefined,
  filename: string | null | undefined
): QueuePictureRole | undefined {
  if (!roles || !filename) return undefined;
  const role = roles[bareFilename(filename)];
  return isQueuePictureRole(role) ? role : undefined;
}

/**
 * The roles, positional, for the same pictures put in a new order (the page's cloud face-ref
 * route puts the session face first and drops some): each picture keeps its own role by name; a
 * picture that wasn't there before has none.
 */
export function queuePictureRolesReordered(
  before: ReadonlyArray<string | null | undefined>,
  roles: ReadonlyArray<QueuePictureRole | null | undefined> | undefined,
  after: ReadonlyArray<string | null | undefined>
): Array<QueuePictureRole | undefined> | undefined {
  const byFile = queuePictureRolesByFilename(before, roles);
  if (!byFile) return undefined;
  return after.slice(0, MAX_INPUT_IMAGE_FILENAMES).map(name => queuePictureRoleFor(byFile, name));
}
