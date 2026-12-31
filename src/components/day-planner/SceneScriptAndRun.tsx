'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { SceneScriptsSection } from '@/components/day-planner/SceneScripts';
import SceneRunControls, { ServerRunNotShown } from '@/components/day-planner/SceneRunControls';
import SceneRunPanel from '@/components/day-planner/SceneRunPanel';
import SceneShootFromMasters from '@/components/day-planner/SceneShootFromMasters';
import { Button } from '@/components/ui/Button';
import {
  nextToCheck,
  runIsOpen,
  runRendersInTab,
  runScriptHref,
  shotRunStatus,
} from '@/lib/day/run-links';
import { cardClipJob } from '@/lib/day/scene-run';
import { clipAnywayRun, makeAnotherClipRun } from '@/lib/day/clip-talked';
import { getCharacter } from '@/lib/character/os';
import LocationsSection from '@/components/location/LocationsSection';
import { emptyPlacePhoto } from '@/lib/location/empty-photo-client';
import type { useScenePage } from '@/hooks/day-planner/useScenePage';
import type { useSceneRun } from '@/hooks/day-planner/useSceneRun';
import type { useDayPlannerToolOrchestration } from '@/hooks/useDayPlannerToolOrchestration';
import { loadCharacters } from '@/lib/character/os';
import type { ScriptsCache } from '@/lib/day/scene-scripts';
import { loadSceneScriptStore } from '@/lib/day/scene-script-store-client';
import { sharedLlmRequestBody } from '@/lib/llm/request-options';

type Vm = ReturnType<typeof useDayPlannerToolOrchestration>;
type Page = ReturnType<typeof useScenePage>;
type Runner = ReturnType<typeof useSceneRun>;
type StartRun = NonNullable<Parameters<typeof SceneScriptsSection>[0]['onStartRun']>;

/**
 * A run's start and its end, where the runner is: a run saved with ?start=<id> (the episode
 * autopilot, Short's Make the short, the Script page's Start) starts once the runner has it, and
 * a done run with the cut asked for opens Cut. Returns the ref a same-page Start sets.
 */
export function useSceneRunStart(vm: Vm, page: Page, runner: Runner) {
  const router = useRouter();
  const castId = vm.character?.id;
  // The episode autopilot's run: saved with its settings, then started once the runner has it
  // (its ref follows the page a commit later, so the start waits for the next tick).
  // Or Short's Make the short (?start=<run id>): the run it saved, started when the page opens.
  const startRunId = useRef<string | null>(
    typeof window === 'undefined'
      ? null
      : new URLSearchParams(window.location.search).get('start')?.trim() || null
  );
  const { run } = page;
  const { start } = runner;
  useEffect(() => {
    const want = startRunId.current;
    if (!want || run?.id !== want) return;
    // Off the URL: a reload resumes the run (Resume), it doesn't start it again. Asked again a
    // beat later too — arriving by router.push, Next writes the URL after this has run.
    const unstart = () => {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('start')) return;
      url.searchParams.delete('start');
      window.history.replaceState(window.history.state, '', url);
    };
    if (run.state !== 'prepared') {
      // Started (or changed by hand): done asking.
      startRunId.current = null;
      unstart();
      // Not cleared with the effect: the run's record changes all the time now.
      window.setTimeout(unstart, 500);
      window.setTimeout(unstart, 2000);
      return;
    }
    unstart();
    // Asked again until it runs: the runner reads the run a commit later, and the run record
    // changing meanwhile re-runs this (and clears a single timer before it fired).
    start();
    const timer = window.setInterval(() => {
      unstart();
      start();
    }, 500);
    return () => window.clearInterval(timer);
  }, [run, start]);
  // Done, with the cut asked for: Cut opens on the Scenes and cuts the episode (useCutAutopilot).
  const { updateRun } = page;
  useEffect(() => {
    if (!run || run.state !== 'done' || !run.auto?.cutWhenDone || !castId) return;
    updateRun({ ...run, auto: { ...run.auto, cutWhenDone: false } });
    // Its own Scenes only, in the script's order (not the Cast's others).
    const only = run.scriptId ? `&script=${encodeURIComponent(run.scriptId)}` : '';
    router.push(`/cut?from=scenes&character=${encodeURIComponent(castId)}${only}&autocut=1`);
  }, [castId, router, run, updateRun]);
  return startRunId;
}

