'use client';

import { shotLineInScene } from '@/lib/day/script-edit';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DangerAction } from '@/components/ui/clickables';
import { confirmLoss, loseWithUndo } from '@/components/ui/confirm-loss';
import {
  MADE_SHOT_REMOVE_QUESTION,
  plannedShotRemoveLoss,
  removePlannedShotAt,
  restorePlannedShotAt,
} from '@/lib/day/script-loss';
import type { ContinuityFinding } from '@/lib/checks/findings';
import type { FindingDecision, FindingDecisionKind } from '@/lib/checks/finding-decisions';
import type { SavedScene } from '@/lib/day/scenes';
import {
  addedShot,
  draftShots,
  mergedShot,
  movedShot,
  splitShot,
  SHOT_FRAMING_LABELS,
  SHOT_PURPOSE_LABELS,
  SHOT_PURPOSES,
  SHOTS_PER_SCENE,
  shotLabel,
  type PlannedShot,
  type ShotPriority,
  type ShotPurpose,
} from '@/lib/day/script-shots';
import type { CameraShot } from '@/lib/pose/camera-shot';
import StoryStillsFold from '@/components/day-planner/StoryStillsFold';
import type { StoryStillsView } from '@/hooks/day-planner/useStoryStills';
import type { ScriptScene } from '@/lib/script/parse';

const FIELD =
  'rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5 text-sm';

/** Where a planned shot is in production: its Scene, and whether that has a take or a keeper. */
function shotStatus(shot: PlannedShot, scenes: readonly SavedScene[]) {
  const scene = shot.madeSceneId ? scenes.find(entry => entry.id === shot.madeSceneId) : undefined;
  if (!scene) return { scene, label: 'Planned', tone: 'text-[var(--text-muted)]' };
  if (scene.keptTakeId) return { scene, label: 'Kept take', tone: 'ui-status-success' };
  if (scene.takes.length) {
    return {
      scene,
      label: `${scene.takes.length} take${scene.takes.length === 1 ? '' : 's'}`,
      tone: '',
    };
  }
  return { scene, label: 'Shot made', tone: '' };
}

/**
 * A script scene's shot list (M3 S4): draft it, edit each shot (purpose, framing, what happens,
 * length, priority), move, split, merge, add or remove shots (M9 T2: ids stay put, so a reimport
 * and the Scenes made from them still match), and Make it a Scene — or open the Scene it is.
 */
