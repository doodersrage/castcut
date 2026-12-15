'use client';

/**
 * The picked shot's actions in Cut's Shots tab: one row of equal buttons (it wraps on a narrow
 * screen). An action that can't apply stays in place, greyed, and says why in a tooltip
 * (cut-picked-actions.ts, CutActionButton). Speed and Make longer open small menus. Generate a
 * shot's form opens below the row (CutGeneratePanel, `open` held by CutRoom).
 *
 * `role="group"`, not `toolbar`: a toolbar's ←/→ would fight Cut's own shot keys (useCutKeys).
 */

import ActionMenu, { ACTION_MENU_ITEM_CLASS } from '@/components/ui/ActionMenu';
import CutActionButton from '@/components/cut/CutActionButton';
import { cutHasShotAfter, cutPickedActionReasons } from '@/lib/film/cut-picked-actions';
import type { useCutRoom } from '@/hooks/useCutRoom';
import type { CutAudition } from '@/hooks/useCutAudition';

type CutRoomVm = ReturnType<typeof useCutRoom>;

const TOOL = 'ui-btn-secondary ui-btn-sm';

const SPEEDS = [
  { value: 0.5, label: '½× slow from here' },
  { value: 0.25, label: '¼× slow from here' },
  { value: 2, label: '2× fast from here' },
] as const;

const LONGER_BY = [4, 8, 15] as const;