/** The Cast's scripts and the locations (the Script page; the phone's Scene). */
export function SceneScriptPart({
  vm,
  page,
  onStartRun,
  openScene,
  runPanel,
}: {
  vm: Vm;
  page: Page;
  onStartRun: StartRun;
  /** Opening a Scene from a script: on the Script page, that's going to Scene. */
  openScene?: (sceneId: string) => void;
  /** The run where the open script shows it (Script brief item 6). */
  runPanel?: Parameters<typeof SceneScriptsSection>[0]['runPanel'];
}) {
  const character = vm.character;
  return (
    <>
      {character ? (
        <SceneScriptsSection
          castId={character.id}
          castName={character.name}
          cast={loadCharacters().map(member => ({
            id: member.id,
            name: member.name,
            ...(member.traits?.sex ? { sex: member.traits.sex } : {}),
            // Who's who lists the leads, then this script's supporting parts (character/role.ts).
            ...(member.castRole ? { castRole: member.castRole } : {}),
            ...(member.sourceScript ? { sourceScript: member.sourceScript } : {}),
          }))}
          // Scripts keep their own store (M6 V6); any still in the settings move there.
          sceneTool={{
            mounted: vm.mounted,
            toolSettings: vm.toolSettings as ScriptsCache,
            updateToolSettings: vm.updateToolSettings as (patch: ScriptsCache) => void,
          }}
          scenes={page.castScenes}
          // A shot made a Scene stays listed here (a storyboard is clicked through card by card);
          // its Open goes to it.
          makeScene={page.makeSceneFrom}
          showStored={page.writeStored}
          openScene={openScene ?? page.openScene}
          prepareRun={page.prepareRun}
          llmBody={sharedLlmRequestBody(vm.shared)}
          sendComfyUi={vm.actions.sendComfyUi}
          onStartRun={onStartRun}
          {...(runPanel ? { runPanel } : {})}
        />
      ) : null}
      <LocationsSection scenes={page.scenes} emptyPhoto={emptyPlacePhoto} />
    </>
  );
}

/** A script's name by id, from the script store (the run's line names the script it is on). */
export function scriptNameOf(id: string): string | undefined {
  return loadSceneScriptStore().scripts.find(script => script.id === id)?.name;
}

/**
 * Shot's part of the run (Script brief item 6): every run renders on the server and its panel is
 * on Script — here, the open shot's place in it and a link back. A run from before, rendering in
 * this browser (runRendersInTab), keeps its panel here until it finishes.
 */
export function ShotRunPart({ vm, page, runner }: { vm: Vm; page: Page; runner: Runner }) {
  useSceneRunStart(vm, page, runner);
  if (runRendersInTab(page.run)) {
    return (
      <SceneRunPanelOf
        page={page}
        runner={runner}
        model={vm.shared.model}
        leadName={getCharacter(vm.shared.activeCharacterId ?? '')?.name}
        twoTakes={{
          twoTakesIntimate: vm.toolSettings.twoTakesIntimate,
        }}
      />
    );
  }
  return (
    <>
      <ShotRunStatus vm={vm} page={page} where="desk" />
      {runner.serverRunNotShown ? <ServerRunNotShown /> : null}
    </>
  );
}

/**
 * The open shot's place in the run, and a way back to it: on desk a link to the run on Script,
 * on the phone a jump to the run in its Script section. A shot the run left to check (opened from
 * To check) also gets Next to check → and Back to the run.
 */
