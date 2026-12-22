/** The notes the app writes on a Short's board: which text is the app's own, and where it is narrow. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lookPackNotes, lookPackOutfitNotes } from '../look/pack';
import { buildStarterLookPack } from '../play/starter';
import {
  isAppTextNote,
  isAppWrittenDayNote,
  NEW_DAY_NOTE,
  NEW_OUTFIT_DAY_NOTE,
  STARTER_DAY_NOTE,
  themeDayNote,
} from './app-notes';
import { shortSwitchAsks, shortSwitchRunNote, shortSwitchValues } from './short-scene-switches';

const TODAY = [STARTER_DAY_NOTE, NEW_OUTFIT_DAY_NOTE, NEW_DAY_NOTE, themeDayNote('Rainy day')];
const OLD = [
  'Same Day · new outfit — pick a new Outfit, then Continue to Day.',
  'Same look · new Day — queue fresh stills, then Cut film.',
  'Starter day — queue stills, then Cut film. Outfit step is optional.',
];
const starterLook = buildStarterLookPack('c1');
const LOOK = [lookPackNotes(starterLook), lookPackOutfitNotes(starterLook)!];

describe('the app’s own notes on a Short', () => {
  it('today’s wordings, the old ones and the starter Look’s text are the app’s', () => {
    for (const text of [...TODAY, ...OLD, ...LOOK]) assert.equal(isAppTextNote(text), true, text);
    assert.equal(isAppTextNote(`  ${OLD[0]}\n`), true, 'spaces around it');
    for (const text of ['my own plan', '', undefined, 3, `${NEW_DAY_NOTE} And rain.`]) {
      assert.equal(isAppTextNote(text), false, String(text));
    }
  });

  it('the starter’s own check stays narrow: only today’s wordings', () => {
    for (const text of TODAY) assert.equal(isAppWrittenDayNote(text), true, text);
    for (const text of [...OLD, ...LOOK]) assert.equal(isAppWrittenDayNote(text), false, text);
  });

  it('none is asked about: Scene’s notes are used, else Short’s own takes keep the text', () => {
    for (const notes of [...TODAY, ...OLD, ...LOOK]) {
      const day = { notes };
      const withScene = { notes: 'Scene notes text' };
      assert.deepEqual(shortSwitchAsks(day, withScene), [], notes);
      assert.equal(shortSwitchValues(day, withScene).notes, 'Scene notes text');
      assert.deepEqual(shortSwitchAsks(day, {}), [], notes);
      assert.equal(shortSwitchValues(day, {}).notes, notes, 'as before: no picture changes');
      assert.equal(shortSwitchRunNote(shortSwitchAsks(day, withScene)), '');
      // Chosen and left empty on Short: empty, not the app's text.
      const cleared = { notes: '', shortSwitchesChosen: ['notes'] };
      assert.equal(shortSwitchValues(day, cleared).notes, '');
    }
  });

  it('only Short’s side: the app’s text on Scene, a note of yours on Short, is asked about', () => {
    assert.deepEqual(shortSwitchAsks({ notes: 'my own plan' }, { notes: NEW_DAY_NOTE }), ['notes']);
  });
});
