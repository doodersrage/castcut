/**
 * What the app itself saves into the Gallery from a file it made or was given (a tool's result, a
 * poster, a film, an import), not from an engine's job: its job id is `<kind>-<its entry id>`.
 * One list, for the code that saves them and the server's check of them before they leave the app
 * (adult/kept-copy-server.ts). Words only: no browser or server imports.
 */

/** A clip a tool made from another (clip/gallery-keep.ts). */
export type ClipToolKind =
  | 'extend'
  | 'voice'
  | 'finish'
  | 'realism'
  | 'restyle'
  | 'remove'
  | 'background'
  | 'motion'
  | 'moves'
  | 'dance'
  | 'lip-sync';
/** A still a tool made from another. */
export type StillToolKind = 'relight' | 'sketch' | 'upscale';
export type OwnSaveKind = ClipToolKind | StillToolKind | 'poster' | 'film' | 'upload';

/** What each is made of: one source, a list of shots, or nothing in the app. */
const MADE_OF: Record<OwnSaveKind, 'source' | 'shots' | 'nothing'> = {
  extend: 'source',
  voice: 'source',
  finish: 'source',
  realism: 'source',
  restyle: 'source',
  remove: 'source',
  background: 'source',
  motion: 'source',
  moves: 'source',
  dance: 'source',
  'lip-sync': 'source',
  relight: 'source',
  sketch: 'source',
  upscale: 'source',
  poster: 'source',
  film: 'shots',
  upload: 'nothing',
};

/** The job id such an entry is saved with. */
export const ownSavePromptId = (kind: OwnSaveKind, entryId: string): string => `${kind}-${entryId}`;

/** What this entry is made of when the app saved it itself; null: anything else. */
export function ownSaveMadeOf(entry: {
  id: string;
  promptId?: string;
  images?: readonly unknown[];
}): 'source' | 'shots' | 'nothing' | null {
  if (entry.images?.length !== 1) return null;
  for (const [kind, madeOf] of Object.entries(MADE_OF)) {
    if (entry.promptId === ownSavePromptId(kind as OwnSaveKind, entry.id)) return madeOf;
  }
  return null;
}
