'use client';

import { useEffect, useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { appHasRoute } from '@/lib/app/profile';
import {
  clearLastToolDraft,
  loadLastToolDraft,
  type ToolDraftSummary,
} from '@/lib/app/tool-draft-memory';
import { FILM_DOCK_TABS } from '@/lib/play/film-dock-tabs';
import { whenBrowserStorageReady } from '@/lib/storage/browser-storage';

/**
 * The draft Film offers to go back to: one left in a tool outside the film's steps (Refine,
 * Video, …). A step's own draft is behind its card and Continue, so it isn't named twice.
 */
export function draftForFilm(draft: ToolDraftSummary | null): ToolDraftSummary | null {
  const path = draft?.href.split(/[?#]/)[0];
  if (!draft || !path || !appHasRoute(path)) return null;
  return FILM_DOCK_TABS.some(tab => tab.href === path) ? null : draft;
}

/** "Pick up where you left off" on Film: the last draft written in another tool. */
export default function PlayFilmDraft() {
  const [draft, setDraft] = useState<ToolDraftSummary | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => {
      if (live) setDraft(draftForFilm(loadLastToolDraft()));
    };
    void whenBrowserStorageReady().then(read);
    window.addEventListener('focus', read);
    return () => {
      live = false;
      window.removeEventListener('focus', read);
    };
  }, []);
  if (!draft) return null;
  return (
    <section
      aria-labelledby="play-film-draft-title"
      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-3 py-2"
      data-testid="play-film-draft"
    >
      <div className="min-w-0 flex-1 basis-60">
        <h2 id="play-film-draft-title" className="type-overline text-[var(--text-muted)]">
          Pick up where you left off
        </h2>
        <p className="type-caption text-[var(--text-secondary)]">
          {draft.label}: {draft.preview}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <ButtonLink
          href={draft.href}
          size="sm"
          variant="secondary"
          className="ui-focus ui-hit"
          data-testid="play-film-draft-resume"
        >
          Resume draft
        </ButtonLink>
        <Button
          size="sm"
          variant="ghost"
          className="ui-focus ui-hit"
          data-testid="play-film-draft-dismiss"
          onClick={() => {
            clearLastToolDraft();
            setDraft(null);
          }}
        >
          Dismiss
        </Button>
      </div>
    </section>
  );
}
