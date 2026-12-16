/**
 * Film's one main action (owner's item 4, "one main action per screen", 2026-12-11): the one
 * button drawn solid on the Film page, desk (/play) and phone (/m/film). The owner's pick for
 * Film: "whatever the Continue card says is next (same source); Watch secondary". The Continue
 * card and the actions row both draw the film's next step from resolveNextPlayAction, so the
 * solid button is the one carrying it:
 * - No Cast and no film yet: Make a starter film; with Characters' "New character" (?new=1),
 *   the create form's Create instead.
 * - The Cast just created: its first-plate panel's own button (Plan the short), as Short's
 *   first-cut card has its own — once its plate is there or could not be queued; while the plate
 *   is queueing or rendering nothing is solid (firstPlateSolid).
 * - Mid-film: the Continue card's button (the next step's label).
 * - A Cast and no saved film: Start at Short, or Open Cut when the Short already has its stills.
 * - Film complete: the next step's button there — Cut another short once the film was
 *   watched, else Watch film on Cast.
 * - Nothing of the above drawn: the step strip's current step (Continue).
 * - While a still or clip renders: none. Film has no button that opens a render's progress
 *   (that is the jobs tray).
 * The players' Watch, the step cards other than the pick, One shot, Restart at Short, Starter
 * short and Start new film are never solid. Pure.
 */
export type FilmMainAction =
  | 'starter'
  | 'create-cast'
  | 'first-plate'
  | 'continue'
  | 'start-day'
  | 'watch-on-cast'
  | 'cut-another'
  | 'step';

export type FilmMainActionInput = {
  /** A Cast is picked (or being picked). */
  hasCast: boolean;
  /** Characters' "New character" link (?new=1): the create form is what the page is for. */
  wantsNewCast?: boolean;
  /** The Cast just created: the first-plate panel is shown. */
  firstPlatePanel?: boolean;
  /** A still or clip queued or rendering. */
  busy: boolean;
  campaignComplete: boolean;
  /** The Continue card's or the actions row's Continue is drawn. */
  continueShown: boolean;
  /** The actions row's Start at Short / Open Cut is drawn (a Cast, no saved film). */
  startShown: boolean;
  /** The film's next step's label (resolveNextPlayAction). */
  nextActionLabel?: string | null;
};

/** The label resolveNextPlayAction gives a finished film's next step once it was watched. */
const CUT_ANOTHER_LABEL = 'Cut another short';

export function filmMainAction(input: FilmMainActionInput): FilmMainAction | null {
  if (input.busy) return null;
  if (input.firstPlatePanel) return 'first-plate';
  if (!input.hasCast) return input.wantsNewCast ? 'create-cast' : 'starter';
  if (input.campaignComplete) {
    return input.nextActionLabel === CUT_ANOTHER_LABEL ? 'cut-another' : 'watch-on-cast';
  }
  if (input.continueShown) return 'continue';
  if (input.startShown) return 'start-day';
  return 'step';
}

const live = (status: string | undefined) => status === 'queued' || status === 'running';

/**
 * A render for the film going: a Short still or clip queued or running for this Cast, or a
 * tracked clip job running (usePlayFilmHome's jobs).
 */
export function filmRenderBusy(input: {
  stills?: readonly { status?: string; clipStatus?: string }[] | null;
  runningJobs?: number;
}): boolean {
  if ((input.runningJobs ?? 0) > 0) return true;
  return (input.stills ?? []).some(still => live(still.status) || live(still.clipStatus));
}

/**
 * The first-plate panel's Plan the short is drawn solid only when the panel is the pick and its
 * plate is not being made: the plate is there, it failed to queue, or none was asked for. While
 * it is queueing or rendering it is outlined, and nothing on the page is solid.
 */
export function firstPlateSolid(input: {
  picked: boolean;
  plateUrl?: string | null;
  status: 'queueing' | 'rendering' | 'failed' | null;
}): boolean {
  if (!input.picked) return false;
  return Boolean(input.plateUrl) || input.status === 'failed' || input.status === null;
}
