'use client';

import {
  COMFY_IMAGE_MODELS,
  comfyModelLabel,
  type ComfyImageModel,
} from '@/lib/comfy-models/client';
import type { ComfyUiModelLists } from '@/lib/comfyui/object-info';
import { installedComfyModels } from '@/lib/model/picker';
import { useComfyInventoryWatch } from '@/hooks/useComfyInventoryWatch';
import { useMemo } from 'react';
import { Button } from '@/components/ui/Button';
import { Choice, DangerAction, StepButton } from '@/components/ui/clickables';
import { confirmLoss } from '@/components/ui/confirm-loss';
import { pushAppToast } from '@/lib/app/toast';
import { shotRunDiscardQuestion } from '@/lib/day/shot-loss';
import { ToolSection } from '@/components/ui/ToolPageShell';
import { EPISODE_REDO_MAX } from '@/lib/day/episode-run';
import {
  animatePreviewsRun,
  animateKeptRun,
  previewsToAnimate,
  flaggedByScene,
  keptTakesWithoutClip,
  RUN_DEFAULT_MAX_MINUTES,
  RUN_DEFAULT_MAX_TAKES,
  RUN_MAX_TAKES,
  runQueue,
  runTakesPerShot,
  runShotsToChoose,
  sceneKeptForRun,
  type SceneRun,
} from '@/lib/day/scene-run';
import type { SavedScene } from '@/lib/day/scenes';
import { keptStaleLine, keptTakeStaleness } from '@/lib/day/take-made-from';
import {
  FAST_FINAL_ENGINE,
  FAST_FINAL_LICENCE_NOTE,
  runTierEngine,
  sceneHeldFromFinals,
  withRunTier,
  type RunTier,
} from '@/lib/day/run-tier';
import { loadComfyGallery } from '@/lib/gallery/comfyui-gallery';
import { sceneClipTalked } from '@/lib/day/clip-talked';
import { formatEta, typicalRenderMs } from '@/lib/queue/eta';
import { shotMoodLine } from '@/lib/day/shot-mood-line';
import { useNsfwGeneratorStatus } from '@/hooks/useNsfwGeneratorEnabled';

/** ComfyUI has the fast Final's engine (Fibo 2.0), as the model picker resolves it. */
function hasFastFinal(models: ComfyUiModelLists): boolean {
  return installedComfyModels(COMFY_IMAGE_MODELS, models)?.has(FAST_FINAL_ENGINE) ?? false;
}

const FIELD =
  'w-16 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-base)] px-1 py-0.5 text-sm';

/**
 * A prepared run of takes (M5 W3): exactly what it will queue — Scene, engine, an estimate —
 * within limits you set, each Scene in or out, before anything renders. It never keeps a take,
 * unless it is an episode run (Part 19 G1): then it keeps the best by its checks, redoes a
 * failing one, animates the kept take, and lists any it wasn't sure of.
 */
