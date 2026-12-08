'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { AdultCheckSummary, HeldReviewItem } from '@/lib/adult/adult-check-record';

/**
 * The server's adult check, in Settings (2026-12-08): how many pictures wait for it and why,
 * "checking 3 of 12" and a typical check time. The administrator also sees "Held for you to
 * review" — pictures the server couldn't check for long (no vision model, the LLM off) — with a
 * Release (who and when are recorded, tied to that picture's content), and the rollout setting
 * "Re-check page-reported passes too" (off by default). Anyone else on a multi-user install sees
 * only their own pictures' counts, and how many are held for the administrator to review.
 */
export default function AdultCheckServerPanel() {
  const [summary, setSummary] = useState<AdultCheckSummary | null>(null);
  const [storageOff, setStorageOff] = useState(false);
  const [items, setItems] = useState<HeldReviewItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/adult-check/record?summary=1', {
        credentials: 'same-origin',
      });
      if (response.status === 409) {
        setStorageOff(true);
        return;
      }
      if (!response.ok) throw new Error(`The server answered ${response.status}.`);
      const next = (await response.json()) as AdultCheckSummary;
      setSummary(next);
      if (next.admin) {
        const list = await fetch('/api/adult-check/review', { credentials: 'same-origin' });
        if (list.ok) setItems(((await list.json()) as { items?: HeldReviewItem[] }).items ?? []);
      }
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The server could not be asked.');
    }
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), 15_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [load]);

  const release = async (item: HeldReviewItem) => {
    setBusy(item.id);
    try {
      const response = await fetch('/api/adult-check/review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ action: 'release', id: item.id, source: item.source }),
      });
      if (!response.ok) throw new Error(`Release failed (${response.status}).`);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Release failed.');
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (value: boolean) => {
    const response = await fetch('/api/adult-check/record', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ recheckPagePasses: value }),
    });
    if (response.ok) await load();
  };

  if (storageOff) {
    return (
      <p className="type-caption text-[var(--text-muted)]" data-testid="adult-check-server-off">
        Server storage is off: each page checks its own pictures.
      </p>
    );
  }
  if (!summary) {
    return <p className="type-caption text-[var(--text-muted)]">{error ?? 'Asking the server…'}</p>;
  }
  return (
    <div className="space-y-3" data-testid="adult-check-server">
      <p className="text-sm text-[var(--text-secondary)]" data-testid="adult-check-waiting">
        {summary.waiting === 0
          ? 'Nothing is waiting for the adult check.'
          : `${summary.waiting} ${summary.waiting === 1 ? 'picture waits' : 'pictures wait'} for the adult check${summary.admin ? '' : ' (yours)'}.`}
        {summary.progress ? ` Now ${summary.progress}.` : ''} A check usually takes about{' '}
        {summary.typicalSeconds} seconds; nothing is checked while a run renders.
      </p>
      {summary.reasons.length ? (
        <ul className="type-caption list-disc pl-5 text-[var(--text-muted)]">
          {summary.reasons.slice(0, 5).map(reason => (
            <li key={reason.why}>
              {reason.count} — {reason.why}
            </li>
          ))}
        </ul>
      ) : null}
      {!summary.admin && summary.review > 0 ? (
        <p className="text-sm text-[var(--text-secondary)]" data-testid="adult-check-review-mine">
          {summary.review} of yours {summary.review === 1 ? 'is' : 'are'} held for the administrator
          to review: the server couldn’t check {summary.review === 1 ? 'it' : 'them'}. You can still
          use {summary.review === 1 ? 'it' : 'them'} in the app; nothing leaves it until then.
        </p>
      ) : null}
      {summary.admin ? (
        <section aria-labelledby="adult-held-review-title" data-testid="adult-held-review">
          <h3 id="adult-held-review-title" className="text-sm font-medium">
            Held for you to review
          </h3>
          {items === null ? (
            <p className="type-caption text-[var(--text-muted)]">Reading the list…</p>
          ) : items.length === 0 ? (
            <p
              className="type-caption text-[var(--text-muted)]"
              data-testid="adult-held-review-empty"
            >
              Nothing is held for you to review.
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {items.map(item => (
                <li
                  key={`${item.source}:${item.id}`}
                  className="flex items-center gap-3"
                  data-testid="adult-held-review-item"
                >
                  {item.preview && item.kind === 'still' ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a private preview, not optimised
                    <img
                      src={item.preview}
                      alt="Held picture"
                      className="h-12 w-12 rounded object-cover"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="truncate">{item.reason}</p>
                    <p className="type-caption text-[var(--text-muted)]">
                      {item.owner ? `${item.owner} · ` : ''}
                      {item.kind} · held {new Date(item.at).toLocaleString()}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy === item.id}
                    onClick={() => void release(item)}
                  >
                    {busy === item.id ? 'Releasing…' : 'Release'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={summary.recheckPagePasses}
              onChange={event => void toggle(event.target.checked)}
              data-testid="adult-recheck-page-passes"
            />
            Re-check page-reported passes too (when marks from before the server check are brought
            over)
          </label>
        </section>
      ) : null}
      {error ? <p className="type-caption text-[var(--tint-danger-text)]">{error}</p> : null}
    </div>
  );
}
