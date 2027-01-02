/**
 * The desk Film dock's tabs (PlayKioskShell): the tab row in the header from `lg` up, the bottom
 * dock below it, and the More menu. Kept here, not in the component, so a unit test can check
 * that the dock, the phone dock (lib/app/mobile-studio.ts) and the film's steps
 * (step-machine.ts) name each page the same way (film-step-names.test.ts).
 */
import type { NavTabIcon } from '@/lib/app/mobile-studio';

export type FilmDockTab = {
  href: string;
  label: string;
  requiresFirstFilm?: boolean;
  /**
   * The film's steps: the bottom dock from 640 px to `lg` and the header's tab row from `lg` up.
   * Below 640 px only the `phone` tabs are on the dock; the other steps move to More.
   */
  primary?: boolean;
  /** On the bottom dock below 640 px (five tabs + More; owner's choice, 2026-12-11). */
  phone?: boolean;
  /** Desktop: in the header's tab row beside the film steps from `xl` up (below it stays in More). */
  desk?: boolean;
  /** Its icon on the bottom dock (UiIcon); the same as the phone view's bar. */
  icon?: NavTabIcon;
};

export const FILM_DOCK_TABS: readonly FilmDockTab[] = [
  { href: '/play', label: 'Film', primary: true, phone: true, icon: 'film' },
  { href: '/day', label: 'Short', primary: true, phone: true, icon: 'board' },
  { href: '/fitting', label: 'Outfit', primary: true, icon: 'hanger' },
  { href: '/story', label: 'Story', requiresFirstFilm: true, primary: true, icon: 'book' },
  // Write it, plan its shots, start the run (scripts' own page; the run renders on Shot).
  { href: '/script', label: 'Script', primary: true, icon: 'page' },
  // One shot exactly as wanted (Day's engine on one slot): shots → Cut, so before Cut.
  { href: '/scene', label: 'Shot', primary: true, phone: true, icon: 'camera' },
  // The film's own step: put the shots together (cut-room.ts).
  { href: '/cut', label: 'Cut', primary: true, phone: true, icon: 'scissors' },
  // Optional and rarely needed now that Day plans the scenes: in More, not the dock.
  { href: '/characters', label: 'Cast', desk: true },
  // On a phone's dock (checking takes is frequent there); in More from 640 px to `lg`.
  { href: '/gallery', label: 'Gallery', desk: true, phone: true, icon: 'grid' },
  { href: '/queue', label: 'Queue' },
];
