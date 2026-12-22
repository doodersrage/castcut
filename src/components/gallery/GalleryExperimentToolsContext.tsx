'use client';

import { createContext, useContext } from 'react';

/**
 * Whether the Gallery panel hides its experiment tools now (Gallery item 7): Film level with
 * "Show experiment tools" off. Default false, so anything outside a Gallery panel (and Studio)
 * shows everything, as before.
 */
const GalleryExperimentToolsHiddenContext = createContext(false);

export const GalleryExperimentToolsProvider = GalleryExperimentToolsHiddenContext.Provider;

export function useGalleryExperimentToolsHidden(): boolean {
  return useContext(GalleryExperimentToolsHiddenContext);
}
