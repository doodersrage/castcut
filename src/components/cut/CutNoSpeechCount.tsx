'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { NoSpeechCount } from '@/lib/film/no-speech-count';

/**
 * Cut's read-only "no speech" count (speech-recheck review, 2026-12-17), under Tighten talking
 * shots: how many talking clips Tight lines keeps as "no speech", and the cuts and shots that use
 * them. Counts only, on asking; nothing is changed or saved.
 */
export default function CutNoSpeechCount({ count }: { count: () => Promise<NoSpeechCount> }) {
  const [state, setState] = useState<
    | { kind: 'idle' }
    | { kind: 'busy' }
    | { kind: 'done'; value: NoSpeechCount }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });
  const n = (value: number) => value.toLocaleString('en-US');
  const busy = state.kind === 'busy';
  return (
    <div className="space-y-1 pl-1" data-testid="cut-no-speech-count">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={busy}
        loading={busy}
        data-testid="cut-no-speech-count-run"
        onClick={() => {
          setState({ kind: 'busy' });
          count().then(
            value => setState({ kind: 'done', value }),
            (error: unknown) =>
              setState({
                kind: 'error',
                message: error instanceof Error ? error.message : 'Could not count.',
              })
          );
        }}
      >
        {busy ? 'Counting…' : 'Count clips marked no speech'}
      </Button>
      {state.kind === 'error' ? (
        <p className="type-caption text-[var(--tint-danger-text)]" role="alert">
          Couldn’t count: {state.message}
        </p>
      ) : null}
      {state.kind === 'done' ? (
        <ul
          className="type-caption space-y-0.5 text-[var(--text-secondary)]"
          role="status"
          data-testid="cut-no-speech-count-result"
        >
          <li>Clips marked no speech on the server: {n(state.value.server)}</li>
          <li>More held only in this browser: {n(state.value.browserOnly)}</li>
          <li>
            Cuts using at least one (the current cut and saved versions, per Cast):{' '}
            {n(state.value.cuts)} — {n(state.value.cutsTightLines)} with Tighten talking shots on
          </li>
          <li>
            Shots using them: {n(state.value.shots)} ({n(state.value.pinned)} pinned,{' '}
            {n(state.value.notPinned)} not pinned)
          </li>
          <li>
            Server store: {n(state.value.serverRows)} of {n(state.value.serverCap)} rows · this
            browser: {n(state.value.browserRows)} of {n(state.value.browserCap)}
          </li>
          <li className="text-[var(--text-muted)]">Counts only — nothing was changed.</li>
        </ul>
      ) : null}
    </div>
  );
}
