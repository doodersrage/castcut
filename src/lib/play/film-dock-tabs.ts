/**
 * The desk Film dock's tabs (PlayKioskShell): the tab row in the header from `lg` up, the bottom
 * dock below it, and the More menu. Kept here, not in the component, so a unit test can check
 * that the dock, the phone dock (lib/app/mobile-studio.ts) and the film's steps
 * (step-machine.ts) name each page the same way (film-step-names.test.ts).
 */

export type FilmDockTab = {
  href: string;
  label: string;
  requiresFirstFilm?: boolean;
  /** Primary film-loop dock vs More overflow. */
  primary?: boolean;
  /** Desktop: in the header's tab row beside the film steps (on phones it stays in More). */
  desk?: boolean;
};

export const FILM_DOCK_TABS: readonly FilmDockTab[] = [
  { href: '/play', label: 'Film', primary: true },
  { href: '/day', label: 'Short', primary: true },
  { href: '/fitting', label: 'Outfit', primary: true },
  { href: '/story', label: 'Story', requiresFirstFilm: true, primary: true },
  // Write it, plan its shots, start the run (scripts' own page; the run renders on Shot).
  { href: '/script', label: 'Script', primary: true },
  // One shot exactly as wanted (Day's engine on one slot): shots → Cut, so before Cut.
  { href: '/scene', label: 'Shot', primary: true },
  // The film's own step: put the shots together (cut-room.ts).
  { href: '/cut', label: 'Cut', primary: true },
  // Optional and rarely needed now that Day plans the scenes: in More, not the dock.
  { href: '/characters', label: 'Cast', desk: true },
  { href: '/gallery', label: 'Gallery', desk: true },
  { href: '/queue', label: 'Queue' },
];
