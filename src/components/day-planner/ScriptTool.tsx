'use client';

import { useRouter } from 'next/navigation';
import { CastMoodBoardMenu } from '@/components/character/CastMoodBoard';
import { ScriptNotOnServerNotice } from '@/components/day-planner/ScriptNotOnServerNotice';
import DaySetupChip from '@/components/day-planner/DaySetupChip';
import {
  SceneScriptPart,
  ScriptRunPanel,
  scriptNameOf,
  useSceneRunStart,
} from '@/components/day-planner/SceneScriptAndRun';
import { useSceneRun } from '@/hooks/day-planner/useSceneRun';
import { SCENE_ACCENT, useSceneToolViews } from '@/components/day-planner/useSceneToolViews';
import { ToolLayout } from '@/components/ui/ToolPageShell';
import SavedDataWait from '@/components/ui/SavedDataWait';
import { useScenePage } from '@/hooks/day-planner/useScenePage';
import SceneVersionChoice from '@/components/day-planner/SceneVersionChoice';
import { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';

/**
 * The Script page on desk (/script): the Cast's scripts — write or import one, plan its shots,
 * see the storyboard, cast its parts — its locations, and its run (Script brief item 6): every run
 * renders on the server, so its panel is here, under the open script; Shot shows only its own
 * shot's place in it. The phone keeps scripts, and so the run, on its Shot (/m/scene).
 */
export default function ScriptTool() {
  const vm = useDayPlannerToolOrchestration('scene');
  const page = useScenePage(vm, { from: 'script' });
  const views = useSceneToolViews(vm, page);
  const runner = useSceneRun(vm, page);
  const startRunIdRef = useSceneRunStart(vm, page, runner);
  const router = useRouter();
  if (!vm.mounted) return <SavedDataWait label="Opening your scripts" />;
  const { character, hasPlate } = vm;
  const sceneHref = (query: string) =>
    `/scene?${character ? `character=${encodeURIComponent(character.id)}&` : ''}${query}`;
  return (
    <>
      <ToolLayout
        width="full"
        accent={SCENE_ACCENT}
        title="Script"
        description="Write it, then render it — a script's scenes become shots, and a run renders them all."
        headerActions={
          <div className="flex flex-wrap items-center gap-2">
            <DaySetupChip
              character={character}
              hasPlate={hasPlate}
              onClick={() => views.setSetupOpen(true)}
            />
            <CastMoodBoardMenu character={character} testId="script-mood-board" />
          </div>
        }
      >
        {page.note ? (
          <p
            className="type-caption mb-3 text-[var(--tint-warning-text,var(--accent-text))]"
            data-testid="script-page-note"
            role="status"
          >
            {page.note}
          </p>
        ) : null}
        {/* A shot changed in two places: both versions, to choose (it blocks nothing here). */}
        <SceneVersionChoice
          className="mb-3"
          scenes={page.twoVersions}
          activeId={page.active?.id}
          onChoose={page.chooseVersion}
          onOpen={sceneId => router.push(sceneHref(`scene=${encodeURIComponent(sceneId)}`))}
        />
        <SceneScriptPart
          vm={vm}
          page={page}
          // A made Scene opened: it's worked on in Scene.
          openScene={sceneId => router.push(sceneHref(`scene=${encodeURIComponent(sceneId)}`))}
          onStartRun={(next, options) => {
            // An episode is cut wide: its stills are shot 16:9 (the autopilot's choice).
            if (options?.wideStills) vm.updateToolSettings({ wideStills: true });
            // Saved, then started here (on the server) once the runner has it.
            startRunIdRef.current = next.id;
            page.updateRun(next);
          }}
          runPanel={(openId, openScript) => (
            <>
              <ScriptNotOnServerNotice scriptId={openId ?? ''} className="mb-2" />
              <ScriptRunPanel
                vm={vm}
                page={page}
                runner={runner}
                openId={openId}
                openScript={openScript}
                scriptName={scriptNameOf}
                // A Shot from the run (To check, What it did): opened on Shot.
                onOpenScene={sceneId =>
                  router.push(sceneHref(`scene=${encodeURIComponent(sceneId)}`))
                }
              />
            </>
          )}
        />
      </ToolLayout>
      {views.sheets}
    </>
  );
}
