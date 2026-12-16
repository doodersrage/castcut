'use client';

import {
  shortSwitchAskLine,
  type SceneSwitches,
  type ShortSceneSwitch,
} from '@/lib/day/short-scene-switches';

/**
 * Short's one-time ask (settings-parity B2, short-scene-switches.ts): a switch Short and Scene
 * set differently, now that Short's switches live with Scene's. Neither wins silently: Short's
 * own takes keep Short's value, runs keep Scene's, until you pick. The layout follows the board's
 * "Different from the short · Use the short's" line (DaySlotEditor).
 */
export function ShortSceneSwitchesAsk({
  asks,
  day,
  scene,
  busy,
  onPick,
}: {
  asks: readonly ShortSceneSwitch[];
  day: Partial<Record<ShortSceneSwitch, unknown>>;
  scene: SceneSwitches | null;
  busy?: boolean;
  onPick: (keys: readonly ShortSceneSwitch[], keep: 'short' | 'scene') => void;
}) {
  if (!asks.length || !scene) return null;
  const pick = (keys: readonly ShortSceneSwitch[], testId: string) => (
    <>
      <button
        type="button"
        className="ui-text-link"
        disabled={busy}
        data-testid={`${testId}-keep-short`}
        onClick={() => onPick(keys, 'short')}
      >
        Keep Short&apos;s
      </button>
      <span aria-hidden>·</span>
      <button
        type="button"
        className="ui-text-link"
        disabled={busy}
        data-testid={`${testId}-use-scene`}
        onClick={() => onPick(keys, 'scene')}
      >
        Use Scene&apos;s
      </button>
    </>
  );
  return (
    <div
      className="mb-3 space-y-1 rounded-md border border-[var(--border-subtle)] p-2"
      role="group"
      aria-label="Settings Short and Scene set differently"
      data-testid="short-scene-switches-ask"
    >
      <p className="type-caption">
        Short and Scene now share these settings, and they were set differently. Until you pick,
        Short&apos;s own takes use Short&apos;s and runs (Make the short too) use Scene&apos;s.
      </p>
      <ul className="space-y-0.5">
        {asks.map(key => (
          <li
            key={key}
            className="type-caption flex flex-wrap items-center gap-x-1 text-[var(--text-muted)]"
            data-testid={`short-scene-switch-${key}`}
          >
            <span>{shortSwitchAskLine(key, day, scene)} ·</span>
            {pick([key], `short-scene-switch-${key}`)}
          </li>
        ))}
      </ul>
      {asks.length > 1 ? (
        <p
          className="type-caption flex flex-wrap items-center gap-x-1 text-[var(--text-muted)]"
          data-testid="short-scene-switches-all"
        >
          <span>All {asks.length} ·</span>
          {pick(asks, 'short-scene-switches-all')}
        </p>
      ) : null}
    </div>
  );
}
