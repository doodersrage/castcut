import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  filmMainAction,
  filmRenderBusy,
  firstPlateSolid,
  type FilmMainActionInput,
} from './film-main-action';

const midFilm: FilmMainActionInput = {
  hasCast: true,
  busy: false,
  campaignComplete: false,
  continueShown: true,
  startShown: false,
  nextActionLabel: 'Open Cut · 4 of 4',
};

describe('Film picks one main action by state', () => {
  it('no Cast yet: Make a starter film, or Create from "New character"', () => {
    const empty = { ...midFilm, hasCast: false, continueShown: false };
    assert.equal(filmMainAction(empty), 'starter');
    assert.equal(filmMainAction({ ...empty, wantsNewCast: true }), 'create-cast');
  });
  it('the Cast just created: its first-plate panel', () => {
    assert.equal(filmMainAction({ ...midFilm, firstPlatePanel: true }), 'first-plate');
    assert.equal(
      filmMainAction({ ...midFilm, hasCast: false, firstPlatePanel: true }),
      'first-plate'
    );
  });
  it("mid-film: the Continue card's next step", () => {
    assert.equal(filmMainAction(midFilm), 'continue');
  });
  it('a Cast with no saved film: Start at Short (or Open Cut)', () => {
    assert.equal(
      filmMainAction({ ...midFilm, continueShown: false, startShown: true }),
      'start-day'
    );
  });
  it("film complete: the next step's button there", () => {
    const done = { ...midFilm, campaignComplete: true, continueShown: false };
    assert.equal(filmMainAction({ ...done, nextActionLabel: 'Watch film on Cast' }), 'watch-on-cast');
    assert.equal(filmMainAction({ ...done, nextActionLabel: 'Cut another short' }), 'cut-another');
    assert.equal(filmMainAction({ ...done, nextActionLabel: 'Save film to Cast' }), 'watch-on-cast');
  });
  it('nothing else drawn: the step strip’s current step', () => {
    assert.equal(filmMainAction({ ...midFilm, continueShown: false }), 'step');
  });
  it('while a still or clip renders: none is solid', () => {
    for (const state of [
      midFilm,
      { ...midFilm, continueShown: false, startShown: true },
      { ...midFilm, campaignComplete: true },
      { ...midFilm, hasCast: false },
      { ...midFilm, firstPlatePanel: true },
    ]) {
      assert.equal(filmMainAction({ ...state, busy: true }), null);
    }
  });
});

describe('a render for the film going', () => {
  it('a Short still or clip queued or running, or a clip job running', () => {
    assert.equal(filmRenderBusy({}), false);
    assert.equal(filmRenderBusy({ stills: null, runningJobs: 0 }), false);
    assert.equal(
      filmRenderBusy({ stills: [{ status: 'completed', clipStatus: 'completed' }, { status: 'error' }] }),
      false
    );
    for (const status of ['queued', 'running']) {
      assert.equal(filmRenderBusy({ stills: [{ status: 'completed' }, { status }] }), true);
      assert.equal(filmRenderBusy({ stills: [{ status: 'completed', clipStatus: status }] }), true);
    }
    assert.equal(filmRenderBusy({ stills: [], runningJobs: 1 }), true);
  });
});

describe("the first-plate panel's Plan the short", () => {
  it('solid once the plate is there, failed, or not asked for', () => {
    assert.equal(firstPlateSolid({ picked: true, plateUrl: '/p.png', status: null }), true);
    assert.equal(firstPlateSolid({ picked: true, plateUrl: '/p.png', status: 'rendering' }), true);
    assert.equal(firstPlateSolid({ picked: true, plateUrl: '', status: 'failed' }), true);
    assert.equal(firstPlateSolid({ picked: true, plateUrl: '', status: null }), true);
  });
  it('outlined while the plate is queueing or rendering, and when not the pick', () => {
    assert.equal(firstPlateSolid({ picked: true, plateUrl: '', status: 'queueing' }), false);
    assert.equal(firstPlateSolid({ picked: true, plateUrl: null, status: 'rendering' }), false);
    assert.equal(firstPlateSolid({ picked: false, plateUrl: '/p.png', status: null }), false);
  });
});