export function ShotRunStatus({
  vm,
  page,
  where,
}: {
  vm: Vm;
  page: Page;
  where: 'desk' | 'phone';
}) {
  const router = useRouter();
  const run = page.run;
  const sceneId = page.active?.id ?? null;
  const status = shotRunStatus(run, sceneId);
  if (!run || !status) return null;
  const next = status.toCheck ? nextToCheck(run, sceneId) : null;
  const toRun = () => {
    if (where === 'phone') {
      const panel = document.querySelector('[data-testid="script-run-panel"]');
      if (panel) {
        panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
      }
    }
    router.push(runScriptHref(run, vm.character?.id));
  };
  return (
    <div
      className="type-caption flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] px-2 py-1"
      data-testid="shot-run-status"
      data-check={status.toCheck ? 'true' : undefined}
      role="status"
    >
      <span className="min-w-0 flex-1">
        <span className="font-medium">“{run.label}”</span> — {status.text}
      </span>
      {next ? (
        <Button
          size="sm"
          variant="secondary"
          data-testid="shot-run-next-check"
          onClick={() => page.openScene(next)}
        >
          Next to check →
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" data-testid="shot-run-back" onClick={toRun}>
        {status.toCheck
          ? 'Back to the run'
          : where === 'phone'
            ? 'See the run ↓'
            : 'The run is on Script →'}
      </Button>
    </div>
  );
}

/**
 * The run on Script, for the open script (Script brief item 6): its whole panel when the run is
 * this script's (or picked on Shot, no script); a line naming the script it is going on when that
 * is another, with a way to it; a line pointing to Shot while a run from before renders in a tab.
 * With no script open, the line for a run that is going.
 */
export function ScriptRunPanel({
  vm,
  page,
  runner,
  openId,
  openScript,
  onOpenScene,
  scriptName,
}: {
  vm: Vm;
  page: Page;
  runner: Runner;
  openId: string | null;
  openScript: (id: string) => void;
  onOpenScene?: (sceneId: string) => void;
  scriptName: (id: string) => string | undefined;
}) {
  const run = page.run;
  if (!run) return null;
  if (runRendersInTab(run)) {
    return (
      <p className="type-caption" role="status" data-testid="script-run-in-tab">
        “{run.label}” is from before every run went to the server: it is rendering in a browser tab
        on Shot and finishes there.{' '}
        <a
          className="ui-text-link"
          href={`/scene${vm.character ? `?character=${encodeURIComponent(vm.character.id)}` : ''}`}
        >
          Open Shot →
        </a>
      </p>
    );
  }
  // Its own script's open, or a run of Shots picked on Shot (no script): the whole panel.
  const own = run.scriptId ? run.scriptId === openId : true;
  if (own) {
    return (
      <div id="run" className="space-y-2" data-testid="script-run-panel">
        <SceneRunPanelOf
          page={page}
          runner={runner}
          model={vm.shared.model}
          leadName={getCharacter(vm.shared.activeCharacterId ?? '')?.name}
          twoTakes={{
            twoTakesIntimate: vm.toolSettings.twoTakesIntimate,
          }}
          {...(onOpenScene ? { onOpenScene } : {})}
        />
      </div>
    );
  }
  if (!runIsOpen(run)) return null;
  const name = run.scriptId ? (scriptName(run.scriptId) ?? run.label) : run.label;
  return (
    <p className="type-caption" role="status" data-testid="script-run-elsewhere">
      {run.state === 'running'
        ? 'A run is going'
        : run.state === 'paused'
          ? 'A run is paused'
          : 'A run is ready'}{' '}
      on “{name}”.{' '}
      {run.scriptId ? (
        <Button
          size="sm"
          variant="link"
          data-testid="script-run-elsewhere-open"
          onClick={() => openScript(run.scriptId!)}
        >
          Open it →
        </Button>
      ) : null}
    </p>
  );
}

function SceneRunPanelOf({
  page,
  runner,
  model,
  leadName,
  onOpenScene,
  twoTakes,
}: {
  page: Page;
  runner: Runner;
  model?: string;
  /** Two takes (Advanced): the estimate counts both takes of an intimate shot. */
  twoTakes?: { twoTakesIntimate?: boolean };
  leadName?: string;
  /** Opening a Shot from the panel (on Script: going to Shot); unset: opened here. */
  onOpenScene?: (sceneId: string) => void;
}) {
  // "Make another" (To check, a clip that talked on every try): the run made again for that shot,
  // started once the runner has it — as a run saved with ?start= is (useSceneRunStart).
  const startId = useRef<string | null>(null);
  const { run } = page;
  const { start } = runner;
  useEffect(() => {
    if (!startId.current || run?.id !== startId.current) return;
    if (run.state !== 'prepared') {
      startId.current = null;
      return;
    }
    start();
    const timer = window.setInterval(start, 500);
    return () => window.clearInterval(timer);
  }, [run, start]);
  const onTalkedClip = (sceneId: string, choice: 'use' | 'another') => {
    const current = page.run;
    const scene = page.castScenes.find(entry => entry.id === sceneId);
    if (!current || !scene) return;
    if (choice === 'use') {
      if (page.keepClipAnyway(sceneId)) page.updateRun(clipAnywayRun(current, scene));
      return;
    }
    if (current.state === 'running' || current.state === 'handed') return;
    if (!page.dropRejectedClip(sceneId)) return;
    startId.current = current.id;
    page.updateRun(makeAnotherClipRun(current, scene));
  };
  return (
    <>
      {page.run ? (
        <SceneRunPanel
          run={page.run}
          scenes={page.castScenes}
          {...(model ? { model } : {})}
          {...(twoTakes ? { twoTakes } : {})}
          disabled={page.inFlight || runner.looping}
          onChange={page.updateRun}
          onOpenScene={sceneId => (onOpenScene ? onOpenScene(sceneId) : page.openScene(sceneId))}
          onTalkedClip={onTalkedClip}
        >
          <SceneRunControls
            run={page.run}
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
          />
          {/* Not while a run is rendering (here or on the server): a paused run can wait. */}
          {page.run.state !== 'running' && page.run.state !== 'handed' ? (
            <SceneShootFromMasters
              page={page}
              {...(leadName ? { leadName } : {})}
              disabled={page.inFlight || runner.looping}
            />
          ) : null}
        </SceneRunPanel>
      ) : (
        // No run (none yet, or one discarded): a scene's shots can still be cut from its master
        // (the flagship's reset shots, 2026-11-18, had no button). Hidden when nothing to cut.
        <SceneShootFromMasters
          page={page}
          {...(leadName ? { leadName } : {})}
          disabled={page.inFlight || runner.looping}
        />
      )}
    </>
  );
}

/**
 * The Cast's scripts, the locations and a prepared run with its controls, together — the phone's
 * Scene (M10 T5). On the desk, scripts have their own page (/script) and the run stays on Scene.
 */
export default function SceneScriptAndRun({
  vm,
  page,
  runner,
}: {
  vm: Vm;
  page: Page;
  runner: Runner;
}) {
  const startRunIdRef = useSceneRunStart(vm, page, runner);
  return (
    <>
      <SceneScriptPart
        vm={vm}
        page={page}
        onStartRun={(next, options) => {
          // An episode is cut wide: its stills are shot 16:9 (the autopilot's choice).
          if (options?.wideStills) vm.updateToolSettings({ wideStills: true });
          startRunIdRef.current = next.id;
          page.updateRun(next);
        }}
        // The run in the Script section, under the open script (Script brief item 6, the phone).
        runPanel={(openId, openScript) => (
          <ScriptRunPanel
            vm={vm}
            page={page}
            runner={runner}
            openId={openId}
            openScript={openScript}
            scriptName={scriptNameOf}
          />
        )}
      />
      {/* A run from before, rendering in this tab: its panel stays out here until it finishes. */}
      {runRendersInTab(page.run) ? (
        <SceneRunPanelOf
          page={page}
          runner={runner}
          model={vm.shared.model}
          leadName={getCharacter(vm.shared.activeCharacterId ?? '')?.name}
          twoTakes={{
            twoTakesIntimate: vm.toolSettings.twoTakesIntimate,
          }}
        />
      ) : null}
    </>
  );
}
