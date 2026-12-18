'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CUT_RENDER_KEEP_MS,
  cutRenderDownloadUrl,
  normalizeCutRenders,
  type CutRender,
} from '@/lib/film/cut-render-queue';

function download(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Cut's render queue as the server keeps it (/api/cut/renders): read when Cut opens, and every
 * two seconds while something waits or renders. A render this page saw waiting or running is
 * downloaded when it finishes; one that finished while the page was closed waits for Download.
 */
export function useCutRenders() {
  const [renders, setRenders] = useState<CutRender[]>([]);
  const [keepMs, setKeepMs] = useState(CUT_RENDER_KEEP_MS);
  const watched = useRef(new Set<string>());
  const fetched = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    const response = await fetch('/api/cut/renders', {
      credentials: 'same-origin',
      cache: 'no-store',
    }).catch(() => null);
    if (!response?.ok) return;
    const json = (await response.json().catch(() => null)) as {
      renders?: unknown;
      keepMs?: unknown;
    } | null;
    const list = normalizeCutRenders(json?.renders);
    for (const entry of list) {
      if (entry.status === 'waiting' || entry.status === 'running') watched.current.add(entry.id);
      else if (
        entry.status === 'done' &&
        watched.current.has(entry.id) &&
        !fetched.current.has(entry.id)
      ) {
        fetched.current.add(entry.id);
        download(cutRenderDownloadUrl(entry.id, 'film'));
        if (entry.hasStems) download(cutRenderDownloadUrl(entry.id, 'stems'));
      }
    }
    setRenders(list);
    if (typeof json?.keepMs === 'number' && json.keepMs > 0) setKeepMs(json.keepMs);
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(first);
  }, [refresh]);

  const active = renders.some(entry => entry.status === 'waiting' || entry.status === 'running');
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const remove = useCallback(
    async (id: string) => {
      await fetch(`/api/cut/renders?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      }).catch(() => null);
      await refresh();
    },
    [refresh]
  );

  /** The finished ones, or only `ids` of them: the ones the question named. */
  const clearFinished = useCallback(
    async (ids?: readonly string[]) => {
      const finished = renders.filter(
        entry =>
          (entry.status === 'done' || entry.status === 'error') && (!ids || ids.includes(entry.id))
      );
      for (const entry of finished) {
        await fetch(`/api/cut/renders?id=${encodeURIComponent(entry.id)}`, {
          method: 'DELETE',
          credentials: 'same-origin',
        }).catch(() => null);
      }
      await refresh();
    },
    [refresh, renders]
  );

  return { renders, keepMs, refresh, remove, clearFinished };
}
