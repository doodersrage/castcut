'use client';

import { useEffect, useState } from 'react';
import { UNTRACED_UNREAD_WHY } from '@/lib/adult/untraced-waiting';
import { askServerHeld, heldAskable } from '@/lib/gallery/page-export-held';

/**
 * Does the server hold this address: not answered yet, no, yes, or it couldn't be told just now.
 * 'unaskable': no address the server can be asked about.
 */
export type ServerHeldAnswer = 'asking' | 'clear' | 'held' | 'unread' | 'unaskable';

/** How long after an answer that isn't clear it is asked again. */
const ASK_AGAIN_MS = 20_000;

/**
 * The server's own word on one address (/api/adult-check/held), whatever the Gallery's mark says.
 * Asked again until it is clear. Null: nothing to ask about.
 */
export function useServerHeldAnswer(url: string | null): ServerHeldAnswer | null {
  const [said, setSaid] = useState<{ url: string; answer: ServerHeldAnswer } | null>(null);
  const clear = said?.url === url && said?.answer === 'clear';
  useEffect(() => {
    if (!url || clear || !heldAskable(url)) return;
    let cancelled = false;
    let timer: number | undefined;
    const ask = async () => {
      let answer: ServerHeldAnswer = 'unread';
      try {
        const { held } = await askServerHeld([url]);
        const unread = [...held.values()].includes(UNTRACED_UNREAD_WHY);
        if (!unread) answer = held.size ? 'held' : 'clear';
      } catch {
        // No answer: not clear.
      }
      if (cancelled) return;
      setSaid({ url, answer });
      // One ask at a time: counted from the answer.
      if (answer !== 'clear') timer = window.setTimeout(() => void ask(), ASK_AGAIN_MS);
    };
    void ask();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [url, clear]);
  if (!url) return null;
  if (!heldAskable(url)) return 'unaskable';
  return said?.url === url ? said.answer : 'asking';
}
