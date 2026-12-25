/**
 * A starter film asks before it replaces work (the owner's choice A, 2026-12-11): when it asks,
 * and what the question names.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_DAY_SLOTS } from '../day/planner';
import { DEFAULT_DAY_TOOL_CACHE, DEFAULT_MOODBOARD_TOOL_CACHE } from './settings';
import { starterReplaceQuestion, starterWouldReplace, type StarterReplaceList } from './starter';

const still = (slotId: string, extra: Record<string, unknown> = {}) =>
  ({ slotId, promptId: `p-${slotId}`, status: 'completed', imageUrl: `/v/${slotId}.png`, ...extra }) as never;

const blankMood = { ...DEFAULT_MOODBOARD_TOOL_CACHE };

describe('starterWouldReplace: when to ask', () => {
  it('nothing to lose: a first run, an empty board, a board of moments only', () => {
    assert.equal(starterWouldReplace({ day: undefined, moodboard: undefined }), null);
    assert.equal(
      starterWouldReplace({ day: { ...DEFAULT_DAY_TOOL_CACHE }, moodboard: blankMood }),
      null
    );
    assert.equal(
      starterWouldReplace({
        day: { ...DEFAULT_DAY_TOOL_CACHE, slots: DEFAULT_DAY_SLOTS, notes: '  ' },
        moodboard: { ...blankMood, instruction: '   ' },
      }),
      null
    );
  });

  it("the starter's own fresh board, or a remix's, is not the player's work", () => {
    for (const notes of [
      'Starter day — Look & Outfit skipped. Queue stills (or use demo stills), then Cut film.',
      'Same look · new short — queue fresh stills, then Cut film.',
      'Same short · new outfit — pick a new Outfit, then Continue to Short.',
      'Rainy day — queue fresh stills, then Cut film.',
    ]) {
      assert.equal(
        starterWouldReplace({
          day: { ...DEFAULT_DAY_TOOL_CACHE, slots: DEFAULT_DAY_SLOTS, stills: [], notes },
          moodboard: blankMood,
        }),
        null,
        notes
      );
    }
  });

  it('stills (made or rendering), notes, a linked short and the mood board each ask', () => {
    const day = { ...DEFAULT_DAY_TOOL_CACHE, slots: DEFAULT_DAY_SLOTS };
    const stills = starterWouldReplace({
      day: {
        ...day,
        stills: [
          still('morning'),
          still('midday', { status: 'running', imageUrl: undefined }),
          still('evening', { status: 'error', imageUrl: undefined }),
        ],
      },
      moodboard: blankMood,
    });
    assert.equal(stills?.stills, 2);
    assert.equal(stills?.moments, 4);

    assert.equal(
      starterWouldReplace({ day: { ...day, notes: 'my own plan' }, moodboard: blankMood })?.notes,
      true
    );

    const linked = starterWouldReplace({
      day: { ...day, shortLink: { castId: 'c1', scriptId: 's1', fingerprint: 'f', syncedAt: 1 } },
      moodboard: blankMood,
      shortName: 'Rooftop',
    });
    assert.deepEqual(linked?.short, { name: 'Rooftop' });
    // A short that isn't here to name still asks.
    assert.deepEqual(
      starterWouldReplace({
        day: { ...day, shortLink: { castId: 'c1', scriptId: 's1', fingerprint: 'f', syncedAt: 1 } },
        moodboard: blankMood,
      })?.short,
      { name: null }
    );

    const mood = starterWouldReplace({
      day: { ...DEFAULT_DAY_TOOL_CACHE },
      moodboard: { tiles: [{ id: 't1', role: 'mood' }], instruction: 'warm' },
    });
    assert.deepEqual(mood, {
      moments: 0,
      stills: 0,
      notes: false,
      momentsEdited: false,
      short: null,
      moodPictures: 1,
      moodInstruction: true,
    });
  });
});

describe('starterWouldReplace: edited moments', () => {
  it('moments that differ from a blank board ask, with no stills or notes', () => {
    const slots = DEFAULT_DAY_SLOTS.map(slot =>
      slot.id === 'morning' ? { ...slot, location: 'rooftop', sceneHints: 'waits for the sun' } : slot
    );
    const list = starterWouldReplace({
      day: { ...DEFAULT_DAY_TOOL_CACHE, slots, notes: '' },
      moodboard: blankMood,
    });
    assert.equal(list?.momentsEdited, true);
    assert.equal(list?.moments, 4);
    assert.equal(starterReplaceQuestion(list!).title, 'Replace your Short (4 moments)?');
  });

  it("a starter or remix board's moments are the app's: no question", () => {
    const slots = DEFAULT_DAY_SLOTS.map(slot => ({ ...slot, location: 'café', sceneHints: 'reads' }));
    assert.equal(
      starterWouldReplace({
        day: {
          ...DEFAULT_DAY_TOOL_CACHE,
          slots,
          notes: 'Same look · new short — queue fresh stills, then Cut film.',
        },
        moodboard: blankMood,
      }),
      null
    );
  });
});

describe('starterWouldReplace: notes typed on Short are in Scene’s settings', () => {
  const APP = 'Same look · new short — queue fresh stills, then Cut film.';
  const edited: typeof DEFAULT_DAY_SLOTS = DEFAULT_DAY_SLOTS.map(slot => ({ ...slot, location: 'rooftop' }));
  const ask = (notes: string, scene: Record<string, unknown>, slots = edited) =>
    starterWouldReplace({
      day: { ...DEFAULT_DAY_TOOL_CACHE, slots, notes },
      moodboard: blankMood,
      scene,
    });

  it('a new short, then a typed note and edited moments: it asks; the note itself stays', () => {
    const list = ask(APP, { notes: 'my own plan', shortSwitchesChosen: ['notes'] });
    assert.equal(list?.momentsEdited, true);
    assert.equal(list?.notes, false, 'the note is in Scene’s settings: the starter leaves it');
    assert.equal(starterReplaceQuestion(list!).title, 'Replace your Short (4 moments)?');
  });

  it('the app’s note in use: still the app’s board', () => {
    assert.equal(ask(APP, {}), null);
  });

  it('“your notes” only when the board’s own are in use and nowhere else', () => {
    assert.equal(ask('mine', {})?.notes, true, 'not chosen: Short uses them, the starter replaces');
    assert.equal(ask('mine', { notes: 'mine' })?.notes, false, 'the same note is Scene’s too');
    const used = { notes: 'other', shortSwitchesChosen: ['notes'] };
    assert.equal(ask('mine', used)?.notes, false, 'a copy Short no longer uses');
    assert.equal(ask('mine', used, DEFAULT_DAY_SLOTS), null, 'nothing to lose');
  });
});

describe('starterReplaceQuestion: what is named', () => {
  const list = (over: Partial<StarterReplaceList>): StarterReplaceList => ({
    moments: 0,
    stills: 0,
    notes: false,
    momentsEdited: false,
    short: null,
    moodPictures: 0,
    moodInstruction: false,
    ...over,
  });

  it('the Short with its counts, and the mood board', () => {
    const question = starterReplaceQuestion(
      list({ moments: 4, stills: 3, moodPictures: 2, moodInstruction: true })
    );
    assert.equal(question.title, 'Replace your Short (4 moments, 3 stills) and clear the mood board?');
    assert.match(question.body, /four new moments/);
    assert.match(question.body, /The mood board’s 2 pictures and its instruction are cleared\./);
    assert.match(question.body, /Pictures in the Gallery stay\./);
    assert.equal(question.confirmLabel, 'Replace and start');
  });

  it('one still, notes, and the linked short by name', () => {
    const question = starterReplaceQuestion(
      list({ moments: 6, stills: 1, notes: true, short: { name: 'Rooftop' } })
    );
    assert.equal(question.title, 'Replace your Short (6 moments, 1 still, your notes)?');
    assert.match(question.body, /The board stops being the short “Rooftop”\. That short keeps its script, Shots and takes\./);
    assert.doesNotMatch(question.body, /mood board/);
  });

  it('a short not here to name, and the mood board alone', () => {
    assert.match(
      starterReplaceQuestion(list({ moments: 4, short: { name: null } })).body,
      /The board is no longer linked to its short\./
    );
    const mood = starterReplaceQuestion(list({ moodPictures: 1 }));
    assert.equal(mood.title, 'Clear the mood board?');
    assert.match(mood.body, /The mood board’s 1 picture is cleared\./);
    assert.doesNotMatch(mood.body, /Short board/);
  });
});

describe('starterReplaceQuestion: the mood board instruction alone', () => {
  it('reads as a sentence', () => {
    const question = starterReplaceQuestion({
      moments: 0,
      stills: 0,
      notes: false,
      momentsEdited: false,
      short: null,
      moodPictures: 0,
      moodInstruction: true,
    });
    assert.match(question.body, /The mood board’s instruction is cleared\./);
  });
});
