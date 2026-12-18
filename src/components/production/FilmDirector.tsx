'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMemo, type ReactNode } from 'react';
import { ToolLayout, ToolSection } from '@/components/ui/ToolPageShell';
import { ButtonLink } from '@/components/ui/Button';
import WhatNextList from '@/components/production/WhatNextList';
import { useProductionNext, useProductionOverview } from '@/hooks/useProductionNext';
import { usePlayFilmHome } from '@/hooks/usePlayFilmHome';
import { clipJobProgressText } from '@/lib/clip/clip-jobs';
import { normalizeSavedScenes } from '@/lib/day/scenes';
import type { SceneState } from '@/lib/film/production-overview';
import { runProgress, type SceneRun } from '@/lib/day/scene-run';
import { isMobileStudioPath, toMobileStudioHref } from '@/lib/app/mobile-studio';

const RUN_STATE_LABELS: Record<SceneRun['state'], string> = {
  prepared: 'ready, not started',
  running: 'running',
  paused: 'paused',
  handed: 'in ComfyUI’s queue',
  done: 'done',
  cancelled: 'cancelled',
};

const STATE_LABELS: Record<SceneState, string> = {
  planned: 'No take yet',
  rendering: 'Rendering',
  'to-review': 'Takes to review',
  kept: 'Kept',
};

/** One count, linked to the tool that owns it; muted when zero. */
function Stat({
  label,
  value,
  href,
  tone = 'plain',
  testId,
}: {
  label: string;
  value: number | string;
  href?: string;
  tone?: 'plain' | 'attention' | 'problem';
  testId: string;
}) {
  const zero = value === 0;
  const color = zero
    ? 'text-[var(--text-muted)]'
    : tone === 'problem'
      ? 'ui-status-danger'
      : tone === 'attention'
        ? 'text-[var(--tint-warning-text,var(--accent-text))]'
        : '';
  const body = (
    <>
      <span className={`block text-xl font-semibold tabular-nums ${color}`}>{value}</span>
      <span className="type-caption text-[var(--text-muted)]">{label}</span>
    </>
  );
  return href && !zero ? (
    <Link
      href={href}
      className="block rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 py-2 hover:border-[var(--accent-border)]"
      data-testid={testId}
    >
      {body}
    </Link>
  ) : (
    <div
      className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-3 py-2"
      data-testid={testId}
    >
      {body}
    </div>
  );
}

