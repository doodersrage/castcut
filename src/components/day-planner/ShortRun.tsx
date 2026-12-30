'use client';

import { NavLink } from '@/components/ui/clickables';
import { useEffect } from 'react';
import SceneRunControls from '@/components/day-planner/SceneRunControls';
import { runScriptHref } from '@/lib/day/run-links';
import { cardClipJob } from '@/lib/day/scene-run';
import { useSceneRunStart } from '@/components/day-planner/SceneScriptAndRun';
import { useScenePage } from '@/hooks/day-planner/useScenePage';
import { useSceneRun } from '@/hooks/day-planner/useSceneRun';
import { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';

/**
 * A short's run, rendered on Short (step 2 of Short as Script's front door, 2026-11-08): the
 * Scene page's records and runner, mounted here without its page — the runner needs the Scenes,
 * the open one's take and the queue, not the Scene screen. Started by ?start=<run id> as on Scene
 * (Make the short sets it), resumed after a reload like any run that resumes by itself; its
 * kept takes reach the board through the short's sync (useDayShortSync). Shows the run's controls.
 * Mounted only while the short's run is listed, going or paused.
 */
export default function ShortRun({
  scriptId,
  onLooping,
  solidStart = true,
}: {
  scriptId: string;
  /** Start / Resume is Short's one solid button now (short-main-action.ts). */
  solidStart?: boolean;
  /** Whether it is rendering now (Short holds its own Queue meanwhile). */
  onLooping?: (looping: boolean) => void;
}) {
  const vm = useDayPlannerToolOrchestration('scene');
  const page = useScenePage(vm);
  const runner = useSceneRun(vm, page);
  useSceneRunStart(vm, page, runner);
  const { looping } = runner;
  useEffect(() => {
    onLooping?.(looping);
  }, [looping, onLooping]);
  useEffect(() => () => onLooping?.(false), [onLooping]);
  const run = page.run;
  if (!vm.mounted || !run || run.scriptId !== scriptId) return null;
  return (
    <div data-testid="day-short-run-here">
      {/* The same run as Script's panel (Script brief item 6): its controls here, the rest there. */}
      <p className="type-caption">
        <NavLink href={runScriptHref(run, vm.character?.id)} testId="day-short-run-script">
          The whole run on Script
        </NavLink>
      </p>
      <SceneRunControls
        run={run}
        scenes={page.castScenes}
        looping={runner.looping}
        stopping={runner.stopping}
        disabled={(page.inFlight && !runner.looping) || runner.starting}
        onStart={runner.start}
        onStop={runner.stop}
        clipJob={cardClipJob(page.active?.id, page.still)}
        waitingForCutout={runner.waitingForCutout}
        waitingForAdult={runner.waitingForAdult}
        serverRunNotShown={runner.serverRunNotShown}
        startVariant={solidStart ? 'primary' : 'secondary'}
      />
      {/* Paused: what its Scene says (why a take wasn't queued) — on Scene it is under the card. */}
      {run.state === 'paused' && (page.note || vm.error) ? (
        <p
          className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
          role="status"
          data-testid="day-short-run-note"
        >
          {page.note || vm.error}
        </p>
      ) : null}
    </div>
  );
}