export default function SceneScriptShots({
  scene,
  sceneIndex,
  shots,
  scenes,
  onShots,
  masterMark,
  onMake,
  onOpenScene,
  coverage,
  findings = [],
  onFixNote,
  fixingNote,
  onDecide,
  orphans = false,
  scriptShots,
  onPrepareRun,
  onDraftWithLlm,
  storyStills,
}: {
  scene: ScriptScene;
  sceneIndex: number;
  /** This script scene's shots. */
  shots: readonly PlannedShot[];
  /** Every shot of the script (a split's new id is one none of them has). */
  scriptShots?: readonly PlannedShot[];
  /** The Cast's Scenes, to show what each shot became. */
  scenes: readonly SavedScene[];
  onShots: (next: PlannedShot[]) => void;
  /** A covered scene's master, or a shot cut from it (scene-cost.ts scriptMasterMarks). */
  masterMark?: (shotId: string) => 'master' | 'cut' | undefined;
  onMake: (shot: PlannedShot, shotIndex: number) => void;
  onOpenScene: (sceneId: string) => void;
  /** "5 planned · 3 made · 1 kept · 1 in the Cut" (S5). */
  coverage?: string;
  /** What looks missing from its coverage, with your decision about each (S5). */
  findings?: ReadonlyArray<{ finding: ContinuityFinding; decision?: FindingDecision }>;
  onDecide?: (id: string, kind: FindingDecisionKind | null) => void;
  /** A script note fixed by the LLM (a revision of this scene, reviewed before it's used). */
  onFixNote?: (finding: ContinuityFinding) => void;
  /** The note being fixed now. */
  fixingNote?: string | null;
  /** Shots of scenes no longer in the script (S6): shown and removable, not drafted or made. */
  orphans?: boolean;
  /** Prepare a run over this scene's shots alone (nothing renders yet). */
  onPrepareRun?: () => void;
  /** The LLM's shot list for this scene (rejects with why). */
  onDraftWithLlm?: () => Promise<PlannedShot[]>;
  /** Story stills beside their shots (story-stills.ts). */
  storyStills?: StoryStillsView;
}) {
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const number = scene.number ?? String(sceneIndex + 1);
  const change = (id: string, patch: Partial<PlannedShot>) =>
    onShots(shots.map(shot => (shot.id === id ? { ...shot, ...patch } : shot)));
  const shotsRef = useRef(shots);
  useEffect(() => {
    shotsRef.current = shots;
  }, [shots]);
  const remove = async (shot: PlannedShot, made: boolean, label: string) => {
    if (made) {
      if (!(await confirmLoss(MADE_SHOT_REMOVE_QUESTION))) return;
      onShots(removePlannedShotAt(shotsRef.current, shot.id).next);
      return;
    }
    const { index } = removePlannedShotAt(shotsRef.current, shot.id);
    if (index < 0) return;
    void loseWithUndo({
      act: () => onShots(removePlannedShotAt(shotsRef.current, shot.id).next),
      undo: () => onShots(restorePlannedShotAt(shotsRef.current, shot, index)),
      ...plannedShotRemoveLoss(label),
    });
  };
  const seconds = shots.reduce((sum, shot) => sum + shot.seconds, 0);
  const [refused, setRefused] = useState<{ id: string; why: string } | null>(null);
  const merge = (id: string) => {
    const result = mergedShot(shots, id);
    if ('refused' in result) setRefused({ id, why: result.refused });
    else {
      setRefused(null);
      onShots(result.shots);
    }
  };

  if (orphans) {
    // Read-only: their scene is gone from the script, so they can only be opened or let go.
    return (
      <ol className="space-y-1">
        {shots.map(shot => {
          const status = shotStatus(shot, scenes);
          return (
            <li
              key={shot.id}
              className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--bg-muted)] px-2 py-1 text-sm"
              data-testid={`script-orphan-${shot.id}`}
              data-status={status.scene ? 'made' : 'planned'}
            >
              <span className="font-mono text-xs">{shot.id}</span>
              <span className="min-w-0 flex-1">
                {SHOT_PURPOSE_LABELS[shot.purpose]}
                {shot.line
                  ? ` — ${shot.speaker}: “${shot.line}”`
                  : shot.action
                    ? ` — ${shot.action}`
                    : ''}
              </span>
              <span className={`type-caption ${status.tone}`}>{status.label}</span>
              {status.scene ? (
                <Button size="sm" variant="ghost" onClick={() => onOpenScene(status.scene!.id)}>
                  Open shot
                </Button>
              ) : null}
              <DangerAction
                // Made shots ask via confirmLoss; unmade shots act with Undo via loseWithUndo.
                confirm={null}
                aria-label={`Remove shot ${shot.id}`}
                testId={`script-orphan-remove-${shot.id}`}
                onClick={() => void remove(shot, Boolean(status.scene), shot.id)}
              >
                Remove
              </DangerAction>
              {status.scene?.storyStills?.length && storyStills ? (
                <div className="w-full">
                  <StoryStillsFold scene={status.scene} view={storyStills} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <div
      className="mt-2 space-y-1 border-t border-[var(--border-subtle)] pt-2"
      data-testid={`script-shots-${scene.id}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h5 className="type-caption font-medium">Shots</h5>
        {shots.length ? (
          <span className="type-caption text-[var(--text-muted)]">
            about {seconds}s
            {coverage ? (
              <span data-testid={`script-coverage-${scene.id}`}> · {coverage}</span>
            ) : null}
          </span>
        ) : (
          <>
            <Button
              size="sm"
              variant="secondary"
              data-testid={`script-shots-draft-${scene.id}`}
              onClick={() => onShots(draftShots(scene))}
            >
              Draft shots
            </Button>
            {onDraftWithLlm ? (
              <Button
                size="sm"
                variant="ghost"
                loading={drafting}
                loadingLabel="Drafting"
                title="The LLM plans the coverage as a director would — where a wide, an insert or a reaction tells it best; you edit it as any draft"
                data-testid={`script-shots-draft-llm-${scene.id}`}
                onClick={() => {
                  setDrafting(true);
                  setDraftError(null);
                  void onDraftWithLlm()
                    .then(next => onShots(next))
                    .catch((error: unknown) =>
                      setDraftError(
                        error instanceof Error ? error.message : 'The LLM draft failed.'
                      )
                    )
                    .finally(() => setDrafting(false));
                }}
              >
                Draft with the LLM
              </Button>
            ) : null}
          </>
        )}
      </div>
      {draftError ? (
        <p
          className="type-caption ui-status-danger"
          role="alert"
          data-testid={`script-shots-draft-error-${scene.id}`}
        >
          {draftError}
        </p>
      ) : null}
      {shots.length ? (
        <ol className="space-y-1">
          {shots.map((shot, index) => {
            const status = shotStatus(shot, scenes);
            return (
              <li
                key={shot.id}
                className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--bg-muted)] px-2 py-1"
                data-testid={`script-shot-${shot.id}`}
                data-status={status.scene ? 'made' : 'planned'}
              >
                <span className="w-10 font-mono text-xs font-medium">
                  {shotLabel(number, index)}
                </span>
                {masterMark?.(shot.id) ? (
                  <span
                    className="ui-chip type-caption"
                    data-testid={`script-shot-master-${shot.id}`}
                    data-mark={masterMark(shot.id)}
                  >
                    {masterMark(shot.id) === 'master' ? 'Master' : 'Cut from the master'}
                  </span>
                ) : null}
                <select
                  aria-label={`Shot ${shotLabel(number, index)} purpose`}
                  className={FIELD}
                  value={shot.purpose}
                  onChange={event =>
                    change(shot.id, { purpose: event.target.value as ShotPurpose })
                  }
                >
                  {SHOT_PURPOSES.map(purpose => (
                    <option key={purpose} value={purpose}>
                      {SHOT_PURPOSE_LABELS[purpose]}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={`Shot ${shotLabel(number, index)} framing`}
                  className={FIELD}
                  value={shot.framing}
                  onChange={event => change(shot.id, { framing: event.target.value as CameraShot })}
                >
                  {(Object.keys(SHOT_FRAMING_LABELS) as CameraShot[]).map(framing => (
                    <option key={framing} value={framing}>
                      {SHOT_FRAMING_LABELS[framing]}
                    </option>
                  ))}
                </select>
                {shot.line ? (
                  <span className="min-w-[10rem] flex-1 text-sm">
                    <span className="font-medium">{shot.speaker}</span>: “{shot.line}”
                    {/* Its line changed in the script (Script brief item 3): it says the old one. */}
                    {scene.elements.length && !shotLineInScene(shot, scene) ? (
                      <span
                        className="type-caption ui-status-warning ml-2"
                        data-testid="script-shot-line-changed"
                      >
                        Its line changed in the script
                        {shot.madeSceneId ? ' — its takes say the old one' : ''}. Draft the shots
                        again, or keep it as it is.
                      </span>
                    ) : null}
                  </span>
                ) : (
                  <input
                    // Remounted when the beat changes elsewhere (a split, a merge): it is uncontrolled.
                    key={`${shot.id}:${shot.action ?? ''}`}
                    aria-label={`Shot ${shotLabel(number, index)}: what happens`}
                    className={`${FIELD} min-w-[10rem] flex-1`}
                    placeholder={
                      shot.purpose === 'reaction'
                        ? `${shot.who[0] ?? 'They'} reacts`
                        : 'What happens'
                    }
                    defaultValue={shot.action ?? ''}
                    onBlur={event => {
                      const action = event.target.value.trim();
                      if (action !== (shot.action ?? ''))
                        change(shot.id, { action: action || undefined });
                    }}
                  />
                )}
                <label className="type-caption flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={120}
                    aria-label={`Shot ${shotLabel(number, index)} seconds`}
                    className={`${FIELD} w-14`}
                    value={shot.seconds}
                    onChange={event => {
                      const value = Number(event.target.value);
                      if (Number.isFinite(value) && value >= 1)
                        change(shot.id, { seconds: Math.min(120, Math.round(value)) });
                    }}
                  />
                  s
                </label>
                <span
                  className={`type-caption ${status.tone}`}
                  data-testid={`script-shot-status-${shot.id}`}
                >
                  {status.label}
                </span>
                {status.scene ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`script-shot-open-${shot.id}`}
                    onClick={() => onOpenScene(status.scene!.id)}
                  >
                    Open shot
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid={`script-shot-make-${shot.id}`}
                    onClick={() => onMake(shot, index)}
                  >
                    Make it a shot
                  </Button>
                )}
                <select
                  aria-label={`Shot ${shotLabel(number, index)} priority`}
                  className={FIELD}
                  data-testid={`script-shot-priority-${shot.id}`}
                  value={shot.priority ?? ''}
                  onChange={event => {
                    const value = event.target.value as ShotPriority | '';
                    change(shot.id, { priority: value || undefined });
                  }}
                >
                  <option value="">Priority —</option>
                  <option value="must">Must have</option>
                  <option value="nice">Nice to have</option>
                </select>
                <span className="flex items-center gap-0.5" role="group" aria-label="Arrange">
                  <Button
                    variant="icon"
                    aria-label={`Move shot ${shotLabel(number, index)} up`}
                    data-testid={`script-shot-up-${shot.id}`}
                    disabled={index === 0}
                    onClick={() => onShots(movedShot(shots, shot.id, -1))}
                  >
                    ↑
                  </Button>
                  <Button
                    variant="icon"
                    aria-label={`Move shot ${shotLabel(number, index)} down`}
                    data-testid={`script-shot-down-${shot.id}`}
                    disabled={index === shots.length - 1}
                    onClick={() => onShots(movedShot(shots, shot.id, 1))}
                  >
                    ↓
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Split it in two (the beat or the line shared at a sentence break)"
                    data-testid={`script-shot-split-${shot.id}`}
                    disabled={shots.length >= SHOTS_PER_SCENE}
                    onClick={() => onShots(splitShot(scriptShots ?? shots, shots, shot.id))}
                  >
                    Split
                  </Button>
                  {index > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Merge it into the shot before"
                      data-testid={`script-shot-merge-${shot.id}`}
                      onClick={() => merge(shot.id)}
                    >
                      Merge up
                    </Button>
                  ) : null}
                </span>
                <DangerAction
                  // Made shots ask via confirmLoss; unmade shots act with Undo via loseWithUndo.
                  confirm={null}
                  aria-label={`Remove shot ${shotLabel(number, index)}`}
                  testId={`script-shot-remove-${shot.id}`}
                  onClick={() => void remove(shot, Boolean(status.scene), shotLabel(number, index))}
                >
                  Remove
                </DangerAction>
                {refused?.id === shot.id ? (
                  <p
                    className="type-caption w-full text-[var(--tint-warning-text,var(--accent-text))]"
                    role="status"
                    data-testid={`script-shot-refused-${shot.id}`}
                  >
                    Not merged: {refused.why}
                  </p>
                ) : null}
                {status.scene?.storyStills?.length && storyStills ? (
                  <div className="w-full">
                    <StoryStillsFold scene={status.scene} view={storyStills} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {findings.length ? (
        <ul className="space-y-1" data-testid={`script-findings-${scene.id}`}>
          {findings.map(({ finding, decision }) => (
            <li
              key={finding.id}
              className="flex flex-wrap items-center gap-2"
              data-testid={`script-finding-${finding.rule}`}
              data-decision={decision?.decision ?? 'open'}
            >
              <span
                className={`type-caption min-w-0 flex-1 ${decision?.decision === 'dismissed' ? 'text-[var(--text-muted)] line-through' : ''}`}
              >
                <span className="font-medium">{finding.evidence}</span>
                {decision?.decision === 'accepted' ? ' · you said it’s real' : ''}
                {decision ? '' : ` — ${finding.suggestion}`}
              </span>
              {decision ? (
                <Button size="sm" variant="ghost" onClick={() => onDecide?.(finding.id, null)}>
                  Undo
                </Button>
              ) : (
                <>
                  {onFixNote && finding.source === 'Script notes' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={fixingNote === finding.id}
                      loadingLabel="Rewriting"
                      disabled={Boolean(fixingNote)}
                      data-testid={`script-finding-fix-${finding.rule}`}
                      title="Rewrite this scene with the LLM to fix it — you see the new version before it's used"
                      onClick={() => onFixNote(finding)}
                    >
                      Fix with the LLM
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid={`script-finding-dismiss-${finding.rule}`}
                    title="It's fine — stop flagging it"
                    onClick={() => onDecide?.(finding.id, 'dismissed')}
                  >
                    It&apos;s fine
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    title="It's real — keep it on the list, marked"
                    onClick={() => onDecide?.(finding.id, 'accepted')}
                  >
                    It&apos;s real
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {shots.length && shots.length < SHOTS_PER_SCENE ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid={`script-shots-add-${scene.id}`}
            onClick={() => onShots([...shots, addedShot(shots, scene)])}
          >
            Add a shot
          </Button>
        ) : null}
        {onPrepareRun && shots.length ? (
          <Button
            size="sm"
            variant="ghost"
            title="Make this scene's planned shots into shots and list a run over them alone — nothing renders yet"
            data-testid={`script-prepare-run-${scene.id}`}
            onClick={onPrepareRun}
          >
            Prepare a run for this scene
          </Button>
        ) : null}
      </div>
    </div>
  );
}
