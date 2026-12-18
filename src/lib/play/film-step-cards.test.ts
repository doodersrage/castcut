import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FILM_DOCK_TABS } from './film-dock-tabs';
import { FILM_STEP_ICON, filmStepMade, type ShortRowFacts } from './film-step-cards';
import {
  derivePlayJourney,
  filmStepHref,
  type PlayFilmScript,
  type PlayJourneyStepId,
} from './step-machine';

/** Film item 3: each card says what it made, and opens the right place. */

const SHORT: ShortRowFacts = {
  castName: 'Nora',
  outfit: '',
  completedStills: 0,
  completedClips: 0,
  slotCount: 4,
  latestFilmAt: null,
  storyLocked: true,
};

function film(over: Partial<PlayFilmScript> = {}): PlayFilmScript {
  return {
    scriptId: 's1',
    castId: 'nora',
    name: 'Rainy Tuesday',
    scenes: 6,
    shotsPlanned: 24,
    shotsMade: 10,
    shotsKept: 14,
    run: null,
    otherRun: null,
    people: { ids: ['nora', 'tommy', 'jo'], total: 3, dressed: 2, notInCast: 1 },
    ...over,
  };
}

const short = (id: PlayJourneyStepId, facts: Partial<ShortRowFacts> = {}) =>
  filmStepMade({ id }, { film: null, short: { ...SHORT, ...facts } });
const scripted = (id: PlayJourneyStepId, over: Partial<PlayFilmScript> = {}) =>
  filmStepMade({ id }, { film: film(over), short: SHORT });

describe('the Short’s row says what it made', () => {
  it('Cast and Outfit', () => {
    assert.equal(short('character').text, 'Nora');
    assert.equal(short('fitting').text, 'Not dressed yet');
    assert.equal(short('fitting', { outfit: 'Sage slip dress' }).text, 'Kept: Sage slip dress');
  });

  it('Short: stills of the Day, and clips once there are any', () => {
    assert.equal(short('day').text, 'No stills yet');
    assert.equal(short('day', { completedStills: 3 }).text, '3 of 4 stills');
    assert.equal(
      short('day', { completedStills: 3, completedClips: 2 }).text,
      '3 of 4 stills · 2 clips'
    );
  });

  it('Cut: the day of the latest film, else ready or waiting', () => {
    assert.equal(short('cut').text, 'Waiting for stills');
    assert.equal(short('cut', { completedStills: 4 }).text, 'Ready to cut');
    const at = new Date(2026, 11, 2, 12).getTime();
    assert.equal(short('cut', { latestFilmAt: at }).text, 'Cut 2 Dec');
  });

  it('Story: locked until a full short', () => {
    assert.equal(short('roleplay').text, 'After a full short');
    assert.equal(short('roleplay', { storyLocked: false }).text, 'What happens next');
  });
});

describe('the script’s row says what it made', () => {
  it('Cast: everyone in Who’s who, and who isn’t in the Cast', () => {
    assert.equal(scripted('character').text, '3 people · 1 not in the Cast');
    assert.equal(
      scripted('character', { people: { ids: ['nora'], total: 1, dressed: 0, notInCast: 0 } })
        .text,
      '1 person'
    );
  });

  it('Outfit: who is dressed, from kept outfits (until the wardrobe plan)', () => {
    assert.equal(scripted('fitting').text, '2 of 3 dressed');
  });

  it('Script: scenes, shots planned and made', () => {
    assert.equal(scripted('script').text, '6 scenes · 24 shots planned · 10 made');
    assert.equal(
      scripted('script', { shotsPlanned: 0, shotsMade: 0 }).text,
      '6 scenes · no shots planned'
    );
  });

  it('Run: every state, with what to check in the warning colour', () => {
    const running = scripted('run', {
      run: { state: 'running', done: 7, of: 24, flagged: 2, failed: 0, onServer: true },
    });
    assert.equal(running.text, 'Running 7 of 24 · 2 to check');
    assert.equal(running.warn, true);
    assert.equal(running.progress, 7 / 24);
    assert.equal(
      scripted('run', {
        run: { state: 'paused', done: 7, of: 24, flagged: 0, failed: 0, onServer: false },
      }).text,
      'Paused · 7 of 24'
    );
    const done = scripted('run', {
      run: { state: 'done', done: 24, of: 24, flagged: 0, failed: 1, onServer: true },
    });
    assert.equal(done.text, 'Done · 1 failed');
    assert.equal(done.warn, true);
    assert.equal(scripted('run').text, 'Not started · 24 shots');
    assert.equal(scripted('run', { shotsPlanned: 0 }).text, 'Plan shots first');
    const other = scripted('run', { otherRun: { label: 'Episode 2', state: 'running' } });
    assert.equal(other.text, 'Another run is going (Episode 2)');
    assert.equal(other.progress, undefined, 'another script’s run is not this one’s progress');
  });

  it('Cut: shots kept of those planned (no cut is claimed)', () => {
    assert.equal(scripted('cut').text, '14 of 24 shots kept');
    assert.equal(scripted('cut', { shotsPlanned: 0 }).text, 'Nothing to cut yet');
  });
});

describe('each card opens the right place', () => {
  it('the Short’s row: Cut opens Cut (it opened Short)', () => {
    assert.equal(filmStepHref('cut', { characterId: 'nora' }), '/cut?character=nora');
    assert.equal(filmStepHref('character', { characterId: 'nora' }), '/characters/nora');
    assert.equal(filmStepHref('day', { characterId: 'nora' }), '/day?character=nora');
  });

  it('the script’s row opens that script', () => {
    const f = film();
    assert.equal(
      filmStepHref('character', { characterId: 'nora', film: f }),
      '/script?character=nora&script=s1#whos-who'
    );
    assert.equal(
      filmStepHref('script', { characterId: 'nora', film: f }),
      '/script?character=nora&script=s1'
    );
    assert.equal(
      filmStepHref('run', { characterId: 'nora', film: f }),
      '/script?character=nora&script=s1#run'
    );
    assert.equal(
      filmStepHref('cut', { characterId: 'nora', film: f }),
      '/cut?character=nora&from=scenes&script=s1'
    );
    assert.equal(filmStepHref('fitting', { characterId: 'nora', film: f }), '/fitting?character=nora');
  });
});

// #295: a step with no picture showed an empty grey box; it shows its page's icon now.
describe('a step with no picture shows its icon', () => {
  const shortRow = derivePlayJourney({ campaign: null }).steps.map(step => step.id);
  const scriptRow: PlayJourneyStepId[] = ['character', 'fitting', 'script', 'run', 'cut'];
  const dockIcon = (href: string) =>
    FILM_DOCK_TABS.find(tab => tab.href === new URL(href, 'http://x').pathname)?.icon;

  it('every step on both rows has one', () => {
    for (const id of [...shortRow, ...scriptRow]) assert.ok(FILM_STEP_ICON[id], id);
  });

  it('the icon is the dock tab’s of the page the step opens', () => {
    for (const id of shortRow) {
      if (id === 'character') continue; // Cast is not on the dock: a person.
      assert.equal(FILM_STEP_ICON[id], dockIcon(filmStepHref(id, { characterId: 'nora' })), id);
    }
    assert.equal(FILM_STEP_ICON.character, 'person');
    const f = film();
    assert.equal(FILM_STEP_ICON.script, dockIcon(filmStepHref('script', { film: f })));
    // Run opens the phone's Shot page (/m/scene): Shot's camera.
    assert.equal(FILM_STEP_ICON.run, FILM_DOCK_TABS.find(tab => tab.href === '/scene')?.icon);
  });
});
