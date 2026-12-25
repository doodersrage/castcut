'use client';

import { useState } from 'react';
import { CardAction } from '@/components/ui/clickables';
import {
  SHORT_SCENE_SWITCHES,
  shortSwitchAskLine,
  shortSwitchUsed,
  shortSwitchValueText,
  type SceneSwitches,
  type ShortSceneSwitch,
} from '@/lib/day/short-scene-switches';

/**
 * Short's one-time ask (settings-parity B2, short-scene-switches.ts): a setting Short and Scene
 * use differently, now that Short's switches live with Scene's. Neither wins silently: takes made
 * on Short use Short's, runs use Scene's, until you pick. Each row's text wraps (the notes in full,
 * each side on its own line), its two actions on their own line under it (row actions: CardAction, the clickable rule's line 4).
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
  /** The pick being saved, for these asks (a changed ask list ends it). */
  const [saving, setSaving] = useState<string | null>(null);
  const asked = asks.join(',');
  if (!asks.length || !scene) return null;
  const actions = (keys: readonly ShortSceneSwitch[], testId: string) => (
    <div className="flex flex-wrap gap-x-2">
      {(['short', 'scene'] as const).map(keep => (
        <CardAction
          key={keep}
          label={keep === 'short' ? "Keep Short's" : "Use Scene's"}
          testId={`${testId}-${keep === 'short' ? 'keep-short' : 'use-scene'}`}
          busy={busy}
          loading={saving === `${asked}|${testId}:${keep}`}
          onClick={() => {
            setSaving(`${asked}|${testId}:${keep}`);
            onPick(keys, keep);
          }}
        />
      ))}
    </div>
  );
  return (
    <div
      className="mb-3 space-y-2 rounded-md border border-[var(--border-subtle)] p-2"
      role="group"
      aria-label="Settings Short and Scene set differently"
      data-testid="short-scene-switches-ask"
    >
      <p className="type-caption">
        Short and Scene now share these settings, but they were set differently. Pick which to keep.
        Until you do, takes made on Short use Short&apos;s setting, and runs, including Make the
        short, use Scene&apos;s.
      </p>
      <ul className="space-y-1.5">
        {asks.map(key => (
          <li key={key} data-testid={`short-scene-switch-${key}`}>
            {key === 'notes' ? (
              // The notes in full: the label, then each side's on its own wrapping line.
              <div className="type-caption whitespace-pre-wrap break-words text-[var(--text-muted)]">
                <p>{SHORT_SCENE_SWITCHES.notes}</p>
                <p>Short: {shortSwitchValueText('notes', shortSwitchUsed('notes', day))}</p>
                <p>Scene: {shortSwitchValueText('notes', shortSwitchUsed('notes', scene))}</p>
              </div>
            ) : (
              <p className="type-caption break-words text-[var(--text-muted)]">
                {shortSwitchAskLine(key, day, scene)}
              </p>
            )}
            {actions([key], `short-scene-switch-${key}`)}
          </li>
        ))}
      </ul>
      {asks.length > 1 ? (
        <div data-testid="short-scene-switches-all">
          <p className="type-caption text-[var(--text-muted)]">All {asks.length} settings</p>
          {actions(asks, 'short-scene-switches-all')}
        </div>
      ) : null}
    </div>
  );
}
