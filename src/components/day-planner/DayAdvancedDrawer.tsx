'use client';

import { UI_LABELS } from '@/lib/app/ui-labels';
import CastcutNodesHint from '@/components/CastcutNodesHint';
import DayPosePackPicker from '@/components/day-planner/DayPosePackPicker';
import { ChipButton, FieldLabel, SwitchButton, TextArea } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/ToolPageShell';
import { usePlayChecksReadiness } from '@/hooks/usePlayChecksReadiness';
import type { DayRenderQuality } from '@/lib/day/quality-preset';
import {
  isDayAdultMood,
  type DayIntimateMix,
  type DayMoodSetting,
  type DaySlot,
} from '@/lib/day/planner';
import { summarizePlayChecks } from '@/lib/play/checks-readiness';
import { POSE_MISS_MAY_ACT } from '@/lib/pose/score';

export type DayQualitySwitches = {
  /** Default on — loosen the plate's grip on stance when the beat needs a different body. */
  posePriority: boolean;
  onPosePriorityChange: (next: boolean) => void;
  identityBoost: boolean;
  onIdentityBoostChange: (next: boolean) => void;
  faceFinish: boolean;
  onFaceFinishChange: (next: boolean) => void;
  /** Check (and repair) the Cast's glasses / tattoos on each solo still. */
  checkMarks?: boolean;
  onCheckMarksChange?: (next: boolean) => void;
  /** Widen each still to 16:9 before it is animated or cut (film-widen-client.ts). */
  widescreenFilm?: boolean;
  onWidescreenFilmChange?: (next: boolean) => void;
  wideStills?: boolean;
  onWideStillsChange?: (next: boolean) => void;
  autoReviewStills: boolean;
  onAutoReviewStillsChange: (next: boolean) => void;
  redoPoseMisses: boolean;
  onRedoPoseMissesChange: (next: boolean) => void;
  /** Redo a pose miss once (opt-in; without it a miss is only flagged). */
  poseMissRedo?: boolean;
  onPoseMissRedoChange?: (next: boolean) => void;
  bestOfTwoHardPoses: boolean;
  onBestOfTwoHardPosesChange: (next: boolean) => void;
  bestEnginePerPose: boolean;
  onBestEnginePerPoseChange: (next: boolean) => void;
};

export type DayQualityStatusProps = {
  /** Face finish switch (its status line shows whenever the pass reports — Anatomy finish too). */
  faceFinish: boolean;
  autoReviewStills: boolean;
  redoPoseMisses: boolean;
  bestOfTwoHardPoses: boolean;
  /** Latest Face finish line (running / applied / skipped / paused). */
  faceFinishStatus?: string | null;
  /** Latest marks check line (useDayStillAfterChecks). */
  afterChecksStatus?: string | null;
  /** Latest quality-gate line (reviewing / passed / requeueing / paused). */
  qualityStatus?: string | null;
  /** Latest pose-redo line (checking / matched / redoing). */
  poseRedoStatus?: string | null;
  /** Latest best-of-two line (checking / second take / kept). */
  bestOfTwoStatus?: string | null;
  /** Two takes, you pick (intimate stills): the count that orders the two takes on the card. */
  twoTakesIntimate?: boolean;
  /** Latest two-takes count line (counting / which take is first / off). */
  twoTakesOrderStatus?: string | null;
};

/**
 * What the checks are doing right now — live lines that stay visible under the plan bar whether
 * or not the Advanced drawer is open.
 */
export function DayQualityStatusLines({
  autoReviewStills,
  redoPoseMisses,
  bestOfTwoHardPoses,
  faceFinishStatus = null,
  afterChecksStatus = null,
  qualityStatus = null,
  poseRedoStatus = null,
  bestOfTwoStatus = null,
  twoTakesIntimate = false,
  twoTakesOrderStatus = null,
}: DayQualityStatusProps) {
  const lines: Array<{ id: string; text: string; live?: boolean }> = [];
  // The pass reports only while it runs (Face finish, or Anatomy finish on its own).
  if (faceFinishStatus) {
    lines.push({ id: 'day-face-finish-status', text: faceFinishStatus });
  }
  if (afterChecksStatus) {
    lines.push({ id: 'day-marks-check-status', text: afterChecksStatus, live: true });
  }
  if (autoReviewStills && qualityStatus) {
    lines.push({ id: 'day-quality-status', text: qualityStatus, live: true });
  }
  if (redoPoseMisses && !autoReviewStills && poseRedoStatus) {
    lines.push({ id: 'day-pose-redo-status', text: poseRedoStatus, live: true });
  }
  if (bestOfTwoHardPoses && !autoReviewStills && bestOfTwoStatus) {
    lines.push({ id: 'day-best-of-two-status', text: bestOfTwoStatus, live: true });
  }
  if (twoTakesIntimate && twoTakesOrderStatus) {
    lines.push({ id: 'day-two-takes-order-status', text: twoTakesOrderStatus, live: true });
  }
  if (lines.length === 0) return null;
  return (
    <div className="space-y-0.5">
      {lines.map(line => (
        <p
          key={line.id}
          className="type-caption text-[var(--text-muted)]"
          role={line.live ? 'status' : undefined}
          data-testid={line.id}
        >
          {line.text}
        </p>
      ))}
    </div>
  );
}

