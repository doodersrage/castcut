'use client';

import { useId, useMemo, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { FieldLabel, TextInput } from '@/components/ui/Field';
import {
  costClock,
  fitToBudget,
  scriptCost,
  type BudgetProposal,
  type CostAnimate,
  type SceneMasterMarks,
} from '@/lib/day/scene-cost';
import type { PlannedShot } from '@/lib/day/script-shots';
import type { ScriptScene } from '@/lib/script/parse';

/**
 * What the script will cost to render (Script brief item 5): a time per scene and in all — stills,
 * cuts from a master with their detail passes, clips as chosen — and Fit to a time budget, which
 * proposes the nice-to-have shots to leave out, scene by scene; Leave them out removes those
 * planned shots (Undo puts them back). Never a must-have, a master, or a shot already made.
 */
export default function ScriptCostPanel({
  scenes,
  shots,
  masters,
  done,
  stillSec,
  clipSec,
  onLeaveOut,
}: {
  scenes: readonly ScriptScene[];
  shots: readonly PlannedShot[] | undefined;
  masters: ReadonlyMap<string, SceneMasterMarks>;
  done: (shot: PlannedShot) => boolean;
  /** A still's time on this machine (its queue history). */
  stillSec: number;
  clipSec: (shot: PlannedShot) => number;
  onLeaveOut: (shotIds: string[]) => void;
}) {
  const id = useId();
  const [animate, setAnimate] = useState<CostAnimate>('none');
  const [budget, setBudget] = useState('');
  const [proposal, setProposal] = useState<BudgetProposal | null>(null);
  const cost = useMemo(
    () =>
      scriptCost({
        sceneIds: scenes.map(scene => scene.id),
        shots,
        masters,
        done,
        stillSec,
        clipSec,
        animate,
      }),
    [animate, clipSec, done, masters, scenes, shots, stillSec]
  );
  const index = new Map(scenes.map((scene, at) => [scene.id, at]));
  const labelOf = new Map((shots ?? []).map(shot => [shot.id, shot]));
  const budgetMin = Number(budget.replace(',', '.'));
  if (!shots?.length) return null;
  return (
    <details className="space-y-2" data-testid="script-cost">
      <summary className="type-caption cursor-pointer font-medium">
        What it will cost — {costClock(cost.seconds)} to render
      </summary>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-animate`}>Animate</FieldLabel>
          <select
            id={`${id}-animate`}
            className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-1 text-sm"
            value={animate}
            data-testid="script-cost-animate"
            onChange={event => {
              setAnimate(event.target.value as CostAnimate);
              setProposal(null);
            }}
          >
            <option value="none">Nothing (stills)</option>
            <option value="lines">The shots with a line</option>
            <option value="all">Every shot</option>
          </select>
        </div>
        <p className="type-caption text-[var(--text-muted)]">
          A still about {Math.round(stillSec)} s here; a cut from its master and its detail pass
          about 90 s.
        </p>
      </div>
      <ol className="type-caption space-y-0.5" data-testid="script-cost-scenes">
        {cost.scenes.map((scene, at) => (
          <li key={scene.sceneId} className="flex gap-2" data-testid={`script-cost-scene-${at}`}>
            <span className="min-w-0 flex-1 truncate">
              {at + 1}. {scenes[at]?.heading || scenes[at]?.place}
            </span>
            <span className="text-[var(--text-muted)]">
              {[
                scene.stills ? `${scene.stills} still${scene.stills === 1 ? '' : 's'}` : '',
                scene.cuts ? `${scene.cuts} cut from its master` : '',
                scene.clips ? `${scene.clips} clip${scene.clips === 1 ? '' : 's'}` : '',
                scene.done ? `${scene.done} done` : '',
              ]
                .filter(Boolean)
                .join(' · ') || 'no shots planned'}
            </span>
            <span className="tabular-nums">{scene.seconds ? costClock(scene.seconds) : '—'}</span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <FieldLabel htmlFor={`${id}-budget`}>Fit to a time budget (minutes)</FieldLabel>
          <TextInput
            id={`${id}-budget`}
            className="w-28"
            inputMode="decimal"
            value={budget}
            data-testid="script-cost-budget"
            onChange={event => {
              setBudget(event.target.value);
              setProposal(null);
            }}
          />
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={!(budgetMin > 0)}
          data-testid="script-cost-fit"
          onClick={() =>
            setProposal(fitToBudget({ cost, shots, masters, budgetSec: budgetMin * 60 }))
          }
        >
          Fit to it
        </Button>
      </div>
      {proposal ? (
        <div className="space-y-1" data-testid="script-cost-proposal">
          {proposal.candidates === 0 ? (
            <p className="type-caption">
              {cost.seconds <= budgetMin * 60
                ? 'It fits already.'
                : 'Nothing to leave out: no shot not made yet is marked Nice to have. Mark the ones it could do without (each shot’s priority) and fit again.'}
            </p>
          ) : !proposal.drop.length ? (
            <p className="type-caption">It fits already.</p>
          ) : (
            <>
              <p className="type-caption">
                Leave out {proposal.drop.reduce((sum, entry) => sum + entry.shotIds.length, 0)}{' '}
                nice-to-have shot(s), saving {costClock(proposal.savedSec)} —{' '}
                {proposal.fits
                  ? `${costClock(proposal.seconds)} in all, within the budget.`
                  : `still ${costClock(proposal.seconds)}: over the budget even so (must-haves and masters stay).`}
              </p>
              <ul className="type-caption space-y-0.5">
                {proposal.drop.map(entry => (
                  <li key={entry.sceneId} data-testid="script-cost-drop">
                    Scene {(index.get(entry.sceneId) ?? 0) + 1}:{' '}
                    {entry.shotIds
                      .map(shotId => {
                        const shot = labelOf.get(shotId);
                        return shot?.line
                          ? `${shot.speaker ?? ''}: “${shot.line.slice(0, 40)}”`
                          : shot?.action?.slice(0, 50) || shot?.purpose || shotId;
                      })
                      .join('; ')}{' '}
                    ({costClock(entry.savedSec)})
                  </li>
                ))}
              </ul>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="script-cost-accept"
                  onClick={() => {
                    onLeaveOut(proposal.drop.flatMap(entry => entry.shotIds));
                    setProposal(null);
                  }}
                >
                  Leave them out
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setProposal(null)}>
                  Keep them
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </details>
  );
}
