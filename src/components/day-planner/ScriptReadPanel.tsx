'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { PlannedShot } from '@/lib/day/script-shots';
import {
  SCRIPT_READ_KINDS,
  clockOf,
  parseScriptRead,
  scriptReadDigest,
  scriptRunningTime,
  type ScriptReadNote,
  scriptReadAnswered,
} from '@/lib/day/script-read';
import type { ScriptScene } from '@/lib/script/parse';

/**
 * The read of the whole script (Script brief item 2): its running time against the target, per
 * scene and in all — always, the LLM on or off — and, with the LLM on, an editor's notes on the
 * story (does it turn, repeated beats, voices, the bible). Each note opens its scene; each can be
 * dismissed. A script the writer just wrote is read through once it is kept.
 */
export default function ScriptReadPanel({
  title,
  scenes,
  shots,
  notes,
  bible,
  llmBody,
  autoRead,
  onAutoReadDone,
  onNotes,
}: {
  title: string;
  scenes: readonly ScriptScene[];
  shots: readonly PlannedShot[] | undefined;
  notes: readonly ScriptReadNote[] | undefined;
  /** Its story bible as a prompt reads it, if it has one. */
  bible?: string;
  /** The LLM settings to send; unset: the LLM is off (running time only). */
  llmBody?: Record<string, unknown>;
  /** Read it through now (a script the writer just wrote, kept). */
  autoRead?: boolean;
  onAutoReadDone?: () => void;
  onNotes: (next: ScriptReadNote[]) => void;
}) {
  const time = useMemo(() => scriptRunningTime(scenes, shots), [scenes, shots]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [read, setRead] = useState(false);
  const known = new Set(scenes.map(scene => scene.id));
  // Notes on scenes the script no longer has are not shown (an Import of a new version).
  const shown = (notes ?? [])
    .map((note, at) => ({ note, at }))
    .filter(({ note }) => !note.dismissed && (!note.sceneId || known.has(note.sceneId)));
  const dismissed = (notes ?? []).filter(note => note.dismissed).length;
  const sceneIndex = new Map(scenes.map((scene, index) => [scene.id, index]));

  const readIt = async () => {
    if (!llmBody || busy || !scenes.length) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/script-episode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          ...llmBody,
          step: 'read',
          title,
          digest: scriptReadDigest(scenes),
          ...(bible ? { bible } : {}),
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!response.ok) throw new Error(data.error ?? 'The LLM could not read it.');
      const found = parseScriptRead(data.text, scenes);
      // No silent fallbacks: a reply it can't read isn't "no notes".
      if (!scriptReadAnswered(data.text, found)) {
        throw new Error(
          data.text?.trim()
            ? 'The LLM’s reply wasn’t in the notes format, so it couldn’t be read — read it through again.'
            : 'The LLM gave an empty reply — read it through again.'
        );
      }
      onNotes(found);
      setRead(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The LLM could not read it.');
    } finally {
      setBusy(false);
    }
  };

  // Once, for a script the writer just wrote.
  const autoStarted = useRef(false);
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!autoRead || autoStarted.current) return;
    // After this render (a read sets state); marked started only when it starts, so a strict-mode
    // re-run of the effect still reads it once.
    const timer = window.setTimeout(() => {
      if (autoStarted.current) return;
      autoStarted.current = true;
      if (box.current) box.current.open = true;
      onAutoReadDone?.();
      if (llmBody) void readIt();
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRead]);

  const openScene = (sceneId: string) => {
    const fold = document.querySelector<HTMLDetailsElement>(
      `[data-testid="script-scene-${CSS.escape(sceneId)}"]`
    );
    if (!fold) return;
    fold.open = true;
    fold.scrollIntoView({ block: 'start', behavior: 'smooth' });
    fold.querySelector<HTMLElement>('summary')?.focus();
  };

  const over = time.seconds > time.target * 1.15;
  const under = time.seconds < time.target * 0.85;
  return (
    <details ref={box} className="space-y-2" data-testid="script-read">
      <summary className="type-caption cursor-pointer font-medium">
        Read it through — running time {clockOf(time.seconds)} of {clockOf(time.target)}
        {shown.length ? ` · ${shown.length} note${shown.length === 1 ? '' : 's'}` : ''}
      </summary>
      <p className="type-caption text-[var(--text-secondary)]" data-testid="script-read-total">
        About {clockOf(time.seconds)} as planned, against {clockOf(time.target)} for {scenes.length}{' '}
        scene{scenes.length === 1 ? '' : 's'} (about 45 seconds each)
        {over ? ' — long: some scenes could lose a beat.' : under ? ' — short of the target.' : '.'}
      </p>
      <ol className="type-caption space-y-0.5" data-testid="script-read-scenes">
        {time.scenes.map((row, index) => {
          const long = row.seconds > row.target * 1.5;
          const short = row.seconds < row.target * 0.4;
          return (
            <li key={row.sceneId} className="flex gap-2" data-testid={`script-read-time-${index}`}>
              <Button
                variant="plain"
                className="min-w-0 flex-1 truncate text-left"
                onClick={() => openScene(row.sceneId)}
              >
                {index + 1}. {row.heading}
              </Button>
              <span
                className={
                  long || short ? 'text-[var(--tint-warning-text)]' : 'text-[var(--text-muted)]'
                }
              >
                {clockOf(row.seconds)}
                {long ? ' long' : short ? ' short' : ''}
              </span>
            </li>
          );
        })}
      </ol>
      {llmBody ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !scenes.length}
            data-testid="script-read-run"
            onClick={() => void readIt()}
          >
            {busy ? 'Reading…' : notes?.length ? 'Read it again' : 'Notes on the whole script'}
          </Button>
          {dismissed ? (
            <span className="type-caption text-[var(--text-muted)]">{dismissed} dismissed</span>
          ) : null}
        </div>
      ) : (
        <p className="type-caption text-[var(--text-muted)]">
          Turn the LLM on (Settings → LLM) for an editor’s notes on the story.
        </p>
      )}
      {error ? (
        <p className="type-caption text-[var(--tint-danger-text)]" role="alert">
          {error}
        </p>
      ) : null}
      {read && !shown.length && !error ? (
        <p className="type-caption text-[var(--text-secondary)]" data-testid="script-read-none">
          No notes — it reads through.
        </p>
      ) : null}
      {shown.length ? (
        <ul className="space-y-1.5" data-testid="script-read-notes">
          {shown.map(({ note, at }) => {
            const index = note.sceneId ? sceneIndex.get(note.sceneId) : undefined;
            return (
              <li
                key={at}
                className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1"
                data-testid="script-read-note"
              >
                <p className="type-caption">
                  <span className="font-medium">{SCRIPT_READ_KINDS[note.kind]}</span>
                  {index !== undefined ? ` · scene ${index + 1}` : ' · the whole script'} —{' '}
                  {note.text}
                </p>
                <div className="mt-1 flex gap-2">
                  {note.sceneId ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      data-testid="script-read-open"
                      onClick={() => openScene(note.sceneId!)}
                    >
                      Open the scene
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="script-read-dismiss"
                    onClick={() =>
                      onNotes(
                        (notes ?? []).map((entry, i) =>
                          i === at ? { ...entry, dismissed: true as const } : entry
                        )
                      )
                    }
                  >
                    Dismiss
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </details>
  );
}
