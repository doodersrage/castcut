/**
 * "What should I do next?" (M5 W2, ROADMAP §8.2): the production's next actions, most pressing
 * first, read from Film Director's overview. Each opens the tool that does it, at the place it
 * is about (a Scene, a script, the Queue, the Cut's Continuity list, the Cast) — it never does
 * the work itself. Pure.
 */
import type { ProductionOverview } from './production-overview';

export type ProductionActionKind =
  | 'cast-reference'
  | 'choose-version'
  | 'retry-jobs'
  | 'clip-running'
  | 'run-paused'
  | 'replace-wrong'
  | 'stale-take'
  | 'review-takes'
  | 'review-notes'
  | 'continuity'
  | 'first-take'
  | 'cover-gap'
  | 'coverage-findings';

export type ProductionAction = {
  /** Stable for a given thing to do (a key for the list). */
  id: string;
  kind: ProductionActionKind;
  title: string;
  detail: string;
  /**
   * The tool, at the place. None for a clip job still running: there is nothing to open yet —
   * its progress is in the jobs tray, and the item goes once the clip is kept.
   */
  href?: string;
  /** Opens with this label (with `href`). */
  cta?: string;
};

/**
 * What else waits on the Film page (Film item 2): long clip jobs this browser started that are
 * still running, and review comments on the Cast's latest films not yet ticked off.
 */
export type ProductionWaiting = {
  /** Each running job's label and its progress, as the jobs tray words it. */
  clipJobs?: readonly { label: string; progress: string }[];
  /** Open review comments, newest films first. */
  reviewNotes?: readonly { name: string; text: string }[];
  /** Where the comments are read and ticked off (Cut's Notes). */
  notesHref?: string;
};

