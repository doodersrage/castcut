import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SavedScript } from '../day/scene-scripts';
import type { SceneRun } from '../day/scene-run';
import type { SavedScene } from '../day/scenes';
import { filmScriptSummary, pickFilmScript, type FilmScriptPerson } from './film-script';
import { derivePlayJourney, type PlayFilmScript } from './step-machine';

/**
 * Film item 3: the steps row follows the film. With a script the row is Cast · Outfit · Script ·
 * Run · Cut; with none it is the Short's (Cast · Outfit · Short · Cut · Story), as before.
 */

const SOURCE = [
  'INT. KITCHEN - MORNING',
  '',
  'Nora pours coffee.',
  '',
  'NORA',
  'Morning.',
  '',
  'TOMMY',
  'You look tired.',
  '',
  'EXT. STREET - DAY',
  '',
  'MAILMAN',
  'Package for you.',
].join('\n');

function script(over: Partial<SavedScript> = {}): SavedScript {
  return {
    id: 's1',
    castId: 'nora',
    name: 'Rainy Tuesday',
    source: SOURCE,
    createdAt: 100,
    updatedAt: 100,
    ...over,
  };
}

function shots(n: number, made: number): SavedScript['shots'] {
  return Array.from({ length: n }, (_, i) => ({
    id: `shot-${i}`,
    sceneId: 'sc1',
    purpose: 'establishing' as const,
    framing: 'full' as const,
    who: [],
    seconds: 3,
    ...(i < made ? { madeSceneId: `scene-${i}` } : {}),
  })) as SavedScript['shots'];
}

function scene(id: string, kept: boolean): SavedScene {
  return {
    id,
    castId: 'nora',
    takes: [{ id: `${id}-t` }],
    ...(kept ? { keptTakeId: `${id}-t` } : {}),
  } as unknown as SavedScene;
}

function run(over: Partial<SceneRun> = {}): SceneRun {
  return {
    id: 'r1',
    castId: 'nora',
    scriptId: 's1',
    label: 'Rainy Tuesday',
    state: 'running',
    items: [
      { sceneId: 'scene-0', include: true },
      { sceneId: 'scene-1', include: true },
      { sceneId: 'scene-2', include: true },
    ],
    outcomes: { 'scene-0': 'landed' },
    flagged: {},
    log: [],
    maxTakes: 8,
    maxMinutes: 30,
    skipKept: true,
    createdAt: 1,
    ...over,
  } as SceneRun;
}

const CAST: FilmScriptPerson[] = [
  { id: 'nora', name: 'Nora', dressed: true },
  { id: 'tommy', name: 'Tommy', dressed: false },
];

function film(over: Partial<PlayFilmScript> = {}): PlayFilmScript {
  return {
    scriptId: 's1',
    castId: 'nora',
    name: 'Rainy Tuesday',
    scenes: 2,
    shotsPlanned: 0,
    shotsMade: 0,
    shotsKept: 0,
    run: null,
    otherRun: null,
    people: { ids: ['nora'], total: 1, dressed: 0, notInCast: 0 },
    ...over,
  };
}

const states = (journey: ReturnType<typeof derivePlayJourney>) =>
  Object.fromEntries(journey.steps.map(step => [step.id, step.state]));