export type DayAdvancedDrawerProps = DayQualitySwitches & {
  id: string;
  busy?: boolean;
  renderQuality: DayRenderQuality;
  onRenderQualityChange: (next: DayRenderQuality) => void;
  /** Pose pack: poses the whole Day from a theme. */
  slots: DaySlot[];
  dayMood: DayMoodSetting;
  intimateEnabled: boolean;
  intimateMix: DayIntimateMix;
  allowCompanions: boolean;
  model?: string | null;
  onSlotsChange: (next: DaySlot[]) => void;
  notes: string;
  onNotesChange: (next: string) => void;
  /**
   * Two takes for intimate stills (day-two-takes.ts) — shown only on an Intimate Day;
   * separate from the Quality preset and off by default.
   */
  twoTakesIntimate?: boolean;
  onTwoTakesIntimateChange?: (next: boolean) => void;
  className?: string;
};

/**
 * What the Quality preset means on this engine, switch by switch — the seven check switches
 * with their hints, the render quality by hand, the pose pack and the Day notes. Changing a
 * switch here turns the preset into Custom.
 */
export default function DayAdvancedDrawer({
  id,
  busy = false,
  renderQuality,
  onRenderQualityChange,
  posePriority,
  onPosePriorityChange,
  identityBoost,
  onIdentityBoostChange,
  faceFinish,
  onFaceFinishChange,
  checkMarks,
  onCheckMarksChange,
  widescreenFilm,
  onWidescreenFilmChange,
  wideStills,
  onWideStillsChange,
  autoReviewStills,
  onAutoReviewStillsChange,
  redoPoseMisses,
  onRedoPoseMissesChange,
  poseMissRedo,
  onPoseMissRedoChange,
  bestOfTwoHardPoses,
  onBestOfTwoHardPosesChange,
  bestEnginePerPose,
  onBestEnginePerPoseChange,
  slots,
  dayMood,
  intimateEnabled,
  intimateMix,
  allowCompanions,
  model,
  onSlotsChange,
  notes,
  onNotesChange,
  twoTakesIntimate = false,
  onTwoTakesIntimateChange,
  className = '',
}: DayAdvancedDrawerProps) {
  const intimateDay = intimateEnabled && isDayAdultMood(dayMood);
  // What Auto-review can measure on this setup (DWPose / FaceAnalysis installed in ComfyUI).
  const checksOn = autoReviewStills || redoPoseMisses || bestOfTwoHardPoses;
  const { readiness } = usePlayChecksReadiness(undefined, { enabled: checksOn });
  const checksLine = summarizePlayChecks(readiness);
  const label = 'type-caption w-16 shrink-0 text-[var(--text-muted)]';

  return (
    <div
      id={id}
      className={`space-y-3 rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-3 ${className}`.trim()}
      data-testid="day-advanced-drawer"
    >
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1"
        role="group"
        aria-label="Render quality"
      >
        <span className={label}>Render</span>
        <ChipButton
          active={renderQuality === 'good'}
          disabled={busy}
          title="Everyday keepers — stronger sampler, medium or larger canvas."
          data-testid="day-render-quality-good"
          onClick={() => onRenderQualityChange('good')}
        >
          Good
        </ChipButton>
        <ChipButton
          active={renderQuality === 'best'}
          disabled={busy}
          title="Full sampler, largest canvas, and extra polish."
          data-testid="day-render-quality-best"
          onClick={() => onRenderQualityChange('best')}
        >
          Best
        </ChipButton>
        <span className="type-caption text-[var(--text-muted)]">
          The Engine&rsquo;s quality for Short stills — set by the Quality preset.
        </span>
      </div>
      <div
        className="flex flex-wrap items-start gap-x-2 gap-y-1"
        role="group"
        aria-label="Short options"
        data-testid="day-options"
      >
        <span className={`${label} pt-1.5`}>{UI_LABELS.advancedChecks}</span>
        <div className="flex min-w-0 flex-1 flex-wrap gap-x-2 gap-y-1">
          <SwitchButton
            checked={posePriority}
            disabled={busy}
            data-testid="day-pose-priority"
            title="Let the beat's pose win over the plate's stance (Qwen Edit 2511 copies Image 1 otherwise). Turn off if faces drift. Not part of the Quality preset."
            onChange={onPosePriorityChange}
          >
            Pose over plate
          </SwitchButton>
          <SwitchButton
            checked={identityBoost}
            disabled={busy}
            data-testid="day-identity-boost"
            title="Walking, dancing and leaning stills also look at the full plate for the face. Closer likeness, but now and then a second person or the plate's outfit sneaks in — best with Auto-review stills on."
            onChange={onIdentityBoostChange}
          >
            Face boost
          </SwitchButton>
          <SwitchButton
            checked={faceFinish}
            disabled={busy}
            data-testid="day-face-finish"
            title="After each still lands, re-render just the lead's face against the Cast face crop (on a two-person still only the lead's face, kept only when it comes out closer) — sharper eyes and a closer likeness on small full-body faces. Works on any engine's stills (uses Qwen Edit 2511 or Klein 9B Distilled); adds a few seconds per still."
            onChange={onFaceFinishChange}
          >
            Face finish
          </SwitchButton>
          {onCheckMarksChange ? (
            <SwitchButton
              checked={checkMarks !== false}
              disabled={busy}
              data-testid="day-check-marks"
              title="When the Cast has glasses or a tattoo (Cast → Marks), look at each solo still and repair a missing or extra one with a short Edit 2511 pass (needs a vision model)."
              onChange={onCheckMarksChange}
            >
              Check marks
            </SwitchButton>
          ) : null}
          {onWidescreenFilmChange ? (
            <SwitchButton
              checked={widescreenFilm === true}
              disabled={busy}
              data-testid="day-widescreen-film"
              title="Each still is widened to 16:9 before its clip is made (and before a widescreen cut), by continuing the scene to the sides — no black bars. One Edit 2511 pass per still, about 40 s."
              onChange={onWidescreenFilmChange}
            >
              Widescreen film
            </SwitchButton>
          ) : null}
          {onWideStillsChange ? (
            // 16:9 unless Portrait is picked: a widescreen cut uses a wide still as it is, and two
            // people sit across the frame. Portrait keeps more of the picture on one person's face.
            <div
              className="flex items-center gap-2"
              data-testid="day-wide-stills"
              title="16:9: each still shot wide to begin with (the pose drawn wide too), used by a widescreen cut as it is. Portrait: a tall still — more of the picture on one person; widened after for a widescreen cut."
            >
              <span className="type-caption text-[var(--text-muted)]">Frame</span>
              <SegmentedControl<'wide' | 'portrait'>
                aria-label="Frame"
                value={wideStills === false ? 'portrait' : 'wide'}
                onChange={next => {
                  if (!busy) onWideStillsChange(next === 'wide');
                }}
                options={[
                  { value: 'wide', label: '16:9', testId: 'day-frame-wide' },
                  { value: 'portrait', label: 'Portrait', testId: 'day-frame-portrait' },
                ]}
              />
            </div>
          ) : null}
          <SwitchButton
            checked={autoReviewStills}
            disabled={busy}
            data-testid="day-auto-review"
            title="Vision-check each finished still and requeue broken faces, hands, or outfits (needs a vision model)"
            onChange={onAutoReviewStillsChange}
          >
            {UI_LABELS.autoReviewStills}
          </SwitchButton>
          <SwitchButton
            checked={redoPoseMisses}
            disabled={busy}
            data-testid="day-redo-pose-misses"
            title={
              autoReviewStills
                ? 'Auto-review is on and checks the pose itself — this takes over when Auto-review is off.'
                : "Read each finished still's pose back (DWPose) and flag a still that missed its pose guide for a look. A still that looks computer-made is redone once."
            }
            onChange={onRedoPoseMissesChange}
          >
            {UI_LABELS.checkPoses}
          </SwitchButton>
          {onPoseMissRedoChange ? (
            <SwitchButton
              checked={poseMissRedo === true}
              disabled={busy || !POSE_MISS_MAY_ACT || (!redoPoseMisses && !autoReviewStills)}
              data-testid="day-pose-miss-redo"
              title={
                POSE_MISS_MAY_ACT
                  ? 'Queue a still that missed its pose once more, with the pose spelled out (Auto-review rerolls it). Off by default: the pose check was right on fewer than half of the misses it found in review, so a miss is only flagged.'
                  : 'Paused: in its last test most of the misses the pose check found were stills that were fine. A miss is flagged for a look, never redone. Your choice is kept for when this comes back.'
              }
              onChange={onPoseMissRedoChange}
            >
              Redo a pose miss
            </SwitchButton>
          ) : null}
          <SwitchButton
            checked={bestOfTwoHardPoses}
            disabled={busy}
            data-testid="day-best-of-two"
            title={
              autoReviewStills
                ? 'Auto-review is on and checks each still itself — this takes over when Auto-review is off.'
                : 'Lying, kneeling, floor, climbing and bending stills get a second take with a new seed; the one whose limbs read closer to the guide (DWPose) is kept and the other shown beside it. Never more than two.'
            }
            onChange={onBestOfTwoHardPosesChange}
          >
            Best of two for hard poses
          </SwitchButton>
          <SwitchButton
            checked={bestEnginePerPose}
            disabled={busy}
            data-testid="day-best-engine-per-pose"
            title="One-person stills whose pose your engine keeps missing on the pose report card (right at most half the time) render on another installed engine that got it right every time — that still only. The card says when it happens. Also sends the stills your engine draws badly to Rapid AIO NSFW: sex-pose duos on Qwen-Image 2.1, nude stills on Edit 2511. Off: every still renders on your engine."
            onChange={onBestEnginePerPoseChange}
          >
            {UI_LABELS.bestEnginePerPose}
          </SwitchButton>
        </div>
      </div>
      {intimateDay && onTwoTakesIntimateChange ? (
        <div
          className="flex flex-wrap items-start gap-x-2 gap-y-1"
          role="group"
          aria-label="Intimate stills"
          data-testid="day-two-takes-row"
        >
          <span className={`${label} pt-1.5`}>Intimate</span>
          <div className="min-w-0 flex-1 space-y-1">
            <SwitchButton
              checked={twoTakesIntimate}
              disabled={busy}
              data-testid="day-two-takes-intimate"
              title="Each Intimate still (Playful too) is queued twice back to back — the same words, two seeds. When both land the card shows them side by side: keep the one that looks right, the other stays beside it. Not part of the Quality preset."
              onChange={onTwoTakesIntimateChange}
            >
              Two takes, you pick
            </SwitchButton>
            {twoTakesIntimate ? (
              <p className="type-caption text-[var(--text-muted)]" data-testid="day-two-takes-hint">
                Two renders per intimate still. Best of two and pose redos leave these to you; the
                take that counted fewer oddities (faces, hands, limbs) is shown first, as a hint.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {!posePriority ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid="day-pose-priority-hint">
          Pose over plate is off — stills will follow the plate&rsquo;s stance more closely.
        </p>
      ) : null}
      {identityBoost && !autoReviewStills ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid="day-identity-boost-hint">
          Face boost is on — turn on Auto-review stills so the odd extra person or borrowed outfit
          gets rerolled.
        </p>
      ) : null}
      {checksOn && checksLine ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid="day-play-checks">
          {checksLine}
        </p>
      ) : null}
      {POSE_MISS_MAY_ACT && bestOfTwoHardPoses && !autoReviewStills ? (
        <CastcutNodesHint testId="day-best-of-two-castcut-hint">
          Best of two runs as two jobs here — with the Castcut nodes both takes render in one job.
        </CastcutNodesHint>
      ) : null}
      <DayPosePackPicker
        slots={slots}
        dayMood={dayMood}
        intimateEnabled={intimateEnabled}
        intimateMix={intimateMix}
        allowCompanions={allowCompanions}
        model={model}
        busy={busy}
        onSlotsChange={onSlotsChange}
      />
      <label className="block space-y-1.5">
        <FieldLabel>Short notes</FieldLabel>
        <TextArea
          rows={2}
          value={notes}
          data-testid="day-notes"
          placeholder="e.g. cozy autumn day, light rain in the evening"
          onChange={event => onNotesChange(event.target.value)}
        />
      </label>
    </div>
  );
}
