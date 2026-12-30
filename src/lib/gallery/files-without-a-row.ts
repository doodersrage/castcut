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
  // gallery/media-client.ts castPlateMediaId
  `cast-plate-${CAST}(?:-look-${ID})?`,
  // One a tool made: plateNameByContent below; without the hash, from before 2026-12-27
  'session-plate-(?:fitting|day|story)(?:-[0-9a-f]{32})?',
  // mobile/MobileCaptureTool.tsx: a photo taken there, and its cut-out
  `capture-(?:${UUID}|plate-\\d{13}-[0-9a-z]{1,6})-(?:original|isolated)`,
  // film/cut-package.ts packageMediaEntryId
  'pkg-[0-9a-f]{32}',
].map(shape => new RegExp(`^${shape}$`));

export function isOwnFileWithoutRow(entryId: string): boolean {
  return SHAPES.some(shape => shape.test(entryId));
}

/**
 * A tool's plate is kept by its content: `session-plate-story-<hash>`. All Casts' plates of a tool
 * had one name, so each new one took the place, and the links, of the one before. Null: another
 * kind of file, kept under the name it was sent with.
 */
export function plateNameByContent(entryId: string, sha256: string): string | null {
  const slot = /^(session-plate-(?:fitting|day|story))(?:-[0-9a-f]{32})?$/.exec(entryId)?.[1];
  return slot ? `${slot}-${sha256.slice(0, 32)}` : null;
}