describe('pickFilmScript (until Film item 6 names the film’s script)', () => {
  it('no script: null, so the row stays the Short’s', () => {
    assert.equal(pickFilmScript({ castId: 'nora', scripts: [], run: null }), null);
  });

  it('the Cast’s newest script that is not archived', () => {
    const picked = pickFilmScript({
      castId: 'nora',
      scripts: [
        script({ id: 'old', updatedAt: 100 }),
        script({ id: 'archived', updatedAt: 900, archivedAt: 900 }),
        script({ id: 'new', updatedAt: 500 }),
        script({ id: 'other-cast', castId: 'tommy', updatedAt: 999 }),
      ],
      run: null,
    });
    assert.equal(picked?.id, 'new');
  });

  it('leaves out only the board’s current Short script', () => {
    const scripts = [
      script({ id: 'short', name: "Nora's short", updatedAt: 900 }),
      script({ id: 'older-short', name: "Nora's short", updatedAt: 500 }),
    ];
    assert.equal(
      pickFilmScript({ castId: 'nora', scripts, run: null, shortScriptId: 'short' })?.id,
      'older-short',
      'an older short’s script is not told apart (owner, question 2: A)'
    );
    assert.equal(
      pickFilmScript({ castId: 'nora', scripts: scripts.slice(0, 1), run: null, shortScriptId: 'short' }),
      null,
      'a Cast whose only script is the current Short keeps the Short’s row'
    );
  });

  it('the run’s script comes first when the run is this Cast’s and not the Short’s', () => {
    const scripts = [script({ id: 'ran', updatedAt: 100 }), script({ id: 'newer', updatedAt: 900 })];
    assert.equal(
      pickFilmScript({ castId: 'nora', scripts, run: { castId: 'nora', scriptId: 'ran' } })?.id,
      'ran'
    );
    assert.equal(
      pickFilmScript({ castId: 'nora', scripts, run: { castId: 'tommy', scriptId: 'ran' } })?.id,
      'newer',
      'another Cast’s run does not pick'
    );
    assert.equal(
      pickFilmScript({
        castId: 'nora',
        scripts,
        run: { castId: 'nora', scriptId: 'ran' },
        shortScriptId: 'ran',
      })?.id,
      'newer',
      'the Short’s run does not pick'
    );
  });
});

describe('filmScriptSummary', () => {
  it('counts scenes, shots planned, made and kept, and Who’s who', () => {
    const summary = filmScriptSummary({
      script: script({ shots: shots(4, 3), castMap: { TOMMY: 'tommy', MAILMAN: null } }),
      run: null,
      scenes: [scene('scene-0', true), scene('scene-1', false), scene('gone', true)],
      cast: CAST,
    });
    assert.equal(summary.scenes, 2);
    assert.equal(summary.shotsPlanned, 4);
    // scene-2 was made once but its Scene is gone: not made.
    assert.equal(summary.shotsMade, 2);
    assert.equal(summary.shotsKept, 1);
    assert.deepEqual(summary.people, {
      ids: ['nora', 'tommy'],
      total: 2,
      dressed: 1,
      notInCast: 1,
    });
    assert.equal(summary.run, null);
    assert.equal(summary.otherRun, null);
  });

  it('this script’s run: how far it got, what to check', () => {
    const summary = filmScriptSummary({
      script: script({ shots: shots(3, 3) }),
      run: run({ flagged: { 'scene-0': { at: 1 } } as unknown as SceneRun['flagged'] }),
      scenes: [],
      cast: CAST,
    });
    assert.deepEqual(summary.run, {
      state: 'running',
      done: 1,
      of: 3,
      flagged: 1,
      failed: 0,
      onServer: false,
    });
    assert.equal(summary.otherRun, null);
  });

  it('a run going on another script is named, never counted as this one’s', () => {
    const summary = filmScriptSummary({
      script: script({ shots: shots(3, 0) }),
      run: run({ scriptId: 'episode-2', label: 'Episode 2', state: 'paused' }),
      scenes: [],
      cast: CAST,
    });
    assert.equal(summary.run, null);
    assert.deepEqual(summary.otherRun, { label: 'Episode 2', state: 'paused' });
    const ended = filmScriptSummary({
      script: script({ shots: shots(3, 0) }),
      run: run({ scriptId: 'episode-2', state: 'done' }),
      scenes: [],
      cast: CAST,
    });
    assert.equal(ended.otherRun, null, 'an ended run on another script is not "going"');
  });
});

