/**
 * The keys each page handles itself (2026-11-05), for the shortcuts dialog ("?"): they were only
 * in tooltips and the guides. Keep in step with the pages' key handlers.
 */

import { UI_LABELS } from './ui-labels';

export type PageShortcut = { keys: string; does: string };
export type PageShortcuts = { page: string; keys: PageShortcut[] };

const PAGES: Array<{ match: RegExp; page: string; keys: PageShortcut[] }> = [
  {
    match: /^\/cut(?:\/|$)/,
    page: 'Cut',
    keys: [
      { keys: 'Space', does: 'Pause / play' },
      { keys: 'J · K · L', does: 'Play in reverse · stop · play forward (again: 2×, then 4×)' },
      { keys: '← → · , .', does: 'Previous / next shot · one frame back / on' },
      { keys: 'Shift+← → · Home / End', does: 'A second back / on · the start / the end' },
      { keys: 'S · I / O', does: 'Split at the playhead · trim in / out to it' },
      { keys: 'F · D', does: 'Freeze frame · duplicate the shot' },
      {
        keys: 'T / Shift+T · Enter · Esc',
        does: 'Try the next / earlier take · keep it · go back',
      },
      { keys: 'Alt+← → · Delete', does: 'Move the shot · leave it out / back in' },
      { keys: 'M · [ ]', does: 'Drop a marker · jump to the marker before / after' },
      { keys: '+ − · \\', does: 'Zoom the timeline · fit the cut' },
      { keys: 'Ctrl+Z · Ctrl+Shift+Z', does: 'Undo · redo' },
    ],
  },
  {
    match: /^\/day(?:\/|$)/,
    page: 'Short',
    keys: [
      { keys: '← →', does: `The ${UI_LABELS.shortCard} before / after` },
      { keys: 'Enter', does: `Edit the ${UI_LABELS.shortCard}` },
      { keys: 'Q · A', does: 'Queue (or requeue) its still · animate it' },
    ],
  },
  {
    match: /^\/scene(?:\/|$)/,
    page: 'Shot',
    keys: [
      { keys: '← →', does: 'The take before / after' },
      { keys: 'K · X', does: 'Keep the take · reject it' },
      { keys: '1–5', does: 'Rate the take on the card (again clears)' },
      { keys: 'N', does: 'Another take' },
      { keys: '[ ]', does: 'The shot before / after' },
    ],
  },
  {
    match: /^\/fitting(?:\/|$)/,
    page: 'Outfit',
    keys: [
      { keys: '← →', does: 'The kit before / after' },
      { keys: 'Enter', does: 'Try it on' },
      { keys: 'N', does: 'Try it on, then the next kit' },
      { keys: 'K', does: 'Keep the try-on' },
    ],
  },
  {
    match: /^\/story(?:\/|$)/,
    page: 'Story',
    keys: [
      { keys: '1–4', does: `Pick a ${UI_LABELS.storyChoice}` },
      { keys: 'R', does: `Roll new ${UI_LABELS.storyChoices}` },
      { keys: 'U', does: 'Take back the last scene' },
      { keys: '← →', does: 'The scene before / after' },
    ],
  },
  {
    match: /^\/gallery(?:\/|$)/,
    page: 'Gallery',
    keys: [
      { keys: '← → ↑ ↓', does: 'Move between pictures' },
      { keys: 'Enter', does: 'Open the picture' },
      { keys: 'F · X', does: 'Favourite it · select it' },
      { keys: '1–5 · F · N / P', does: 'In review: rate · favourite · next / previous' },
    ],
  },
];

/** This page's own keys, or null on a page without any. */
export function pageShortcuts(pathname: string | null | undefined): PageShortcuts | null {
  const path = pathname ?? '';
  const found = PAGES.find(entry => entry.match.test(path));
  return found ? { page: found.page, keys: found.keys } : null;
}
