'use client';

/* eslint-disable @next/next/no-img-element -- a Story still's own address, served to its owner only */

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { SavedScene } from '@/lib/day/scenes';
import {
  STORY_STILL_NOT_IN_GALLERY_WHY,
  storyStillBadge,
  storyStillsCountLine,
  storyStillsFoldLine,
  storyStillsOpenAtFirst,
  type StoryStill,
} from '@/lib/day/story-stills';
import type { StoryStillsView } from '@/hooks/day-planner/useStoryStills';

/** The line above a script's shots: how many Story stills are removed, or not in the Gallery. */
export function StoryStillsCountLine({
  scenes,
  view,
}: {
  scenes: ReadonlyArray<Pick<SavedScene, 'storyStills'>>;
  view: StoryStillsView;
}) {
  const line = storyStillsCountLine(scenes, view.statusOf);
  const failed = view.lookupFailed;
  if (!line && !failed) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {line ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid="story-stills-count">
          {line}
        </p>
      ) : null}
      {failed ? (
        <p
          role="status"
          className="type-caption ui-status-warning"
          data-testid="story-stills-lookup-failed"
        >
          Couldn&apos;t look up {failed} Story still{failed === 1 ? '' : 's'} just now.{' '}
          <Button
            size="sm"
            variant="ghost"
            onClick={view.retryLookup}
            data-testid="story-stills-retry"
          >
            Try again
          </Button>
        </p>
      ) : null}
    </div>
  );
}

function StillRow({
  sceneId,
  still,
  view,
}: {
  sceneId: string;
  still: StoryStill;
  view: StoryStillsView;
}) {
  const [broken, setBroken] = useState(false);
  const status = view.statusOf(still.url);
  const missing = broken || status === 'missing' || still.outcome === 'missing';
  const badge = storyStillBadge(status);
  const error = view.errorOf(still.url);
  const busy = view.busyUrl === still.url;
  return (
    <li className="flex items-start gap-2" data-testid="story-still" data-status={status ?? ''}>
      {missing ? (
        <span
          className="flex h-16 w-16 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] text-center text-xs text-[var(--text-muted)]"
          data-testid="story-still-missing"
        >
          Picture missing
        </span>
      ) : (
        <img
          src={still.url}
          alt="Story still"
          loading="lazy"
          className="h-16 w-16 shrink-0 rounded-[var(--radius-sm)] object-cover"
          onError={() => setBroken(true)}
        />
      )}
      <div className="flex min-w-0 flex-col gap-1">
        {badge ? (
          <span
            className="type-caption w-fit rounded-full border border-[var(--border-subtle)] px-2 text-[var(--text-secondary)]"
            data-testid="story-still-badge"
            {...(status === 'not-in-gallery' ? { title: STORY_STILL_NOT_IN_GALLERY_WHY } : {})}
          >
            {badge}
          </span>
        ) : null}
        {still.outcome === 'withheld' ? (
          <span className="type-caption ui-status-warning" data-testid="story-still-withheld">
            Its check withheld it. It wasn&apos;t kept.
          </span>
        ) : still.checkingId ? (
          <span
            className="type-caption text-[var(--text-muted)]"
            data-testid="story-still-checking"
          >
            {view.couldntCheck(still.checkingId)
              ? "Couldn't be checked yet. It's tried again, and kept for this shot only if the check passes."
              : "Being checked. It's kept for this shot if the check passes."}
          </span>
        ) : missing ? null : !status ? (
          <span className="type-caption text-[var(--text-muted)]" data-testid="story-still-looking">
            {view.lookupFailed ? (
              <>
                Couldn&apos;t look it up just now.{' '}
                <Button size="sm" variant="ghost" onClick={view.retryLookup}>
                  Try again
                </Button>
              </>
            ) : (
              'Looking it up…'
            )}
          </span>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            className="w-fit"
            disabled={busy || Boolean(view.busyUrl)}
            onClick={() => void view.keep(sceneId, still)}
            data-testid="story-still-keep"
          >
            {busy ? 'Keeping…' : 'Check and keep'}
          </Button>
        )}
        {still.lost && !still.checkingId ? (
          <span className="type-caption ui-status-warning" data-testid="story-still-lost">
            Its Gallery entry is gone, so it wasn&apos;t kept. You can check and keep it again.
          </span>
        ) : null}
        {error ? (
          <span role="alert" className="type-caption ui-status-danger">
            {error}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/**
 * A shot's Story stills (story-stills.ts), with the shot: folded under a line such as
 * "2 removed from your Gallery", open when the shot has no still of its own. Shown to their owner
 * only; none of them is a take, so none is in a film until it is checked and kept.
 */
export default function StoryStillsFold({
  scene,
  view,
}: {
  scene: Pick<SavedScene, 'id' | 'takes' | 'storyStills'>;
  view: StoryStillsView;
}) {
  const stills = scene.storyStills ?? [];
  if (!stills.length) return null;
  const waiting = stills.filter(still => still.checkingId).length;
  const withheld = stills.filter(still => still.outcome === 'withheld').length;
  const line =
    [
      storyStillsFoldLine(stills, view.statusOf),
      waiting ? `${waiting} being checked` : '',
      withheld ? `${withheld} withheld` : '',
    ]
      .filter(Boolean)
      .join(' · ') || `${stills.length} Story still${stills.length === 1 ? '' : 's'}`;
  return (
    <details
      className="mt-1 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1"
      open={storyStillsOpenAtFirst(scene)}
      data-testid="story-stills"
    >
      <summary className="type-caption cursor-pointer text-[var(--text-secondary)]">{line}</summary>
      <ul className="mt-2 flex flex-col gap-2">
        {stills.map(still => (
          <StillRow key={still.url} sceneId={scene.id} still={still} view={view} />
        ))}
      </ul>
    </details>
  );
}
