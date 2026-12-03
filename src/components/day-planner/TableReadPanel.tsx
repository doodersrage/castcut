'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { FieldLabel } from '@/components/ui/Field';
import { renderSpokenLine } from '@/lib/film/narration-client';
import { clockOf } from '@/lib/day/script-read';
import {
  tableReadElapsed,
  tableReadItems,
  tableReadSceneStart,
  type TableReadVoice,
} from '@/lib/day/table-read';
import type { ParsedScript } from '@/lib/script/parse';

type Line = { url: string; seconds?: number } | 'failed';

/**
 * The table read (Script brief item 4): the open script played as sound, here on Script — a plain
 * card with the scene's heading, its action as text for as long as it takes to read, each line in
 * its Cast member's kept voice (a stand-in voice, said so, for a part with none — never kept as
 * theirs). Play from any scene; the time so far and the whole. Lines are read by the voice engine
 * only (never queued in ComfyUI); without it the read goes on as text, each line for its length.
 */
export default function TableReadPanel({
  parsed,
  voices,
}: {
  parsed: Pick<ParsedScript, 'scenes'>;
  /** Each speaking part's voice (table-read.ts tableReadVoices), by speakerKey. */
  voices: ReadonlyMap<string, TableReadVoice>;
}) {
  const items = useMemo(() => tableReadItems(parsed), [parsed]);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [from, setFrom] = useState(0);
  const [silent, setSilent] = useState(false);
  // Each line read once (by item index): its sound, and its real length once heard.
  const lines = useRef(new Map<number, Promise<Line>>());
  const failed = useRef(new Set<number>());
  const [real, setReal] = useState<ReadonlyMap<number, number>>(new Map());
  const audio = useRef<HTMLAudioElement | null>(null);
  // Seconds into the item playing now (the clock, set a few times a second).
  const [into, setInto] = useState(0);

  const read = useCallback(
    (index: number): Promise<Line> => {
      const item = items[index];
      if (!item || item.kind !== 'line') return Promise.resolve('failed');
      const known = lines.current.get(index);
      if (known) return known;
      const voice = item.speaker ? voices.get(item.speaker) : undefined;
      const promise = renderSpokenLine({
        line: item.text,
        speaker: voice?.sex ?? 'woman',
        ...(voice ? { seed: voice.seed } : {}),
        ...(voice?.sample ? { voiceSample: voice.sample } : {}),
        ...(voice?.base ? { voiceBase: true } : {}),
        inScene: true,
        engineOnly: true,
      })
        .then((got): Line => ({ url: got.url, ...(got.seconds ? { seconds: got.seconds } : {}) }))
        .catch((): Line => {
          // Forgotten, so the next Play asks again (the engine may be running by then).
          failed.current.add(index);
          return 'failed';
        });
      lines.current.set(index, promise);
      return promise;
    },
    [items, voices]
  );

  // Plays the item at `at`, then the next — a line when its sound ends, the rest after their time.
  useEffect(() => {
    if (!playing) return;
    const item = items[at];
    // Past the last item: the read is over (shown as stopped; Play starts it again).
    if (!item) return;
    let cancelled = false;
    let timer: number | undefined;
    const next = () => {
      if (cancelled) return;
      // Past the last: the read is over — stopped, so picking a scene doesn't start it by itself.
      if (at + 1 >= items.length) setPlaying(false);
      setAt(at + 1);
    };
    // Read the next lines ahead, so they are ready.
    for (let ahead = at + 1, found = 0; ahead < items.length && found < 2; ahead += 1) {
      if (items[ahead]!.kind === 'line') {
        void read(ahead);
        found += 1;
      }
    }
    if (item.kind !== 'line' || silent) {
      timer = window.setTimeout(next, item.seconds * 1000);
    } else {
      void read(at).then(line => {
        if (cancelled) return;
        if (line === 'failed') {
          // No voice engine (or it failed this line): the read goes on as text.
          setSilent(true);
          timer = window.setTimeout(next, item.seconds * 1000);
          return;
        }
        const sound = new Audio(line.url);
        audio.current = sound;
        sound.onended = () => {
          if (Number.isFinite(sound.duration))
            setReal(map => new Map(map).set(at, Math.round(sound.duration * 10) / 10));
          next();
        };
        sound.onerror = () => {
          timer = window.setTimeout(next, item.seconds * 1000);
        };
        void sound.play().catch(() => {
          timer = window.setTimeout(next, item.seconds * 1000);
        });
      });
    }
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      audio.current?.pause();
      audio.current = null;
    };
  }, [at, items, playing, read, silent]);

  // The clock: seconds into the item, counted while playing (from 0 at each item).
  useEffect(() => {
    if (!playing) return;
    const start = Date.now();
    const cap = items[at]?.seconds ?? 0;
    const timer = window.setInterval(
      () => setInto(Math.min((Date.now() - start) / 1000, cap)),
      250
    );
    return () => {
      window.clearInterval(timer);
      setInto(0);
    };
  }, [at, items, playing]);

  const item = items[Math.min(at, Math.max(0, items.length - 1))];
  const voice = item?.speaker ? voices.get(item.speaker) : undefined;
  const total = tableReadElapsed(items, items.length, real);
  // Playing, and not past the end.
  const live = playing && at < items.length;
  const elapsed = tableReadElapsed(items, at, real) + (live ? into : 0);
  const standIns = [...voices.values()].filter(entry => entry.standIn).map(entry => entry.name);

  if (!items.length) return null;
  return (
    <details className="space-y-2" data-testid="table-read">
      <summary className="type-caption cursor-pointer font-medium">
        Table read — hear the script, about {clockOf(total)}
      </summary>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor="table-read-from">From scene</FieldLabel>
          <select
            id="table-read-from"
            className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-sm"
            value={from}
            data-testid="table-read-from"
            onChange={event => {
              const scene = Number(event.target.value);
              setFrom(scene);
              setAt(Math.max(0, tableReadSceneStart(items, scene)));
            }}
          >
            {parsed.scenes.map((scene, index) => (
              <option key={scene.id} value={index}>
                {index + 1}. {scene.heading || scene.place}
              </option>
            ))}
          </select>
        </div>
        <Button
          size="sm"
          variant="primary"
          data-testid="table-read-play"
          onClick={() => {
            // Starting (not pausing): lines that failed are asked for again.
            if (!live) {
              for (const index of failed.current) lines.current.delete(index);
              failed.current.clear();
              setSilent(false);
            }
            if (at >= items.length) {
              setAt(Math.max(0, tableReadSceneStart(items, from)));
              setPlaying(true);
              return;
            }
            setPlaying(!live);
          }}
        >
          {live ? 'Pause' : at > 0 && at < items.length ? 'Go on' : 'Play'}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-testid="table-read-stop"
          onClick={() => {
            setPlaying(false);
            setAt(Math.max(0, tableReadSceneStart(items, from)));
          }}
        >
          Stop
        </Button>
        <span className="type-caption tabular-nums" data-testid="table-read-time">
          {clockOf(elapsed)} / {clockOf(total)}
        </span>
      </div>
      {item ? (
        <div
          className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] p-4"
          data-testid="table-read-card"
          data-kind={item.kind}
          aria-live="polite"
        >
          <p className="type-caption font-medium tracking-wide">{item.heading}</p>
          {item.kind === 'line' ? (
            <p className="text-sm">
              <span className="font-medium" data-testid="table-read-speaker">
                {voice?.name ?? item.speaker}
              </span>
              {voice?.standIn ? (
                <span className="type-caption ml-2 text-[var(--text-muted)]">stand-in voice</span>
              ) : null}
              <br />“{item.text}”
            </p>
          ) : item.kind === 'action' ? (
            <p className="text-sm text-[var(--text-secondary)]">{item.text}</p>
          ) : null}
        </div>
      ) : null}
      {silent ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid="table-read-silent">
          The voice engine isn’t running, so the lines go by as text, each for its length (Settings
          → Inference engine → Voice engine to hear them).
        </p>
      ) : null}
      {standIns.length ? (
        <p className="type-caption text-[var(--text-muted)]">
          A stand-in voice reads {standIns.join(', ')} — no kept voice (Cast → Voice). Nothing here
          is kept as theirs.
        </p>
      ) : null}
    </details>
  );
}