export default function SceneRunPanel({
  run,
  scenes,
  disabled,
  onChange,
  onOpenScene,
  onTalkedClip,
  model,
  twoTakes,
  children,
}: {
  /**
   * Two takes (Advanced): an intimate shot's estimate counts both takes (each shot by its own
   * mood). Unset: one take a shot.
   */
  twoTakes?: { twoTakesIntimate?: boolean };
  /**
   * The engine the run renders on (its takes' typical time, and the summary says which); a
   * tiered run renders on its tier's engine instead.
   */
  model?: string;
  /** Open a Scene (a flagged one, to check its kept take). */
  onOpenScene?: (sceneId: string) => void;
  /**
   * A shot whose clip talked on every try (To check): "Use the clip anyway" puts the clip back as
   * its take's clip; "Make another" animates the shot again. Unset: neither is offered.
   */
  onTalkedClip?: (sceneId: string, choice: 'use' | 'another') => void;
  run: SceneRun;
  scenes: readonly SavedScene[];
  disabled?: boolean;
  onChange: (next: SceneRun | null) => void;
  /** The run's controls (W4). */
  children?: React.ReactNode;
}) {
  const engine = runTierEngine(run) ?? model;
  // The fast Final is offered where ComfyUI has Fibo 2.0 (or a run already chose it). ComfyUI's
  // inventory is read once Final is picked, and read again while it can't be read or lacks Fibo
  // (on a backoff, on focus, on Retry): it was read once, and a fresh install's Scene didn't
  // offer Fibo (#116). Why it is missing is said on the page, not left silent.
  const fastFinal = useComfyInventoryWatch(run.tier === 'final', hasFastFinal);
  const fastFinalInstalled = fastFinal.state.kind === 'ready' && fastFinal.state.has;
  const inventoryRefused =
    fastFinal.state.kind === 'ready' || fastFinal.state.kind === 'unreadable'
      ? fastFinal.state.refusedAddress
      : undefined;

  // A typical take's render time here: the Queue's own measure (recent finished jobs).
  const typicalSec = useMemo(() => typicalRenderMs(loadComfyGallery(), engine) / 1000, [engine]);
  // Adult as the server says it: the rows say an adult Shot won't render only once that answer is
  // in (false until /api/health answers — then "still checking", never "Adult is off").
  const adultStatus = useNsfwGeneratorStatus();
  const intimateEnabled = adultStatus.enabled;
  const twoTakesIntimate = twoTakes?.twoTakesIntimate === true;
  const plan = useMemo(
    () => runQueue(run, scenes, typicalSec, runTakesPerShot({ twoTakesIntimate, intimateEnabled })),
    [run, scenes, typicalSec, twoTakesIntimate, intimateEnabled]
  );
  const byId = useMemo(() => new Map(scenes.map(scene => [scene.id, scene])), [scenes]);
  // Takes it will render: two for a shot with Two takes.
  const takeCount = plan.queued.reduce((sum, entry) => sum + (entry.takes ?? 1), 0);
  const pairShots = plan.queued.filter(entry => entry.takes === 2).length;
  const queuedIds = new Set(plan.queued.map(entry => entry.sceneId));
  const leftIds = new Set(plan.left.map(entry => entry.sceneId));
  const set = (patch: Partial<SceneRun>) => onChange({ ...run, ...patch, updatedAt: Date.now() });
  const toAnimate = useMemo(() => keptTakesWithoutClip(run, scenes), [run, scenes]);
  const previewsWaiting = useMemo(() => previewsToAnimate(run, scenes), [run, scenes]);
  // A run that never keeps ends with takes to choose: the way on to them (V5, 2026-12-16).
  const toChoose = useMemo(() => runShotsToChoose(run, scenes), [run, scenes]);
  const choosing =
    !run.auto?.keep &&
    run.tier !== 'preview' &&
    !run.animatePreviews &&
    (run.state === 'done' || run.state === 'cancelled' || run.state === 'paused') &&
    toChoose.length > 0;
  // A Final run holds back the shots whose newest preview you rejected (run-tier.ts).
  const heldCount =
    run.tier === 'final'
      ? run.items.filter(item => {
          const scene = byId.get(item.sceneId);
          return scene && sceneHeldFromFinals(scene);
        }).length
      : 0;
  // Dailies: the takes to check and the shots that failed, by scene (2026-11-12).
  const reviewGroups = useMemo(() => flaggedByScene(run, scenes), [run, scenes]);
  const reviewShots = reviewGroups.flatMap(entry => entry.shots);
  const failedCount = reviewShots.filter(shot => shot.failed).length;
  const checkCount = reviewShots.length - failedCount;
  const reviewSummary = [
    failedCount ? `${failedCount} failed — no take` : '',
    checkCount ? `${checkCount} to check — kept without passing its checks` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <ToolSection title={`Run · ${run.label}`} data-testid="scene-run">
      <div className="space-y-2">
        <p className="type-caption" data-testid="scene-run-summary">
          {run.animatePreviews
            ? `Animate the previews: ${previewsWaiting} clip${previewsWaiting === 1 ? '' : 's'} at the Draft size (768 on MiniMax-H3), on this page — no new stills. Keep the page open while it runs.`
            : plan.queued.length
              ? `${run.tier === 'preview' ? 'Preview: ' : run.tier === 'final' ? 'Final: ' : ''}${takeCount} take${takeCount === 1 ? '' : 's'}, one at a time, about ${formatEta(plan.totalSec).replace('~', '')}${engine ? ` on ${comfyModelLabel(engine as ComfyImageModel)}` : ''}`
              : 'Nothing to queue with these limits.'}
          {heldCount && !run.animatePreviews
            ? ` · ${heldCount} held back — you rejected its preview (preview it again, or restore the take)`
            : ''}
          {plan.left.length ? ` · ${plan.left.length} past the limits` : ''}
          {plan.gone.length
            ? ` · ${plan.gone.length} shot${plan.gone.length === 1 ? '' : 's'} gone`
            : ''}
          {run.animatePreviews
            ? ''
            : run.tier === 'preview'
              ? ' · drafts for the animatic: unchecked, never kept — reject one in its shot to change it before the Final.'
              : run.auto?.keep
                ? ' · it keeps the best take by its checks; any it isn’t sure of are listed for you.'
                : ' · it never keeps a take: you choose.'}
        </p>
        {pairShots && !run.animatePreviews ? (
          <p className="type-caption" data-testid="scene-run-two-takes">
            {`Two takes is on: ${pairShots} intimate shot${pairShots === 1 ? '' : 's'} get two renders for the first take, both checked, and each pair counts as two against the take limit (the estimate includes them). Redos are one take.`}
          </p>
        ) : null}
        <div
          className="flex flex-wrap items-center gap-2 text-sm"
          title="Preview drafts every shot quickly for the animatic; Final renders the shots you didn't reject on the finishing engine, checked, on the server overnight."
        >
          <span className="type-caption text-[var(--text-muted)]">Tier</span>
          <Choice<RunTier | 'none'>
            size="sm"
            busy={disabled || run.state === 'running'}
            aria-label="Tier"
            value={run.tier ?? 'none'}
            onChange={next => {
              if (disabled || run.state === 'running') return;
              onChange({
                ...withRunTier(run, next === 'none' ? undefined : next, scenes),
                updatedAt: Date.now(),
              });
            }}
            options={[
              { value: 'none', label: 'As set', testId: 'scene-run-tier-none' },
              { value: 'preview', label: 'Preview', testId: 'scene-run-tier-preview' },
              { value: 'final', label: 'Final', testId: 'scene-run-tier-final' },
            ]}
          />
        </div>
        {run.tier === 'final' && (fastFinalInstalled || run.finalEngine) ? (
          <div
            className="flex flex-wrap items-center gap-2 text-sm"
            title="Edit 2511 is the finishing engine. Fibo 2.0 Edit Turbo renders a Final about 3× faster; its faces came out a little less like the Cast in a test run, and its weights are non-commercial."
          >
            <span className="type-caption text-[var(--text-muted)]">Final on</span>
            <Choice<'edit' | 'fibo'>
              size="sm"
              busy={disabled || run.state === 'running'}
              aria-label="Final engine"
              value={run.finalEngine === 'fibo' ? 'fibo' : 'edit'}
              onChange={next => {
                if (disabled || run.state === 'running') return;
                const { finalEngine: _engine, ...rest } = run;
                onChange({
                  ...rest,
                  ...(next === 'fibo' ? { finalEngine: 'fibo' as const } : {}),
                  updatedAt: Date.now(),
                });
              }}
              options={[
                { value: 'edit', label: 'Edit 2511', testId: 'scene-run-final-engine-edit' },
                { value: 'fibo', label: 'Fibo 2.0 (fast)', testId: 'scene-run-final-engine-fibo' },
              ]}
            />
            {run.finalEngine === 'fibo' ? (
              <span
                className="type-caption text-[var(--text-muted)]"
                data-testid="scene-run-final-engine-note"
              >
                About 3× faster; faces a little less close. {FAST_FINAL_LICENCE_NOTE}
              </span>
            ) : null}
          </div>
        ) : null}
        {run.tier === 'final' && !run.finalEngine && fastFinal.state.kind === 'unreadable' ? (
          <p
            className="flex flex-wrap items-center gap-2 text-sm text-[var(--text-muted)]"
            role="status"
            data-testid="scene-run-inventory-unreadable"
            title={fastFinal.state.detail}
          >
            {fastFinal.state.reason === 'offline'
              ? "Couldn't read ComfyUI's models (ComfyUI didn't answer), so the fast Final (Fibo 2.0) can't be offered yet."
              : "Couldn't read ComfyUI's models, so the fast Final (Fibo 2.0) can't be offered yet."}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={fastFinal.retry}
              data-testid="scene-run-inventory-retry"
            >
              Retry
            </Button>
          </p>
        ) : null}
        {run.tier === 'final' && inventoryRefused ? (
          <p
            className="type-caption text-[var(--text-muted)]"
            data-testid="scene-run-inventory-address"
          >
            The ComfyUI address saved in this browser ({inventoryRefused}) isn&apos;t one the server
            is set up with, so its models were read from the server&apos;s own ComfyUI.
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-1">
            At most
            <input
              type="number"
              min={1}
              max={RUN_MAX_TAKES}
              aria-label="At most this many takes"
              className={FIELD}
              value={run.maxTakes}
              disabled={disabled || run.state === 'running'}
              data-testid="scene-run-max-takes"
              onChange={event => {
                const value = Math.round(Number(event.target.value));
                if (value >= 1) set({ maxTakes: Math.min(RUN_MAX_TAKES, value) });
              }}
            />
            takes
          </label>
          <label className="flex items-center gap-1">
            about
            <input
              type="number"
              min={1}
              aria-label="About this many minutes"
              className={FIELD}
              value={run.maxMinutes}
              disabled={disabled || run.state === 'running'}
              data-testid="scene-run-max-minutes"
              onChange={event => {
                const value = Math.round(Number(event.target.value));
                if (value >= 1) set({ maxMinutes: value });
              }}
            />
            min
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={run.skipKept}
              disabled={disabled || run.state === 'running'}
              data-testid="scene-run-skip-kept"
              onChange={event => set({ skipKept: event.target.checked })}
            />
            Leave out shots with a kept take
          </label>
          <label
            className="flex items-center gap-1"
            title="A reload, a restart or a crash pauses the run — this resumes it a few seconds after the page opens again"
          >
            <input
              type="checkbox"
              checked={run.resumeOnReload === true}
              disabled={disabled}
              data-testid="scene-run-resume-on-reload"
              onChange={event => set({ resumeOnReload: event.target.checked || undefined })}
            />
            Resume by itself after a reload
          </label>
          <span
            className="type-caption text-[var(--text-muted)]"
            data-testid="scene-run-where"
            title="Its checks run on every take there — the outfit, face and marks (repaired when one is missing), Face finish and Auto-review — and an episode run's clips (Animate)."
          >
            {run.onServer
              ? 'Renders on the server: the page can be closed.'
              : 'Renders on this page (a run from before every run went to the server): keep it open.'}
          </span>
        </div>
        <fieldset
          className="flex flex-wrap items-center gap-3 text-sm"
          data-testid="scene-run-episode"
          // A tier sets these itself (run-tier.ts).
          disabled={disabled || run.state === 'running' || Boolean(run.tier)}
        >
          <legend className="type-caption mb-1 text-[var(--text-muted)]">
            Episode — for a whole script, unattended
            {run.onServer ? ' (on the server: the page can be closed)' : ' (keep this page open)'}
          </legend>
          <label
            className="flex items-center gap-1"
            title="After each take and its checks (Auto-review, the face, the outfit), keep the best of the shot's takes — the run doesn't wait for you"
          >
            <input
              type="checkbox"
              checked={run.auto?.keep === true}
              data-testid="scene-run-auto-keep"
              onChange={event => {
                const keep = event.target.checked;
                const redo = run.auto?.redo ?? 1;
                const included = run.items.filter(item => item.include).length;
                set({
                  auto: {
                    redo,
                    animate: keep && run.auto?.animate === true,
                    ...(run.auto?.animateOnly ? { animateOnly: run.auto.animateOnly } : {}),
                    keep,
                  },
                  // Limits still at their defaults fit the whole script and its redos.
                  ...(keep && run.maxTakes === RUN_DEFAULT_MAX_TAKES
                    ? { maxTakes: Math.min(RUN_MAX_TAKES, Math.max(1, included * (1 + redo))) }
                    : {}),
                  ...(keep && run.maxMinutes === RUN_DEFAULT_MAX_MINUTES
                    ? { maxMinutes: 24 * 60 }
                    : {}),
                });
              }}
            />
            Keep the best take by its checks
          </label>
          <label className="flex items-center gap-1">
            redo a failing take
            <select
              aria-label="Times to render a failing take again"
              className={FIELD}
              value={run.auto?.redo ?? 1}
              disabled={!run.auto?.keep}
              data-testid="scene-run-auto-redo"
              onChange={event =>
                set({
                  auto: {
                    keep: true,
                    animate: run.auto?.animate === true,
                    ...(run.auto?.animateOnly ? { animateOnly: run.auto.animateOnly } : {}),
                    redo: Number(event.target.value),
                  },
                })
              }
            >
              {Array.from({ length: EPISODE_REDO_MAX + 1 }, (_, n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
          </label>
          <label
            className="flex items-center gap-1"
            title="Animate the kept take with the page's Animate (a talking clip when the shot has a line) before the next Shot"
          >
            <input
              type="checkbox"
              checked={run.auto?.animate === true}
              disabled={!run.auto?.keep}
              data-testid="scene-run-auto-animate"
              onChange={event =>
                set({
                  auto: {
                    keep: true,
                    redo: run.auto?.redo ?? 1,
                    animate: event.target.checked,
                    ...(run.auto?.animateOnly ? { animateOnly: run.auto.animateOnly } : {}),
                  },
                })
              }
            />
            Animate each kept take
          </label>
          <label className="flex items-center gap-1">
            <select
              aria-label="Which kept takes to animate"
              className={FIELD}
              value={run.auto?.animateOnly ?? 'all'}
              disabled={!run.auto?.animate}
              data-testid="scene-run-auto-animate-only"
              title="Every shot, or only the shots where someone speaks (talking clips, the stills between held) — fewer clips, so a night goes further"
              onChange={event =>
                set({
                  auto: {
                    keep: true,
                    redo: run.auto?.redo ?? 1,
                    animate: true,
                    ...(event.target.value === 'lines' ? { animateOnly: 'lines' as const } : {}),
                  },
                })
              }
            >
              <option value="all">every shot</option>
              <option value="lines">shots with a line</option>
            </select>
          </label>
        </fieldset>
        {run.auto?.keep ? (
          <label
            className="flex items-center gap-1 text-sm"
            title="The first shot of each script scene renders its empty room, and every shot of that scene is set in that room (the shots stop changing kitchens). The room photo takes the pose map's place: the pose stays in words."
          >
            <input
              type="checkbox"
              checked={run.auto.oneRoom === true}
              disabled={disabled || run.state === 'running'}
              data-testid="scene-run-one-room"
              onChange={event => {
                const { oneRoom: _was, ...auto } = run.auto!;
                set({ auto: { ...auto, ...(event.target.checked ? { oneRoom: true } : {}) } });
              }}
            />
            One room a scene
          </label>
        ) : null}
        {reviewGroups.length ? (
          <div className="space-y-1" data-testid="scene-run-flagged">
            <p className="type-caption font-medium">{reviewSummary}</p>
            {reviewGroups.map(({ group, shots }) => (
              <div key={group} className="space-y-0.5">
                <p className="type-caption text-[var(--text-muted)]">{group}</p>
                <ul className="space-y-1">
                  {shots.map(shot => (
                    <li
                      key={shot.sceneId}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"
                      data-failed={shot.failed ? 'true' : undefined}
                    >
                      {shot.thumb ? (
                        // eslint-disable-next-line @next/next/no-img-element -- a ComfyUI take
                        <img
                          src={shot.thumb}
                          alt=""
                          className="aspect-video w-32 shrink-0 rounded-[var(--radius-sm)] object-cover"
                        />
                      ) : (
                        <span className="type-caption flex aspect-video w-32 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] text-[var(--text-muted)]">
                          {shot.failed ? 'No take' : ''}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{shot.name}</span>
                        <span
                          className={`type-caption block ${shot.failed ? 'text-[var(--tint-danger-text)]' : 'text-[var(--text-muted)]'}`}
                        >
                          {shot.why}
                        </span>
                      </span>
                      {onOpenScene && byId.has(shot.sceneId) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={disabled}
                          data-testid={`scene-run-flagged-open-${shot.sceneId}`}
                          onClick={() => onOpenScene(shot.sceneId)}
                        >
                          Open
                        </Button>
                      ) : null}
                      {onTalkedClip && !shot.failed && sceneClipTalked(byId.get(shot.sceneId)) ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            data-testid={`scene-run-talked-use-${shot.sceneId}`}
                            title="Its clip talked on every try though the shot has no line. Use it: Cut ends it before it talks, or plays it quiet."
                            onClick={() => onTalkedClip(shot.sceneId, 'use')}
                          >
                            Use the clip anyway
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={disabled || run.state === 'running' || run.state === 'handed'}
                            data-testid={`scene-run-talked-another-${shot.sceneId}`}
                            title={
                              run.state === 'running' || run.state === 'handed'
                                ? 'Once the run is over: the run animates this shot again'
                                : 'The run animates this shot again, heard and checked (the talking clip is let go)'
                            }
                            onClick={() => onTalkedClip(shot.sceneId, 'another')}
                          >
                            Make another
                          </Button>
                        </>
                      ) : null}
                      {shot.failed ? null : (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-testid={`scene-run-flagged-fine-${shot.sceneId}`}
                          title="You looked: it's fine — off the list"
                          onClick={() => {
                            const { [shot.sceneId]: _gone, ...rest } = run.flagged ?? {};
                            set({ flagged: rest });
                          }}
                        >
                          Looks fine
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : null}
        <ol className="space-y-0.5">
          {run.items.map(item => {
            const scene = byId.get(item.sceneId);
            const entry =
              plan.queued.find(e => e.sceneId === item.sceneId) ??
              plan.left.find(e => e.sceneId === item.sceneId);
            const status = !scene
              ? 'gone'
              : !item.include
                ? 'left out'
                : run.skipKept && sceneKeptForRun(scene, scenes)
                  ? 'has a kept take'
                  : run.skipKept && scene.keptTakeId && queuedIds.has(item.sceneId)
                    ? // Its kept take was made before the shot changed (stale takes): a new take.
                      `${keptStaleLine(keptTakeStaleness(scene, scenes)).replace(/^Kept take/, 'kept take')} — a new take`
                    : queuedIds.has(item.sceneId)
                      ? `${entry?.engine} · ${entry?.takes === 2 ? 'two takes · ' : ''}${formatEta(entry?.estimateSec ?? 0)}`
                      : leftIds.has(item.sceneId)
                        ? 'past the limits'
                        : '';
            return (
              <li
                key={item.sceneId}
                className="flex items-center gap-2 text-sm"
                data-testid={`scene-run-item-${item.sceneId}`}
                data-queued={queuedIds.has(item.sceneId)}
              >
                <input
                  type="checkbox"
                  aria-label={`Include ${scene?.name ?? 'this Shot'}`}
                  checked={item.include}
                  disabled={disabled || run.state === 'running' || !scene}
                  onChange={event =>
                    set({
                      items: run.items.map(entry =>
                        entry.sceneId === item.sceneId
                          ? { ...entry, include: event.target.checked }
                          : entry
                      ),
                    })
                  }
                />
                <span
                  className={`min-w-0 flex-1 truncate ${queuedIds.has(item.sceneId) ? '' : 'text-[var(--text-muted)]'}`}
                >
                  {scene?.name ?? item.sceneId}
                </span>
                {/* Each Shot renders with its own mood and people (audit A4): said per row. */}
                {scene ? (
                  <span
                    className="type-caption shrink-0 text-[var(--text-muted)]"
                    data-testid={`scene-run-item-mood-${item.sceneId}`}
                    title="This Shot’s own mood and people: what the run renders it with"
                  >
                    {shotMoodLine(scene, adultStatus)}
                  </span>
                ) : null}
                <span className="type-caption text-[var(--text-muted)]">{status}</span>
              </li>
            );
          })}
        </ol>
        <div className="flex flex-wrap items-center gap-2">
          {children}
          {choosing && onOpenScene ? (
            <StepButton
              size="sm"
              busy={disabled}
              testId="scene-run-choose"
              title="Opens the first shot without a kept take on Shot: keep its best take (★), then the next"
              onClick={() => onOpenScene(toChoose[0]!)}
            >
              Choose the keepers ({toChoose.length})
            </StepButton>
          ) : null}
          {/* A prepared run too, once not already made to animate: every shot kept before it ran
              (cut from its master) leaves nothing to render, and nothing to start (2026-11-18). */}
          {(run.state === 'done' ||
            run.state === 'cancelled' ||
            run.state === 'paused' ||
            (run.state === 'prepared' && !run.auto?.animate)) &&
          toAnimate > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              data-testid="scene-run-animate-kept"
              title="The run again on this page, rendering nothing new: each kept take made a clip (a talking clip when its shot has a line)"
              onClick={() => onChange(animateKeptRun(run))}
            >
              Animate the kept takes ({toAnimate})
            </Button>
          ) : null}
          {/* After a Preview run: its drafts made to move, at the Draft size, for the animatic. */}
          {run.tier === 'preview' &&
          (run.state === 'done' || run.state === 'cancelled' || run.state === 'paused') &&
          previewsWaiting > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled}
              data-testid="scene-run-animate-previews"
              title="The run again on this page, rendering no stills: each preview made a clip at the Draft size (768 on MiniMax-H3, about twice as fast), for the animatic"
              onClick={() => onChange(animatePreviewsRun(run))}
            >
              Animate the previews at Draft ({previewsWaiting})
            </Button>
          ) : null}
          <DangerAction
            // Asks via confirmLoss(shotRunDiscardQuestion) with shot count.
            confirm={null}
            disabledReason={run.state === 'running' ? 'Pause or cancel the run first' : null}
            busy={disabled && run.state !== 'running'}
            testId="scene-run-discard"
            onClick={() =>
              void confirmLoss(shotRunDiscardQuestion(run.items.length))
                .then(ok => {
                  if (ok) onChange(null);
                })
                .catch(error =>
                  pushAppToast({
                    tone: 'danger',
                    text: error instanceof Error ? error.message : 'Could not discard the run.',
                  })
                )
            }
          >
            Discard run
          </DangerAction>
        </div>
      </div>
    </ToolSection>
  );
}
