'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Button } from '@/components/ui/Button';
import { StepButton } from '@/components/ui/clickables';
import {
  galleryEntryHeroPreviewUrl,
  galleryEntryPrimaryMediaKind,
  type ComfyGalleryEntry,
} from '@/lib/gallery/comfyui-gallery';
import { stripGalleryViewWidthParam } from '@/lib/comfyui/outputs';
import {
  advanceClipPlayhead,
  clampClipLoop,
  CLIP_DEFAULT_FPS,
  CLIP_LENGTH_RULES,
  clipLocalTime,
  clipNeedsSeek,
  clipPlayStart,
  clipTimelineLength,
  formatClipTime,
  setClipLoopPoint,
  stepClipFrame,
  toggleClipSolo,
  type ClipLengthRule,
  type ClipLoopRange,
} from '@/lib/gallery/clip-sync';
import { GalleryTakeActions } from '@/components/gallery/GalleryTakeActions';
import { GalleryTakeBadges } from '@/components/gallery/GalleryTakeBadges';

/** The clip URL an entry plays in the compare view, or null when it is no clip. */
export function galleryCompareClipUrl(entry: ComfyGalleryEntry): string | null {
  if (galleryEntryPrimaryMediaKind(entry) !== 'video') return null;
  const url = galleryEntryHeroPreviewUrl(entry);
  return url ? stripGalleryViewWidthParam(url) : null;
}

/** True when 2–4 entries are all clips: the compare view plays them together. */
export function galleryCompareIsClips(entries: readonly ComfyGalleryEntry[]): boolean {
  return entries.length >= 2 && entries.every(entry => galleryCompareClipUrl(entry) !== null);
}

/** Keys the compare view takes; shown under the controls on the desk. */
export const CLIP_COMPARE_KEYS: ReadonlyArray<[string, string]> = [
  ['Space / K', 'play or pause'],
  ['← / →', 'one frame back or on'],
  ['I / O', 'loop in / loop out here'],
  ['X', 'clear the loop'],
  ['1–4', 'hear only that clip'],
  ['0', 'mute all'],
];

