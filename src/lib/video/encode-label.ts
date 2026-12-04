/**
 * How a finished film says where it was encoded. The browser recorder (assemble.ts) draws the
 * pictures only, so a film it made says what it left out and what to fix.
 */
export const BROWSER_ENCODE_WARNING =
  'browser encode: the look, LUT, shot match and sound were not applied — make the server encode work (ffmpeg on the server, or FFMPEG_PATH) and cut again for the full film';

export function filmEncodeLabel(encodePath: 'server' | 'browser'): string {
  return encodePath === 'browser' ? BROWSER_ENCODE_WARNING : 'server encode';
}
