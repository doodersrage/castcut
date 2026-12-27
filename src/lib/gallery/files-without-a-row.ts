/**
 * The names of the pictures and clips the app itself keeps with no Gallery row: exact shapes, each
 * as the code named beside it writes them. A new save without a row is listed here
 * (files-without-a-row.test.ts looks for them); one that isn't is checked as a take whose row is
 * gone (adult/kept-file-need-server.ts). Sound isn't listed: that goes by its content.
 */
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** A random id, or the time and a few letters where the browser has none. */
const ID = `(?:${UUID}|[0-9a-z]{7,9}-[0-9a-z]{1,6})`;
/** A Cast, or one made of a Story session (character/os.ts castIdForRoleplaySession). */
const CAST = `char-(?:${ID}|rp-(?:roleplay-${UUID}|cast-char-${ID}))`;

const SHAPES = [
  // gallery/media-client.ts castPlateMediaId, sessionPlateMediaId
  `cast-plate-${CAST}(?:-look-${ID})?`,
  'session-plate-(?:fitting|day|story)',
  // mobile/MobileCaptureTool.tsx: a photo taken there, and its cut-out
  `capture-(?:${UUID}|plate-\\d{13}-[0-9a-z]{1,6})-(?:original|isolated)`,
  // film/cut-package.ts packageMediaEntryId
  'pkg-[0-9a-f]{32}',
].map(shape => new RegExp(`^${shape}$`));

export function isOwnFileWithoutRow(entryId: string): boolean {
  return SHAPES.some(shape => shape.test(entryId));
}