type VideoWithFrames = HTMLVideoElement & {
  requestVideoFrameCallback?: (
    callback: (now: number, metadata: { mediaTime: number }) => void
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/** Seconds between frames seen while a clip plays, smallest first, to read its frame rate. */
function measuredFps(gaps: number[]): number | null {
  const usable = gaps.filter(gap => gap > 1 / 121 && gap < 0.2).sort((a, b) => a - b);
  if (usable.length < 6) return null;
  // The smallest gaps are single frames (a dropped frame doubles a gap, never halves it).
  const single = usable[Math.floor(usable.length * 0.2)]!;
  return Math.round(1 / single);
}

/**
 * Two to four clips playing together on one playhead (Gallery item 6): one scrub bar, frame
 * steps, a loop range, one clip heard at a time, and a choice for clips of different lengths.
 * A take on a Shot keeps its Keep / Reject (Gallery item 5's write path).
 */
export default function GalleryClipCompare(props: {
  entries: readonly ComfyGalleryEntry[];
  layout?: 'desk' | 'phone';
}) {
  // A new set of clips starts over (its own playhead, loop and sound).
  const key = props.entries
    .slice(0, 4)
    .map(entry => entry.id)
    .join('|');
  return <ClipCompareView key={key} {...props} />;
}

function ClipCompareView({
  entries,
  layout = 'desk',
}: {
  entries: readonly ComfyGalleryEntry[];
  layout?: 'desk' | 'phone';
}) {
  const clips = useMemo(
    () =>
      entries
        .slice(0, 4)
        .map(entry => ({ entry, url: galleryCompareClipUrl(entry) }))
        .filter((clip): clip is { entry: ComfyGalleryEntry; url: string } => clip.url !== null),
    [entries]
  );
  const clipKey = clips.map(clip => clip.entry.id).join('|');

  const videoRefs = useRef<Array<HTMLVideoElement | null>>([]);
  const sectionRef = useRef<HTMLElement | null>(null);
  const [durations, setDurations] = useState<Array<number | null>>(() => clips.map(() => null));
  const [rule, setRule] = useState<ClipLengthRule>('shortest');
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [loopRange, setLoopRange] = useState<ClipLoopRange | null>(null);
  const [solo, setSolo] = useState<number | null>(null);
  const [fpsByClip, setFpsByClip] = useState<Array<number | null>>(() => clips.map(() => null));

  const length = clipTimelineLength(durations, rule);
  const loop = clampClipLoop(loopRange, length);
  const fpsKnown = fpsByClip.filter((fps): fps is number => fps !== null);
  // Step by the finest clip's frame, so no clip skips one.
  const fps = fpsKnown.length ? Math.max(...fpsKnown) : CLIP_DEFAULT_FPS;
  const ready = length > 0;

  // The playhead as the clock moves it (set with every setT), and this render's values for the
  // clock and key handlers, which outlive a render.
  const tRef = useRef(0);
  const stateRef = useRef({ length, loop, rule, durations, playing });
  useLayoutEffect(() => {
    stateRef.current = { length, loop, rule, durations, playing };
  });

  /** Put every clip where the playhead says, playing or paused. */
  const syncVideos = useCallback((at: number, isPlaying: boolean) => {
    const { rule: lengthRule, durations: lengths } = stateRef.current;
    videoRefs.current.forEach((video, index) => {
      const duration = lengths[index];
      if (!video || !duration) return;
      const target = clipLocalTime(at, duration, lengthRule);
      // A clip that has reached its end under "Stop at the shortest" holds its last frame.
      const held = lengthRule === 'shortest' && at >= duration;
      if (isPlaying && !held) {
        // Ended a moment before the playhead wraps it (loop): wait, or play() restarts it early.
        if (video.ended && duration - target < 0.15) return;
        if (clipNeedsSeek(video.currentTime, target)) video.currentTime = target;
        if (video.paused) void video.play().catch(() => undefined);
      } else {
        if (!video.paused) video.pause();
        if (clipNeedsSeek(video.currentTime, target, 0.005)) {
          video.currentTime = target;
        }
      }
    });
  }, []);

  // The clock: one playhead for all clips, moved on every animation frame while playing.
  useEffect(() => {
    if (!playing) {
      syncVideos(tRef.current, false);
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const { length: span, loop: range } = stateRef.current;
      const next = advanceClipPlayhead(tRef.current, dt, span, range);
      tRef.current = next.t;
      setT(next.t);
      syncVideos(next.t, next.playing);
      if (!next.playing) {
        setPlaying(false);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    syncVideos(tRef.current, true);
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, syncVideos]);

  // Paused: a scrub, a frame step or a rule change moves every clip at once.
  useEffect(() => {
    if (!playing) syncVideos(t, false);
  }, [t, rule, durations, playing, syncVideos]);

  // Each clip's length, from the element itself: read now (it may have loaded before this ran)
  // and again on loadedmetadata / durationchange.
  useEffect(() => {
    const cleanups: Array<() => void> = [];
    videoRefs.current.forEach((video, index) => {
      if (!video) return;
      const read = () => {
        const seconds = video.readyState >= 1 ? video.duration : Number.NaN;
        const value = Number.isFinite(seconds) && seconds > 0 ? seconds : null;
        setDurations(list =>
          list[index] === value ? list : list.map((old, at) => (at === index ? value : old))
        );
      };
      read();
      video.addEventListener('loadedmetadata', read);
      video.addEventListener('durationchange', read);
      cleanups.push(() => {
        video.removeEventListener('loadedmetadata', read);
        video.removeEventListener('durationchange', read);
      });
    });
    return () => cleanups.forEach(cleanup => cleanup());
  }, [clipKey]);

  // On the desk the keys work straight away: focus the view once it opens (after the dialog
  // has placed its own first focus, hence the frame's wait).
  useEffect(() => {
    if (layout !== 'desk') return;
    const frame = requestAnimationFrame(() => sectionRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [layout]);

  // The keys work wherever focus sits in the Compare dialog, not only on the view: focus may be
  // on the dialog itself, on the page (a control that took it went away) or not yet on the view
  // (CI, 2026-12-10: K right after opening did nothing). The view's own keys stop there.
  const keyHandlerRef = useRef<(event: globalThis.KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    if (layout !== 'desk') return;
    const onDocumentKey = (event: globalThis.KeyboardEvent) => {
      const section = sectionRef.current;
      if (!section || event.defaultPrevented) return;
      const target = event.target as Node | null;
      if (!target || section.contains(target)) return;
      const dialog = section.closest('[aria-modal="true"]');
      const outside = target !== document.body && !(dialog?.contains(target) ?? false);
      if (outside) return;
      keyHandlerRef.current(event);
    };
    document.addEventListener('keydown', onDocumentKey);
    return () => document.removeEventListener('keydown', onDocumentKey);
  }, [layout]);

  // Solo sound: only that clip is unmuted.
  useEffect(() => {
    videoRefs.current.forEach((video, index) => {
      if (video) video.muted = solo !== index;
    });
  }, [solo, clipKey]);

  // Read each clip's frame rate from the frames it presents while playing.
  useEffect(() => {
    if (!playing) return;
    const handles: Array<() => void> = [];
    videoRefs.current.forEach((element, index) => {
      const video = element as VideoWithFrames | null;
      if (!video?.requestVideoFrameCallback || fpsByClip[index] != null) return;
      const gaps: number[] = [];
      let previous: number | null = null;
      let handle = 0;
      const onFrame = (_now: number, metadata: { mediaTime: number }) => {
        if (previous !== null) gaps.push(metadata.mediaTime - previous);
        previous = metadata.mediaTime;
        const read = gaps.length >= 12 ? measuredFps(gaps) : null;
        if (read) {
          setFpsByClip(list => list.map((value, at) => (at === index ? read : value)));
          return;
        }
        handle = video.requestVideoFrameCallback!(onFrame);
      };
      handle = video.requestVideoFrameCallback(onFrame);
      handles.push(() => video.cancelVideoFrameCallback?.(handle));
    });
    return () => handles.forEach(cancel => cancel());
  }, [playing, fpsByClip]);

  const togglePlay = useCallback(() => {
    if (!stateRef.current.length) return;
    if (stateRef.current.playing) {
      setPlaying(false);
      return;
    }
    const start = clipPlayStart(tRef.current, stateRef.current.length, stateRef.current.loop);
    tRef.current = start;
    setT(start);
    setPlaying(true);
  }, []);

  const seek = useCallback(
    (to: number) => {
      const span = stateRef.current.length;
      const at = Math.min(Math.max(0, to), span);
      tRef.current = at;
      setT(at);
      if (stateRef.current.playing) syncVideos(at, true);
    },
    [syncVideos]
  );

  const stepFrame = useCallback(
    (direction: 1 | -1) => {
      setPlaying(false);
      seek(stepClipFrame(tRef.current, direction, fps, stateRef.current.length));
    },
    [fps, seek]
  );

  const setLoopPoint = useCallback((point: 'start' | 'end') => {
    setLoopRange(range =>
      setClipLoopPoint(
        clampClipLoop(range, stateRef.current.length),
        point,
        tRef.current,
        stateRef.current.length
      )
    );
  }, []);

  // A React event on the view, or a native one from elsewhere in its dialog (below).
  const onKeyDown = (event: KeyboardEvent<HTMLElement> | globalThis.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (target.closest('textarea, select, [contenteditable="true"]')) return;
    if (target instanceof HTMLInputElement && target.type !== 'range') return;
    const key = event.key;
    let handled = true;
    if (key === ' ' || key === 'k' || key === 'K') {
      // Space on a focused button presses that button instead.
      if (key === ' ' && target.closest('button, a')) return;
      togglePlay();
    } else if (key === 'ArrowLeft' || key === ',') stepFrame(-1);
    else if (key === 'ArrowRight' || key === '.') stepFrame(1);
    else if (key === 'i' || key === 'I') setLoopPoint('start');
    else if (key === 'o' || key === 'O') setLoopPoint('end');
    else if (key === 'x' || key === 'X') setLoopRange(null);
    else if (key === '0') setSolo(null);
    else if (/^[1-4]$/.test(key) && Number(key) <= clips.length) {
      setSolo(current => toggleClipSolo(current, Number(key) - 1));
    } else handled = false;
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  useLayoutEffect(() => {
    keyHandlerRef.current = onKeyDown;
  });

  if (clips.length < 2) return null;

  const phone = layout === 'phone';
  const percent = (seconds: number) => (length > 0 ? `${(seconds / length) * 100}%` : '0%');
  const ruleHint = CLIP_LENGTH_RULES.find(option => option.id === rule)?.hint;
  // Touch-sized on the phone.
  const size = phone ? 'default' : 'sm';
  const pad = phone ? '!min-h-11 min-w-11 px-3 text-sm' : 'text-xs';
  const chip = phone ? '!min-h-11 rounded-full px-3 text-sm' : 'rounded-full px-2 py-0.5 text-xs';

  return (
    <section
      ref={sectionRef}
      className="space-y-3 rounded-[var(--radius-lg)] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)]"
      aria-label="Compare clips in sync"
      data-testid="clip-compare"
      data-layout={layout}
      data-ready={ready ? 'true' : 'false'}
      data-playing={playing ? 'true' : 'false'}
      data-time={t.toFixed(3)}
      data-length={length.toFixed(3)}
      data-fps={fps}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-[var(--text-primary)]">
          {clips.length} clips playing together
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span className="type-caption text-[var(--text-muted)]">Different lengths</span>
          <div
            className="ui-segmented"
            role="radiogroup"
            aria-label="Clips of different lengths"
            data-testid="clip-compare-rule"
          >
            {CLIP_LENGTH_RULES.map(option => (
              <button
                key={option.id}
                type="button"
                role="radio"
                className="ui-segmented-item"
                aria-checked={rule === option.id}
                data-active={rule === option.id ? 'true' : 'false'}
                title={option.hint}
                data-testid={`clip-compare-rule-${option.id}`}
                onClick={() => setRule(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {ruleHint ? <p className="type-caption text-[var(--text-muted)]">{ruleHint}.</p> : null}

      <div
        className={`grid grid-cols-2 gap-2 ${!phone && clips.length >= 3 ? 'xl:grid-cols-4' : ''}`}
      >
        {clips.map((clip, index) => {
          const heard = solo === index;
          const duration = durations[index];
          return (
            <figure
              key={clip.entry.id}
              className={`min-w-0 space-y-1.5 rounded-[var(--radius-md)] border p-1.5 ${
                heard
                  ? 'border-[var(--accent-border)] ring-2 ring-[var(--accent-ring)]'
                  : 'border-[var(--border-subtle)]'
              }`}
              data-testid={`clip-compare-clip-${index}`}
              data-entry-id={clip.entry.id}
            >
              <div className="relative overflow-hidden rounded bg-black">
                <video
                  ref={element => {
                    videoRefs.current[index] = element;
                  }}
                  src={clip.url}
                  className="aspect-[3/4] w-full object-contain"
                  playsInline
                  muted
                  preload="auto"
                  data-testid={`clip-compare-video-${index}`}
                />
                <span
                  className="ui-badge absolute left-1 top-1"
                  data-size="xs"
                  data-on-media="true"
                >
                  #{index + 1}
                </span>
              </div>
              <figcaption className="flex flex-wrap items-center gap-1">
                <Button
                  variant="chip"
                  selected={heard}
                  className={chip}
                  aria-pressed={heard}
                  title={heard ? 'Mute this clip' : 'Hear only this clip'}
                  data-testid={`clip-compare-sound-${index}`}
                  onClick={() => setSolo(current => toggleClipSolo(current, index))}
                >
                  {heard ? '🔊 Heard' : '🔇 Sound'}
                </Button>
                <span className="text-2xs text-[var(--text-muted)]">
                  {duration ? formatClipTime(duration, fpsByClip[index] ?? fps) : '…'}
                  {fpsByClip[index] ? ` · ${fpsByClip[index]} fps` : ''}
                </span>
              </figcaption>
              <div
                // Item 5's Keep / Reject, touch-sized on the phone.
                className={`flex flex-wrap items-center gap-1 ${
                  phone ? '[&_button]:!min-h-11 [&_button]:px-3 [&_button]:!text-sm' : ''
                }`}
                data-testid={`clip-compare-take-${index}`}
              >
                <GalleryTakeBadges entry={clip.entry} />
                <GalleryTakeActions entry={clip.entry} />
              </div>
            </figure>
          );
        })}
      </div>

      <div className="space-y-2" data-testid="clip-compare-transport">
        <div className="relative">
          {loop ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 rounded bg-[var(--accent-muted)]"
              style={{ left: percent(loop.start), width: percent(loop.end - loop.start) }}
              data-testid="clip-compare-loop-band"
            />
          ) : null}
          <input
            type="range"
            className={`relative w-full accent-[var(--accent)] ${phone ? 'h-11' : 'h-6'}`}
            min={0}
            max={ready ? length : 1}
            step={1 / fps}
            value={ready ? t : 0}
            disabled={!ready}
            aria-label="Scrub all clips"
            aria-valuetext={`${formatClipTime(t, fps)} of ${formatClipTime(length, fps)}`}
            data-testid="clip-compare-scrub"
            onChange={event => {
              setPlaying(false);
              seek(Number(event.currentTarget.value));
            }}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StepButton
            size={size}
            disabledReason={!ready ? 'Wait for clips to finish loading.' : undefined}
            aria-label="One frame back"
            title="One frame back (←)"
            data-testid="clip-compare-frame-back"
            onClick={() => stepFrame(-1)}
          >
            ◀|
          </StepButton>
          <StepButton
            size={size}
            className="min-w-[5rem]"
            disabledReason={!ready ? 'Wait for clips to finish loading.' : undefined}
            data-testid="clip-compare-play"
            title="Play or pause all clips (Space)"
            onClick={togglePlay}
          >
            {playing ? 'Pause' : 'Play'}
          </StepButton>
          <StepButton
            size={size}
            disabledReason={!ready ? 'Wait for clips to finish loading.' : undefined}
            aria-label="One frame on"
            title="One frame on (→)"
            data-testid="clip-compare-frame-forward"
            onClick={() => stepFrame(1)}
          >
            |▶
          </StepButton>
          <span
            className="px-1 font-mono text-xs tabular-nums text-[var(--text-secondary)]"
            data-testid="clip-compare-time"
          >
            {ready
              ? `${formatClipTime(t, fps)} / ${formatClipTime(length, fps)}`
              : 'Loading clips…'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="type-caption text-[var(--text-muted)]">Loop</span>
          <StepButton
            size={size}
            disabledReason={!ready ? 'Wait for clips to finish loading.' : undefined}
            title="Start the loop here (I)"
            data-testid="clip-compare-loop-in"
            onClick={() => setLoopPoint('start')}
          >
            In here
          </StepButton>
          <StepButton
            size={size}
            disabledReason={!ready ? 'Wait for clips to finish loading.' : undefined}
            title="End the loop here (O)"
            data-testid="clip-compare-loop-out"
            onClick={() => setLoopPoint('end')}
          >
            Out here
          </StepButton>
          {loop ? (
            <>
              <span
                className="font-mono text-2xs tabular-nums text-[var(--accent-text)]"
                data-testid="clip-compare-loop"
              >
                {formatClipTime(loop.start, fps)}–{formatClipTime(loop.end, fps)}
              </span>
              <Button
                variant="secondary"
                size={size}
                className={pad}
                title="Clear the loop (X)"
                data-testid="clip-compare-loop-clear"
                onClick={() => setLoopRange(null)}
              >
                Clear
              </Button>
            </>
          ) : null}
        </div>
        {phone ? null : (
          <p className="type-caption text-[var(--text-muted)]" data-testid="clip-compare-keys">
            {CLIP_COMPARE_KEYS.map(([keys, what]) => `${keys} ${what}`).join(' · ')}
          </p>
        )}
      </div>
    </section>
  );
}
