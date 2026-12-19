import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { lossQuestion } from '../app/loss-question';
import {
  galleryDeleteGroupQuestion,
  galleryFinishPurgeQuestion,
  gallerySavedViewDeleteLoss,
  galleryTrashCapNote,
} from './gallery-loss';

describe('Gallery Trash cap note (UI2, 2026-12-16 reviewer decision)', () => {
  it('appears at 180 + 50 and does not appear at 100 + 50', () => {
    assert.equal(galleryTrashCapNote(100, 50), null);
    assert.equal(galleryTrashCapNote(150, 50), null);
    assert.equal(
      galleryTrashCapNote(180, 50),
      'Trash keeps 200 items, so 30 older items leave Trash.'
    );
  });

  it('includes only the parts that apply and handles singular/plural', () => {
    assert.equal(
      galleryTrashCapNote(199, 2),
      'Trash keeps 200 items, so 1 older item leaves Trash.'
    );
    assert.equal(
      galleryTrashCapNote(0, 250),
      "Trash keeps 200 items, so 50 of these can't be brought back."
    );
    assert.equal(
      galleryTrashCapNote(180, 250),
      "Trash keeps 200 items, so 50 of these can't be brought back and 180 older items leave Trash."
    );
    assert.equal(galleryTrashCapNote(200, 0), null);
  });
});

describe('Gallery delete questions & saved-view Undo (UI2 G2/G3/G4)', () => {
  it('names the item count when deleting a custom group (G3)', () => {
    const q = lossQuestion(galleryDeleteGroupQuestion('Favorites cut', 7));
    assert.equal(q.title, 'Delete the group “Favorites cut”?');
    assert.equal(q.body, 'The label comes off 7 gallery items. The stills and clips stay.');
    assert.equal(q.tone, 'danger');

    const one = lossQuestion(galleryDeleteGroupQuestion('Solo', 1));
    assert.equal(one.body, 'The label comes off 1 gallery item. The stills and clips stay.');
  });

  it('names the remaining entry count and Trash-cap warning on Finish purge (G2)', () => {
    const q = lossQuestion(galleryFinishPurgeQuestion(40, 180));
    assert.equal(
      q.title,
      'Finish the purge and remove 40 entries from the latest server archive?'
    );
    assert.match(q.body ?? '', /20 older items leave Trash/);
    assert.equal(q.tone, 'danger');

    const unknown = lossQuestion(galleryFinishPurgeQuestion(null, 0));
    assert.equal(unknown.title, 'Finish the purge for the latest server archive?');
    assert.doesNotMatch(unknown.body ?? '', /Trash keeps/);
  });

  it('builds the saved-view Undo notice and fallback question (G4)', () => {
    const loss = gallerySavedViewDeleteLoss('4-star stills');
    assert.equal(loss.text, 'Deleted saved view “4-star stills”');
    const q = lossQuestion(loss.ask);
    assert.equal(q.title, 'Delete saved view “4-star stills”?');
    assert.equal(q.tone, 'danger');
  });
});
