'use client';

import NoteText from '@/components/ui/NoteText';
import { PLATE_CUTOUT_WAITING } from '@/lib/day/run-start-cutout';
import { SERVER_RUN_NOT_SHOWN } from '@/lib/day/run-patches-client';
import { RUN_START_ADULT_WAITING } from '@/lib/day/run-start-adult';
import { usePathname, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { RunTwoPeopleOutfits } from '@/components/fitting/TwoPeopleOutfits';
import { checksOffLine } from '@/lib/day/episode-run';
import { outOfMemoryLine } from '@/lib/day/run-oom';
import { freeVramLine } from '@/lib/day/run-free-vram';
import { clipsNotCheckedLine, runClipsNotChecked } from '@/lib/day/run-clip-adult';
import {
  animateKeptHref,
  runKeptByHandEntries,
  runProgress,
  runRecheckDoneLine,
  runRecheckLine,
  runStaleKeptEntries,
  runClipFailedEntries,
  runVersionWaitingEntries,
  runPausedChangesLine,
  type SceneRun,
} from '@/lib/day/scene-run';
import type { SavedScene } from '@/lib/day/scenes';
import { fallbackLine } from '@/lib/llm/fallback-tally';
import { useEffect, useState } from 'react';
import { cutReadyCoverageLine, type CutReadyMark } from '@/lib/film/cut-ready';
import { fetchCutReadyMark } from '@/lib/film/ready-to-cut-client';
import LowSpaceNote from '@/components/LowSpaceNote';
import { runSpaceEstimateBytes } from '@/lib/storage/usage';

/**
 * A server run done with "cut when done": how far the server got reading its lines ahead of the
 * cut (cut-ready-server.ts), asked once the run is done (again while it is still reading).
 */
function useReadAheadLine(run: SceneRun): string | null {
  const [mark, setMark] = useState<CutReadyMark | null>(null);
  const asking = run.onServer === true && run.state === 'done';
  const runId = run.id;
  const reading = mark?.status === 'running';
  useEffect(() => {
    if (!asking) return;
    let stopped = false;
    const ask = () =>
      void fetchCutReadyMark(runId).then(found => {
        if (!stopped) setMark(found);
      });
    ask();
    const timer = reading ? window.setInterval(ask, 30_000) : undefined;
    return () => {
      stopped = true;
      if (timer) window.clearInterval(timer);
    };
  }, [asking, reading, runId]);
  if (!asking || !mark) return null;
  if (mark.status === 'running') return 'reading the lines ahead of the cut…';
  if (mark.status === 'error') return `the lines weren’t read ahead: ${mark.error ?? 'it stopped'}`;
  return mark.coverage ? cutReadyCoverageLine(mark.coverage) : null;
}

const STATE_LABELS: Record<SceneRun['state'], string> = {
  prepared: 'Ready',
  running: 'Running',
  paused: 'Paused',
  handed: 'In ComfyUI',
  done: 'Done',
  cancelled: 'Cancelled',
};

/** A step of the server's run this page couldn't add yet (useSceneRun serverRunNotShown). */
export function ServerRunNotShown() {
  return (
    <span
      className="type-caption text-[var(--tint-warning-text,var(--accent-text))]"
      role="status"
      data-testid="scene-run-not-shown"
    >
      {SERVER_RUN_NOT_SHOWN}
    </span>
  );
}

/**
 * A run's controls and record (M5 W4 / W5): Start or Resume, Pause and Cancel (after the take in
 * flight), how far it got, why it stopped, and every step it took. A run renders on the server
 * (Scene brief item 5): the page can close. Queue all is only for a run stored before that.
 */
export default function SceneRunControls({
  run,
  scenes,
  looping,
  stopping,
  disabled,
  onStart,
  onQueueAll,
  onStop,
  clipJob,
  waitingForCutout = false,
  waitingForAdult = false,
  serverRunNotShown = false,
  startVariant = 'primary',
}: {
  run: SceneRun;
  scenes: readonly SavedScene[];
  /** The clip job going on the card (scene-run.ts cardClipJob): its Animate button waits. */
  clipJob?: { sceneId: string; takeId: string } | null;
  looping: boolean;
  stopping: 'pause' | 'cancel' | null;
  disabled?: boolean;
  onStart: () => void;
  onQueueAll?: () => void;
  onStop: (how: 'pause' | 'cancel') => void;
  /** Start is waiting for the plate's cut-out before it sends the run (run-start-cutout.ts). */
  waitingForCutout?: boolean;
  /** Start is waiting for this page's Adult status before it sends the run (run-start-adult.ts). */
  waitingForAdult?: boolean;
  /** The server's last step couldn't be applied on this page (run-patches-client.ts). */
  serverRunNotShown?: boolean;
  /** Start / Resume's look: solid unless the page's one solid button is another (Short). */
  startVariant?: 'primary' | 'secondary';
}) {
  const progress = runProgress(run, scenes);
  const nameOf = (id?: string) => scenes.find(scene => scene.id === id)?.name ?? id ?? '';
  // The takes it kept with checks that couldn't run (the LLM busy, off, no vision model).
  const checkLine = run.checkTally ? fallbackLine(run.checkTally, { notTheLlm: false }) : null;
  // The LLM switched off by choice: said once, its takes not listed to check.
  const offLine = checksOffLine(run.checksOff);
  // Clips held because their check could not finish: counted here, why on each one's line.
  const notCheckedLine = clipsNotCheckedLine(runClipsNotChecked(run.log));
  // Its missed checks waiting for the LLM, or running again, after the run (run-recheck-server.ts).
  const recheckLine = runRecheckLine(run);
  // What the re-check did, once over: from the run's record, so it always shows.
  const recheckDone = runRecheckDoneLine(run);
  // Takes ComfyUI ran out of memory on (the LLM unloaded, each tried once more): counted.
  const oomLine = outOfMemoryLine(run.outOfMemory);
  // Settings → Free VRAM after Max on a server run: freed, and skipped with why (audit B9).
  const freeVramDid = freeVramLine(run.freeVram);
  const router = useRouter();
  const pathname = usePathname();
  // Shots where the take you kept by hand stood over the run's (Scene revision design, step 4) —
  // and where the run animated its own while yours has no clip: Animate yours, on Shot.
  const keptByHand = runKeptByHandEntries(
    run,
    scenes,
    (sceneId, takeId) => clipJob?.sceneId === sceneId && clipJob.takeId === takeId
  );
  // Shots whose kept take is yours and stale: kept as you chose, the run's new take beside it.
  const staleKept = runStaleKeptEntries(run, scenes);
  // Shots it rendered as saved while another version waited for your choice (3b).
  const versionWaiting = runVersionWaitingEntries(run, scenes);
  // Shots whose clip failed (never silent, 2026-12-08): why, while the still is shown.
  const clipFailed = runClipFailedEntries(run, scenes);
  const animateKept = (sceneId: string) =>
    router.push(
      animateKeptHref(sceneId, run.castId, pathname?.startsWith('/m/') ? '/m/scene' : '/scene')
    );
  // The lines read ahead of its cut (a server run done with "cut when done").
  const readAheadLine = useReadAheadLine(run);
  const whatItDid =
    run.log.length +
    keptByHand.length +
    staleKept.length +
    versionWaiting.length +
    clipFailed.length +
    (readAheadLine ? 1 : 0) +
    (run.planNotes?.length ?? 0) +
    (checkLine ? 1 : 0) +
    (offLine ? 1 : 0) +
    (notCheckedLine ? 1 : 0) +
    (recheckDone ? 1 : 0) +
    (oomLine ? 1 : 0) +
    (freeVramDid ? 1 : 0);
  const finished = run.state === 'done' || run.state === 'cancelled';
  // Rendering on the server (one run mode, Scene brief item 5): the page has no loop of its own
  // to watch, but Pause and Cancel work the same — the server stops after the take it is on.
  const live = looping || (run.onServer === true && run.state === 'running');
  const handed = run.handOff ? Object.keys(run.handOff.handed).length : 0;
  // Before Start or Resume: warn (never block) when the disk is low for what is left to render.
  const toRender = Math.max(0, Math.min(run.maxTakes, progress.total - progress.done));
  const spaceEstimate = runSpaceEstimateBytes({
    takes: toRender,
    animate: Boolean(run.auto?.animate || run.animatePreviews),
  });
  const beforeStart = !finished && !live && run.state !== 'handed' && toRender > 0;
  return (
    <div className="w-full space-y-2" data-testid="scene-run-controls">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="type-caption font-medium"
          data-testid="scene-run-state"
          data-state={run.state}
        >
          {STATE_LABELS[run.state]} · {progress.done} of {progress.total} done
          {run.handOff && handed > progress.done ? ` · ${handed - progress.done} in ComfyUI` : ''}
          {run.current ? ` · now: ${nameOf(run.current.sceneId)}` : ''}
          {stopping ? ` · ${stopping === 'pause' ? 'pausing' : 'cancelling'} after this take` : ''}
        </span>
        {!finished && !live && run.state !== 'handed' ? (
          <Button
            size="sm"
            variant={startVariant}
            disabled={disabled || progress.total === progress.done}
            data-testid="scene-run-start"
            onClick={onStart}
          >
            {run.state === 'prepared' ? 'Start the run' : 'Resume'}
          </Button>
        ) : null}
        {!live && runPausedChangesLine(run) ? (
          <span
            className="type-caption text-[var(--text-muted)]"
            data-testid="scene-run-paused-changes"
          >
            {runPausedChangesLine(run)}
          </span>
        ) : null}
        {waitingForCutout ? (
          <span
            className="type-caption text-[var(--text-muted)]"
            role="status"
            data-testid="scene-run-waiting-cutout"
          >
            {PLATE_CUTOUT_WAITING}
          </span>
        ) : null}
        {waitingForAdult ? (
          <span
            className="type-caption text-[var(--text-muted)]"
            role="status"
            data-testid="scene-run-waiting-adult"
          >
            {RUN_START_ADULT_WAITING}
          </span>
        ) : null}
        {serverRunNotShown ? <ServerRunNotShown /> : null}
        {/* An episode run judges each take on the card: it can't hand them all off. Only a run
            stored before every run went to the server (it renders on the page) still offers it. */}
        {run.state === 'prepared' && !live && onQueueAll && !run.onServer && !run.auto?.keep ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || progress.total === progress.done}
            data-testid="scene-run-queue-all"
            title="Put every take together now and hand them all to ComfyUI — then this page can close. Checks that run on the card (face finish, review) don’t run on them."
            onClick={onQueueAll}
          >
            Queue all
          </Button>
        ) : null}
        {live ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={Boolean(stopping)}
              data-testid="scene-run-pause"
              title="Stop after the take rendering now"
              onClick={() => onStop('pause')}
            >
              Pause
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={stopping === 'cancel'}
              data-testid="scene-run-cancel"
              title="Stop for good after the take rendering now (nothing else is queued)"
              onClick={() => onStop('cancel')}
            >
              Cancel
            </Button>
          </>
        ) : !finished && run.state !== 'prepared' ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid="scene-run-cancel"
            title={
              run.state === 'handed'
                ? 'Take the takes ComfyUI hasn’t started out of its queue'
                : undefined
            }
            onClick={() => onStop('cancel')}
          >
            Cancel
          </Button>
        ) : null}
      </div>
      {beforeStart ? (
        <LowSpaceNote estimateBytes={spaceEstimate} purpose="run" what="This run" />
      ) : null}
      {/* Before it starts: the two people of its two-person shots, side by side (Outfit brief
          item 6) — advice only; folded on the phone. */}
      {run.state === 'prepared' ? (
        <RunTwoPeopleOutfits
          run={run}
          scenes={scenes}
          folded={pathname?.startsWith('/m/') === true}
        />
      ) : null}
      {run.stopReason && run.state === 'paused' ? (
        <p className="type-caption ui-status-danger" data-testid="scene-run-stop-reason">
          {run.stopReason}
        </p>
      ) : null}
      {(run.state === 'running' || looping) && run.handOff ? (
        <p className="type-caption text-[var(--text-muted)]">
          Handing each take to ComfyUI — keep this page open until they are all queued (the first
          take in an outfit dresses its plate first).
        </p>
      ) : run.state === 'running' || looping ? (
        <p className="type-caption text-[var(--text-muted)]">
          It runs while this page is open — closing it pauses the run, and it resumes from here.
        </p>
      ) : null}
      {run.state === 'handed' ? (
        <p className="type-caption text-[var(--text-muted)]" data-testid="scene-run-handed-note">
          Every take is in ComfyUI’s queue — this page can close. Each lands on its own shot.
        </p>
      ) : null}
      {recheckLine ? (
        <p
          className="type-caption text-[var(--text-muted)]"
          data-testid="scene-run-recheck"
          data-state={run.recheck?.state}
        >
          {recheckLine}
        </p>
      ) : null}
      {run.planNotes?.length || checkLine || offLine || recheckDone || oomLine ? (
        // Where the LLM gave up planning it, or checking its takes (no silent fallbacks): said,
        // not only logged.
        <ul className="space-y-0.5" data-testid="scene-run-plan-notes">
          {(run.planNotes ?? []).map(note => (
            <li key={note} className="type-caption ui-status-warning">
              {/* A setting path it names (Quality → Advanced → Checks) is a link. */}
              <NoteText text={note} />
            </li>
          ))}
          {checkLine ? (
            <li className="type-caption ui-status-warning" data-testid="scene-run-check-tally">
              {checkLine}
            </li>
          ) : null}
          {offLine ? (
            <li
              className="type-caption text-[var(--text-muted)]"
              data-testid="scene-run-checks-off"
            >
              {offLine}
            </li>
          ) : null}
          {recheckDone ? (
            <li
              className="type-caption text-[var(--text-muted)]"
              data-testid="scene-run-recheck-done"
            >
              {recheckDone}
            </li>
          ) : null}
          {oomLine ? (
            <li className="type-caption ui-status-warning" data-testid="scene-run-out-of-memory">
              {oomLine}
            </li>
          ) : null}
        </ul>
      ) : null}
      <details data-testid="scene-run-log">
        <summary className="type-caption cursor-pointer text-[var(--text-muted)]">
          What it did ({whatItDid})
        </summary>
        {readAheadLine ? (
          <p
            className="mt-1 type-caption"
            data-event="read-ahead"
            data-testid="scene-run-read-ahead"
          >
            <span className="font-medium">the cut</span> · {readAheadLine}
          </p>
        ) : null}
        {offLine ? (
          <p className="mt-1 type-caption" data-event="checks-off">
            <span className="font-medium">checks</span> · {offLine}
          </p>
        ) : null}
        {notCheckedLine ? (
          <p
            className="mt-1 type-caption text-[var(--tint-warning-text)]"
            data-event="clips-not-checked"
            data-testid="scene-run-clips-not-checked"
          >
            <span className="font-medium">checks</span> · {notCheckedLine}
          </p>
        ) : null}
        {recheckDone ? (
          <p className="mt-1 type-caption" data-event="rechecked">
            <span className="font-medium">checks</span> · {recheckDone}
          </p>
        ) : null}
        {oomLine ? (
          <p className="mt-1 type-caption" data-event="out-of-memory">
            <span className="font-medium">memory</span> · {oomLine}
          </p>
        ) : null}
        {freeVramDid ? (
          <p className="mt-1 type-caption" data-event="free-vram" data-testid="scene-run-free-vram">
            <span className="font-medium">memory</span> · {freeVramDid}
          </p>
        ) : null}
        {clipFailed.map(entry => (
          <p
            key={entry.sceneId}
            className="mt-1 type-caption text-[var(--tint-warning-text)]"
            data-event="clip-failed"
            data-scene={entry.sceneId}
            data-testid={`scene-run-clip-failed-${entry.sceneId}`}
          >
            <span className="font-medium">clip</span> · {entry.line}
          </p>
        ))}
        {keptByHand.map(entry =>
          entry.needsClip ? (
            <p
              key={entry.sceneId}
              className="mt-1 type-caption flex flex-wrap items-center gap-x-2 gap-y-1"
              data-event="kept-no-clip"
              data-scene={entry.sceneId}
            >
              <span>
                <span className="font-medium">{entry.sceneName}</span> · {entry.line}
              </span>
              <Button
                size="sm"
                variant="secondary"
                data-testid={`scene-run-animate-kept-${entry.sceneId}`}
                disabled={entry.needsClip.running}
                aria-busy={entry.needsClip.running || undefined}
                title="Open the shot on Shot with your kept take ready to animate"
                onClick={() => animateKept(entry.sceneId)}
              >
                {entry.needsClip.running
                  ? `Animating take ${entry.needsClip.take}…`
                  : `Animate take ${entry.needsClip.take}`}
              </Button>
            </p>
          ) : (
            <p key={entry.sceneId} className="mt-1 type-caption" data-event="kept-by-hand">
              <span className="font-medium">kept</span> · {entry.line}
            </p>
          )
        )}
        {staleKept.map(entry => (
          <p
            key={entry.sceneId}
            className="mt-1 type-caption"
            data-event="stale-kept"
            data-scene={entry.sceneId}
          >
            <span className="font-medium">kept</span> · {entry.line}
          </p>
        ))}
        {versionWaiting.map(entry => (
          <p
            key={entry.sceneId}
            className="mt-1 type-caption"
            data-event="version-waiting"
            data-scene={entry.sceneId}
          >
            <span className="font-medium">version</span> · {entry.line}
          </p>
        ))}
        {checkLine ? (
          <p className="mt-1 type-caption" data-event="unchecked">
            <span className="font-medium">checks</span> · {checkLine}
          </p>
        ) : null}
        {run.planNotes?.length ? (
          <ul className="mt-1 space-y-0.5" data-testid="scene-run-log-plan">
            {run.planNotes.map(note => (
              <li key={note} className="type-caption" data-event="fallback">
                <span className="font-medium">planned</span> · {note}
              </li>
            ))}
          </ul>
        ) : null}
        <ol className="mt-1 max-h-48 space-y-0.5 overflow-auto">
          {[...run.log].reverse().map((entry, index) => (
            <li key={`${entry.at}-${index}`} className="type-caption" data-event={entry.event}>
              <span className="text-[var(--text-muted)]">
                {new Date(entry.at).toLocaleTimeString()}
              </span>{' '}
              <span className="font-medium">{entry.event}</span>
              {entry.sceneId ? ` · ${nameOf(entry.sceneId)}` : ''}
              {entry.detail ? (
                <>
                  {' · '}
                  <NoteText text={entry.detail} />
                </>
              ) : null}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}
