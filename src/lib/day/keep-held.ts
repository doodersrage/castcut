/**
 * What the adult check's held list says of a Shot's takes, when a run picks the one to keep
 * (bestSceneTake), asked right before keeping (run-loop-server.ts). Never picked: a take it
 * withholds, one that waits with no yes from any check, and one it can't tell. One that passed and
 * only waits for the server's own check may be, as one more thing unchecked. What is kept already
 * is never taken off for it. Pure.
 */
import { SERVER_CHECK_NOT_FINISHED, type EpisodeTakePick } from './episode-run';
import { withRunLog, type SceneRun } from './scene-run';
import type { SavedScene, SceneTake } from './scenes';
import { keptAsYours } from './take-made-from';

/** 'passed-waits': a yes here, the server's own check not finished. 'waits': no yes yet. */
export type TakeHeldNow = 'clear' | 'passed-waits' | 'waits' | 'withheld' | 'unread';
export type TakesHeld = (take: SceneTake) => TakeHeldNow;

/** The addresses a take is asked about by, beside its job. */
export function takeAddresses(
  take: Pick<SceneTake, 'imageUrl' | 'rawUrl' | 'framedUrl'>
): string[] {
  return [...new Set([take.imageUrl, take.rawUrl, take.framedUrl])].filter((url): url is string =>
    Boolean(url?.trim())
  );
}

const LIST_UNREAD = 'whether the adult check holds its takes couldn’t be checked';

/** A line of What it did, said once a run. */
function said(run: SceneRun, sceneId: string, detail: string, at: number): SceneRun {
  if (run.log.some(entry => entry.sceneId === sceneId && entry.detail === detail)) return run;
  return withRunLog(run, { at, sceneId, event: 'flagged', detail });
}

/**
 * What the list left out of a pick, said in What it did — and what follows from it:
 * - `noRedo`: nothing is left to keep, but only because takes wait or can't be told: another take
 *   wouldn't help, so none is rendered for it.
 * - `stays`: the take you kept by hand was left out: no other is kept over it.
 */
export function withRunHeldTakes(
  run: SceneRun,
  scene: Pick<SavedScene, 'id' | 'name' | 'takes' | 'keptTakeId' | 'keptBy'>,
  held: TakesHeld,
  pick: EpisodeTakePick | null,
  at: number
): { run: SceneRun; noRedo: boolean; stays: boolean } {
  const asked = scene.takes
    .map((take, index) => ({ take, n: index + 1 }))
    .filter(
      ({ take }) =>
        take.id === scene.keptTakeId || (take.review !== 'rejected' && take.tier !== 'preview')
    )
    .map(entry => ({ ...entry, now: held(entry.take) }));
  const yours = keptAsYours(scene);
  let next = run;
  const say = (words: string) => {
    next = said(next, scene.id, `${scene.name}: ${words}`, at);
  };
  if (asked.length > 0 && asked.every(({ now }) => now === 'unread')) {
    say(`${LIST_UNREAD} — nothing new is kept`);
  } else {
    for (const { take, n, now } of asked) {
      const kept = take.id === scene.keptTakeId;
      const which = kept ? `${yours ? 'your' : 'its'} kept take` : `take ${n}`;
      if (now === 'withheld') {
        say(
          kept
            ? `${which} is withheld by the adult check`
            : `${which} left out: withheld by the adult check`
        );
      } else if (now === 'waits') {
        say(
          kept
            ? `${which} waits for its adult check`
            : `${which} waits for its adult check — not kept`
        );
      } else if (now === 'unread') {
        say(
          `${which}: whether the adult check holds it couldn’t be checked${kept ? '' : ' — not kept'}`
        );
      }
    }
  }
  const keptNow = asked.find(({ take }) => take.id === scene.keptTakeId)?.now;
  return {
    run: next,
    noRedo: !pick && asked.some(({ now }) => now === 'waits' || now === 'unread'),
    stays: yours && keptNow !== undefined && keptNow !== 'clear' && keptNow !== 'passed-waits',
  };
}

/** What a run logs of a take it kept with nothing found on it. */
export function keptCleanDetail(name: string, pick: Pick<EpisodeTakePick, 'unchecked'>): string {
  return pick.unchecked.includes(SERVER_CHECK_NOT_FINISHED)
    ? `${name}: kept; ${SERVER_CHECK_NOT_FINISHED}`
    : `${name}: passed its checks`;
}

/** And of one it kept with something to check (`why`). */
export function keptToCheckDetail(
  name: string,
  why: string,
  pick: Pick<EpisodeTakePick, 'unchecked'>
): string {
  const waits = pick.unchecked.includes(SERVER_CHECK_NOT_FINISHED);
  return `${name}: ${why}${waits ? `; ${SERVER_CHECK_NOT_FINISHED}` : ''}`;
}

/** The takes this run kept, which it asks about once more as it ends. */
export function takesRunKept(
  run: Pick<SceneRun, 'outcomes' | 'auto'>,
  scenes: readonly SavedScene[]
): Array<{ scene: SavedScene; take: SceneTake }> {
  if (!run.auto?.keep) return [];
  return scenes.flatMap(scene => {
    if (run.outcomes?.[scene.id] !== 'landed' || !scene.keptTakeId || keptAsYours(scene)) return [];
    const take = scene.takes.find(entry => entry.id === scene.keptTakeId);
    return take ? [{ scene, take }] : [];
  });
}

/** As a run ends: a take it kept that the adult check still holds is on its list to check. */
export function withRunKeptStillHeld(
  run: SceneRun,
  scenes: readonly SavedScene[],
  held: TakesHeld,
  at: number
): SceneRun {
  let next = run;
  for (const { scene, take } of takesRunKept(run, scenes)) {
    const now = held(take);
    if (now === 'clear') continue;
    const why =
      now === 'withheld'
        ? 'withheld by the adult check'
        : now === 'unread'
          ? 'whether the adult check holds it couldn’t be checked'
          : SERVER_CHECK_NOT_FINISHED;
    const before = next.flagged?.[scene.id];
    if (before?.includes(why)) continue;
    next = said(
      {
        ...next,
        flagged: { ...(next.flagged ?? {}), [scene.id]: before ? `${before}, ${why}` : why },
      },
      scene.id,
      `${scene.name}: its kept take, as the run ended: ${why}`,
      at
    );
  }
  return next;
}
