'use client';

import { useEffect, useState } from 'react';

const notes = new Map<string, Promise<string>>();

/** The note for one picture (GET /api/media/arrival), asked once per address. */
function arrivalNoteFor(url: string): Promise<string> {
  let pending = notes.get(url);
  if (!pending) {
    pending = fetch(`/api/media/arrival?${new URLSearchParams({ url }).toString()}`)
      .then(response => (response.ok ? response.json() : { note: '' }))
      .then((body: { note?: string }) => body.note ?? '')
      .catch(() => '');
    notes.set(url, pending);
  }
  return pending;
}

/**
 * What arriving did to a stored picture, said on it (media/arrival-server.ts): colour corrected
 * from its profile and when (so a film whose earlier stills look less saturated can be traced),
 * a profile that couldn't be converted, a picture turned upright. Nothing when nothing was done.
 */
export default function PictureArrivalNote({
  url,
  testId,
}: {
  url?: string | null;
  testId?: string;
}) {
  // The note kept with the address it is for: a changed picture shows nothing until its own.
  const [found, setFound] = useState<{ url: string; note: string }>({ url: '', note: '' });
  const own = url && url.startsWith('/') && !url.startsWith('//') ? url : '';
  useEffect(() => {
    if (!own) return;
    let live = true;
    void arrivalNoteFor(own).then(note => {
      if (live) setFound({ url: own, note });
    });
    return () => {
      live = false;
    };
  }, [own]);
  if (!own || found.url !== own || !found.note) return null;
  return (
    <p
      className="type-caption text-[var(--text-muted)]"
      data-testid={testId ?? 'picture-arrival-note'}
    >
      {found.note}
    </p>
  );
}
