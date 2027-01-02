/** A film finished after its Cast was removed: kept in the Gallery, and in their season for an Undo. */
export const filmOfRemovedCastNote = (filename: string, name: string): string =>
  `Saved ${filename}. ${name} was removed while it was made; the film is in the Gallery.`;