function Stats({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{children}</div>;
}

/**
 * Film Director (M5 W1, ROADMAP §8.1): the active Cast's production in one place — Scenes and
 * takes, the script's coverage, jobs, open findings and the Cut — every count read from the
 * records the tools keep, and linked to the tool that owns it. Read-only.
 */
export default function FilmDirector() {
  // The active Cast's running clip jobs and open review notes — the Film page's "What next"
  // lists them too (Film item 2), so the full list here has them.
  const base = useProductionOverview();
  const home = usePlayFilmHome(base.castId);
  const clipJobs = useMemo(
    () =>
      home.jobs.map(entry => ({ label: entry.label, progress: clipJobProgressText(entry.job) })),
    [home.jobs]
  );
  // On the phone (/m/production) every link opens the phone page of its tool.
  const phone = isMobileStudioPath(usePathname());
  const go = (href: string) => (phone ? toMobileStudioHref(href) : href);
  const next = useProductionNext(base, {
    clipJobs,
    reviewNotes: home.openNotes,
    notesHref: '/cut?from=day',
  });
  const { mounted, castId, castName, overview, run } = base;
  const { actions, listed, snoozed } = next;
  const settings = { scenes: base.scenes };

  if (!mounted) return null;
  const scene = `/scene?character=${encodeURIComponent(castId)}`;
  return (
    <ToolLayout
      width="full"
      accent="amber"
      title="Film Director"
      description={
        castName
          ? `${castName}’s production as it stands — every number is read from the tools, and opens the one that owns it.`
          : 'Your production as it stands.'
      }
    >
      {!overview ? (
        <ToolSection title="Pick a Cast" data-testid="director-no-cast">
          <p className="type-caption text-[var(--text-muted)]">
            Film Director shows one Cast’s production. Pick a Cast lead on{' '}
            <Link className="underline" href={go('/play')}>
              Film
            </Link>{' '}
            or{' '}
            <Link className="underline" href={go('/characters')}>
              Cast
            </Link>
            .
          </p>
        </ToolSection>
      ) : (
        <>
          {/* Nothing to do: one slim line, not a titled card for a sentence. */}
          <ToolSection
            title={listed.length || actions.length || snoozed ? 'What next' : undefined}
            className={listed.length || actions.length || snoozed ? '' : '!py-3 sm:!py-3'}
            data-testid="director-next"
          >
            <WhatNextList
              testId="director-next"
              listed={listed}
              total={actions.length}
              snoozed={snoozed}
              limit={5}
              go={go}
              onLater={next.later}
              onShowSnoozed={next.showSnoozed}
              notes={{ status: home.notesStatus, retry: home.retryNotes }}
              noShots={overview.scenes.total === 0}
            />
          </ToolSection>

          <ToolSection title="Shots and takes" data-testid="director-scenes">
            <Stats>
              <Stat
                label="Shots"
                value={overview.scenes.total}
                href={go(scene)}
                testId="director-scenes-total"
              />
              <Stat
                label="Rendering or being checked"
                value={overview.scenes.rendering}
                href={go(scene)}
                testId="director-scenes-rendering"
              />
              <Stat
                label="Takes to review (no keeper)"
                value={overview.scenes.toReview}
                href={go(scene)}
                tone="attention"
                testId="director-scenes-review"
              />
              <Stat
                label="Kept"
                value={overview.scenes.kept}
                href={go(scene)}
                testId="director-scenes-kept"
              />
              <Stat
                label="No take yet"
                value={overview.scenes.planned}
                href={go(scene)}
                testId="director-scenes-planned"
              />
              <Stat
                label="Kept take looks wrong"
                value={overview.scenes.keptLooksWrong}
                href={go(scene)}
                tone="problem"
                testId="director-scenes-looks-wrong"
              />
              <Stat
                label="In the Cut"
                value={overview.scenes.inCut}
                href={go('/cut?from=scenes')}
                testId="director-scenes-in-cut"
              />
            </Stats>
            {overview.scenes.items.length ? (
              <ul className="mt-3 space-y-0.5">
                {overview.scenes.items.map(item => (
                  <li
                    key={item.id}
                    className="type-caption flex flex-wrap gap-x-2"
                    data-testid={`director-scene-${item.id}`}
                    data-state={item.state}
                  >
                    <span className="font-medium">{item.name}</span>
                    <span className="text-[var(--text-muted)]">
                      {STATE_LABELS[item.state]}
                      {item.takes ? ` · ${item.takes} take${item.takes === 1 ? '' : 's'}` : ''}
                      {item.inCut ? ' · in the Cut' : ''}
                    </span>
                    {item.keptLooksWrong ? (
                      <span className="ui-status-danger">kept take looks wrong</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </ToolSection>

          <ToolSection title="Script" data-testid="director-script">
            {overview.script.scripts ? (
              <>
                <Stats>
                  <Stat
                    label={`Script scenes (${overview.script.planned} planned)`}
                    value={overview.script.scenes}
                    href={go(scene)}
                    testId="director-script-scenes"
                  />
                  <Stat
                    label="Shots planned"
                    value={overview.script.shots}
                    href={go(scene)}
                    testId="director-script-shots"
                  />
                  <Stat
                    label="Made into shots"
                    value={overview.script.made}
                    href={go(scene)}
                    testId="director-script-made"
                  />
                  <Stat
                    label="Coverage to look at"
                    value={overview.script.openFindings}
                    href={go(scene)}
                    tone="attention"
                    testId="director-script-findings"
                  />
                </Stats>
                {overview.script.uncovered.length ? (
                  <p className="type-caption mt-2" data-testid="director-script-uncovered">
                    Planned, nothing made yet:{' '}
                    {overview.script.uncovered.map(entry => entry.heading).join(' · ')}
                  </p>
                ) : null}
              </>
            ) : (
              <p className="type-caption text-[var(--text-muted)]">
                No script yet — import one on the{' '}
                <Link className="underline" href={go(scene)}>
                  Shot page
                </Link>
                .
              </p>
            )}
          </ToolSection>

          <ToolSection title="Jobs (last two days)" data-testid="director-jobs">
            <Stats>
              <Stat
                label="Waiting"
                value={overview.jobs.waiting}
                href={go('/queue')}
                testId="director-jobs-waiting"
              />
              <Stat
                label="Running"
                value={overview.jobs.running}
                href={go('/queue')}
                testId="director-jobs-running"
              />
              <Stat
                label="Failed"
                value={overview.jobs.failed}
                href={go('/queue')}
                tone="problem"
                testId="director-jobs-failed"
              />
              <Stat
                label="Lost or timed out"
                value={overview.jobs.lost}
                href={go('/queue')}
                tone="problem"
                testId="director-jobs-lost"
              />
            </Stats>
            {overview.jobs.problems.length ? (
              <ul className="mt-2 space-y-0.5" data-testid="director-jobs-problems">
                {overview.jobs.problems.slice(0, 5).map(problem => (
                  <li key={problem.promptId} className="type-caption">
                    <span className="ui-status-danger">{problem.outcome}</span> · {problem.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </ToolSection>

          <ToolSection title="Automation" data-testid="director-run">
            {run ? (
              <div className="space-y-2">
                <p className="text-sm" data-testid="director-run-state" data-state={run.state}>
                  <span className="font-medium">{run.label}</span> · {RUN_STATE_LABELS[run.state]} ·{' '}
                  {runProgress(run, normalizeSavedScenes(settings.scenes)).done} of{' '}
                  {runProgress(run, normalizeSavedScenes(settings.scenes)).total} done · it never
                  keeps a take
                </p>
                {run.stopReason && run.state === 'paused' ? (
                  <p className="type-caption ui-status-danger">{run.stopReason}</p>
                ) : null}
                <ol className="max-h-56 space-y-0.5 overflow-auto" data-testid="director-run-log">
                  {[...run.log]
                    .reverse()
                    .slice(0, 30)
                    .map((entry, index) => (
                      <li
                        key={`${entry.at}-${index}`}
                        className="type-caption"
                        data-event={entry.event}
                      >
                        <span className="text-[var(--text-muted)]">
                          {new Date(entry.at).toLocaleString()}
                        </span>{' '}
                        <span className="font-medium">{entry.event}</span>
                        {entry.detail ? ` · ${entry.detail}` : ''}
                      </li>
                    ))}
                </ol>
                <ButtonLink href={go(scene)} size="sm" variant="ghost">
                  Open the run
                </ButtonLink>
              </div>
            ) : (
              <p className="type-caption text-[var(--text-muted)]">
                No run. On the Shot page, open a script and Prepare a run to render its shots one at
                a time.
              </p>
            )}
          </ToolSection>

          <ToolSection title="Continuity and the Cut" data-testid="director-cut">
            <Stats>
              <Stat
                label="Open findings on kept takes"
                value={overview.continuity.open}
                href={go('/cut?from=scenes')}
                tone="attention"
                testId="director-continuity-open"
              />
              <Stat
                label="Saved versions"
                value={overview.cut.versions}
                href={go('/cut')}
                testId="director-cut-versions"
              />
              <Stat
                label="Films cut"
                value={overview.cut.films}
                href={go('/cut')}
                testId="director-cut-films"
              />
              <Stat
                label="Last film"
                value={
                  overview.cut.lastFilmAt
                    ? new Date(overview.cut.lastFilmAt).toLocaleDateString()
                    : '—'
                }
                href={go('/cut')}
                testId="director-cut-last"
              />
            </Stats>
            <p className="type-caption mt-2 text-[var(--text-muted)]">
              Missing media and the pre-cut checks are read in{' '}
              <Link className="underline" href={go('/cut')}>
                Cut
              </Link>{' '}
              (they need the files themselves).
            </p>
          </ToolSection>
        </>
      )}
    </ToolLayout>
  );
}
