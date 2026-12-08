/**
 * The widescreen pass's constants (see widen-client.ts). Plain values with no 'use client': the
 * server's run (run-animate-server.ts) reads them too, and imported from widen-client.ts on the
 * server each one is a client reference, not the value — the size check never matched and the
 * pass was sent a function instead of its prompt.
 */

export const FILM_WIDE_CANVAS = { width: 1472, height: 832 } as const;

export const FILM_WIDEN_PROMPT =
  'Edit Image 1: the white bands on the left and right are empty — fill them by continuing the ' +
  'scene naturally, the same place, light and perspective, so it reads as one wide photograph. ' +
  'Keep the person and everything already in the picture exactly as it is, the same size and ' +
  'position. No white, no borders, no frame. Photoreal.';

export const FILM_WIDEN_NEGATIVE =
  'white bands, borders, frame, collage, split screen, different person, different face, extra people, text, logo, blurry';

/** A still this wide or wider is a widescreen picture already: nothing to widen. */
export const WIDE_ENOUGH_ASPECT = 1.6;
