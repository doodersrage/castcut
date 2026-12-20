/**
 * Cut's one main action (owner's item 4, "one main action per screen", 2026-12-11): the one
 * button drawn solid (the accent `primary`) is Cut film, once there is a kept shot to cut. While
 * the shots are being checked or the film cut, none is: Cut has no button that opens a cut's
 * progress (Cut film itself reads "Cutting…"). The monitor's Play is a filled player control
 * (`filled`), never the accent. Pure.
 */
export type CutMainAction = 'cut-film';

export function cutMainAction(input: {
  /** The shots being checked, or the film being cut. */
  busy: boolean;
  /** Kept shots the cut would use. */
  shotCount: number;
}): CutMainAction | null {
  if (input.busy || input.shotCount === 0) return null;
  return 'cut-film';
}
