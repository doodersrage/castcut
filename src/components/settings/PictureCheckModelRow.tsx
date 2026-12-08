'use client';

/**
 * Heal & ready's row for the picture check's model (nudity-classifier-server.ts): bundled /
 * downloaded / missing / doesn't match / off, the takes waiting for the adult check, and the
 * one-click fetch (or re-fetch, when the model integrity check failed). What a fetch did is said
 * under it.
 */

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { readNudityModelStatus } from '@/lib/app/first-run-setup';
import { nudityModelRow, type NudityModelStatusView } from '@/lib/adult/nudity-model-status';

export function PictureCheckModelRow({ refreshKey }: { refreshKey?: string | number }) {
  const [status, setStatus] = useState<NudityModelStatusView | null>(null);
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [whatItDid, setWhatItDid] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setStatus(await readNudityModelStatus());
    setRead(true);
  }, []);

  useEffect(() => {
    let alive = true;
    void readNudityModelStatus().then(next => {
      if (!alive) return;
      setStatus(next);
      setRead(true);
    });
    return () => {
      alive = false;
    };
  }, [refreshKey]);

  const fetchModel = useCallback(
    async (replaceMismatched: boolean) => {
      setBusy(true);
      setError(null);
      try {
        const response = await fetch('/api/adult-classify/model', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ replaceMismatched }),
        });
        const body = (await response.json().catch(() => null)) as {
          ok?: boolean;
          whatItDid?: string[];
          error?: string;
          status?: NudityModelStatusView;
        } | null;
        setWhatItDid(body?.whatItDid ?? []);
        if (!response.ok || !body?.ok) {
          setError(body?.error ?? `The fetch failed (HTTP ${response.status}).`);
        }
        if (body?.status) setStatus(body.status);
        else await refresh();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'The fetch failed.');
      } finally {
        setBusy(false);
      }
    },
    [refresh]
  );

  if (!read) return null;
  const row = nudityModelRow(status);
  return (
    <li
      className="flex flex-col gap-1 text-xs text-[var(--text-secondary)] sm:col-span-2"
      data-testid="heal-picture-check"
      data-state={status?.state ?? 'unknown'}
    >
      <span className="flex items-start gap-2">
        <span className="ui-health-dot mt-0.5" data-status={row.tone} aria-hidden />
        <span className="min-w-0">
          <span className="font-medium text-[var(--text-primary)]">Picture check model</span>
          {' · '}
          {row.detail}
        </span>
        {row.action ? (
          <Button
            size="sm"
            variant="secondary"
            className="ml-auto shrink-0"
            loading={busy}
            loadingLabel="Fetching…"
            data-testid="heal-picture-check-fetch"
            onClick={() => void fetchModel(row.action!.replaceMismatched)}
          >
            {row.action.label}
          </Button>
        ) : null}
      </span>
      {whatItDid.length || error ? (
        <span className="ml-5" role="status" data-testid="heal-picture-check-what-it-did">
          {whatItDid.length ? `What it did: ${whatItDid.join(' ')}` : ''}
          {error ? `${whatItDid.length ? ' ' : ''}${error}` : ''}
        </span>
      ) : null}
      {status?.replaced?.length && !whatItDid.length ? (
        <span className="ml-5">
          What it did (since the server last started): {status.replaced.join(' ')}
        </span>
      ) : null}
    </li>
  );
}
