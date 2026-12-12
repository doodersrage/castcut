/**
 * Experiment tools out of the film path (Gallery item 7, 2026-12-10). At Film level (the lean
 * Gallery: Film or Simple, the full page) the Gallery hides its experiment tools unless the
 * viewer turns on "Show experiment tools". That switch is a view preference on this device,
 * off by default. Studio and Full show everything, as before. No stored data changes.
 */
import { readBrowserValue, writeBrowserValue } from '../storage/browser-storage';

/** The device's "Show experiment tools" switch (a view preference, never synced). */
export const GALLERY_EXPERIMENT_TOOLS_KEY = 'gallery-show-experiment-tools-v1';

export function loadShowGalleryExperimentTools(): boolean {
  try {
    return readBrowserValue<boolean>(GALLERY_EXPERIMENT_TOOLS_KEY) === true;
  } catch {
    return false;
  }
}

export function saveShowGalleryExperimentTools(show: boolean): void {
  try {
    writeBrowserValue(GALLERY_EXPERIMENT_TOOLS_KEY, show);
  } catch {
    // A view preference: losing it only means the default (hidden) next time.
  }
}

/** Hidden at Film level, unless the switch is on. Never hidden in Studio or Full. */
export function galleryExperimentToolsHidden(leanGallery: boolean, show: boolean): boolean {
  return leanGallery && !show;
}