describe('derivePlayJourney: the steps row follows the film', () => {
  it('no script: the Short’s row, as before', () => {
    const journey = derivePlayJourney({ campaign: null, activeCharacterId: 'nora', filmScript: null });
    assert.equal(journey.row, 'short');
    assert.deepEqual(
      journey.steps.map(step => step.label),
      ['Cast', 'Outfit', 'Short', 'Cut', 'Story']
    );
    assert.equal(journey.label, 'Film · 2 of 3 · Short');
  });

  it('with a script: Cast, Outfit, Script, Run, Cut — numbered 1 to 4, Outfit optional', () => {
    const journey = derivePlayJourney({ filmScript: film() });
    assert.equal(journey.row, 'script');
    assert.deepEqual(
      journey.steps.map(step => [step.label, step.number]),
      [
        ['Cast', 1],
        ['Outfit', null],
        ['Script', 2],
        ['Run', 3],
        ['Cut', 4],
      ]
    );
  });

  it('script written, no shots planned: at Script', () => {
    const journey = derivePlayJourney({ filmScript: film() });
    assert.equal(journey.current, 'script');
    assert.equal(journey.label, 'Film · 2 of 4 · Script');
    assert.deepEqual(states(journey), {
      character: 'done',
      fitting: 'todo',
      script: 'current',
      run: 'todo',
      cut: 'todo',
    });
  });

  it('shots planned, run not started or going: at Run', () => {
    for (const run of [
      null,
      { state: 'running' as const, done: 7, of: 24, flagged: 2, failed: 0, onServer: true },
      { state: 'paused' as const, done: 7, of: 24, flagged: 0, failed: 0, onServer: false },
      { state: 'cancelled' as const, done: 7, of: 24, flagged: 0, failed: 0, onServer: false },
    ]) {
      const journey = derivePlayJourney({ filmScript: film({ shotsPlanned: 24, run }) });
      assert.equal(journey.current, 'run', `run ${run?.state ?? 'not started'}`);
      assert.equal(journey.label, 'Film · 3 of 4 · Run');
      assert.equal(states(journey).script, 'done');
    }
  });

  it('another script’s run going: this film is still at Run', () => {
    const journey = derivePlayJourney({
      filmScript: film({ shotsPlanned: 24, otherRun: { label: 'Episode 2', state: 'running' } }),
    });
    assert.equal(journey.current, 'run');
  });

  it('run done (even with a failed shot), or every shot kept: at Cut, never marked cut', () => {
    const ended = derivePlayJourney({
      filmScript: film({
        shotsPlanned: 24,
        run: { state: 'done', done: 24, of: 24, flagged: 0, failed: 1, onServer: true },
      }),
    });
    assert.equal(ended.current, 'cut');
    assert.equal(ended.label, 'Film · 4 of 4 · Cut');
    assert.equal(states(ended).run, 'done');
    assert.equal(states(ended).cut, 'current');
    const kept = derivePlayJourney({ filmScript: film({ shotsPlanned: 3, shotsKept: 3 }) });
    assert.equal(kept.current, 'cut');
  });

  it('Outfit is done once everyone in Who’s who keeps an outfit', () => {
    const some = derivePlayJourney({
      filmScript: film({ people: { ids: ['a', 'b', 'c'], total: 3, dressed: 2, notInCast: 0 } }),
    });
    assert.equal(states(some).fitting, 'todo');
    const all = derivePlayJourney({
      filmScript: film({ people: { ids: ['a', 'b', 'c'], total: 3, dressed: 3, notInCast: 0 } }),
    });
    assert.equal(states(all).fitting, 'done');
  });

  it('the Short’s finished film does not finish the script’s row', () => {
    const journey = derivePlayJourney({
      campaign: { characterId: 'nora', stepIndex: 3, completedAt: 5 },
      metrics: { version: 1, firstFilmCutAt: 5 },
      filmScript: film({ shotsPlanned: 4 }),
    });
    assert.equal(journey.label, 'Film · 3 of 4 · Run');
  });
});