const RANK: Record<ProductionActionKind, number> = {
  'cast-reference': 0,
  'choose-version': 0.5,
  'retry-jobs': 1,
  'clip-running': 1.25,
  'run-paused': 1.5,
  'replace-wrong': 2,
  'stale-take': 2.5,
  'review-takes': 3,
  'review-notes': 3.5,
  continuity: 4,
  'first-take': 5,
  'cover-gap': 6,
  'coverage-findings': 7,
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

export function nextProductionActions(
  overview: ProductionOverview,
  cast: { name?: string; hasReference: boolean },
  /** A run on the Scene page that stopped short (M5 W5): its label and why. */
  run?: { label: string; state: string; stopReason?: string } | null,
  /** Running clip jobs and open review notes (Film item 2). */
  waiting?: ProductionWaiting
): ProductionAction[] {
  const id = encodeURIComponent(overview.castId);
  const scenePage = `/scene?character=${id}`;
  const sceneHref = (sceneId: string) => `${scenePage}&scene=${encodeURIComponent(sceneId)}`;
  const actions: ProductionAction[] = [];
  const who = cast.name || 'This Cast';

  if (!cast.hasReference) {
    actions.push({
      id: 'cast-reference',
      kind: 'cast-reference',
      title: `${who} has no reference picture`,
      detail: 'Every take keeps the face from it — add one first.',
      href: `/characters/${id}`,
      cta: 'Open the Cast',
    });
  }
  // A shot changed in two places (Scene revision design): nothing was written over either —
  // both wait on Shot to be chosen. Listed until chosen.
  for (const scene of overview.scenes.items) {
    if (scene.twoVersions) {
      actions.push({
        id: `choose-version:${scene.id}`,
        kind: 'choose-version',
        title: `${scene.name} has two versions`,
        detail: 'It was changed in two places — choose which to keep on Shot.',
        href: sceneHref(scene.id),
        cta: 'Choose',
      });
    }
  }
  const broken = overview.jobs.failed + overview.jobs.lost;
  if (broken) {
    actions.push({
      id: 'retry-jobs',
      kind: 'retry-jobs',
      title: `${plural(broken, 'job')} failed or ${broken === 1 ? 'was' : 'were'} lost`,
      detail: overview.jobs.problems[0]?.message
        ? `Latest: ${overview.jobs.problems[0].message}`
        : 'Retry them from the Queue.',
      href: '/queue',
      cta: 'Open the Queue',
    });
  }
  // One item for every running clip job: its count is in the title, so "Later" on two jobs
  // does not hide a third one started after.
  const clipJobs = waiting?.clipJobs ?? [];
  if (clipJobs.length) {
    const [first] = clipJobs;
    actions.push({
      id: 'clip-running',
      kind: 'clip-running',
      title:
        clipJobs.length === 1
          ? `“${first!.label}” is still rendering`
          : `${plural(clipJobs.length, 'clip job')} still rendering`,
      detail: clipJobs
        .slice(0, 3)
        .map(job => (clipJobs.length === 1 ? job.progress : `${job.label} · ${job.progress}`))
        .join(' — ')
        .concat(clipJobs.length > 3 ? ` — and ${clipJobs.length - 3} more` : ''),
    });
  }
  if (run && run.state === 'paused') {
    actions.push({
      id: 'run-paused',
      kind: 'run-paused',
      title: `The run “${run.label}” is paused`,
      detail: run.stopReason || 'Resume it on the Shot page.',
      href: scenePage,
      cta: 'Open the run',
    });
  }
  for (const scene of overview.scenes.items) {
    if (scene.keptLooksWrong) {
      actions.push({
        id: `replace-wrong:${scene.id}`,
        kind: 'replace-wrong',
        title: `Replace the kept take of ${scene.name}`,
        detail: 'You marked it Looks wrong — make another take, or keep a different one.',
        href: sceneHref(scene.id),
        cta: 'Open the shot',
      });
    }
  }
  // Its kept take made before the shot changed, or its clip before the line did (stale takes):
  // a new take or clip matches it — or keep it as it is (the mark stays).
  for (const scene of overview.scenes.items) {
    if (scene.keptStale) {
      actions.push({
        id: `stale-take:${scene.id}`,
        kind: 'stale-take',
        title: `${scene.name}: ${scene.keptStale.charAt(0).toLowerCase()}${scene.keptStale.slice(1)}`,
        detail: scene.keptStale.includes('clip')
          ? 'Animate it again to say the line as it is now, or keep the clip as it is.'
          : 'Make a new take of the shot as it is now, or keep this one as it is.',
        href: sceneHref(scene.id),
        cta: 'Open the shot',
      });
    }
  }
  for (const scene of overview.scenes.items) {
    if (scene.state === 'to-review') {
      actions.push({
        id: `review-takes:${scene.id}`,
        kind: 'review-takes',
        title: `Review ${plural(scene.takes, 'take')} of ${scene.name}`,
        detail: 'Keep one — Cut uses the kept take.',
        href: sceneHref(scene.id),
        cta: 'Review takes',
      });
    }
  }
  const notes = waiting?.reviewNotes ?? [];
  if (notes.length) {
    const [first] = notes;
    actions.push({
      id: 'review-notes',
      kind: 'review-notes',
      title: `${plural(notes.length, 'review note')} to look at`,
      detail: `${first!.name}: “${first!.text.slice(0, 60)}”`,
      href: waiting?.notesHref ?? '/cut?from=day',
      cta: 'Open in Cut',
    });
  }
  if (overview.continuity.open) {
    actions.push({
      id: 'continuity',
      kind: 'continuity',
      title: `${plural(overview.continuity.open, 'continuity finding')} to look at`,
      detail: 'On kept takes — decide It’s fine or It’s real, or fix the shot.',
      href: '/cut?from=scenes#cut-continuity-section',
      cta: 'Open Continuity',
    });
  }
  for (const scene of overview.scenes.items) {
    if (scene.state === 'planned') {
      actions.push({
        id: `first-take:${scene.id}`,
        kind: 'first-take',
        title: `${scene.name} has no take yet`,
        detail: 'Render its first take.',
        href: sceneHref(scene.id),
        cta: 'Open the shot',
      });
    }
  }
  for (const gap of overview.script.uncovered) {
    actions.push({
      id: `cover-gap:${gap.scriptId}:${gap.sceneId}`,
      kind: 'cover-gap',
      title: `Make shots of ${gap.heading}`,
      detail: `Planned in “${gap.scriptName}”, nothing made yet — Make it a shot.`,
      href: `${scenePage}&script=${encodeURIComponent(gap.scriptId)}`,
      cta: 'Open the script',
    });
  }
  if (overview.script.openFindings) {
    actions.push({
      id: 'coverage-findings',
      kind: 'coverage-findings',
      title: `${plural(overview.script.openFindings, 'coverage gap')} to look at`,
      detail: 'No establishing shot, no reaction, or nothing kept — in the script’s shot lists.',
      href: scenePage,
      cta: 'Open the Shot page',
    });
  }
  return actions.sort((a, b) => RANK[a.kind] - RANK[b.kind]);
}
