/**
 * What each card of the film's steps row says it made (Film item 3, owner 2026-12-10): one short
 * line under the step's name, from what is stored — never a count that isn't there. The Short's
 * row reads the Day (stills, clips), the kept outfit and the Cast's latest film; the script's row
 * reads the film's script (film-script.ts). Pure.
 */
import type { NavTabIcon } from '@/lib/app/mobile-studio';
import {
  filmScriptRunDone,
  type PlayFilmScript,
  type PlayJourneyStep,
  type PlayJourneyStepId,
} from './step-machine';

/** What the Short's row reads. */
export type ShortRowFacts = {
  castName?: string | null;
  /** The kept outfit's name on the Cast's active look ('' or null: not dressed). */
  outfit?: string | null;
  completedStills: number;
  completedClips: number;
  slotCount: number;
  /** When the Cast's latest film was cut (ms), or null: none yet. */
  latestFilmAt?: number | null;
  storyLocked: boolean;
};

export type FilmStepMade = {
  text: string;
  /** Something waits on you (takes to check, a failed shot): said in the warning colour. */
  warn?: boolean;
  /** The run's share done, 0–1, for a thin bar (Run only, while it has shots). */
  progress?: number;
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "2 Dec" — the day a film was cut, in the browser's own calendar. */
export function cutDayLabel(at: number, locale?: string): string {
  return new Date(at).toLocaleDateString(locale ?? 'en-GB', { day: 'numeric', month: 'short' });
}

function shortRowMade(id: PlayJourneyStepId, facts: ShortRowFacts): FilmStepMade {
  switch (id) {
    case 'character':
      return { text: facts.castName?.trim() || 'Pick a Cast' };
    case 'fitting':
      return { text: facts.outfit?.trim() ? `Kept: ${facts.outfit.trim()}` : 'Not dressed yet' };
    case 'day': {
      if (facts.completedStills <= 0) return { text: 'No stills yet' };
      const stills = `${facts.completedStills} of ${facts.slotCount} stills`;
      return {
        text:
          facts.completedClips > 0 ? `${stills} · ${plural(facts.completedClips, 'clip')}` : stills,
      };
    }
    case 'cut':
      if (facts.latestFilmAt) return { text: `Cut ${cutDayLabel(facts.latestFilmAt)}` };
      return {
        text: facts.completedStills >= facts.slotCount ? 'Ready to cut' : 'Waiting for stills',
      };
    case 'roleplay':
      return { text: facts.storyLocked ? 'After a full short' : 'What happens next' };
    default:
      return { text: '' };
  }
}

/** The Run card: how the run goes, or why it isn't this script's. */
export function filmRunMade(film: PlayFilmScript): FilmStepMade {
  const run = film.run;
  if (!run) {
    if (film.otherRun) return { text: `Another run is going (${film.otherRun.label})`, warn: true };
    if (film.shotsPlanned > 0 && filmScriptRunDone(film)) {
      return { text: `Done · ${plural(film.shotsKept, 'shot')} kept` };
    }
    return {
      text:
        film.shotsPlanned > 0
          ? `Not started · ${plural(film.shotsPlanned, 'shot')}`
          : 'Plan shots first',
    };
  }
  const progress = run.of > 0 ? Math.min(1, run.done / run.of) : undefined;
  const check = run.flagged > 0 ? ` · ${run.flagged} to check` : '';
  const failed = run.failed > 0 ? ` · ${run.failed} failed` : '';
  const warn = run.flagged > 0 || run.failed > 0;
  const base = { ...(progress !== undefined ? { progress } : {}), ...(warn ? { warn } : {}) };
  switch (run.state) {
    case 'running':
    case 'handed':
      return { text: `Running ${run.done} of ${run.of}${check}${failed}`, ...base };
    case 'paused':
      return { text: `Paused · ${run.done} of ${run.of}${check}${failed}`, ...base };
    case 'prepared':
      return { text: `Ready · ${plural(run.of, 'shot')}`, ...base };
    case 'done':
      return { text: `Done${failed}${check}`, ...base };
    case 'cancelled':
      return { text: `Stopped · ${run.done} of ${run.of}${check}${failed}`, ...base };
  }
}

function scriptRowMade(id: PlayJourneyStepId, film: PlayFilmScript): FilmStepMade {
  const { people } = film;
  switch (id) {
    case 'character':
      return {
        text:
          plural(people.total, 'person', 'people') +
          (people.notInCast > 0 ? ` · ${people.notInCast} not in the Cast` : ''),
      };
    case 'fitting':
      // Each person's kept outfit until the wardrobe plan (Outfit item 2) exists.
      return { text: `${people.dressed} of ${people.total} dressed` };
    case 'script':
      return {
        text: [
          plural(film.scenes, 'scene'),
          film.shotsPlanned > 0
            ? `${plural(film.shotsPlanned, 'shot')} planned`
            : 'no shots planned',
          film.shotsMade > 0 ? `${film.shotsMade} made` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case 'run':
      return filmRunMade(film);
    case 'cut':
      return {
        text:
          film.shotsPlanned > 0
            ? `${film.shotsKept} of ${film.shotsPlanned} shots kept`
            : 'Nothing to cut yet',
      };
    default:
      return { text: '' };
  }
}

/** The line a step's card shows under its name. */
export function filmStepMade(
  step: Pick<PlayJourneyStep, 'id'>,
  input: { film?: PlayFilmScript | null; short: ShortRowFacts }
): FilmStepMade {
  return input.film ? scriptRowMade(step.id, input.film) : shortRowMade(step.id, input.short);
}

/** A step card's icon (UiIcon): the page's dock icon, and a person for Cast, which has none. */
export type FilmStepIcon = NavTabIcon | 'person';

/**
 * What a step's picture area shows when the step has no picture of its own (#295: it was an
 * empty grey box). Each step that opens a dock page has that tab's icon (film-step-cards.test.ts);
 * Run opens the phone's Shot page, so it has Shot's camera.
 */
export const FILM_STEP_ICON: Readonly<Record<PlayJourneyStepId, FilmStepIcon>> = {
  character: 'person',
  // Retired Look: never a step on the row now (step-machine.ts), read as Short.
  moodboard: 'board',
  fitting: 'hanger',
  day: 'board',
  roleplay: 'book',
  cut: 'scissors',
  script: 'page',
  run: 'camera',
};
