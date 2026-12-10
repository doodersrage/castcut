/**
 * A shot with no line whose clip talked on every try (the user's decision, 2026-12-08): "Default:
 * show the still. … keep the clip as a rejected take, show the still in the film, and list it in
 * 'To check' as 'talked on every try', with one click to use the clip anyway or make another."
 * The run's side of those two clicks; the take's side is in scenes.ts (withRejectedClipUsed,
 * withRejectedClipDropped). Pure.
 */
import { CLIP_TALKED_FLAG } from './animate-kept';
import { withoutCheckPhrases } from './run-recheck';
import { animateKeptRun, withRunLog, type SceneRun } from './scene-run';
import { takeClipRejected, type SavedScene } from './scenes';

/** The Scene's kept take has a clip set aside for talking on every try. */
export function sceneClipTalked(
  scene: Pick<SavedScene, 'takes' | 'keptTakeId'> | null | undefined
): boolean {
  if (!scene) return false;
  return takeClipRejected(scene.takes.find(take => take.id === scene.keptTakeId)) === 'talked';
}

/** The run with "talked on every try" taken off the Scene's To check (the rest stays). */
export function withRunTalkedOff(run: SceneRun, sceneId: string, now = Date.now()): SceneRun {
  const had = run.flagged?.[sceneId];
  if (had === undefined || !had.includes(CLIP_TALKED_FLAG)) return run;
  const left = withoutCheckPhrases(had, [CLIP_TALKED_FLAG]);
  const { [sceneId]: _gone, ...rest } = run.flagged ?? {};
  return { ...run, flagged: left ? { ...rest, [sceneId]: left } : rest, updatedAt: now };
}

/**
 * "Use the clip anyway": the run with it off To check, and said in What it did. The take's clip
 * goes back with scenes.ts withRejectedClipUsed.
 */
export function clipAnywayRun(
  run: SceneRun,
  scene: Pick<SavedScene, 'id' | 'name'>,
  now = Date.now()
) {
  return withRunLog(withRunTalkedOff(run, scene.id, now), {
    at: now,
    sceneId: scene.id,
    event: 'animated',
    detail: `${scene.name}: its clip that talked is used anyway — Cut ends it before it talks, or plays it quiet`,
  });
}

/**
 * "Make another": the run made again to animate this one shot's kept take — heard and checked as
 * every run's clip (animate-kept.ts), on the server — with the other shots left out (still listed,
 * as Animate the kept takes lists them) and their To check kept. The take's set-aside clip is let
 * go first (scenes.ts withRejectedClipDropped), so the run animates it.
 */
export function makeAnotherClipRun(
  run: SceneRun,
  scene: Pick<SavedScene, 'id' | 'name'>,
  now = Date.now()
): SceneRun {
  const base = animateKeptRun(run, now);
  // Picked by you: animated line or not.
  const { animateOnly: _only, ...auto } = base.auto ?? { redo: 0 };
  const { [scene.id]: _this, ...flagged } = withRunTalkedOff(run, scene.id, now).flagged ?? {};
  const { log, ...rest } = base;
  return {
    ...rest,
    items: run.items.map(item => ({ ...item, include: item.sceneId === scene.id })),
    auto: { ...auto, keep: true, animate: true, redo: base.auto?.redo ?? 0 },
    ...(Object.keys(flagged).length ? { flagged } : {}),
    // Its last entry says what this run is for (animateKeptRun's said "the kept takes").
    log: [
      ...log.slice(0, -1),
      { at: now, sceneId: scene.id, event: 'prepared', detail: `${scene.name}: another clip` },
    ],
    updatedAt: now,
  };
}
