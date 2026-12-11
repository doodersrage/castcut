'use client';

import { useEffect, useMemo, useState } from 'react';
import { ADULT_HELD_ASK_MAX } from '@/lib/gallery/adult-check';

/**
 * Clip addresses the server's held list has answered for and found clear (the held-by-address ask,
 * /api/adult-check/held). A clip with no Gallery entry (a server run's) plays only from this set:
 * an ask that fails, is refused or is not answered leaves it empty, so the clip stays held.
 */
export function useClearedClipUrls(urls: readonly string[]): ReadonlySet<string> {
  const key = useMemo(() => [...new Set(urls)].sort().join('\n'), [urls]);
  const [cleared, setCleared] = useState<{ key: string; urls: ReadonlySet<string> }>({
    key: '',
    urls: new Set(),
  });
  useEffect(() => {
    const asked = key ? key.split('\n') : [];
    if (asked.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const clear = new Set<string>();
        for (let start = 0; start < asked.length; start += ADULT_HELD_ASK_MAX) {
          const batch = asked.slice(start, start + ADULT_HELD_ASK_MAX);
          const response = await fetch('/api/adult-check/held', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ urls: batch }),
          });
          if (!response.ok) throw new Error(String(response.status));
          const body = (await response.json()) as { held?: { url: string }[] };
          if (!Array.isArray(body.held)) throw new Error('no answer');
          const held = new Set(body.held.map(item => item.url));
          for (const url of batch) if (!held.has(url)) clear.add(url);
        }
        if (!cancelled) setCleared({ key, urls: clear });
      } catch {
        // Cannot answer: nothing is cleared, every such clip stays held.
        if (!cancelled) setCleared({ key, urls: new Set() });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [key]);
  return cleared.key === key ? cleared.urls : EMPTY;
}

const EMPTY: ReadonlySet<string> = new Set();
