'use client';

import { useState } from 'react';
import { StepButton } from '@/components/ui/clickables';
import { ReadLinesCountError } from '@/lib/film/read-lines-client';
import type { NoSpeechCount } from '@/lib/film/no-speech-count';

/**
 * Cut's read-only "no speech" count (speech-recheck review, 2026-12-17; wording, #514 review),
 * under Tighten talking shots: how many talking clips Tight lines keeps as "no speech", and the
 * cuts and shots that use them. Counts only, on asking; nothing is changed or saved.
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
      <StepButton
        size="sm"
        loading={busy}
        testId="cut-no-speech-count-run"
        onClick={() => {
          setState({ kind: 'busy' });
          count().then(
            value => setState({ kind: 'done', value }),
            (error: unknown) =>
              setState({
                kind: 'error',
                message:
                  error instanceof ReadLinesCountError
                    ? `Couldn't count: the server answered with error ${error.status}.`
                    : `Couldn't count: ${error instanceof Error ? error.message : 'the count failed.'}`,
              })
          );
        }}
      >
        {busy ? 'Counting…' : 'Count clips marked no speech'}
      </StepButton>
      {state.kind === 'error' ? (
        <p className="type-caption text-[var(--tint-danger-text)]" role="alert">
          {state.message}
        </p>
      ) : null}
      {state.kind === 'done' ? (
        <ul
          className="type-caption space-y-0.5 text-[var(--text-secondary)]"
          role="status"
          data-testid="cut-no-speech-count-result"
        >
          <li>
            {state.value.serverAvailable
              ? `Clips marked no speech, saved on the server: ${n(state.value.server)}`
              : 'Server storage is off, so there is nothing on the server to count.'}
          </li>
          <li>More marked no speech only in this browser: {n(state.value.browserOnly)}</li>
          <li>
            Cuts that use one: {n(state.value.cuts)} (the current cut and saved versions, for each
            Cast), {n(state.value.cutsTightLines)} of them with Tighten talking shots on
          </li>
          <li>Different clips those cuts use: {n(state.value.clips)}</li>
          <li>
            Shots that use one, counted in each cut: {n(state.value.shots)} ({n(state.value.pinned)}{' '}
            pinned, {n(state.value.notPinned)} not pinned)
          </li>
          <li>
            Lines remembered: {n(state.value.serverRows)} of {n(state.value.serverCap)} on the
            server, {n(state.value.browserRows)} of {n(state.value.browserCap)} in this browser.
            Past these, the oldest are forgotten.
          </li>
          <li className="text-[var(--text-muted)]">Counts only. Nothing was changed.</li>
        </ul>
      ) : null}
    </div>
  );
}
