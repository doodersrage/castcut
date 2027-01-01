'use client';

/**
 * Cut's monitor: the cut as it will come out (useCutPreview, rebuilt after each edit), the
 * transport, and the timeline under it.
 */

import { useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { FILM_FPS } from '@/lib/video/film-fps';
import type { SubtitleStyle } from '@/lib/video/subtitle-style';
import { Button } from '@/components/ui/Button';
import CutLevelMeter from '@/components/cut/CutLevelMeter';
import CutScopes from '@/components/cut/CutScopes';
import { formatCutTime, formatCutTimecode, type CutPreviewLoaded } from '@/hooks/useCutPreview';

/** The monitor's subtitle in each look (server-encode draws the film's the same way). */
const SUBTITLE_LOOK_CLASS: Record<SubtitleStyle, string> = {
  classic: 'bottom-[6%] rounded bg-black/70 px-2 py-0.5 text-sm text-white sm:text-base',
  bold: 'bottom-[16%] text-base font-bold text-white sm:text-xl',
  pop: 'bottom-[16%] text-base font-bold text-[#FFE14D] sm:text-xl',
  words: 'bottom-[22%] text-xl font-extrabold text-white sm:text-3xl',
};
const OUTLINE = {
  textShadow: '0 0 3px #000, 0 0 3px #000, 0 2px 4px rgb(0 0 0 / 0.6)',
  WebkitTextStroke: '0.5px #000',
};
const SUBTITLE_LOOK_STYLE: Record<SubtitleStyle, CSSProperties | undefined> = {
  classic: undefined,
  bold: OUTLINE,
  pop: OUTLINE,
  words: OUTLINE,
};

/**
 * Safe areas over the picture. Vertical: the bands Shorts, Reels and TikTok cover with their own
 * buttons, name and caption (top ~10 %, bottom ~25 %, right ~15 %); square: a feed's top and bottom
 * bars; widescreen: the title-safe (90 %) and action-safe (95 %) frames.
 */
function SafeAreaGuides({ shape }: { shape: string }) {
  const band = 'absolute bg-[rgb(255_80_80/0.22)]';
  return (
    <div
      className="pointer-events-none absolute inset-0"
      data-testid="cut-preview-safe-guides"
      data-shape={shape}
    >
      {shape === 'vertical' ? (
        <>
          <div className={`${band} inset-x-0 top-0 h-[10%]`} />
          <div className={`${band} inset-x-0 bottom-0 h-[25%]`} />
          <div className={`${band} bottom-[25%] right-0 top-[10%] w-[15%]`} />
        </>
      ) : shape === 'square' ? (
        <>
          <div className={`${band} inset-x-0 top-0 h-[8%]`} />
          <div className={`${band} inset-x-0 bottom-0 h-[14%]`} />
        </>
      ) : null}
      <div className="absolute inset-[5%] rounded-sm border border-dashed border-white/50" />
      <div className="absolute inset-[2.5%] rounded-sm border border-dashed border-white/25" />
    </div>
  );
}

/**
 * The scrub bar's marks: a tick where each piece of the cut starts (title cards included, as on
 * the timeline) and the span of the piece under the playhead, as shares of the cut's length.
 */
function scrubMarks(
  loaded: CutPreviewLoaded | null,
  time: number,
  total: number
): { ticks: number[]; active: { from: number; to: number } | null } {
  if (!loaded || !(total > 0)) return { ticks: [], active: null };
  const share = (sec: number) => Math.min(1, Math.max(0, sec / total));
  const items = loaded.timeline.items;
  const ticks = items.map(item => share(item.startSec)).filter(at => at > 0 && at < 1);
  let current: (typeof items)[number] | undefined;
  for (const item of items) if (item.startSec <= time) current = item;
  const active = current
    ? { from: share(current.startSec), to: share(current.startSec + current.durSec) }
    : null;
  return { ticks, active };
}

export default function CutMonitor({
  canvasRef,
  size,
  shape,
  loaded,
  building,
  loadProgress,
  error,
  playing,
  time,
  total,
  onPlay,
  onPause,
  onSeek,
  onPrev,
  onNext,
  pictureHeight,
  extra,
  timeline,
  subtitle,
  subtitleStyle = 'classic',
  rate,
  onRate,
  shuttle,
  looping,
  onLoop,
  onExportFrame,
  raiseNote,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  size: { width: number; height: number };
  shape: string;
  loaded: CutPreviewLoaded | null;
  building: boolean;
  loadProgress?: { done: number; total: number } | null;
  error: string | null;
  playing: boolean;
  time: number;
  total: number;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (t: number) => void;
  onPrev: () => void;
  onNext: () => void;
  /** Beside the transport (Record narration, undo / redo). */
  /**
   * The picture's height on a desk, set with the divider under the monitor (px; null: the page's
   * default, which leaves the filmstrip and Sound lane on screen at 1440x900).
   */
  pictureHeight?: number | null;
  extra?: ReactNode;
  timeline: ReactNode;
  /** The subtitle cue at the playhead (M10 T3): shown over the picture while CC is on. */
  subtitle?: string | null;
  /** How the film draws its subtitles (subtitle-style.ts): the monitor shows the same look. */
  subtitleStyle?: SubtitleStyle;
  /** Playback speed (1 = as it plays) and its picker. */
  rate?: number;
  onRate?: (rate: number) => void;
  /** The J / L shuttle while it runs: its way and speed. */
  shuttle?: { dir: 1 | -1; speed: number } | null;
  /** Looping the shot under the playhead, and the switch. */
  looping?: boolean;
  onLoop?: () => void;
  /** Save the frame at the playhead as a PNG. */
  onExportFrame?: () => void;
  /** Sound-only lines the monitor plays at their own level, and why (useCutPreview). */
  raiseNote?: string | null;
}) {
  const [captionsOn, setCaptionsOn] = useState(true);
  // Safe areas: where a phone's own buttons and captions sit (vertical / square), or the title-safe
  // frame (widescreen) — so a subtitle or a face isn't put under them.
  const [safeOn, setSafeOn] = useState(false);
  // Scopes (waveform + vectorscope) of the frame on the monitor.
  const [scopesOn, setScopesOn] = useState(false);
  const pictureRef = useRef<HTMLDivElement>(null);
  const marks = scrubMarks(loaded, time, total);
  const transportButton =
    'inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40';
  return (
    // At xl the scopes sit beside the picture (a column of their own), so turning them on doesn't
    // push the page down; narrower, they stay under the transport.
    <div
      className={`grid grid-cols-[minmax(0,1fr)] items-start gap-2 ${scopesOn ? 'xl:grid-cols-[minmax(0,1fr)_170px]' : ''}`}
      data-testid="cut-preview"
    >
      <div
        ref={pictureRef}
        className="relative flex min-w-0 items-center justify-center overflow-hidden rounded-[var(--radius-md)] bg-black xl:col-start-1 xl:row-start-1"
        data-testid="cut-preview-picture"
      >
        <div className="relative max-w-full">
          <canvas
            ref={canvasRef}
            width={size.width}
            height={size.height}
            className="block h-auto max-h-[52vh] w-auto max-w-full xl:max-h-[var(--cut-monitor-height,max(13.75rem,min(calc(78dvh-25rem),calc(100dvh-36rem))))] [:fullscreen_&]:max-h-screen"
            style={
              pictureHeight
                ? ({ '--cut-monitor-height': `${pictureHeight}px` } as CSSProperties)
                : undefined
            }
            aria-label="The cut"
            data-testid="cut-preview-canvas"
            data-shape={shape}
          />
          {safeOn ? <SafeAreaGuides shape={shape} /> : null}
        </div>
        {captionsOn && subtitle ? (
          <p
            className={`pointer-events-none absolute inset-x-4 mx-auto w-fit max-w-[90%] whitespace-pre-line text-center ${SUBTITLE_LOOK_CLASS[subtitleStyle]}`}
            style={SUBTITLE_LOOK_STYLE[subtitleStyle]}
            data-testid="cut-preview-subtitle"
            data-style={subtitleStyle}
          >
            {subtitle}
          </p>
        ) : null}
        {building ? (
          <span
            className="absolute right-2 top-2 rounded bg-black/70 px-2 py-0.5 text-2xs text-white"
            role="status"
            data-testid="cut-preview-building"
          >
            {!loaded && loadProgress && loadProgress.total > 0
              ? `Loading ${loadProgress.done} of ${loadProgress.total} clips and pictures…`
              : loaded
                ? 'Updating…'
                : 'Building the cut…'}
          </span>
        ) : null}
      </div>
      {error && !loaded ? (
        <p className="type-caption col-span-full text-[var(--tint-danger-text)]" role="alert">
          {error}
        </p>
      ) : null}
      {/* The scrub bar on a row of its own, the full width of the monitor, with a tick where each
          shot starts and the shot under the playhead lightly tinted. */}
      <div className="relative col-span-full min-w-0" data-testid="cut-preview-scrub-row">
        <input
          type="range"
          min={0}
          max={total}
          step={0.05}
          value={Math.min(time, total)}
          disabled={!loaded}
          aria-label="Position in the cut"
          aria-valuetext={`${formatCutTime(time)} of ${formatCutTime(total)}`}
          className="block w-full accent-[var(--accent)]"
          data-testid="cut-preview-scrub"
          onChange={event => onSeek(Number(event.target.value))}
        />
        {loaded && total > 0 ? (
          // Inset by half the thumb, where the thumb's centre runs from and to.
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2 top-1/2 h-3.5 -translate-y-1/2"
            data-testid="cut-preview-scrub-marks"
          >
            {marks.active ? (
              <span
                className="absolute inset-y-0 rounded-sm bg-white/15"
                style={{
                  left: `${marks.active.from * 100}%`,
                  width: `${(marks.active.to - marks.active.from) * 100}%`,
                }}
              />
            ) : null}
            {marks.ticks.map((at, index) => (
              <span
                key={index}
                className="absolute inset-y-0 w-px -translate-x-1/2 bg-white/55"
                style={{ left: `${at * 100}%` }}
              />
            ))}
          </div>
        ) : null}
      </div>
      <div className="col-span-full flex min-w-0 flex-wrap items-center gap-2">
        <button
          type="button"
          className={transportButton}
          disabled={!loaded}
          aria-label="Previous shot (←)"
          title="Previous shot (←)"
          onClick={onPrev}
        >
          ⏮
        </button>
        <Button
          size="sm"
          // Filled, not the accent: the page's one accent button is Cut film (owner, 2026-12-11).
          variant="filled"
          disabled={!loaded}
          data-testid="cut-preview-play"
          title="Play / pause (Space)"
          onClick={playing ? onPause : onPlay}
        >
          {playing ? 'Pause' : 'Play'}
        </Button>
        <button
          type="button"
          className={transportButton}
          disabled={!loaded}
          aria-label="Next shot (→)"
          title="Next shot (→)"
          onClick={onNext}
        >
          ⏭
        </button>
        <span
          className="type-caption tabular-nums text-[var(--text-muted)]"
          data-testid="cut-preview-time"
          title={`Hours:minutes:seconds:frames, at ${FILM_FPS} frames a second — , and . step one frame`}
        >
          {formatCutTimecode(time)} / {formatCutTimecode(total)}
        </span>
        <CutLevelMeter playing={playing} />
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={captionsOn}
          title={
            captionsOn ? 'Hide the subtitles on the monitor' : 'Show the subtitles on the monitor'
          }
          data-testid="cut-preview-cc"
          onClick={() => setCaptionsOn(value => !value)}
        >
          CC
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={safeOn}
          title={
            shape === 'wide'
              ? 'Show the title-safe frame'
              : 'Show where Shorts, Reels and TikTok put their own buttons and captions'
          }
          data-testid="cut-preview-safe"
          onClick={() => setSafeOn(value => !value)}
        >
          Safe
        </Button>
        {onExportFrame ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={!loaded}
            title="Save the frame at the playhead as a PNG — full size, graded as you see it, no text"
            data-testid="cut-preview-frame"
            onClick={onExportFrame}
          >
            Frame
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={scopesOn}
          title="Waveform and vectorscope of the frame on the monitor — exposure and skin tones at a glance"
          data-testid="cut-preview-scopes"
          onClick={() => setScopesOn(value => !value)}
        >
          Scopes
        </Button>
        {onLoop ? (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={looping === true}
            disabled={!loaded}
            title="Loop the shot under the playhead"
            data-testid="cut-preview-loop"
            onClick={onLoop}
          >
            Loop
          </Button>
        ) : null}
        {shuttle ? (
          <span
            className="type-caption tabular-nums font-medium text-[var(--accent)]"
            role="status"
            aria-label={`Shuttle: ${shuttle.dir < 0 ? 'reverse' : 'forward'} at ${shuttle.speed}×`}
            title="J / L: faster each press · K stops"
            data-testid="cut-preview-shuttle"
          >
            {shuttle.dir < 0 ? '◀◀' : '▶▶'} {shuttle.speed}×
          </span>
        ) : null}
        {onRate ? (
          <select
            value={String(rate ?? 1)}
            aria-label="Playback speed"
            className="ui-select h-8 w-16 text-xs"
            data-testid="cut-preview-rate"
            onChange={event => onRate(Number(event.target.value))}
          >
            {[0.5, 1, 1.5, 2, 4].map(value => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          className={transportButton}
          disabled={!loaded}
          aria-label="Full screen"
          title="Full screen"
          data-testid="cut-preview-fullscreen"
          onClick={() => {
            const element = pictureRef.current;
            if (!element) return;
            if (document.fullscreenElement) void document.exitFullscreen();
            else void element.requestFullscreen?.().catch(() => undefined);
          }}
        >
          ⛶
        </button>
        {/* The film's shots and length, in the transport row: a line of its own pushed the
            timeline under the fold at 1440x900 (2026-12-11). */}
        {loaded ? (
          <span
            className="type-caption ml-auto min-w-0 truncate text-[var(--text-muted)]"
            data-testid="cut-preview-notes"
            title={loaded.notes.length ? loaded.notes.join(' · ') : undefined}
          >
            {loaded.timeline.items.filter(item => item.kind !== 'title').length} shots ·{' '}
            {formatCutTime(total)}
            {loaded.notes.length ? ` · ${loaded.notes.join(' · ')}` : ''}
          </span>
        ) : null}
        {extra ? (
          <span className={`${loaded ? '' : 'ml-auto '}flex items-center gap-1`}>{extra}</span>
        ) : null}
      </div>
      {loaded?.clipNotice ? (
        <p
          className="type-caption col-span-full min-w-0 text-[var(--tint-warning-text)]"
          role="status"
          data-testid="cut-preview-clip-notice"
        >
          {loaded.clipNotice}
        </p>
      ) : null}
      {raiseNote ? (
        <p
          className="type-caption col-span-full min-w-0 text-[var(--tint-warning-text)]"
          role="status"
          data-testid="cut-preview-raise-note"
        >
          {raiseNote}
        </p>
      ) : null}
      {scopesOn ? (
        <div className="col-span-full min-w-0 xl:col-[2] xl:row-start-1">
          <CutScopes canvasRef={canvasRef} time={time} playing={playing} />
        </div>
      ) : null}
      {timeline ? <div className="col-span-full min-w-0">{timeline}</div> : null}
    </div>
  );
}