export default function CutPickedToolbar({
  vm,
  audition,
  busy,
  activeKey,
  activeIsClip,
  splitAt,
  clipPoint,
  activeTakeCount,
  loadedKeys,
  loop,
  playing,
  generateOpen,
  onGenerateOpenChange,
}: {
  vm: CutRoomVm;
  audition: CutAudition;
  /** The cut is being assembled or checked. */
  busy: boolean;
  activeKey: string | null;
  activeIsClip: boolean;
  splitAt: { key: string; fileSec: number; endFileSec: number } | null;
  clipPoint: { key: string; fileSec: number } | null;
  activeTakeCount: number;
  /** The prepared cut's shot keys, in order (left-out shots are not in it). */
  loadedKeys: ReadonlyArray<string | null>;
  /** The monitor's loop range (an audition loops the shot and puts it back after). */
  loop: { from: number; to: number } | null;
  playing: boolean;
  generateOpen: boolean;
  onGenerateOpenChange: (open: boolean) => void;
}) {
  const bridgeKeys = new Set(
    vm.extras.filter(extra => extra.kind === 'bridge').map(extra => extra.key)
  );
  const reasons = cutPickedActionReasons({
    busy,
    activeKey,
    activeIsClip,
    canSplit: splitAt !== null,
    takeCount: activeTakeCount,
    hasShotAfter: cutHasShotAfter(loadedKeys, activeKey, key => bridgeKeys.has(key)),
    renderable: Boolean(
      activeKey && vm.shots.find(shot => shot.key === activeKey)?.entryId?.trim()
    ),
  });

  return (
    <div
      className="flex flex-wrap items-center gap-1 rounded-[var(--radius-md)] border border-[var(--border-subtle)] px-2 py-1"
      role="group"
      aria-label="The picked shot"
      data-testid="cut-picked-tools"
    >
      <span className="type-overline mr-1 text-[var(--text-muted)]">Picked shot</span>
      <CutActionButton
        size="sm"
        variant="secondary"
        reason={reasons.tryTakes}
        aria-pressed={audition.key !== null && audition.key === activeKey}
        data-testid="cut-try-takes"
        title="Try the shot’s other takes in place, looping it with a second either side (T, Shift+T); Enter keeps one, Esc goes back"
        onClick={() => activeKey && audition.step(activeKey, 1, { loop, playing })}
      >
        Try takes
      </CutActionButton>
      <CutActionButton
        size="sm"
        variant="secondary"
        reason={reasons.newTake}
        disabled={vm.takeBusy !== null}
        data-testid="cut-new-take"
        title="Render the picked shot again with a new seed; the new take takes its place when ready (Ctrl+Z / Remove brings the old one back)"
        onClick={() => activeKey && void vm.newTake(activeKey)}
      >
        {vm.takeBusy ? 'Queueing…' : 'New take'}
      </CutActionButton>
      <CutActionButton
        size="sm"
        variant="secondary"
        reason={reasons.duplicate}
        data-testid="cut-duplicate"
        title="The shot under the playhead again, right after it"
        onClick={() => activeKey && vm.duplicate(activeKey)}
      >
        Duplicate
      </CutActionButton>
      <CutActionButton
        size="sm"
        variant="secondary"
        reason={reasons.bridge}
        disabled={vm.bridgeBusy !== null}
        data-testid="cut-bridge"
        title="Render a short clip that moves from the end of this shot into the next one, instead of a cut or a fade (a few minutes)"
        onClick={() => activeKey && void vm.bridge(activeKey)}
      >
        {vm.bridgeBusy ? 'Preparing bridge…' : 'Bridge to next'}
      </CutActionButton>
      <CutActionButton
        size="sm"
        variant="secondary"
        reason={reasons.split}
        data-testid="cut-split"
        title="Cut the clip under the playhead in two, where the playhead is"
        onClick={() => splitAt && vm.split(splitAt.key, splitAt.fileSec)}
      >
        Split at playhead
      </CutActionButton>
      {reasons.speed || !splitAt ? (
        <CutActionButton
          size="sm"
          variant="secondary"
          reason={reasons.speed}
          data-testid="cut-ramp"
        >
          Speed…
        </CutActionButton>
      ) : (
        <ActionMenu
          portal
          align="left"
          caret={false}
          label="Speed…"
          triggerTestId="cut-ramp"
          panelTestId="cut-ramp-menu"
          summaryClassName={TOOL}
        >
          <p
            aria-hidden="true"
            className="type-caption max-w-[16rem] px-2 py-1 text-[var(--text-muted)]"
          >
            A speed ramp: from the playhead the clip eases over a second into another speed — slowed
            (smooth slow motion) or sped up — and plays on at it.
          </p>
          {SPEEDS.map(speed => (
            <button
              key={speed.value}
              type="button"
              role="menuitem"
              className={ACTION_MENU_ITEM_CLASS}
              data-testid={`cut-ramp-${speed.value}`}
              onClick={() => vm.ramp(splitAt.key, splitAt.fileSec, splitAt.endFileSec, speed.value)}
            >
              {speed.label}
            </button>
          ))}
        </ActionMenu>
      )}
      <CutActionButton
        size="sm"
        variant="secondary"
        reason={reasons.freeze}
        disabled={vm.freezeBusy}
        data-testid="cut-freeze"
        title="Hold the clip's frame under the playhead as a still for 2 s, right after the clip (F)"
        onClick={() => clipPoint && void vm.freezeFrame(clipPoint.key, clipPoint.fileSec)}
      >
        {vm.freezeBusy ? 'Freezing…' : 'Freeze frame'}
      </CutActionButton>
      {reasons.extend || vm.extendBusy !== null || !activeKey ? (
        <CutActionButton
          size="sm"
          variant="secondary"
          reason={reasons.extend}
          disabled={vm.extendBusy !== null}
          data-testid="cut-extend"
        >
          {vm.extendBusy ? 'Starting…' : 'Make longer…'}
        </CutActionButton>
      ) : (
        <ActionMenu
          portal
          align="left"
          caret={false}
          label="Make longer…"
          triggerTestId="cut-extend"
          panelTestId="cut-extend-menu"
          summaryClassName={TOOL}
        >
          <p
            aria-hidden="true"
            className="type-caption max-w-[16rem] px-2 py-1 text-[var(--text-muted)]"
          >
            Carry the picked clip on in the same shot (a few minutes); the longer clip takes its
            place when ready.
          </p>
          {LONGER_BY.map(by => (
            <button
              key={by}
              type="button"
              role="menuitem"
              className={ACTION_MENU_ITEM_CLASS}
              data-testid={`cut-extend-${by}`}
              onClick={() => void vm.extendClip(activeKey, by)}
            >
              +{by} s
            </button>
          ))}
        </ActionMenu>
      )}
      <CutActionButton
        size="sm"
        variant="secondary"
        reason={reasons.generate}
        disabled={vm.generateBusy}
        aria-expanded={generateOpen}
        data-testid="cut-generate"
        title="A missing shot or B-roll from words, rendered in this film's shape and placed after the picked shot"
        onClick={() => onGenerateOpenChange(!generateOpen)}
      >
        Generate a shot…
      </CutActionButton>
    </div>
  );
}
