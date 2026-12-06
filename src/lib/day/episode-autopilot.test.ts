import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  autopilotRun,
  DEFAULT_EPISODE_AUTOPILOT,
  normalizeEpisodeAutopilot,
  partsToConfirm,
} from './episode-autopilot';
import { normalizeEpisodeRunAuto } from './episode-run';
import { normalizeSceneRun, type SceneRun } from './scene-run';

const run = (items: number): SceneRun => ({
  id: 'r1',
  castId: 'lena',
  scriptId: 's1',
  label: 'Ep',
  items: Array.from({ length: items }, (_, i) => ({ sceneId: `s${i}`, include: i !== 0 })),
  maxTakes: 8,
  maxMinutes: 30,
  skipKept: true,
  state: 'prepared',
  position: 0,
  log: [],
  createdAt: 1,
  updatedAt: 1,
});

describe('episode autopilot', () => {
  it('confirms only the names that match one Cast member', () => {
    assert.deepEqual(
      partsToConfirm([
        { speaker: 'LENA', castId: 'lena', status: 'suggested', how: 'name' },
        { speaker: 'ROB', castId: 'rob', status: 'confirmed' },
        { speaker: 'TOMMY', status: 'unknown' },
        { speaker: 'GABLE', castId: null, status: 'confirmed' },
      ]),
      [{ speaker: 'LENA', castId: 'lena' }]
    );
  });

  it('starts the run as an episode, its limits fitted to the script', () => {
    const started = autopilotRun(run(11), { ...DEFAULT_EPISODE_AUTOPILOT, redo: 2, animate: 'lines' });
    // Ten Scenes in it (one left out), a take each and two redos.
    assert.equal(started.maxTakes, 30);
    assert.equal(started.maxMinutes, 24 * 60);
    // Unattended: a reload goes on by itself.
    assert.equal(started.resumeOnReload, true);
    assert.deepEqual(started.auto, {
      keep: true,
      redo: 2,
      animate: true,
      animateOnly: 'lines',
      cutWhenDone: true,
    });
    // Stored and read back, the cut is still asked for.
    assert.deepEqual(normalizeEpisodeRunAuto(JSON.parse(JSON.stringify(started.auto))), started.auto);
    const still = autopilotRun(run(3), { ...DEFAULT_EPISODE_AUTOPILOT, cutWhenDone: false });
    assert.deepEqual(still.auto, { keep: true, redo: 1, animate: false });
    assert.equal(still.onServer, undefined, 'on the page unless asked');
  });

  it('keeps where the LLM gave up planning it with the run, and reads it back (old runs: none)', () => {
    const note = 'Shot plans: 2 of 11 scenes planned by the rules, not the LLM — the LLM is off (2).';
    const started = autopilotRun(run(11), DEFAULT_EPISODE_AUTOPILOT, [note]);
    assert.deepEqual(started.planNotes, [note]);
    const back = normalizeSceneRun(JSON.parse(JSON.stringify(started)))!;
    assert.deepEqual(back.planNotes, [note]);
    assert.equal(autopilotRun(run(3), DEFAULT_EPISODE_AUTOPILOT).planNotes, undefined);
    // A run stored before plan notes, and one with a broken list.
    const { planNotes: _gone, ...old } = started;
    assert.equal(normalizeSceneRun(JSON.parse(JSON.stringify(old)))!.planNotes, undefined);
    const broken = normalizeSceneRun(
      JSON.parse(JSON.stringify({ ...started, planNotes: [3, '', ' kept ', null] }))
    )!;
    assert.deepEqual(broken.planNotes, ['kept']);
  });

  it('Render the short: the server renders it, its clips too', () => {
    const started = autopilotRun(run(4), { ...DEFAULT_EPISODE_AUTOPILOT, animate: 'all', onServer: true });
    assert.equal(started.onServer, true);
    assert.equal(started.auto?.animate, true);
    assert.equal(started.resumeOnReload, true);
  });

  it('reads its settings, the defaults for anything odd', () => {
    assert.deepEqual(normalizeEpisodeAutopilot(null), DEFAULT_EPISODE_AUTOPILOT);
    assert.deepEqual(normalizeEpisodeAutopilot({ redo: 9, animate: 'dance', makeCast: false }), {
      makeCast: false,
      redo: 3,
      animate: 'none',
      cutWhenDone: true,
      wideStills: true,
    });
    // An episode is cut wide: 16:9 stills unless turned off (a saved choice before it, on).
    assert.equal(normalizeEpisodeAutopilot({ wideStills: false }).wideStills, false);
  });
});

describe('one room a scene is asked for, and kept on the run (2026-11-11)', () => {
  it('is off unless asked; asked, the run keeps it', async () => {
    const { normalizeEpisodeRunAuto } = await import('./episode-run');
    assert.equal(normalizeEpisodeAutopilot({}).oneRoom, undefined);
    assert.equal(normalizeEpisodeAutopilot({ oneRoom: true }).oneRoom, true);
    assert.equal(normalizeEpisodeRunAuto({ keep: true, oneRoom: true })?.oneRoom, true);
    assert.equal(normalizeEpisodeRunAuto({ keep: false, oneRoom: true })?.oneRoom, undefined);
    assert.equal(normalizeEpisodeRunAuto({ keep: true, oneRoom: 'yes' })?.oneRoom, undefined);
  });
});
